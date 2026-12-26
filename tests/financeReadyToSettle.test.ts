// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The `finances` bundle's ready-to-settle list (lib/db/financePosition.ts listReadyToSettle) runs the op gate IN
// SQL, evaluated by the PostgREST-shaped fake (tests/fixtures/personnelRecordDb.ts; the marker anti-join, or()
// trees, exact head counts); a treasurer sees only the operations they may open (clearance, markers, the owner
// bypass, operations:manage), only concluded-and-unsettled ones, never another org's, and the total counts
// exactly what they may see; never a hidden operation's existence.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof import('./fixtures/personnelRecordDb').makeRecordDb> }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.db.client.from(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

import { makeRecordDb } from './fixtures/personnelRecordDb';
const { listReadyToSettle } = await import('../lib/db/financePosition');
const { readUnitOperations } = await import('../lib/db/unitPage');

const ORG = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const READY = '2026-09-20T10:00:00.000Z';

const op = (n: number, over: Record<string, unknown> = {}) => ({
    id: id(n), organization_id: ORG, name: `Op ${n}`, owner_id: 1, clearance_level: 0, settle_ready_at: READY, settled_at: null,
    tracks_uec: true, total_uec: 1_000, total_costs: 0, ...over,
});

type Viewer = { id: number; permissions: string[]; clearanceLevel: { level: number }; limitingMarkers: Array<{ id: number }> };
const viewer = (over: Partial<Viewer> = {}): Viewer => ({ id: 50, permissions: ['finance:manage', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [], ...over });

beforeEach(() => {
    h.db = makeRecordDb();
    h.db.state.tables.operations = [
        op(1),                                                           // open to all
        op(2, { clearance_level: 5 }),                                   // above the treasurer's clearance
        op(3, { clearance_level: 5, owner_id: 50 }),                     // above it, but theirs
        op(4),                                                           // a marker they do not hold
        op(5),                                                           // a marker they hold
        op(6, { settle_ready_at: null }),
        op(7, { settled_at: '2026-09-21T00:00:00.000Z' }),               // already settled
        op(8, { organization_id: OTHER }),                               // another org's
    ];
    h.db.state.tables.operation_limiting_markers = [{ operation_id: id(4), marker_id: 9 }, { operation_id: id(5), marker_id: 7 }];
});

const names = (r: Awaited<ReturnType<typeof listReadyToSettle>>) => r.ops.map((o) => o.name).sort();

describe('ready to settle — the op gate in SQL', () => {
    it('a clearance-0 treasurer holding marker 7 sees the open op, their own and the one whose marker they hold; the total agrees', async () => {
        const r = await listReadyToSettle(ORG, viewer({ limitingMarkers: [{ id: 7 }] }));
        expect(names(r)).toEqual(['Op 1', 'Op 3', 'Op 5']);
        expect(r.total).toBe(3);
    });

    it('without the marker, that op is gone from the list AND the count', async () => {
        const r = await listReadyToSettle(ORG, viewer());
        expect(names(r)).toEqual(['Op 1', 'Op 3']);
        expect(r.total).toBe(2);
    });

    it('operations:manage sees every ready op of this org, and nothing else', async () => {
        const r = await listReadyToSettle(ORG, viewer({ permissions: ['finance:manage', 'operations:manage'] }));
        expect(names(r)).toEqual(['Op 1', 'Op 2', 'Op 3', 'Op 4', 'Op 5']);
        expect(r.total).toBe(5);
    });

    it('without operations:view there is nothing to settle, and nothing is read', async () => {
        const r = await listReadyToSettle(ORG, viewer({ permissions: ['finance:manage'] }));
        expect(r).toEqual({ ops: [], total: 0 });
        expect(h.db.state.requests).toEqual([]);
    });

    it('the org is required', async () => {
        await expect(listReadyToSettle('', viewer())).rejects.toThrow('organizationId is required');
    });
});

// The ready list runs operationHasMoney in SQL: an op that tracked no aUEC, or recorded no take and no costs, is
// never listed and never counted.
describe('an operation with no money needs no settling', () => {
    beforeEach(() => {
        h.db.state.tables.operations = [
            op(1),                                                           // a take
            op(2, { total_uec: null, total_costs: 250 }),                    // costs only: still money to settle
            op(3, { tracks_uec: false, total_uec: null, total_costs: 0 }),   // never tracked aUEC (the org's stuck op)
            op(4, { total_uec: null, total_costs: 0 }),                      // tracked, nothing recorded
            op(5, { total_uec: 0, total_costs: 0 }),                         // tracked, zeros
            op(6, { tracks_uec: false, total_uec: 9_000, total_costs: 0 }),  // figures without tracking: never settleable
            op(7, { tracks_uec: null, total_uec: 500, total_costs: 0 }),     // tracking unknown: not tracked
        ];
        h.db.state.tables.operation_limiting_markers = [];
    });

    it('is neither listed nor counted, for operations:manage and for the gated legs alike', async () => {
        for (const v of [viewer({ permissions: ['finance:manage', 'operations:manage'] }), viewer()]) {
            const r = await listReadyToSettle(ORG, v);
            expect(names(r)).toEqual(['Op 1', 'Op 2']);
            expect(r.total).toBe(2);
        }
    });

    it('an op with money stays listed exactly as before (the take and costs carried)', async () => {
        const r = await listReadyToSettle(ORG, viewer());
        expect(r.ops.find((o) => o.name === 'Op 1')).toEqual({ id: id(1), name: 'Op 1', settleReadyAt: READY, tracksUec: true, totalUec: 1_000, totalCosts: 0 });
    });
});

// The list is oldest first and the browser's operations store is a window of the newest, so the row carries its own
// marking; the desk draws a classified operation's name out of a report's picture.
describe('each ready operation carries its marking', () => {
    it('a clearance, a caveat or a PIN operation is classified; an open one carries no key', async () => {
        h.db.state.tables.operations = [op(1), op(2, { clearance_level: 5 }), op(4), op(9, { is_special: true })];
        h.db.state.tables.operation_limiting_markers = [{ operation_id: id(4), marker_id: 9 }];
        const r = await listReadyToSettle(ORG, viewer({ permissions: ['finance:manage', 'operations:manage'] }));
        expect(Object.fromEntries(r.ops.map((o) => [o.name, o.classified ?? null]))).toEqual({ 'Op 1': null, 'Op 2': true, 'Op 4': true, 'Op 9': true });
        expect(r.ops.find((o) => o.name === 'Op 1')).not.toHaveProperty('classified');
    });

    it('on the gated legs too (the anti-join beside the marking embed): the caveat they hold still marks it', async () => {
        const r = await listReadyToSettle(ORG, viewer({ limitingMarkers: [{ id: 7 }] }));
        expect(Object.fromEntries(r.ops.map((o) => [o.name, o.classified ?? null]))).toEqual({ 'Op 1': null, 'Op 3': true, 'Op 5': true });
    });

    it('the unit page\'s concluded operations (the same legs, the same marking embed)', async () => {
        const ran = { status: 'Concluded', unit_id: 12, created_at: READY };
        h.db.state.tables.operations = [op(1, ran), op(3, { ...ran, clearance_level: 5, owner_id: 50 }), op(5, ran), op(6, { ...ran, unit_id: 13 })];
        h.db.state.tables.operation_limiting_markers = [{ operation_id: id(5), marker_id: 7 }];
        const r = await readUnitOperations(ORG, 12, viewer({ limitingMarkers: [{ id: 7 }] }) as never);
        expect(Object.fromEntries(r.rows.map((o) => [o.name, o.classified ?? null]))).toEqual({ 'Op 1': null, 'Op 3': true, 'Op 5': true });
        expect(r.rows.find((o) => o.name === 'Op 1')).not.toHaveProperty('classified');
    });
});
