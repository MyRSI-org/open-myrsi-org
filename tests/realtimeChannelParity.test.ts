// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { STAFF_EVENTS, STAFF_EVENT_PREFIXES, isStaffEvent } from '../lib/db/common';
import { BASE_CHANNEL_EVENTS, STAFF_CHANNEL_EVENTS, STAFF_JOIN_PERMS } from '../contexts/DataCoreContext';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';
import { REQUEST_BOARD_EVENTS } from '../lib/liveWire';

// WHY THIS INVARIANT MATTERS
// --------------------------
// The server-side event→channel router in lib/db/common.ts (STAFF_EVENTS /
// STAFF_EVENT_PREFIXES, consumed by broadcastToOrg) "MUST stay in sync with the client's
// STAFF_JOIN_PERMS + handler split in DataCoreContext". Two channels exist per org:
// `db-changes-{orgId}` which EVERY member (incl. Client-role) joins, and
// `db-staff-{orgId}` which only clients holding a staff `*:view` perm join. The split is a
// Supabase-quota measure (per-recipient billing — keep Client sockets off staff churn),
// NOT a security boundary (payloads are id-only + every fetch-back is permission-gated).
// BUT the *dangerous failure mode* is silent: broadcastToOrg routes an UNKNOWN event to
// the BASE channel by default. So a staff-domain event that is mis-classified (typo, or a
// new event the server emits but isStaffEvent() doesn't recognise) rides the channel every
// Client joins. The inverse drift — a base-channel event the client only handles on the
// staff channel — is silently DROPPED for Clients who never join the staff channel. This
// test pins all three edges so the later flow refactors cannot reintroduce either drift
// class.

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..');

// ---------------------------------------------------------------------------
// Source-scan helpers (gate-hardening #2): the static exported lists are only
// trustworthy if they actually match the real `.on('broadcast', ...)` handlers
// and the real broadcastToOrg() emit sites. We read the source at runtime and
// cross-check, so a hand-maintained list cannot silently drift from reality.
// ---------------------------------------------------------------------------

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (entry.isFile() && /\.ts$/.test(entry.name)) out.push(full);
    }
    return out;
}

// Every event name the client registers a handler for, scanned from the actual
// `live.on('<name>', ...)` calls in DataCoreContext. Quoted (single/double/backtick) literal
// event names only.
function clientHandledEvents(): string[] {
    const src = readFileSync(path.join(repoRoot, 'contexts', 'DataCoreContext.tsx'), 'utf8');
    const re = /\blive\.on\(\s*['"`]([^'"`]+)['"`]/g;
    const found: string[] = [];
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) found.push(m[1]);
    return found;
}

interface EmitSite { file: string; line: number; event: string | null; raw: string; }

// Extract the top-level, comma-separated argument SOURCE strings of a call, given the
// index of its opening `(`. Tracks (), [], {}, and ', ", ` strings — including `${ }`
// expressions inside template literals — so commas/parens nested inside an argument do
// NOT split or prematurely terminate the call. Returns null if the call never balances.
//
// Why a hand parser and not a regex: the original regex extracted arg1 with the class
// `[^,(){}]+?`, which EXCLUDES `(` — so any emit whose orgId argument was a function call
// (e.g. `broadcastToOrg(resolveOrgId(ctx), 'staff_evt', {})`) failed to match and the
// whole call vanished from the scan, letting a staff event silently ride the base channel
// undetected (the exact regression this gate exists to catch). A balanced scan has no such
// blind spot.
function extractCallArgs(src: string, openParenIdx: number): string[] | null {
    const args: string[] = [];
    let depth = 0;                 // () [] {} nesting (the call's own `(` is depth 1)
    const tmplStack: number[] = []; // depth markers for open `${ }` expressions
    let str: string | null = null;  // active string delimiter: ' " or `
    let cur = '';
    for (let i = openParenIdx; i < src.length; i++) {
        const c = src[i];
        const prev = src[i - 1];
        if (str) {
            cur += c;
            if (c === str && prev !== '\\') str = null;
            else if (str === '`' && c === '{' && prev === '$') { tmplStack.push(depth); str = null; depth++; }
            continue;
        }
        if (c === "'" || c === '"' || c === '`') { str = c; cur += c; continue; }
        if (c === '(' || c === '[' || c === '{') { depth++; if (i !== openParenIdx) cur += c; continue; }
        if (c === ')' || c === ']' || c === '}') {
            if (c === '}' && tmplStack.length && depth - 1 === tmplStack[tmplStack.length - 1]) {
                tmplStack.pop(); depth--; str = '`'; cur += c; continue; // back into the template string
            }
            depth--;
            if (depth === 0) { args.push(cur); return args; } // the call's own closing `)`
            cur += c; continue;
        }
        if (c === ',' && depth === 1) { args.push(cur); cur = ''; continue; }
        cur += c;
    }
    return null;
}

// Enumerate every broadcastToOrg(orgId, event, ...) call across lib/db/** + api/actions/**.
// `event` is the second argument: extracted when it is a string literal or a template whose
// literal prefix resolves to a STAFF_EVENT_PREFIX; null when fully dynamic (a variable) so
// the caller can fail with the call-site location for a human to classify.
function enumerateEmitSites(): EmitSite[] {
    const dirs = [path.join(repoRoot, 'lib', 'db'), path.join(repoRoot, 'api', 'actions')];
    const files = dirs.flatMap(walk);
    const sites: EmitSite[] = [];
    // Locate each call HEAD; a balanced scan then extracts its real argument list.
    const headRe = /(?:\bdb\.)?\bbroadcastToOrg\s*\(/g;
    for (const file of files) {
        const src = readFileSync(file, 'utf8');
        const lines = src.split('\n');
        let m: RegExpExecArray | null;
        headRe.lastIndex = 0;
        while ((m = headRe.exec(src)) !== null) {
            const line = src.slice(0, m.index).split('\n').length;
            // Skip the function DEFINITION (`export function broadcastToOrg(`)…
            if (/\bfunction\b\s*$/.test(src.slice(Math.max(0, m.index - 12), m.index))) continue;
            // …and prose mentions inside comments (e.g. "the broadcastToOrg() router").
            const lineText = (lines[line - 1] || '').trim();
            if (lineText.startsWith('//') || lineText.startsWith('*') || lineText.startsWith('/*')) continue;
            const open = m.index + m[0].length - 1; // index of the `(`
            const args = extractCallArgs(src, open);
            if (!args) continue; // unbalanced / unterminated — not a real call
            // A real emit is broadcastToOrg(orgId, event, …): ≥2 args, non-empty event.
            // `broadcastToOrg()` with empty parens is only ever a doc mention.
            if (args.length < 2) continue;
            const arg0 = (args[0] || '').trim();
            // Belt-and-suspenders: a typed param list (`orgId: string | …`) means a definition.
            if (arg0.includes(':')) continue;
            const eventArg = (args[1] || '').trim();
            if (eventArg === '') continue;
            const rel = path.relative(repoRoot, file).replace(/\\/g, '/');
            const raw = `${rel}:${line}`;
            // String literal: '...', "...", or a plain backtick string with no ${}.
            const strLit = /^(['"`])((?:\\.|(?!\1).)*)\1$/.exec(eventArg);
            if (strLit && !(strLit[1] === '`' && strLit[2].includes('${'))) {
                sites.push({ file, line, event: strLit[2], raw });
                continue;
            }
            // Resolvable template: `prefix:${...}` whose literal prefix is a staff prefix.
            const tpl = /^`([^`$]*)\$\{/.exec(eventArg);
            if (tpl) {
                const prefix = tpl[1];
                const matchedPrefix = STAFF_EVENT_PREFIXES.find(p => prefix.startsWith(p));
                // Represent the template by its resolvable prefix so classification below
                // (which also accepts prefix matches) treats it as a staff event.
                sites.push({ file, line, event: matchedPrefix ?? null, raw });
                continue;
            }
            // Fully dynamic event argument — a human must classify it.
            sites.push({ file, line, event: null, raw });
        }
    }
    return sites;
}

describe('realtime channel parity — static client/server lists', () => {
    it('the exported BASE/STAFF event lists match the actual live.on handlers in DataCoreContext (no drift)', () => {
        const declared = new Set([...BASE_CHANNEL_EVENTS, ...STAFF_CHANNEL_EVENTS]);
        const handled = clientHandledEvents();
        const handledSet = new Set(handled);
        // Every declared event must be actually handled...
        const declaredButNotHandled = [...declared].filter(e => !handledSet.has(e));
        expect(declaredButNotHandled,
            `Events declared in BASE/STAFF_CHANNEL_EVENTS but with no matching live.on(event) handler: ${declaredButNotHandled.join(', ')}`,
        ).toEqual([]);
        // ...and every handled broadcast event must be declared in exactly one list.
        const handledButNotDeclared = handled.filter(e => !declared.has(e));
        expect(handledButNotDeclared,
            `live.on(event) handlers in DataCoreContext not declared in BASE/STAFF_CHANNEL_EVENTS (the parity lists drifted): ${handledButNotDeclared.join(', ')}`,
        ).toEqual([]);
        // No event may appear on BOTH the base and staff client lists.
        const overlap = BASE_CHANNEL_EVENTS.filter(e => STAFF_CHANNEL_EVENTS.includes(e));
        expect(overlap, `Events on BOTH base and staff client lists: ${overlap.join(', ')}`).toEqual([]);
    });

    // (a) Every event the client handles on the STAFF channel must classify staff
    // server-side. Otherwise the server routes it to db-changes-{org} (every Client
    // joins) → staff fan-out + per-recipient quota leak.
    it('(a) every client STAFF-channel event is isStaffEvent()===true server-side', () => {
        const misrouted = STAFF_CHANNEL_EVENTS.filter(e => !isStaffEvent(e));
        expect(misrouted,
            `Client handles these on the STAFF channel but the server router classifies them as BASE (would fan staff data out to every Client): ${misrouted.join(', ')}`,
        ).toEqual([]);
    });

    // Inverse of (a): every event the client handles on the BASE channel must classify
    // BASE server-side, else it rides db-staff-{org} and is silently dropped for the
    // Client-role members who never join that channel.
    it('every client BASE-channel event is isStaffEvent()===false server-side', () => {
        const misrouted = BASE_CHANNEL_EVENTS.filter(e => isStaffEvent(e));
        expect(misrouted,
            `Client handles these on the BASE channel but the server router classifies them as STAFF (would be dropped for Client-role members): ${misrouted.join(', ')}`,
        ).toEqual([]);
    });

    // Unregistered, broadcastToOrg would route it to the BASE channel every Client joins.
    it('places_update is routed to the STAFF channel', () => {
        expect(STAFF_EVENTS.has('places_update')).toBe(true);
        expect(isStaffEvent('places_update')).toBe(true);
    });

    // An overlay-only comms net edit is a staff signal the client handles on the STAFF channel.
    // Unregistered server-side, broadcastToOrg would route it to the BASE channel every Client
    // joins; unhandled client-side, the nets editor would never refresh on it.
    it('comms_update is routed to the STAFF channel and handled there', () => {
        expect(STAFF_EVENTS.has('comms_update')).toBe(true);
        expect(isStaffEvent('comms_update')).toBe(true);
        expect(STAFF_CHANNEL_EVENTS).toContain('comms_update');
        expect(BASE_CHANNEL_EVENTS).not.toContain('comms_update');
    });

    // STAFF_JOIN_PERMS is NOT widened for the nets editor. radio:manage on the join list would put
    // every radio:manage holder on the staff channel for one event; the gap is recorded instead.
    it('the request board\'s news (REQUEST_BOARD_EVENTS) is staff-routed and handled on the staff side', () => {
        expect(REQUEST_BOARD_EVENTS.size).toBeGreaterThan(0);
        for (const e of REQUEST_BOARD_EVENTS) {
            expect(isStaffEvent(e)).toBe(true);
            expect(STAFF_CHANNEL_EVENTS).toContain(e);
            expect(BASE_CHANNEL_EVENTS).not.toContain(e);
        }
    });

    it('radio:manage does not join the staff channel', () => {
        expect(STAFF_JOIN_PERMS).not.toContain('radio:manage');
    });

    // (b) Every server STAFF event / prefix has a matching client staff-channel handler.
    // A server staff event the client silently drops is a correctness hole.
    it('(b) every server STAFF_EVENT has a matching client staff-channel handler', () => {
        const unhandled = [...STAFF_EVENTS].filter(e => !STAFF_CHANNEL_EVENTS.includes(e));
        expect(unhandled,
            `Server STAFF_EVENTS with no client staff-channel handler (silently dropped): ${unhandled.join(', ')}`,
        ).toEqual([]);
    });

    it('(b) every server STAFF_EVENT_PREFIX has at least one client staff-channel handler under it', () => {
        const orphanPrefixes = STAFF_EVENT_PREFIXES.filter(
            p => !STAFF_CHANNEL_EVENTS.some(e => e.startsWith(p)),
        );
        expect(orphanPrefixes,
            `Server STAFF_EVENT_PREFIXES with no client staff-channel handler under them: ${orphanPrefixes.join(', ')}`,
        ).toEqual([]);
    });

    // (b) join-perm parity: the staff channel is only useful if a perm gates the join.
    // STAFF_JOIN_PERMS must be non-empty (an empty list would either let every client
    // join — defeating the quota measure — or join nobody — dropping every staff event).
    //
    // That was a proxy for "a permission string, never a role name", and it broke the
    // moment a staff bundle legitimately sat on a non-view permission: the academy
    // staff bundle moved to academy:instruct when academy:view became the member
    // baseline, and the join perm MUST follow the read perm or a member receives
    // events for a refetch the server refuses. The two assertions below are what the
    // regex was standing in for, and they are strictly stronger than it: a role name
    // fails the shape check, and an entry a Client holds by default fails the
    // disjointness check — which the old regex would happily have waved through.
    it('(b) STAFF_JOIN_PERMS is a non-empty perm-derived join gate', () => {
        expect(STAFF_JOIN_PERMS.length).toBeGreaterThan(0);
        for (const perm of STAFF_JOIN_PERMS) {
            expect(perm, `STAFF_JOIN_PERMS entry is not a permission string: ${perm}`)
                .toMatch(/^[a-z][a-z0-9_]*:[a-z0-9_:]+$/);
        }
    });

    // The staff channel separates org PERSONNEL from the org's external customers.
    // An entry a Client holds by default would put every Client on the staff channel,
    // silently undoing the split — the exact failure the join gate exists to prevent.
    it('(c) no STAFF_JOIN_PERMS entry is a Client default permission', () => {
        const clientHeld = STAFF_JOIN_PERMS.filter(p => (CLIENT_DEFAULT_PERMS as readonly string[]).includes(p));
        expect(clientHeld, `Clients hold these join perms, so they would join the staff channel: ${clientHeld.join(', ')}`)
            .toEqual([]);
    });
});

describe('realtime channel parity — emit-site enumeration (gate-hardening #2)', () => {
    const sites = enumerateEmitSites();

    it('found broadcastToOrg() emit sites to classify (sanity: the scan actually ran)', () => {
        // If this drops to ~0 the scan regex broke and the whole gate is toothless.
        expect(sites.length).toBeGreaterThan(50);
    });

    it('no broadcastToOrg() call has a fully-dynamic, unclassifiable event argument', () => {
        const dynamic = sites.filter(s => s.event === null);
        expect(dynamic.map(s => s.raw),
            `broadcastToOrg() call sites whose event argument is a variable/dynamic expression. ` +
            `A human must classify each by routing it to a known string event, or extend ` +
            `this test to resolve the variable's source. Sites: ${dynamic.map(s => s.raw).join(', ')}`,
        ).toEqual([]);
    });

    it('every emitted event STRING is classified by EXACTLY one channel side (no silent base-channel fall-through)', () => {
        const baseSet = new Set(BASE_CHANNEL_EVENTS);
        // For each distinct emitted event, decide its server-side route and whether the
        // client actually handles it on that route. The danger is "NEITHER side claims
        // it" → broadcastToOrg defaults it to the base channel, fanning it to every Client
        // with no handler that re-gates the fetch-back appropriately.
        const distinct = [...new Set(sites.filter(s => s.event !== null).map(s => s.event as string))];
        const unclassified: string[] = [];
        const doubleClassified: string[] = [];
        for (const event of distinct) {
            const staff = isStaffEvent(event);                       // server route = staff
            const base = !staff;                                     // server route = base (default)
            const clientStaff = STAFF_CHANNEL_EVENTS.includes(event);
            const clientBase = baseSet.has(event);
            // Exactly-one-side check: the event must be claimed by precisely the channel
            // the server routes it to, and NOT by the other channel's client list.
            const staffClaim = staff && clientStaff;
            const baseClaim = base && clientBase;
            const offChannelClaim = (staff && clientBase) || (base && clientStaff);
            if (offChannelClaim) {
                doubleClassified.push(
                    `${event} (server routes ${staff ? 'STAFF' : 'BASE'} but client handles it on the ${clientBase ? 'BASE' : 'STAFF'} list)`,
                );
            }
            if (!staffClaim && !baseClaim) {
                const sample = sites.filter(s => s.event === event).map(s => s.raw)[0];
                unclassified.push(
                    `${event} — server routes ${staff ? 'STAFF' : 'BASE (default fall-through!)'}, ` +
                    `client base-handler=${clientBase}, client staff-handler=${clientStaff} (emitted at ${sample})`,
                );
            }
        }
        expect(doubleClassified,
            `Emitted events claimed by the WRONG channel side (server route ≠ client handler channel): ${doubleClassified.join('; ')}`,
        ).toEqual([]);
        expect(unclassified,
            `Emitted events NOT classified by either channel side. A typo'd or newly-added event ` +
            `falls through to the BASE channel by default (broadcastToOrg), fanning it out to every ` +
            `Client. Add it to STAFF_EVENTS/STAFF_EVENT_PREFIXES + a staff handler, or to a base handler: ${unclassified.join('; ')}`,
        ).toEqual([]);
    });
});
