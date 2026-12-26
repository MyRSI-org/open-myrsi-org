// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { csvCell, csvDocument } from '../lib/csv';

// =============================================================================
// The four regressions the fix branches themselves introduced
// =============================================================================
// Every one of these shipped green. They were found by a regression pass that
// read the CODE rather than the tests.
//
// The common cause is worth stating once, because it is the reason this file
// exists: four of the new suites assert by READING SOURCE TEXT. A grep for
// `broadcastReferenceUpdate(organizationId)` inside a function body is satisfied
// by a call that sits after `return`. A unit test of a cooldown closure is
// satisfied whether or not the production call site uses it. Source scans pin
// the words; only execution pins the behaviour.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ---------------------------------------------------------------------------
// csvCell must not defuse numbers
// ---------------------------------------------------------------------------
describe('CSV defusal applies to strings, never to numbers', () => {
    it('leaves a NEGATIVE NUMBER numeric — the ledger regression', () => {
        // Withdrawals are stored negative. Defusing them emitted "'-2500", so
        // Excel/Sheets imported a mixed-type column and SUM() silently omitted
        // every withdrawal — the exported ledger's net was wrong, with nothing
        // on screen to say so.
        expect(csvCell(-2500)).toBe('"-2500"');
        expect(csvCell(-0.5)).toBe('"-0.5"');
        expect(csvCell(2500)).toBe('"2500"');
    });

    it('a whole ledger column stays numeric', () => {
        const doc = csvDocument(['amount'], [[-2500], [1000], [-1]]);
        expect(doc).not.toContain("'");
    });

    it('bigint is numeric too', () => {
        expect(csvCell(-9007199254740993n)).toBe('"-9007199254740993"');
    });

    it('still defuses a STRING that looks like a formula', () => {
        // The original defect must stay closed.
        for (const lead of ['=', '+', '-', '@', '\t', '\r']) {
            expect(csvCell(`${lead}cmd|'/c calc'!A1`).startsWith(`"'${lead}`)).toBe(true);
        }
    });

    it('defuses a numeric-LOOKING string, because it is still a string', () => {
        // A member could type this into a free-text field; it is not a number.
        expect(csvCell('-1+1')).toBe(`"'-1+1"`);
    });

    it('null and undefined are still empty cells, not "null"', () => {
        expect(csvCell(null)).toBe('""');
        expect(csvCell(undefined)).toBe('""');
    });
});

// ---------------------------------------------------------------------------
// The reference emits must be REACHABLE, not merely present
// ---------------------------------------------------------------------------
const h = vi.hoisted(() => ({ broadcasts: [] as Array<{ event: string; org?: string }> }));

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const builder: any = {
        select: () => builder, eq: () => builder, in: () => builder, is: () => builder,
        order: () => builder, limit: () => builder,
        insert: () => ({ select: () => ({ single: () => Promise.resolve({ data: { id: 1 }, error: null }) }), then: (f: any) => Promise.resolve({ data: null, error: null }).then(f) }),
        update: () => builder, delete: () => builder,
        single: () => Promise.resolve({ data: { id: 1 }, error: null }),
        maybeSingle: () => Promise.resolve({ data: { id: 1 }, error: null }),
        then: (f: any, r: any) => Promise.resolve({ data: [], error: null }).then(f, r),
    };
    return {
        ...actual,
        supabase: { from: () => builder },
        handleSupabaseError: () => {},
        broadcastToOrg: (org: string | undefined, event: string) => { h.broadcasts.push({ event, org }); },
    };
});

const { addUnit, updateUnit, addRank, addLocation } = await import('../lib/db/system');

const ORG = 'org-1';
beforeEach(() => { h.broadcasts = []; });

describe('Reference writers actually EMIT when executed', () => {
    // The shipped suite grepped each function body for the call. That is
    // satisfied by a call placed after `return` — which is exactly where the
    // brace-matching script that added them put two of the 31.
    it('addUnit emits reference_update (it was dead code after `return`)', async () => {
        await addUnit({ name: 'Alpha' } as any, ORG);
        expect(h.broadcasts.map(b => b.event)).toContain('reference_update');
    });

    it('updateUnit emits reference_update (same dead-code shape)', async () => {
        await updateUnit({ id: 1, name: 'Alpha' } as any, ORG);
        expect(h.broadcasts.map(b => b.event)).toContain('reference_update');
    });

    it('a writer that was already correct still emits', async () => {
        await addRank({ name: 'Ensign' } as any, ORG);
        expect(h.broadcasts.map(b => b.event)).toContain('reference_update');
        h.broadcasts = [];
        await addLocation({ name: 'Hangar 3' } as any, ORG);
        expect(h.broadcasts.map(b => b.event)).toContain('reference_update');
    });

    it('the emit is org-scoped and carries no payload', async () => {
        await addUnit({ name: 'Alpha' } as any, ORG);
        const ref = h.broadcasts.find(b => b.event === 'reference_update');
        expect(ref?.org).toBe(ORG);
    });

    it('no unreachable statement follows a return in the reference writers', () => {
        // Belt and braces: `no-unreachable` resolves to severity 0 under the TS
        // ESLint config, so nothing else in the toolchain would say so.
        const src = readFileSync(path.join(ROOT, 'lib/db/system.ts'), 'utf8');
        expect(src).not.toMatch(/return \w+;\s*\n\s*\n?\s*await broadcastReferenceUpdate/);
    });
});

// ---------------------------------------------------------------------------
// Routed through the choke point; quorum excludes the departed
// ---------------------------------------------------------------------------
describe('The forgeable handlers route through the cooldown', () => {
    const CORE = readFileSync(path.join(ROOT, 'contexts/DataCoreContext.tsx'), 'utf8');
    // Strip line comments before asserting. The first cut of this test failed on
    // its own explanatory prose — the comment says "NOT fetcherRef directly", and
    // a raw text scan cannot tell that apart from a call. Same class as the CSP
    // test that was satisfied by the comment naming the wildcard it removed: a
    // source assertion must look at CODE, not at the text describing it.
    const codeOnly = (s: string) => s.split(/\r?\n/).filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    // Each handler registers on the live stream as `live.on('<event>', …)`.
    const handler = (event: string) => {
        const start = CORE.indexOf(`live.on('${event}',`);
        expect(start, `${event} handler not found`).toBeGreaterThan(-1);
        const next = CORE.indexOf('live.on(', start + 1);
        return codeOnly(CORE.slice(start, next > -1 ? next : start + 3000));
    };

    // These two are the ONLY handlers an unauthenticated party can forge that trigger a heavyweight bundle read. They read
    // `main`'s config part after the herd's spread (spreadFetch), which hands every read to callFetcher.
    for (const event of ['settings_update', 'features_update']) {
        it(`${event} reads through the spread into callFetcher, not fetcherRef directly`, () => {
            const body = handler(event);
            expect(body).toContain("spreadFetch('main', 'config')");
            expect(body).not.toContain('fetcherRef.current');
        });
    }

    it('the spread reads only through callFetcher', () => {
        const start = CORE.indexOf('const spreadFetch = useCallback(');
        expect(start, 'spreadFetch not found').toBeGreaterThan(-1);
        const body = codeOnly(CORE.slice(start, CORE.indexOf('}, [', start)));
        expect(body.match(/callFetcher\(/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
        expect(body).not.toContain('fetcherRef.current');
        expect(body).not.toContain('dispatchFetch');
    });

    it('NO broadcast handler reaches past callFetcher to fetcherRef', () => {
        // fetcherRef is legitimately read by callFetcher itself (the fallback
        // dispatch) and by its registration — but never from inside a handler,
        // which is how these two escaped the cooldown. Scan each handler body
        // rather than a whole region, so callFetcher's own body is out of scope.
        const events = [...CORE.matchAll(/\blive\.on\('([^']+)'/g)].map(m => m[1]);
        expect(events.length).toBeGreaterThan(20);
        for (const e of events) {
            expect(handler(e), `${e} handler must not call fetcherRef directly`)
                .not.toContain('fetcherRef.current');
        }
    });
});

// That could not see whether the function is ever CALLED, whether its result is
// written, or whether anything reads the column — so deleting the
// `eligible_voter_count` snapshot from advanceElection left it green. The replacement
// runs the real phase transitions and asserts the denominator by WHICH seeded members
// land in it, so the org scope, the role filter and the deleted_at exclusion are each
// pinned by a number rather than by a grep.
//
// The readFileSync/ROOT imports above stay.
