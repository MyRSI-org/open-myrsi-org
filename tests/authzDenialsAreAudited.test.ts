// A refusal of somebody who may not do a thing is a SecurityDenial, never a bare Error: only then does the dispatcher write one record
// of it, with who asked and from where, so that a member trying other people's records can be seen. The rule is about how the
// code is written, so the code is read: every file of the data layer, by the words this code uses to refuse. A plain mistake in
// what was typed ("Quantity must be between 1 and 5,000") is no refusal and stays an Error.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { timeBudget } from './helpers/timeBudget';

const DB_DIR = join(__dirname, '..', 'lib', 'db');

function dataLayerFiles(): string[] {
    const out: string[] = [];
    const walk = (dir: string, prefix = '') => {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory()) walk(join(dir, e.name), `${prefix}${e.name}/`);
            else if (e.name.endsWith('.ts')) out.push(`${prefix}${e.name}`);
        }
    };
    walk(DB_DIR);
    return out.sort();
}

const read = (f: string) => readFileSync(join(DB_DIR, f), 'utf8').replace(/\r\n/g, '\n');

/**
 * Message fragments that mean "I am refusing you", as this codebase words them.
 *
 * `not found in this organization` / `not found or access denied` are the cross-org
 * (BOLA) refusals — the `.eq('organization_id', …)` miss.
 */
const DENIAL_PHRASES = [
    /not found in this organization/i,
    /not found or access denied/i,
    /does not belong to this organis/i,
    /\bnot a party to\b/i,
    /^Only the (author|buyer|seller|initiating organization|requesting client|client who raised)/i,
    /^You do not (currently )?hold a\b/i,
    /^You are not an? (instructor|party|member) of\b/i,
    /^Unauthorized:/i,
    /^Cannot respond to own request/i,
];

/**
 * Wordings that LOOK like refusals and deliberately are not.
 *
 * The scan is anchored on message text, so the line between "authorization decision
 * about the caller" and "state-machine or business rule" has to be drawn explicitly
 * or it gets redrawn by accident. These are judgment calls, recorded so the next
 * reader inherits the reasoning rather than the outcome:
 *
 *   * a WORKFLOW guard ("Only an open request can be claimed") refuses everyone
 *     equally — it is about the ROW's state, not the caller's rights, and auditing it
 *     would file a security record every time two people race a button;
 *   * a SELF-DEALING guard ("You cannot claim your own crafting request") is a market
 *     rule, and the caller already holds every right involved;
 *   * a DUPLICATE-ACTION guard ("You have already voted") is idempotency, not denial.
 *
 * The test below asserts DENIAL_PHRASES does not match any of them, so widening the
 * list to catch a new refusal cannot quietly start auditing these too.
 */
const NOT_DENIALS = [
    'A unit cannot be its own parent.',
    'Display name must be 32 characters or fewer.',
    'Service listings cannot have a quantity.',
    'Only active alliances can be reclassified',
    'deleteUser: organizationId is required',
    'Only an open request can be claimed.',
    'Only a claimed request can be released.',
    'Only a request marked ready can be marked delivered.',
    'Only draft orders can be deleted. Revoke published orders instead.',
    'You cannot claim your own crafting request.',
    'You cannot propose a contract against your own listing.',
    'You have already voted on this motion',
    'You have already appealed this ban.',
    'App URL must be a public https:// address (loopback, private and internal addresses are not allowed).',
];

/**
 * Every `new SecurityDenial(` call site with its full argument list.
 * Parentheses are counted, so one written on a single line is found too; the count is checked below.
 */
function securityDenialSites(src: string): Array<{ line: number; body: string }> {
    const out: Array<{ line: number; body: string }> = [];
    const NEEDLE = 'new SecurityDenial(';
    for (let i = src.indexOf(NEEDLE); i !== -1; i = src.indexOf(NEEDLE, i + 1)) {
        let depth = 0;
        let quote: string | null = null;
        let end = -1;
        for (let j = i + NEEDLE.length - 1; j < src.length; j++) {
            const c = src[j];
            if (quote) {
                if (c === '\\') { j++; continue; }
                if (c === quote) quote = null;
                continue;
            }
            if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
            if (c === '(') depth++;
            else if (c === ')') { depth--; if (depth === 0) { end = j; break; } }
        }
        if (end === -1) continue;
        out.push({ line: src.slice(0, i).split('\n').length, body: src.slice(i + NEEDLE.length, end) });
    }
    return out;
}

/** `throw new Error('…')` / `throw new Error("…")`, capturing the literal message. */
function bareErrorMessages(src: string): Array<{ line: number; message: string }> {
    const out: Array<{ line: number; message: string }> = [];
    src.split('\n').forEach((text, i) => {
        for (const m of text.matchAll(/throw new Error\(\s*(['"])((?:\\.|(?!\1).)*)\1/g)) {
            out.push({ line: i + 1, message: m[2] });
        }
    });
    return out;
}

describe('authorization denials emit an audit record', () => {
    it('the scanner finds the throws it is supposed to find', () => {
        // Guard the guard. If `bareErrorMessages` silently matched nothing — a regex
        // typo, a CRLF checkout, a refactor to a helper — every assertion below would
        // pass vacuously, which is the failure mode this suite exists to catch
        // elsewhere. Plain `throw new Error` is still the right idiom for validation,
        // so there must be plenty of them left.
        const all = dataLayerFiles().flatMap(f => bareErrorMessages(read(f)));
        expect(all.length, 'the throw scanner matched nothing — has the idiom changed?').toBeGreaterThan(100);
        expect(
            all.some(e => /organizationId is required/.test(e.message)),
            'fixture assumption: the org-scope fail-closed guards are plain Errors and stay that way',
        ).toBe(true);
    }, timeBudget(60_000));

    it('the phrase list actually matches the messages it names', () => {
        // Second half of guarding the guard: prove DENIAL_PHRASES is not inert. Each
        // pattern is checked against the exact wording it was written for, so a regex
        // that stops matching (an escaped char, a changed anchor) fails here rather
        // than quietly shrinking the scan to nothing.
        const samples = [
            'Request not found in this organization',
            'Interview not found or access denied.',
            'Course does not belong to this organisation.',
            'You are not a party to this contract.',
            'You are not an instructor of this course.',
            'Only the seller can accept a contract.',
            'Only the buyer can confirm receipt.',
            'Only the author can revoke this order.',
            'You do not currently hold a position authorized to issue orders.',
            'You do not hold a position with veto power',
            'Cannot respond to own request',
        ];
        for (const s of samples) {
            expect(DENIAL_PHRASES.some(p => p.test(s)), `no phrase matches: ${s}`).toBe(true);
        }
        // And that it does NOT match ordinary validation copy, which must stay a
        // plain Error — a denial audit for a typo'd quantity is noise that hides the
        // records this test exists to guarantee.
        for (const s of NOT_DENIALS) {
            expect(DENIAL_PHRASES.some(p => p.test(s)), `phrase list over-matches non-denial copy: ${s}`).toBe(false);
        }
    });

    it('no authorization denial is thrown as a bare Error', () => {
        const offenders: string[] = [];
        for (const f of dataLayerFiles()) {
            for (const { line, message } of bareErrorMessages(read(f))) {
                if (DENIAL_PHRASES.some(p => p.test(message))) {
                    offenders.push(`lib/db/${f}:${line}  ${JSON.stringify(message)}`);
                }
            }
        }
        expect(
            offenders,
            'these refuse the caller but emit no securityAudit() record, so a cross-org or ' +
            'cross-party probe against them is invisible. Throw SecurityDenial(message, ' +
            "{ auditEvent: 'authz.cross_org.denied' | 'authz.ownership.denied', fields: " +
            '{ organizationId, …target ids } }) — the client message is forwarded verbatim, ' +
            'so nothing the caller sees changes:\n  ' + offenders.join('\n  '),
        ).toEqual([]);
    }, timeBudget(60_000));

    it('the SecurityDenial extractor sees EVERY call site, single-line ones included', () => {
        let occurrences = 0;
        let extracted = 0;
        for (const f of dataLayerFiles()) {
            const src = read(f);
            occurrences += (src.match(/new SecurityDenial\(/g) || []).length;
            extracted += securityDenialSites(src).length;
        }
        expect(occurrences, 'no SecurityDenial sites found at all — has the idiom changed?').toBeGreaterThan(150);
        expect(extracted, 'the extractor could not parse every call site').toBe(occurrences);
    }, timeBudget(60_000));

    it('every denial names an authz.* event and carries something to pivot on', () => {
        // The conversion is only worth anything if the record it emits is usable.
        // `auditEvent` is the stable dotted enum you pivot on in the log store, and
        // `fields` has to identify WHAT was refused.
        //
        // NOT asserted: that `fields` carries organizationId. The dispatcher already
        // injects `organizationId: ctx?.organizationId` before spreading auditFields
        // (api/services.ts, the SecurityDenial arm of the catch-all), so the tenant is
        // on every record whether the call site repeats it or not — and thirteen
        // legitimate guards have no org to name, because they validate PLATFORM-scoped
        // rows that have no organization_id column at all (platform_ships,
        // warehouse_platform_commodities, the shared QM catalog). Requiring the field
        // would have meant inventing one at those sites.
        //
        // Ids only, never tokens, secrets, emails, Discord ids or raw bodies.
        const bad: string[] = [];
        for (const f of dataLayerFiles()) {
            const src = read(f);
            for (const { line: at, body } of securityDenialSites(src)) {
                const ev = /auditEvent:\s*'([a-z0-9_.]+)'/.exec(body);
                if (!ev) { bad.push(`lib/db/${f}:${at} — no auditEvent`); continue; }
                if (!/^authz\./.test(ev[1])) bad.push(`lib/db/${f}:${at} — auditEvent '${ev[1]}' is not an authz.* event`);

                // `fields` may be an inline literal, or FORWARDED — a shared assert
                // helper takes it as a parameter (`{ auditEvent: …, fields }`) so its
                // several callers each name what they were guarding. The literal is
                // checked here; the forwarded case is checked at the call sites by the
                // test below, which is where the content actually lives.
                const literal = /fields:\s*\{([^}]*)\}/.exec(body);
                const forwarded = /fields\s*[,}]/.test(body) || /fields:\s*[A-Za-z_$][\w$]*\s*[,}]/.test(body);
                if (!literal && !forwarded) {
                    bad.push(`lib/db/${f}:${at} — no fields at all, so the record says only that SOMETHING was refused (${ev[1]})`);
                    continue;
                }
                if (literal && !literal[1].trim()) {
                    bad.push(`lib/db/${f}:${at} — empty fields, so the record says only that SOMETHING was refused (${ev[1]})`);
                    continue;
                }
                if (literal && /\b(token|password|passwd|apiKey|api_key|secret|credential|email|discordId|discord_id)\b/i.test(literal[1])) {
                    bad.push(`lib/db/${f}:${at} — fields carry a value Rule 2 keeps out of audit records`);
                }
            }
        }
        expect(bad, 'malformed SecurityDenial call sites:\n  ' + bad.join('\n  ')).toEqual([]);
    }, timeBudget(60_000));

    it('a FORWARDED fields object is non-empty at every call site of its helper', () => {
        // The loophole the check above would otherwise leave: a helper that throws
        // `new SecurityDenial(msg, { auditEvent, fields })` satisfies "has fields"
        // syntactically no matter what its callers pass — including `{}`. So follow it
        // one hop and read the argument.
        const helpers: string[] = [];
        const bad: string[] = [];
        for (const f of dataLayerFiles()) {
            const src = read(f);
            for (const { line: at, body } of securityDenialSites(src)) {
                const isForwarded = /fields\s*[,}]/.test(body) && !/fields:\s*\{/.test(body);
                if (!isForwarded) continue;

                // The nearest `function <name>(` above the throw is the helper.
                const before = src.slice(0, src.split('\n').slice(0, at).join('\n').length);
                const decl = [...before.matchAll(/(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/g)].pop();
                if (!decl) { bad.push(`lib/db/${f}:${at} — forwards fields but no enclosing named function to follow`); continue; }
                const name = decl[1];
                helpers.push(`${f}:${name}`);

                const calls = [...src.matchAll(new RegExp(`\\b${name}\\s*\\(`, 'g'))]
                    .filter(c => c.index! > decl.index! + decl[0].length);
                if (calls.length === 0) { bad.push(`lib/db/${f} — ${name}() forwards fields but is never called`); continue; }
                for (const c of calls) {
                    // Balanced-paren slice of the argument list, then the last argument.
                    let depth = 0, end = -1;
                    for (let j = c.index! + c[0].length - 1; j < src.length; j++) {
                        const ch = src[j];
                        if (ch === '(') depth++;
                        else if (ch === ')') { depth--; if (depth === 0) { end = j; break; } }
                    }
                    const args = end === -1 ? '' : src.slice(c.index! + c[0].length, end);
                    const lastObj = /\{([^{}]*)\}\s*$/.exec(args.trim());
                    const atCall = src.slice(0, c.index).split('\n').length;
                    if (!lastObj || !lastObj[1].trim()) {
                        bad.push(`lib/db/${f}:${atCall} — ${name}() called with no/empty audit fields`);
                    }
                }
            }
        }
        expect(helpers.length, 'no forwarding helper found — did the shape change?').toBeGreaterThan(0);
        expect(bad, 'audit fields lost one hop from the throw:\n  ' + bad.join('\n  ')).toEqual([]);
    }, timeBudget(60_000));
});
