import { describe, it, expect, beforeEach, vi, onTestFinished } from 'vitest';

// =============================================================================
// A joint operation's split basis is the host's, keyed as its roster is
// =============================================================================
// The basis (operation.splitBasis) names payees by user id. On the host's reader every person of another org in it is
// their guest key, as on the roster, never their id; a partner withheld from the reader too (their key, nothing of
// theirs). The ally's mirror carries no basis at all (MIRROR_WITHHELD). The basis comes from the detail read itself
// (getFullOperationDetails over the operation row of tests/fixtures/opGuestWorld, then the real projection): a settled
// operation's kept split_basis, never today's settings; an unsettled one's live; `unread` when a read failed. The list's
// by-id read (getOperationById) carries none.

const h = vi.hoisted(() => ({ withheld: new Set<string>() }));
vi.mock('../lib/db/alliances/reads/partners', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/alliances/reads/partners')>()),
    orgsWithheldFrom: async (_org: string, _viewer: unknown, ids: readonly string[]) =>
        new Set(ids.map((id) => id.toLowerCase()).filter((id) => h.withheld.has(id))),
}));
vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, resetOpGuestWorld, liveAlliance, HOST, ALLY, OP, U, LEAKS, VIEWER } = await import('./fixtures/opGuestWorld');
const { getOperationById, getFullOperationDetails } = await import('../lib/db/ops');
const { guestKeyOf } = await import('../lib/db/opGuests');
import type { HydratedOperation, User } from '../types';
import type { SplitBasis } from '../lib/operations/splitBasis';

const host = VIEWER.hostStaff as unknown as User;
const ally = VIEWER.allyMember as unknown as User;
const KEPT: SplitBasis = {
    v: 1, mode: 'role', percent: 10, per_hull: 500,
    weights: [{ user_id: U.alice, tenths: 15, role: 'Pilot' }, { user_id: U.hana, tenths: 10, role: null }],
    hulls: [{ user_id: U.alice, count: 1 }],
};
const rawId = (id: number): RegExp => new RegExp(`"user_id":${id}[,}]`);
const detail = async (viewer: User): Promise<HydratedOperation> => await getFullOperationDetails(OP, HOST, viewer) as HydratedOperation;
/** The operation closed: settled with the basis it kept, or unsettled under a payout mode. */
const closed = (as: { settled: true } | { settled: false; mode: string }) => {
    Object.assign(world.rows.operations[0], {
        status: 'Concluded', active_end_time: new Date(Date.now() - 86_400_000).toISOString() /* inside the 14-day debrief window, whenever this runs */, closed_hulls: [],
        ...(as.settled ? { payout_mode: 'role', settled_at: '2026-10-21T10:00:00.000Z', settled_by: U.hana, split_basis: KEPT }
            : { payout_mode: as.mode, settled_at: null, split_basis: null }),
    });
};

beforeEach(() => {
    resetOpGuestWorld();
    liveAlliance();
    closed({ settled: true });
    h.withheld = new Set();
});

describe("the host's reader", () => {
    it("names another org's payee in the basis by their guest key, never their id; its own people as they are", async () => {
        const op = await detail(host);
        const b = op.splitBasis?.state === 'stored' ? op.splitBasis.basis : null;
        expect(b?.weights).toEqual([{ user_id: guestKeyOf(OP, U.alice), tenths: 15, role: 'Pilot' }, { user_id: U.hana, tenths: 10, role: null }]);
        expect(b?.hulls).toEqual([{ user_id: guestKeyOf(OP, U.alice), count: 1 }]);
        expect(rawId(U.alice).test(JSON.stringify(op.splitBasis))).toBe(false);
    });

    it('a partner withheld from the reader: their key alone, nothing of theirs, no id', async () => {
        h.withheld = new Set([ALLY.toLowerCase()]);
        const op = await detail(host);
        const json = JSON.stringify(op.splitBasis);
        expect(op.splitBasis?.state === 'stored' && op.splitBasis.basis.weights[0].user_id).toBe(guestKeyOf(OP, U.alice));
        expect(rawId(U.alice).test(json)).toBe(false);
        for (const s of [...LEAKS[U.alice], 'Sparrow', 'ALLIEDWING', ALLY]) expect(json).not.toContain(s);
    });

    it("a settled operation's basis is the one it kept: today's settings are never read", async () => {
        world.reads = [];
        expect((await detail(host)).splitBasis?.state).toBe('stored');
        expect(world.reads).not.toContain('settings');
        world.rows.operations[0].split_basis = null;
        expect((await detail(host)).splitBasis).toEqual({ state: 'none_before_041' });
    });

    it('an unsettled one is live; a settings read that fails is unread, never a guess', async () => {
        closed({ settled: false, mode: 'equal' });
        world.rows.settings = [{ organization_id: HOST, key: 'operationsConfig', value: { debriefLockDays: 14, hullAllowancePercent: 10 } }];
        expect((await detail(host)).splitBasis).toMatchObject({ state: 'live', basis: { mode: 'equal', percent: 10 } });
        world.failTables.add('settings');
        expect((await detail(host)).splitBasis).toEqual({ state: 'unread' });
    });

    it("the list's by-id read and an operation not yet closed carry none", async () => {
        expect(await getOperationById(OP, host)).not.toHaveProperty('splitBasis');
        world.rows.operations[0].status = 'Active';
        expect(await detail(host)).not.toHaveProperty('splitBasis');
    });

    it('an operation that tracks no money reads no basis at all', async () => {
        closed({ settled: false, mode: 'equal' });
        Object.assign(world.rows.operations[0], { tracks_uec: false });
        world.rows.settings = [{ organization_id: HOST, key: 'operationsConfig', value: { hullAllowancePercent: 10 } }];
        world.reads = [];
        expect(await detail(host)).not.toHaveProperty('splitBasis');
        expect(world.reads).not.toContain('settings');
        Object.assign(world.rows.operations[0], { tracks_uec: true });
        expect((await detail(host)).splitBasis).toMatchObject({ state: 'live' });
    });
});

describe("the ally's mirror", () => {
    it('carries no basis at all, stored or live', async () => {
        // The debrief window runs from the fixture's fixed close: the clock is held inside it, where an ally still reads the op.
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-25T00:00:00.000Z') });
        onTestFinished(() => { vi.useRealTimers(); });
        for (const as of [{ settled: true } as const, { settled: false, mode: 'custom' } as const]) {
            closed(as);
            for (const op of [await getOperationById(OP, ally), await detail(ally)]) {
                expect(op).toMatchObject({ mirror: true });
                expect(op).not.toHaveProperty('splitBasis');
                expect(rawId(U.hana).test(JSON.stringify(op))).toBe(false);
            }
        }
    });

    it('is never read for the ally reader at all: the settings, the seats and the hulls stay unread', async () => {
        closed({ settled: false, mode: 'equal' });
        world.rows.settings = [{ organization_id: HOST, key: 'operationsConfig', value: { hullAllowancePercent: 10 } }];
        world.reads = [];
        await detail(ally);
        expect(world.reads).not.toContain('settings');
        world.reads = [];
        await detail(host);
        expect(world.reads).toContain('settings');
    });
});
