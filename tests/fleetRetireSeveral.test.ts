// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// Retire several. `fleet:retire_hulls { userShipIds, reason, typedCount }` on fleet:manage_own (lib/db/fleetRegister.ts
// retireHulls), over the fake fleet world with the loan functions.
//   - each hull goes through retireHull's own body: archived (never deleted), its carried loan ended, its live repair
//     withdrawn, its history line written, exactly as for one; one signal for the lot;
//   - the count typed must equal the number picked; one reason for all;
//   - another org's hull, another member's or a private one not yours refuses the WHOLE call before any write;
//   - a Client is refused by the system Client ROLE ID, whatever its role holds;
//   - at most RETIRE_SEVERAL_MAX a call; each hull once;
//   - a hull its own body refuses (already retired) is that hull's result in words, the others go on;
//   - so is a hull whose rule moved after the check (removed in another tab): its denial audited once by the writer, and the
//     hulls already archived are still reported and signalled.
// The dispatcher's gates (the map entry, fleet:manage_own, the fleet: Client namespace) are tests/fleetDispatch.test.ts.
// =============================================================================

type Call = { table: string; verb: string; filters: Array<[string, string, unknown]> };
const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
    hangar: new Set<number>(),
    intercept: null as null | ((call: Call) => void),
    audits: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    h.db = makeFleetDb({ rpc: loanFnsFor(() => h.db), intercept: (call) => { h.intercept?.(call); return null; } });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent));
vi.mock('../lib/audit', async (orig) => ({
    ...(await orig<typeof import('../lib/audit')>()),
    securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); },
}));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => permission === 'fleet:manage_own' && h.hangar.has(userId),
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, M, HULL, A, HANGAR, refusalOf, openLoans } = W;
const { cache } = await import('../lib/cache');
const repairs = await import('../lib/db/fleetRepairs');
const reg = await import('../lib/db/fleetRegister');
const { SecurityDenial } = await import('../lib/errors');

const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Row;
const writes = () => h.db.calls.filter((c) => c.verb !== 'select' || c.table.startsWith('rpc:'));
const several = (actor: typeof A.owner, userShipIds: unknown, typedCount: unknown, reason: unknown = 'sold') =>
    reg.retireHulls({ organizationId: ORG, actor, userShipIds, reason, typedCount });
const CLIENT = { ...A.owner, id: M.client };

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.sent = [];
    h.hangar = new Set(HANGAR);
    h.intercept = null;
    h.audits = [];
});

describe('each hull through retireHull\'s rules', () => {
    it('archived with one reason, its carried loan ended and its live repair withdrawn, as for one; one signal', async () => {
        const loanId = await W.carry(h.db, M.owner, HULL.albatross);
        const { repairId } = await repairs.raiseRepair({ organizationId: ORG, actor: A.owner, userShipId: HULL.mercy, report: 'Hull breach aft.' });
        h.db.emits = [];
        const out = await several(A.owner, [HULL.albatross, HULL.mercy], ' 2 ', 'destroyed');
        expect(out).toEqual({ retired: 2, results: [
            { userShipId: HULL.albatross, retired: true, words: null },
            { userShipId: HULL.mercy, retired: true, words: null },
        ] });
        for (const id of [HULL.albatross, HULL.mercy]) {
            expect(hull(id), String(id)).toMatchObject({ archive_reason: 'destroyed', archived_by: M.owner, status: 'Sold' });
            expect(hull(id).archived_at).not.toBeNull();
        }
        // Archived, never deleted; the loan ended through fleet_end_loan; the repair withdrawn.
        expect(h.db.tables.user_ships.some((r) => r.id === HULL.albatross)).toBe(true);
        expect(openLoans(h.db).filter((l) => l.id === loanId)).toEqual([]);
        expect((h.db.tables.fleet_repairs as Row[]).find((r) => r.id === repairId)).toMatchObject({ state: 'withdrawn' });
        expect(h.db.tables.fleet_hull_events.filter((e) => e.kind === 'retired').map((e) => e.user_ship_id).sort()).toEqual([HULL.albatross, HULL.mercy]);
        // One signal for the lot, never one a hull.
        const fleetSignals = h.db.emits.filter((e) => e.event === 'fleet_update' && !('loanId' in e.payload) && !('repairId' in e.payload));
        expect(fleetSignals.map((e) => e.payload)).toEqual([{ bulk: true }]);
    });

    it('a hull its own body refuses is that hull\'s result in words; the others go on', async () => {
        const out = await several(A.peer, [HULL.sold, HULL.workhorse], '2');
        expect(out).toEqual({ retired: 1, results: [
            { userShipId: HULL.sold, retired: false, words: 'That ship is retired.' },
            { userShipId: HULL.workhorse, retired: true, words: null },
        ] });
        expect(hull(HULL.workhorse).archived_at).not.toBeNull();
    });

    it('a hull removed in another tab after the check is that hull’s result, audited once; the archived are reported and signalled', async () => {
        const loanId = await W.carry(h.db, M.owner, HULL.albatross);
        h.db.emits = [];
        // Another tab removes Mercy (fleet:remove_ship) the moment Albatross is archived: after the up-front check.
        h.intercept = (call) => {
            if (call.table === 'user_ships' && call.verb === 'update' && call.filters.some((f) => f[1] === 'id' && f[2] === HULL.albatross)) {
                h.db.tables.user_ships = h.db.tables.user_ships.filter((r) => r.id !== HULL.mercy);
            }
        };
        const out = await several(A.owner, [HULL.albatross, HULL.mercy], '2');
        expect(out).toEqual({ retired: 1, results: [
            { userShipId: HULL.albatross, retired: true, words: null },
            { userShipId: HULL.mercy, retired: false, words: 'Ship not found.' },
        ] });
        expect(hull(HULL.albatross).archived_at).not.toBeNull();
        expect(openLoans(h.db).filter((l) => l.id === loanId)).toEqual([]);
        // The signal still goes for the hull that retired.
        expect(h.db.emits.filter((e) => e.event === 'fleet_update' && (e.payload as Record<string, unknown>).bulk === true)).toHaveLength(1);
        // The denial is audited once, ids only.
        expect(h.audits).toHaveLength(1);
        expect(h.audits[0]).toMatchObject({ outcome: 'denied', action: 'fleet:retire_hulls', organizationId: ORG, actorUserId: M.owner, userShipId: HULL.mercy });
        expect(String(h.audits[0].event)).toMatch(/^authz\./);
    });
});

describe('a failure after the archive is never "nothing changed"', () => {
    it('the tail failing once the archive matched: the hull is archived, so it is reported retired, and signalled', async () => {
        h.db.emits = [];
        // The archive of Albatross lands, then the tail's late loan read fails (the next fleet_loans read).
        h.intercept = (call) => {
            if (call.table === 'user_ships' && call.verb === 'update' && call.filters.some((f) => f[1] === 'id' && f[2] === HULL.albatross)) {
                h.db.failNext.push({ table: 'fleet_loans', verb: 'select' });
            }
        };
        const out = await several(A.owner, [HULL.albatross, HULL.mercy], '2');
        h.intercept = null;
        expect(h.db.failNext).toEqual([]);
        expect(out).toEqual({ retired: 2, results: [
            { userShipId: HULL.albatross, retired: true, words: null },
            { userShipId: HULL.mercy, retired: true, words: null },
        ] });
        expect(hull(HULL.albatross).archived_at).not.toBeNull();
        expect(h.db.emits.filter((e) => e.event === 'fleet_update' && (e.payload as Record<string, unknown>).bulk === true)).toHaveLength(1);
    });

    it('a step failing after its loan ended, before the archive: not retired, and the words say the loan was ended', async () => {
        const loanId = await W.carry(h.db, M.owner, HULL.albatross);
        // Albatross's loan ends (fleet_end_loan), then the repair read (the next step) fails.
        let armed = false;
        h.intercept = () => {
            if (!armed && h.db.calls.some((c) => c.table === 'rpc:fleet_end_loan')) { armed = true; h.db.failNext.push({ table: 'fleet_repairs', verb: 'select' }); }
        };
        const out = await several(A.owner, [HULL.albatross, HULL.mercy], '2');
        h.intercept = null;
        expect(out).toEqual({ retired: 1, results: [
            { userShipId: HULL.albatross, retired: false, words: 'It could not be retired, but its loan was ended. Try again.' },
            { userShipId: HULL.mercy, retired: true, words: null },
        ] });
        expect(hull(HULL.albatross).archived_at).toBeNull();
        expect(openLoans(h.db).filter((l) => l.id === loanId)).toEqual([]);
    });
});

describe('the count typed must match', () => {
    it('a count that is not the number picked, or not a number, is refused before anything is read or written', async () => {
        for (const typed of ['3', '1', 'two', '', null, undefined, '2.0', 2.5]) {
            h.db.calls = [];
            expect(await refusalOf(several(A.owner, [HULL.albatross, HULL.mercy], typed)), String(typed))
                .toMatchObject({ words: 'Type the number of ships you picked.' });
            expect(writes(), String(typed)).toEqual([]);
            expect(h.db.calls.filter((c) => c.table === 'user_ships'), String(typed)).toEqual([]);
        }
        expect(hull(HULL.albatross).archived_at).toBeNull();
        // A whole number typed as a number is the count too.
        expect((await several(A.owner, [HULL.albatross, HULL.mercy], 2)).retired).toBe(2);
    });

    it('one reason, sold or destroyed', async () => {
        expect(await refusalOf(several(A.owner, [HULL.albatross], '1', 'lost'))).toMatchObject({ words: 'Say whether it was sold or destroyed.' });
        expect(writes()).toEqual([]);
    });
});

describe('another org\'s or another member\'s hull: the whole call refused, nothing written', () => {
    it.each([
        ['another org\'s', HULL.foreign, 'Ship not found.'],
        ['another member\'s (shared)', HULL.workhorse, "Only the ship's owner can change that."],
        ['another member\'s private', HULL.hidden, 'Ship not found.'],
        ['a malformed id', 'x', 'Ship not found.'],
    ])('%s', async (_what, id, words) => {
        const loanId = await W.carry(h.db, M.owner, HULL.albatross);
        h.db.calls = [];
        const refused = await refusalOf(several(A.owner, [HULL.albatross, id], '2'));
        expect(refused).toMatchObject({ kind: 'security', words });
        expect(writes()).toEqual([]);
        expect(hull(HULL.albatross).archived_at).toBeNull();
        expect(openLoans(h.db).map((l) => l.id)).toContain(loanId);
    });

    it('a SecurityDenial, so the dispatcher audits it once', async () => {
        await expect(several(A.owner, [HULL.foreign], '1')).rejects.toBeInstanceOf(SecurityDenial);
    });
});

describe('a Client is refused by the system Client ROLE ID', () => {
    it('whatever its role holds, on its own hull, nothing written', async () => {
        const refused = await refusalOf(several(CLIENT, [HULL.clientShip], '1'));
        expect(refused).toMatchObject({ kind: 'security', words: 'This area is not available to clients.' });
        expect(writes()).toEqual([]);
        expect(hull(HULL.clientShip).archived_at).toBeNull();
    });

    it('a role merely NAMED Client is not the Client role: its member retires their own', async () => {
        h.db.tables.roles.push({ id: 9, organization_id: ORG, name: 'Client', is_system: false });
        (h.db.tables.users.find((u) => u.id === M.owner) as Row).role_id = 9;
        expect((await several(A.owner, [HULL.albatross], '1')).retired).toBe(1);
    });

    it('a Client role that cannot be placed fails closed', async () => {
        h.db.tables.roles = h.db.tables.roles.filter((r) => !(r.organization_id === ORG && r.name === 'Client'));
        await expect(several(A.owner, [HULL.albatross], '1')).rejects.toThrow();
        expect(writes()).toEqual([]);
    });
});

describe('the per-call cap, each hull once', () => {
    it(`at most ${reg.RETIRE_SEVERAL_MAX} a call; none at all is refused`, async () => {
        const many = Array.from({ length: reg.RETIRE_SEVERAL_MAX + 1 }, () => HULL.albatross);
        expect(await refusalOf(several(A.owner, many, String(many.length)))).toMatchObject({ words: `Retire at most ${reg.RETIRE_SEVERAL_MAX} ships at a time.` });
        expect(await refusalOf(several(A.owner, [], '0'))).toMatchObject({ words: 'Pick the ships to retire.' });
        expect(await refusalOf(several(A.owner, 'albatross', '1'))).toMatchObject({ words: 'Pick the ships to retire.' });
        expect(h.db.calls).toEqual([]);
    });

    it('the same hull twice is refused before any write', async () => {
        expect(await refusalOf(several(A.owner, [HULL.albatross, HULL.albatross], '2'))).toMatchObject({ words: 'Pick each ship once.' });
        expect(writes()).toEqual([]);
        expect(hull(HULL.albatross).archived_at).toBeNull();
    });
});
