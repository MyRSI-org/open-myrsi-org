// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';
import { makeOpsFake, type OpsFake, type Row } from './fixtures/opsPostgrestFake';

// =============================================================================
//   - a take or a cost is written only on an operation that tracks aUEC (lib/settlementPlan.ts operationHasMoney):
//     figures on an untracked op are never settled, listed or kept for settling, so none is written (the debrief offers
//     Record take only on a tracked op; the server now says the same);
//   - a take or cost on a CONCLUDED, unsettled op can put it on the treasury's ready-to-settle list (the list holds only
//     ops with money), so it sends one id-free `finances:ready_update` on the org's STAFF channel; the client refetches
//     only for finance:manage (contexts/DataCoreContext.tsx). Nothing is sent for a live op.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as unknown as OpsFake, sent: [] as Array<{ name: string; event: string; payload: unknown }> }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.fake.client.from(t),
        rpc: (fn: string, args: Record<string, unknown>) => h.fake.client.rpc(fn, args),
        channel: (name: string) => ({ httpSend: async (event: string, payload: unknown) => { h.sent.push({ name, event, payload }); return { success: true }; } }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => {
        if (error) throw new Error(message);
    },
}));
vi.mock('../lib/push.js', () => ({
    sendPushToUsers: async () => undefined,
    sendPushToStaff: async () => undefined,
    sendPushToCommand: async () => undefined,
    sendPushToPermission: async () => undefined,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => ({ id, name: 'Kell', organizationId: 'org-a' }),
}));

const { addOperationUec, addOperationCost, UNTRACKED_MONEY_WORDS } = await import('../lib/db/ops');
const { cache } = await import('../lib/cache');
const { STAFF_CHANNEL_EVENTS } = await import('../contexts/DataCoreContext');
const { isStaffEvent } = await import('../lib/db/common');

const ORG = 'org-a';
const ACTOR = 7;
const LIVE = '0c0c0c0c-0000-4000-8000-000000000001';
const CLOSED = '0c0c0c0c-0000-4000-8000-000000000002';
const UNTRACKED = '0c0c0c0c-0000-4000-8000-000000000003';
const SETTLED = '0c0c0c0c-0000-4000-8000-000000000004';

const opRow = (over: Row): Row => ({
    organization_id: ORG, name: 'RUSTED CROWN', status: 'Active', is_joint: false, is_special: false, join_code: null,
    max_participants: null, clearance_level: 0, live_status: 'Engaged', tracks_uec: true, total_uec: 0, total_costs: 0,
    payout_mode: 'equal', active_start_time: '2026-09-20T18:00:00.000000+00:00', active_end_time: null,
    settle_ready_at: null, settled_at: null, settled_by: null, ...over,
});
const closed = { status: 'Concluded', live_status: null, active_end_time: '2026-09-20T20:00:00.000000+00:00', settle_ready_at: '2026-09-20T20:00:00.000000+00:00' };

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.sent.push({ name: s.channel, event: s.event, payload: s.payload }); });

beforeEach(() => {
    cache.invalidatePrefix('verifyOpAccess:');
    h.sent = [];
    h.fake = makeOpsFake({
        operations: [
            opRow({ id: LIVE }),
            opRow({ id: CLOSED, ...closed }),
            opRow({ id: UNTRACKED, ...closed, tracks_uec: false }),
            opRow({ id: SETTLED, ...closed, total_uec: 100, settled_at: '2026-09-21T09:00:00.000000+00:00', settled_by: ACTOR }),
        ],
        operation_log_entries: [],
    }, { validate: ['operations', 'operation_log_entries'] });
});

const op = (id: string) => (h.fake.state.tables.operations ?? []).find((r) => r.id === id) as Row;
const readySignals = () => h.sent.filter((s) => s.event === 'finances:ready_update');

describe('a take or a cost lands only on an operation that tracks aUEC', () => {
    it.each([
        ['add_uec', () => addOperationUec(UNTRACKED, 500, 'haul', ACTOR, ORG)],
        ['add_cost', () => addOperationCost(UNTRACKED, 50, 'fuel', undefined, ACTOR, ORG)],
    ])('%s on an untracked op is refused in words, nothing written', async (_l, write) => {
        await expect(write()).rejects.toThrow(UNTRACKED_MONEY_WORDS);
        expect(h.fake.state.rpcs).toHaveLength(0);
        expect([op(UNTRACKED).total_uec, op(UNTRACKED).total_costs]).toEqual([0, 0]);
        expect(h.fake.state.tables.operation_log_entries).toHaveLength(0);
    });

    it('a tracked op takes both, as before', async () => {
        await addOperationUec(LIVE, 500, 'haul', ACTOR, ORG);
        await addOperationCost(LIVE, 50, 'fuel', undefined, ACTOR, ORG);
        expect([op(LIVE).total_uec, op(LIVE).total_costs]).toEqual([500, 50]);
    });
});

describe('the ready-to-settle list hears about it', () => {
    it.each([
        ['a take', () => addOperationUec(CLOSED, 500, 'haul', ACTOR, ORG)],
        ['a cost', () => addOperationCost(CLOSED, 50, 'fuel', undefined, ACTOR, ORG)],
    ])('%s on a concluded op: one id-free signal on the staff channel', async (_l, write) => {
        await write();
        expect(readySignals()).toEqual([{ name: `db-staff-${ORG}`, event: 'finances:ready_update', payload: {} }]);
    });

    it('a live op sends none (it is not on the list until it closes)', async () => {
        await addOperationUec(LIVE, 500, 'haul', ACTOR, ORG);
        expect(readySignals()).toHaveLength(0);
    });

    it('a refused write sends none', async () => {
        await expect(addOperationUec(SETTLED, 500, 'haul', ACTOR, ORG)).rejects.toThrow();
        await expect(addOperationUec(UNTRACKED, 500, 'haul', ACTOR, ORG)).rejects.toThrow();
        expect(readySignals()).toHaveLength(0);
    });

    it('the event rides the staff channel and the client listens for it there', () => {
        expect(isStaffEvent('finances:ready_update')).toBe(true);
        expect(STAFF_CHANNEL_EVENTS).toContain('finances:ready_update');
    });
});
