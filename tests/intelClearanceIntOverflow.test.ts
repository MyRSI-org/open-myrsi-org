import { describe, it, expect, vi, beforeEach } from 'vitest';

// Regression: intel reads hard-failed (SQLSTATE 22003 "value out of range for
// type integer") for every privileged viewer.
//
// The intel:manage / admin:access clearance BYPASS path built its server-side
// pre-filter by interpolating a sentinel level into a PostgREST `.or()` string:
//   classification_level.is.null,classification_level.lte.<lvl>
// The sentinel was Number.MAX_SAFE_INTEGER (9007199254740991). classification_level
// is a Postgres `integer` (int4, max 2147483647), so the comparison overflowed and
// Postgres rejected the whole query — privileged users saw NO intel at all.
//
// Why the existing intelClearanceServerFilter suite did NOT catch it: its supabase
// mock no-ops `.or()` (the filter string is never evaluated against a real int4
// column), and the JS post-fetch gate it asserts on is a separate code path. The
// only way to catch a malformed FILTER STRING in a unit test is to inspect the
// string itself — which is what this suite does. It records every `.or()` argument
// the clearance-building search read emits (lib/db/intel.ts clearanceOrFilter, which the
// dossier shares) and asserts the interpolated
// classification_level operand never exceeds the int4 ceiling.

const INT4_MAX = 2147483647; // 2^31 - 1 — the real classification_level ceiling
const UNSAFE_SENTINEL = '9007199254740991'; // the old Number.MAX_SAFE_INTEGER bug

const h = vi.hoisted(() => {
    // Every `.or(filterString)` the code under test emits is captured here.
    const capturedOrFilters: string[] = [];

    function makeBuilder() {
        // Empty/zero is fine: the assertions only care about the captured filter strings.
        const resolveData = () => ({ data: [] as unknown[], error: null, count: 0 });

        const b: Record<string, unknown> = {};
        const chain = () => b;
        for (const m of ['eq', 'ilike', 'order', 'limit', 'gt', 'lt', 'lte', 'gte', 'in', 'contains', 'is', 'not']) {
            b[m] = chain;
        }
        // The method under test — record the raw filter string, then chain.
        b.or = (filter: string) => { capturedOrFilters.push(String(filter)); return b; };
        b.select = () => b;
        b.insert = () => b;
        b.update = () => b;
        b.delete = () => b;
        b.single = () => Promise.resolve(resolveData());
        b.maybeSingle = () => Promise.resolve(resolveData());
        b.then = (onF: (v: ReturnType<typeof resolveData>) => unknown, onR?: (e: unknown) => unknown) =>
            Promise.resolve(resolveData()).then(onF, onR);
        return b;
    }

    const fakeSupabase = { from: (_table: string) => makeBuilder() };
    return { capturedOrFilters, fakeSupabase };
});

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: h.fakeSupabase,
        broadcastToOrg: () => undefined,
    };
});

import { searchIntelReports } from '../lib/db/intel';

const ORG = 'org-1';

// A clearance-bypass viewer (this is the path that overflowed). An admin with no clearance assigned reproduced it.
const adminViewer = {
    id: 7,
    permissions: ['intel:view', 'intel:manage'],
    clearanceLevel: null,
    limitingMarkers: [] as Array<{ id: number }>,
};

// admin:access no longer bypasses; with no clearance it is held at level 0.
const accessOnlyViewer = {
    id: 8,
    permissions: ['admin:access'],
    clearanceLevel: null,
    limitingMarkers: [] as Array<{ id: number }>,
};

// A normal in-range viewer — proves the fix did not perturb the non-bypass path.
const lowViewer = {
    id: 5,
    permissions: ['intel:view'],
    clearanceLevel: { level: 1 },
    limitingMarkers: [] as Array<{ id: number }>,
};

// Pull every integer operand compared against classification_level out of the
// captured PostgREST filter strings.
function classificationOperands(): number[] {
    const re = /classification_level\.(?:lte|gte|lt|gt|eq)\.(-?\d+)/g;
    const out: number[] = [];
    for (const f of h.capturedOrFilters) {
        let m: RegExpExecArray | null;
        while ((m = re.exec(f)) !== null) out.push(Number(m[1]));
    }
    return out;
}

beforeEach(() => {
    h.capturedOrFilters.length = 0;
});

describe('intel clearance filter — int4 overflow regression (SQLSTATE 22003)', () => {
    it('the search emits an in-range clearance ceiling for a bypass viewer', async () => {
        await searchIntelReports('Kestrel', undefined, ORG, adminViewer);

        const operands = classificationOperands();
        expect(operands.length).toBeGreaterThan(0); // the clearance .or() did fire
        // No operand may exceed what an int4 column can hold.
        for (const n of operands) expect(n).toBeLessThanOrEqual(INT4_MAX);
        // And specifically not the old overflowing sentinel.
        expect(h.capturedOrFilters.join(' ')).not.toContain(UNSAFE_SENTINEL);
        // The bypass path resolves to the int4 ceiling (== "see everything").
        expect(operands).toContain(INT4_MAX);
    });

    it('admin:access is not a bypass any more: its ceiling is 0, never the int4 sentinel', async () => {
        await searchIntelReports('Kestrel', undefined, ORG, accessOnlyViewer);
        const operands = classificationOperands();
        expect(operands.length).toBeGreaterThan(0);
        expect(operands).not.toContain(INT4_MAX);
        expect(Math.max(...operands)).toBe(0);
    });

    it('non-bypass viewer still gets a small, correct clearance level (no over-widening)', async () => {
        await searchIntelReports('Kestrel', undefined, ORG, lowViewer);

        const operands = classificationOperands();
        // level 1 viewer → ceiling is exactly 1, never the bypass sentinel.
        expect(operands).toContain(1);
        expect(operands).not.toContain(INT4_MAX);
    });
});
