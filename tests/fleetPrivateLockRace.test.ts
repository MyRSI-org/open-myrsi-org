// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';

// =============================================================================
// The Private lock: a member's hull cannot go Private while a repair is live (staff hold its owed row and its assignee works
// it, and a Private hull is the ONE 404 to both). The check and the write are two statements, so a raise by fleet staff can
// land between them. Each side reads the other again after its own write: setClaimLevel puts the rung back (REPAIR_OPEN),
// writeRepair takes its repair back (the ONE "Ship not found."), so at least one sees the other. The races are landed by a
// hook on the fake's calls, between one side's read and its write.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    notified: [] as Array<Record<string, unknown>>,
    hangar: new Set<number>(),
    onCall: null as null | ((c: { table: string; verb: string }) => void),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    h.db = makeFleetDb({ rpc: loanFnsFor(() => h.db), intercept: (c) => { h.onCall?.(c); return null; } });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.notified as never));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => permission === 'fleet:manage_own' && h.hangar.has(userId),
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, M, HULL, A, HANGAR, refusalOf, isoIn } = W;
const { cache } = await import('../lib/cache');
const repairs = await import('../lib/db/fleetRepairs');
const register = await import('../lib/db/fleetRegister');

const hull = (id: number) => h.db.tables.user_ships.find((s) => s.id === id) as Row;
const live = () => (h.db.tables.fleet_repairs as Row[]).filter((r) => r.user_ship_id === HULL.mercy && (r.state === 'open' || r.state === 'in_hand'));
const goPrivate = () => register.setClaimLevel({ organizationId: ORG, actor: A.owner, userShipId: HULL.mercy, level: 'private' });
const staffRaise = () => repairs.raiseRepair({ organizationId: ORG, actor: A.officer, userShipId: HULL.mercy, report: 'Shields out.' });
/** Lands `act` once, just before the first call on `table` with `verb` (the other side's write, between this side's read and write). */
const before = (table: string, verb: string, act: () => void): void => {
    h.onCall = (c) => { if (c.table === table && c.verb === verb) { h.onCall = null; act(); } };
};

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.notified = [];
    h.hangar = new Set(HANGAR);
    h.onCall = null;
    for (const o of h.db.tables.organizations) o.features = { fleet: { enabled: true } };
});

describe('the Private lock: a raise and a Private at once, at least one sees the other', () => {
    it('the controls: Private with a live repair is refused; a raise on a shared hull stands', async () => {
        await staffRaise();
        expect(await refusalOf(goPrivate())).toMatchObject({ code: 'REPAIR_OPEN' });
        expect(hull(HULL.mercy).claim_level).toBe('pledged');
    });

    it('a staff raise lands between the owner’s check and the Private write: the rung goes back, REPAIR_OPEN, the repair stands', async () => {
        before('user_ships', 'update', () => {
            (h.db.tables.fleet_repairs as Row[]).push({
                id: 'aaaa0000-0000-4000-8000-0000000000f1', organization_id: ORG, user_ship_id: HULL.mercy, loan_id: null, operation_id: null, raised_by: M.officer,
                raised_at: isoIn(0), report: 'Shields out.', names_user_id: null, state: 'open', assignee_user_id: null, assigned_by: null, assigned_at: null, fault: null,
                estimate: null, cost: null, ready_by: null, account_id: null, parts_request_id: null, closed_at: null, closed_by: null, charge_posted_at: null, version: 0,
            });
        });
        expect(await refusalOf(goPrivate())).toMatchObject({ code: 'REPAIR_OPEN' });
        expect(hull(HULL.mercy).claim_level).toBe('pledged');
        expect(live()).toHaveLength(1);
        expect((h.db.tables.fleet_hull_events ?? []).filter((e) => e.kind === 'claim')).toEqual([]);
    });

    it('the re-read after the Private write fails: the rung goes back, the read’s words answer, no claim line; a retry writes it', async () => {
        before('user_ships', 'update', () => { h.db.failNext.push({ table: 'fleet_repairs', verb: 'select' }); });
        await expect(goPrivate()).rejects.toThrow("Couldn't read the ship's repairs. Try again.");
        expect(hull(HULL.mercy).claim_level).toBe('pledged');
        expect((h.db.tables.fleet_hull_events ?? []).filter((e) => e.kind === 'claim')).toEqual([]);
        await goPrivate();
        expect(hull(HULL.mercy).claim_level).toBe('private');
    });

    it('the Private write lands between a staff raise’s read and its insert: the repair is taken back, the ONE 404, nothing owed', async () => {
        before('fleet_repairs', 'insert', () => { hull(HULL.mercy).claim_level = 'private'; });
        expect(await refusalOf(staffRaise())).toEqual({ kind: 'security', code: null, status: null, words: 'Ship not found.' });
        expect(live()).toEqual([]);
        expect((h.db.tables.fleet_repairs as Row[]).filter((r) => r.user_ship_id === HULL.mercy)).toEqual([expect.objectContaining({ state: 'withdrawn', closed_by: null })]);
        expect(h.notified).toEqual([]);
        expect((h.db.tables.fleet_hull_events ?? []).filter((e) => e.kind === 'repair' && e.user_ship_id === HULL.mercy)).toEqual([]);
        expect(hull(HULL.mercy).condition ?? 'flyable').toBe('flyable');
    });

    it('the owner raising on their own hull made Private meanwhile keeps it (a Private hull may carry its owner’s repair)', async () => {
        before('fleet_repairs', 'insert', () => { hull(HULL.mercy).claim_level = 'private'; });
        await repairs.raiseRepair({ organizationId: ORG, actor: A.owner, userShipId: HULL.mercy, report: 'Shields out.' });
        expect(live()).toHaveLength(1);
    });
});
