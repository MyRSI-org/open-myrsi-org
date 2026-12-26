// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// Who may raise, take, assign, work, close and withdraw a repair
// =============================================================================
// Against the constraint-true fleet fake (039's fleet_repairs CHECKs and its one-live-job UNIQUE written out as a witness),
// through the real lib/db/fleetRepairs.ts, fleetLoans.ts and fleetRegister.ts. Raise: the owner, fleet staff on a shared
// hull, or the open loan's borrower; take: the owner or staff; assign: staff only, the assignee a current member of this
// org who keeps a hangar, never a Client by the system Client ROLE ID; work and close: the assignee, the owner or staff;
// withdraw: the owner or staff, or the raiser while they may still raise (a borrower only while the loan is open). A live
// repair holds a member's hull above Private. A missing or another org's repair is the ONE "Ship not found.".
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
    hangar: new Set<number>(),
    register: new Set<number>(),
    staff: new Set<number>(),
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    const { loanFnsFor } = await import('./fixtures/fleetLoanFns');
    h.db = makeFleetDb({ rpc: loanFnsFor(() => h.db) });
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async (_org: string, userId: number, permission: string) => 
        ({ 'fleet:manage_own': h.hangar, 'fleet:view': h.register, 'fleet:manage': h.staff } as Record<string, Set<number>>)[permission]?.has(userId) ?? false,
}));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, OTHER, M, L, HULL, A, BORROWER, HANGAR, due, refusalOf, isoIn, HOUR } = W;
const { cache } = await import('../lib/cache');
const repairs = await import('../lib/db/fleetRepairs');
const loans = await import('../lib/db/fleetLoans');
const reg = await import('../lib/db/fleetRegister');
const { readHullRecord, readHangar } = await import('../lib/db/fleetReads');
const { readMaintenance } = await import('../lib/db/fleetReadiness');
const { readRepairs } = await import('../lib/db/fleetRepairReads');

const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Row;
const repairRow = (id: string) => (h.db.tables.fleet_repairs as Row[]).find((r) => r.id === id) as Row;
const raise = (actor: typeof A.owner, userShipId: number, report = 'Left wing scraped on landing.') =>
    repairs.raiseRepair({ organizationId: ORG, actor, userShipId, report });
const NOT_FOUND = { kind: 'security', code: null, status: null, words: 'Ship not found.' };

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.sent = [];
    h.hangar = new Set(HANGAR);
    // As the actors hold them (fleetWorld A, BORROWER): the borrower's role keeps a hangar and does not read the register.
    h.register = new Set([M.owner, M.peer, M.officer, M.admin]);
    h.staff = new Set([M.officer, M.admin]);
});

describe('raise (1k: anyone who may report the hull, or its borrower)', () => {
    it('the owner raises on their own hull: open, theirs, the hull Needs work', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        expect(repairRow(repairId)).toMatchObject({ state: 'open', raised_by: M.owner, user_ship_id: HULL.albatross, version: 0, report: 'Left wing scraped on landing.' });
        expect(hull(HULL.albatross).condition).toBe('needs_work');
    });

    it('fleet staff raise on a member’s shared hull, and the owner is told', async () => {
        const { repairId } = await raise(A.officer, HULL.mercy);
        expect(repairRow(repairId)).toMatchObject({ state: 'open', raised_by: M.officer });
        expect(h.sent.filter((n) => n.type === 'fleet_hull_changed')).toEqual([expect.objectContaining({ to: { users: [M.owner] }, title: 'Damage was reported on MERCY' })]);
    });

    it('the open loan’s borrower raises on the hull they hold, and the report names them and the loan', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        const { repairId } = await raise(BORROWER, HULL.workhorse);
        expect(repairRow(repairId)).toMatchObject({ raised_by: L.borrower, names_user_id: L.borrower, loan_id: loanId });
    });

    it('a member without the rung is refused, nothing written; the borrower once the hull is back too', async () => {
        expect(await refusalOf(raise(A.peer, HULL.albatross))).toMatchObject({ kind: 'security', words: 'Only its owner, its borrower or fleet staff can report damage.' });
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
        expect(await refusalOf(raise(BORROWER, HULL.workhorse))).toMatchObject({ kind: 'security', words: 'Only its owner, its borrower or fleet staff can report damage.' });
        expect(h.db.tables.fleet_repairs).toEqual([]);
    });

    it('fleet staff on a member’s Private hull, and another org’s hull: the ONE 404', async () => {
        expect(await refusalOf(raise(A.officer, HULL.ghost))).toEqual(NOT_FOUND);
        expect(await refusalOf(raise(A.officer, HULL.foreign))).toEqual(NOT_FOUND);
        expect(h.db.tables.fleet_repairs).toEqual([]);
    });

    it('one live job a hull, in words; a retired or destroyed hull takes none', async () => {
        await raise(A.owner, HULL.albatross);
        expect(await refusalOf(raise(A.officer, HULL.albatross))).toMatchObject({ code: 'REPAIR_OPEN', status: 409, words: 'This ship has an open repair. Close it or withdraw it first.' });
        hull(HULL.mercy).condition = 'destroyed';
        expect(await refusalOf(raise(A.owner, HULL.mercy))).toMatchObject({ code: 'HULL_DESTROYED' });
        expect(await refusalOf(raise(A.peer, HULL.sold))).toMatchObject({ kind: 'error', words: 'That ship is retired.' });
        expect(h.db.tables.fleet_repairs).toHaveLength(1);
    });

    it('a report is 1 to 500 characters', async () => {
        expect(await refusalOf(raise(A.owner, HULL.albatross, ''))).toMatchObject({ code: 'REPAIR_REPORT' });
        expect(await refusalOf(raise(A.owner, HULL.albatross, 'x'.repeat(501)))).toMatchObject({ code: 'REPAIR_REPORT' });
    });

    it('It names the operation the hull flew only when that ended in the last 7 days', async () => {
        h.db.tables.fleet_bookings.push(
            { id: 'b00c0000-0000-4000-8000-0000000000b1', organization_id: ORG, user_ship_id: HULL.albatross, holder_kind: 'operation', holder_id: W.OP, starts_at: isoIn(-5 * HOUR), ends_at: isoIn(-2 * HOUR), state: 'released', ended_at: null, ended_reason: null, ended_by: null, created_by: M.officer, created_at: isoIn(-9 * HOUR), requested_until: null, approved_at: null, approved_by: null },
        );
        const { repairId } = await raise(A.owner, HULL.albatross);
        expect(repairRow(repairId).operation_id).toBe(W.OP);
        const { repairId: other } = await raise(A.officer, HULL.mercy);
        expect(repairRow(other).operation_id).toBeNull();
    });
});

describe('take (the owner or staff) and assign (staff only)', () => {
    it('the owner takes it: in hand, theirs, the hull In repair; a member without the rung is refused; a taken job says so', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        expect(await refusalOf(repairs.takeRepair({ organizationId: ORG, actor: A.peer, repairId }))).toMatchObject({ kind: 'security', words: 'Only its owner or fleet staff can do that.' });
        await repairs.takeRepair({ organizationId: ORG, actor: A.owner, repairId });
        expect(repairRow(repairId)).toMatchObject({ state: 'in_hand', assignee_user_id: M.owner, assigned_by: M.owner, version: 1 });
        expect(hull(HULL.albatross).condition).toBe('in_repair');
        expect(await refusalOf(repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId }))).toMatchObject({ code: 'REPAIR_TAKEN' });
    });

    it('fleet staff take a job on a member’s shared hull', async () => {
        const { repairId } = await raise(A.owner, HULL.mercy);
        await repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId });
        expect(repairRow(repairId)).toMatchObject({ state: 'in_hand', assignee_user_id: M.officer });
    });

    it('only staff assign; the assignee is told and the job is theirs', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        expect(await refusalOf(repairs.assignRepair({ organizationId: ORG, actor: A.owner, repairId, assigneeId: M.peer }))).toMatchObject({ kind: 'security', words: 'Only fleet staff can give a repair job to someone.' });
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.peer });
        expect(repairRow(repairId)).toMatchObject({ state: 'in_hand', assignee_user_id: M.peer, assigned_by: M.officer });
        expect(h.sent.filter((n) => n.type === 'fleet_repair_assigned')).toEqual([expect.objectContaining({ to: { users: [M.peer] }, kind: 'fyi', category: 'ops_duty', push: false, title: 'A repair job is yours' })]);
    });

    it('an assignee from another org is a SecurityDenial; a Client by role id, a departed member and one with no hangar are refused in words', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        const assign = (assigneeId: unknown) => repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId });
        expect(await refusalOf(assign(M.other))).toEqual({ kind: 'security', code: null, status: null, words: 'Member not found.' });
        expect(await refusalOf(assign('9 OR 1=1'))).toEqual({ kind: 'security', code: null, status: null, words: 'Member not found.' });
        // The Client holds fleet:manage_own here (HANGAR): refused by the Client ROLE ID, never by what the role holds.
        expect(await refusalOf(assign(M.client))).toMatchObject({ code: 'ASSIGNEE_CLIENT', status: 403 });
        expect(await refusalOf(assign(L.departed))).toMatchObject({ code: 'ASSIGNEE_GONE' });
        expect(await refusalOf(assign(L.noHangar))).toMatchObject({ code: 'ASSIGNEE_NO_HANGAR' });
        expect(repairRow(repairId)).toMatchObject({ state: 'open', assignee_user_id: null, version: 0 });
    });
});

// The job is worked on the ship's page: it is given only to a member that page opens for, by the page's own rule.
describe('assign: the assignee must be able to open the ship', () => {
    const CANT_OPEN = { code: 'ASSIGNEE_CANT_OPEN', status: 403, words: "They can't open this ship's page, so they can't work its repair. Pick someone who can." };
    const give = (repairId: string, assigneeId: number) => repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId });

    it('no fleet:view, not theirs, not lent to them: refused in words, nothing written and nobody told', async () => {
        for (const userShipId of [HULL.albatross, HULL.apollo]) {
            const { repairId } = await raise(A.officer, userShipId);
            const before = { ...repairRow(repairId) };
            h.sent = [];
            expect(await refusalOf(give(repairId, L.borrower)), `ship ${userShipId}`).toMatchObject(CANT_OPEN);
            expect(repairRow(repairId)).toEqual(before);
            expect(hull(userShipId).condition).toBe('needs_work');
            expect(h.sent).toEqual([]);
        }
    });

    it('a job already in hand stays with its holder when the next one cannot open the ship', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        await give(repairId, M.peer);
        expect(await refusalOf(give(repairId, L.borrower))).toMatchObject(CANT_OPEN);
        expect(repairRow(repairId)).toMatchObject({ state: 'in_hand', assignee_user_id: M.peer, version: 1 });
    });

    it('their own ship, and one on loan to them, need no fleet:view; once it is back they are refused', async () => {
        h.register.delete(M.owner);
        const own = await raise(A.owner, HULL.albatross);
        await give(own.repairId, M.owner);
        expect(repairRow(own.repairId)).toMatchObject({ assignee_user_id: M.owner });

        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        const lent = await raise(BORROWER, HULL.workhorse);
        await give(lent.repairId, L.borrower);
        expect(repairRow(lent.repairId)).toMatchObject({ assignee_user_id: L.borrower });
        await give(lent.repairId, M.officer);
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'as_left' });
        expect(await refusalOf(give(lent.repairId, L.borrower))).toMatchObject(CANT_OPEN);
    });

    it('a departed member’s ship opens for fleet staff alone, so only they are given its repair', async () => {
        const { repairId } = await raise(A.officer, HULL.leftover);
        expect(await refusalOf(give(repairId, M.peer))).toMatchObject(CANT_OPEN);
        await give(repairId, M.admin);
        expect(repairRow(repairId)).toMatchObject({ assignee_user_id: M.admin });
    });

    it('whoever is given a job can open its ship: assign and the ship’s page answer alike', async () => {
        const people = [A.owner, A.peer, A.officer, A.admin, BORROWER];
        for (const userShipId of [HULL.albatross, HULL.mercy, HULL.workhorse, HULL.leftover, HULL.apollo]) {
            const { repairId } = await raise(A.officer, userShipId);
            for (const person of people) {
                const given = (await give(repairId, person.id).then(() => true, () => false));
                expect(given, `ship ${userShipId}, member ${person.id}`).toBe((await readHullRecord(ORG, person, userShipId, null)) !== null);
            }
        }
    });

    it('a loan that cannot be read gives the job to nobody', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        h.db.failNext.push({ table: 'fleet_loans', verb: 'select' });
        await expect(give(repairId, L.borrower)).rejects.toBeTruthy();
        expect(repairRow(repairId)).toMatchObject({ state: 'open', assignee_user_id: null });
    });
});

describe('work and close (the assignee, the owner or staff), on the version read', () => {
    async function inHandWithPeer(): Promise<string> {
        const { repairId } = await raise(A.owner, HULL.albatross);
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.peer });
        return repairId;
    }

    it('the assignee records the fault, the estimate, the cost and when it will be ready; a stale version is told', async () => {
        const repairId = await inHandWithPeer();
        const v = Number(repairRow(repairId).version);
        await repairs.updateRepair({ organizationId: ORG, actor: A.peer, repairId, fault: 'Wing spar cracked', estimate: 200_000, cost: 240_000, readyBy: '2026-11-04', expectedVersion: v });
        expect(repairRow(repairId)).toMatchObject({ fault: 'Wing spar cracked', estimate: 200_000, cost: 240_000, ready_by: '2026-11-04', version: v + 1 });
        expect(await refusalOf(repairs.updateRepair({ organizationId: ORG, actor: A.officer, repairId, cost: 1, expectedVersion: v }))).toMatchObject({ code: 'STALE', status: 409, words: 'Someone changed this a moment ago. Here is the latest.' });
        expect(repairRow(repairId).cost).toBe(240_000);
        expect(await refusalOf(repairs.updateRepair({ organizationId: ORG, actor: A.peer, repairId, cost: 1.5, expectedVersion: v + 1 }))).toMatchObject({ code: 'REPAIR_MONEY' });
        expect(await refusalOf(repairs.updateRepair({ organizationId: ORG, actor: A.peer, repairId, readyBy: '2026-02-30', expectedVersion: v + 1 }))).toMatchObject({ code: 'REPAIR_READY_BY' });
    });

    it('someone who is not the assignee, the owner or staff may not work it', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        await repairs.takeRepair({ organizationId: ORG, actor: A.owner, repairId });
        expect(await refusalOf(repairs.updateRepair({ organizationId: ORG, actor: A.peer, repairId, cost: 5, expectedVersion: 1 }))).toMatchObject({ kind: 'security' });
        expect(await refusalOf(repairs.closeRepair({ organizationId: ORG, actor: A.peer, repairId, expectedVersion: 1 }))).toMatchObject({ kind: 'security' });
        expect(repairRow(repairId).state).toBe('in_hand');
    });

    it.each([['the assignee', () => A.peer], ['the owner', () => A.owner], ['staff', () => A.officer]])('%s closes it: closed, the hull Flyable', async (_who, actor) => {
        const repairId = await inHandWithPeer();
        const { repair, conditionSet } = await repairs.closeRepair({ organizationId: ORG, actor: actor(), repairId, condition: 'flyable', expectedVersion: Number(repairRow(repairId).version) });
        expect(repair).toMatchObject({ state: 'closed', closed_by: actor().id });
        expect(conditionSet).toBe(true);
        expect(hull(HULL.albatross).condition).toBe('flyable');
    });

    it('a close on a stale version, of an open job, or twice is refused, nothing moved', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        expect(await refusalOf(repairs.closeRepair({ organizationId: ORG, actor: A.owner, repairId, expectedVersion: 0 }))).toMatchObject({ code: 'REPAIR_NOT_IN_HAND' });
        await repairs.takeRepair({ organizationId: ORG, actor: A.owner, repairId });
        expect(await refusalOf(repairs.closeRepair({ organizationId: ORG, actor: A.owner, repairId, expectedVersion: 0 }))).toMatchObject({ code: 'STALE' });
        expect(await refusalOf(repairs.closeRepair({ organizationId: ORG, actor: A.owner, repairId, condition: 'needs_work', expectedVersion: 1 }))).toMatchObject({ code: 'REPAIR_CLOSE_CONDITION' });
        await repairs.closeRepair({ organizationId: ORG, actor: A.owner, repairId, expectedVersion: 1 });
        expect(await refusalOf(repairs.closeRepair({ organizationId: ORG, actor: A.owner, repairId, expectedVersion: 2 }))).toMatchObject({ code: 'REPAIR_ENDED' });
    });

    it('a close never makes a destroyed hull Flyable (its claim stands)', async () => {
        const repairId = await inHandWithPeer();
        await reg.setCondition({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, condition: 'destroyed' });
        const { conditionSet } = await repairs.closeRepair({ organizationId: ORG, actor: A.peer, repairId, expectedVersion: Number(repairRow(repairId).version) });
        expect(conditionSet).toBe(false);
        expect(hull(HULL.albatross)).toMatchObject({ condition: 'destroyed' });
        expect(hull(HULL.albatross).insurance_opened_at).not.toBeNull();
    });
});

describe('Withdraw (the raiser, the owner or staff)', () => {
    it('the borrower who raised it withdraws it; the hull is Flyable again', async () => {
        await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        const { repairId } = await raise(BORROWER, HULL.workhorse);
        expect(hull(HULL.workhorse).condition).toBe('needs_work');
        await repairs.withdrawRepair({ organizationId: ORG, actor: BORROWER, repairId });
        expect(repairRow(repairId)).toMatchObject({ state: 'withdrawn', closed_by: L.borrower });
        expect(hull(HULL.workhorse).condition).toBe('flyable');
    });

    it('someone else is refused; the owner withdraws a job in hand', async () => {
        const { repairId } = await raise(A.officer, HULL.albatross);
        await repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId });
        expect(await refusalOf(repairs.withdrawRepair({ organizationId: ORG, actor: A.peer, repairId }))).toMatchObject({ kind: 'security' });
        await repairs.withdrawRepair({ organizationId: ORG, actor: A.owner, repairId });
        expect(repairRow(repairId).state).toBe('withdrawn');
        expect(await refusalOf(repairs.withdrawRepair({ organizationId: ORG, actor: A.owner, repairId }))).toMatchObject({ code: 'REPAIR_ENDED' });
    });

    it('once the hull is back, the borrower who raised it may no longer withdraw it: the damage stands for the owner', async () => {
        const { loanId } = await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        const { repairId } = await raise(BORROWER, HULL.workhorse);
        await loans.returnLoan({ organizationId: ORG, actor: A.peer, loanId, outcome: 'needs_work' });
        expect(repairRow(repairId).state).toBe('open');
        expect(await refusalOf(repairs.withdrawRepair({ organizationId: ORG, actor: BORROWER, repairId }))).toMatchObject({ kind: 'security', words: 'Only its owner or fleet staff can do that.' });
        expect(repairRow(repairId)).toMatchObject({ state: 'open', version: 0 });
        expect(hull(HULL.workhorse).condition).toBe('needs_work');
        await repairs.withdrawRepair({ organizationId: ORG, actor: A.peer, repairId });
        expect(repairRow(repairId).state).toBe('withdrawn');
    });

    it('Flyable by hand over an open or in-hand repair is REPAIR_OPEN in words, nothing written; withdrawn, it is flyable', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        const set = (condition: string, actor = A.owner) => reg.setCondition({ organizationId: ORG, actor, userShipId: HULL.albatross, condition });
        expect(await refusalOf(set('flyable'))).toMatchObject({ code: 'REPAIR_OPEN', status: 409, words: 'This ship has an open repair. Close it or withdraw it first.' });
        expect(hull(HULL.albatross).condition).toBe('needs_work');
        await repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId });
        expect(await refusalOf(set('flyable', A.officer))).toMatchObject({ code: 'REPAIR_OPEN' });
        expect(hull(HULL.albatross).condition).toBe('in_repair');
        // A declaration short of Flyable still lands over it.
        await set('needs_work');
        expect(hull(HULL.albatross).condition).toBe('needs_work');
        await repairs.withdrawRepair({ organizationId: ORG, actor: A.owner, repairId });
        expect(hull(HULL.albatross).condition).toBe('flyable');
        await set('needs_work');
        await set('flyable');
        expect(hull(HULL.albatross).condition).toBe('flyable');
    });
});

describe('a live repair holds a member’s hull above Private (staff hold its owed row; Private is the ONE 404 to them)', () => {
    it('the owner’s move to Private is refused in words while it is open or in hand, and written once it has ended', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        const level = hull(HULL.albatross).claim_level;
        const toPrivate = () => reg.setClaimLevel({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, level: 'private' });
        expect(await refusalOf(toPrivate())).toMatchObject({ code: 'REPAIR_OPEN', status: 409, words: 'This ship has an open repair. Close it or withdraw it first.' });
        expect(hull(HULL.albatross).claim_level).toBe(level);
        await repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId });
        expect(repairRow(repairId)).toMatchObject({ state: 'in_hand', assignee_user_id: M.officer });
        expect(await refusalOf(toPrivate())).toMatchObject({ code: 'REPAIR_OPEN' });
        await repairs.withdrawRepair({ organizationId: ORG, actor: A.officer, repairId });
        expect(await toPrivate()).toEqual({ claimLevel: 'private' });
        expect(hull(HULL.albatross).claim_level).toBe('private');
    });
});

describe('a missing or another org’s repair is the ONE 404', () => {
    it('another org’s repair, a random id and a malformed one, for every act', async () => {
        const theirs = 'b00c0000-0000-4000-8000-0000000000f9';
        h.db.tables.fleet_repairs.push({ id: theirs, organization_id: OTHER, user_ship_id: HULL.foreign, loan_id: null, operation_id: null, raised_by: M.other, raised_at: isoIn(-HOUR), report: 'theirs', names_user_id: null, state: 'open', assignee_user_id: null, assigned_by: null, assigned_at: null, fault: null, estimate: null, cost: null, ready_by: null, account_id: null, parts_request_id: null, closed_at: null, closed_by: null, charge_posted_at: null, version: 0 });
        for (const repairId of [theirs, 'b00c0000-0000-4000-8000-0000000000aa', "1' OR 1=1"]) {
            expect(await refusalOf(repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId }))).toEqual(NOT_FOUND);
            expect(await refusalOf(repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.peer }))).toEqual(NOT_FOUND);
            expect(await refusalOf(repairs.withdrawRepair({ organizationId: ORG, actor: A.officer, repairId }))).toEqual(NOT_FOUND);
            expect(await refusalOf(repairs.closeRepair({ organizationId: ORG, actor: A.officer, repairId, expectedVersion: 0 }))).toEqual(NOT_FOUND);
        }
        expect(repairRow(theirs)).toMatchObject({ state: 'open', version: 0 });
    });

    it('a repair on a member’s Private hull is the ONE 404 to fleet staff', async () => {
        const { repairId } = await raise(A.owner, HULL.ghost);
        expect(await refusalOf(repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId }))).toEqual(NOT_FOUND);
        expect(await refusalOf(repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.peer }))).toEqual(NOT_FOUND);
    });
});

// The screens draw Report damage, Flyable and the Private rung only on the server's own flags, decided by the writers'
// rules (raiseRepair's one live job, setCondition's and setClaimLevel's REPAIR_OPEN), and withheld when the repairs
// could not be read (never guessed).
describe('The flags the screens draw (the record, My hangar, fleet_maintenance)', () => {
    const can = async (actor: typeof A.owner, userShipId: number) => (await readHullRecord(ORG, actor, userShipId, null))?.can ?? null;
    const failRepairs = () => h.db.failNext.push({ table: 'fleet_repairs', verb: 'select' });

    it('the record: Report damage, Flyable and Private with no live repair; none of them while it is open or in hand; back once it ends', async () => {
        expect(await can(A.owner, HULL.albatross)).toMatchObject({ raiseRepair: true, markFlyable: true, setPrivate: true, setClaim: true });
        const { repairId } = await raise(A.owner, HULL.albatross);
        expect(await can(A.owner, HULL.albatross)).toMatchObject({ raiseRepair: false, markFlyable: false, setPrivate: false, setClaim: true, reportOrMove: true });
        await repairs.takeRepair({ organizationId: ORG, actor: A.officer, repairId });
        expect(await can(A.owner, HULL.albatross)).toMatchObject({ raiseRepair: false, markFlyable: false, setPrivate: false });
        await repairs.withdrawRepair({ organizationId: ORG, actor: A.owner, repairId });
        expect(await can(A.owner, HULL.albatross)).toMatchObject({ raiseRepair: true, markFlyable: true, setPrivate: true });
    });

    it('per viewer: staff on a shared hull raise it; a member without the rung, and staff without manage_own, do not; the open loan’s borrower does', async () => {
        expect(await can(A.officer, HULL.mercy)).toMatchObject({ raiseRepair: true, markFlyable: true, setPrivate: false });
        expect(await can(A.peer, HULL.albatross)).toMatchObject({ raiseRepair: false, markFlyable: false, setPrivate: false });
        expect(await can(W.STAFF_ONLY, HULL.mercy)).toMatchObject({ raiseRepair: false, markFlyable: false });
        await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        expect(await can(BORROWER, HULL.workhorse)).toMatchObject({ raiseRepair: true, reportOrMove: false, markFlyable: false, setPrivate: false });
        await raise(BORROWER, HULL.workhorse);
        expect(await can(BORROWER, HULL.workhorse)).toMatchObject({ raiseRepair: false });
    });

    it('a Destroyed hull is not raised on; the repairs unread withhold all three', async () => {
        await reg.setCondition({ organizationId: ORG, actor: A.owner, userShipId: HULL.mercy, condition: 'destroyed' });
        expect(await can(A.owner, HULL.mercy)).toMatchObject({ raiseRepair: false, markFlyable: true });
        failRepairs();
        const rec = await readHullRecord(ORG, A.owner, HULL.albatross, null);
        expect(rec?.repair).toEqual({ status: 'unavailable' });
        expect(rec?.can).toMatchObject({ raiseRepair: false, markFlyable: false, setPrivate: false, setClaim: true });
    });

    it('Withdraw the report: the owner, staff on a shared hull and the borrower who raised it, only over a live repair as read; who raised it is never sent', async () => {
        expect(await can(A.owner, HULL.albatross)).toMatchObject({ withdrawRepair: false });
        const { repairId } = await raise(A.owner, HULL.albatross);
        const rec = await readHullRecord(ORG, A.owner, HULL.albatross, null);
        expect(rec?.can.withdrawRepair).toBe(true);
        expect(JSON.stringify(rec?.repair)).not.toMatch(/raised_?by/i);
        expect(await can(A.officer, HULL.albatross)).toMatchObject({ withdrawRepair: true });
        expect(await can(A.peer, HULL.albatross)).toMatchObject({ withdrawRepair: false });
        failRepairs();
        expect(await can(A.owner, HULL.albatross)).toMatchObject({ withdrawRepair: false });
        await repairs.withdrawRepair({ organizationId: ORG, actor: A.owner, repairId });
        expect(await can(A.owner, HULL.albatross)).toMatchObject({ withdrawRepair: false, raiseRepair: true, setPrivate: true });
        // A Private hull's own report, which nobody else is told of or may open.
        await raise(A.owner, HULL.ghost);
        expect(await can(A.owner, HULL.ghost)).toMatchObject({ withdrawRepair: true, markFlyable: false });
        // Staff without fleet:manage_own would be refused by the dispatcher; the borrower withdraws their own report only.
        await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        const theirs = await raise(BORROWER, HULL.workhorse);
        expect(await can(BORROWER, HULL.workhorse)).toMatchObject({ withdrawRepair: true });
        expect(await can(W.STAFF_ONLY, HULL.workhorse)).toMatchObject({ withdrawRepair: false });
        await repairs.withdrawRepair({ organizationId: ORG, actor: A.peer, repairId: theirs.repairId });
        await raise(A.peer, HULL.workhorse);
        expect(await can(BORROWER, HULL.workhorse)).toMatchObject({ withdrawRepair: false });
    });

    it('My hangar: a row over a live repair offers neither Flyable nor Private, the others do; the repairs unread, no row does', async () => {
        await raise(A.owner, HULL.albatross);
        const rows = async () => { const v = await readHangar(ORG, A.owner); return v.hulls.status === 'ok' ? v.hulls.can ?? {} : null; };
        expect((await rows())?.[String(HULL.albatross)]).toMatchObject({ markFlyable: false, setPrivate: false, setClaim: true });
        expect((await rows())?.[String(HULL.mercy)]).toMatchObject({ markFlyable: true, setPrivate: true });
        failRepairs();
        expect((await rows())?.[String(HULL.mercy)]).toMatchObject({ markFlyable: false, setPrivate: false, setClaim: true });
    });

    it('fleet_maintenance: Mark flyable per needs-work row by setCondition’s rule, never over a live repair; unread or without manage_own, none', async () => {
        await reg.setCondition({ organizationId: ORG, actor: A.officer, userShipId: HULL.mercy, condition: 'needs_work' });
        await raise(A.owner, HULL.albatross);
        const flags = async (actor: typeof A.owner) => { const v = await readMaintenance(ORG, actor); return v.needsWork.status === 'ok' ? v.needsWork.can ?? {} : null; };
        expect(await flags(A.officer)).toMatchObject({ [String(HULL.albatross)]: { markFlyable: false }, [String(HULL.mercy)]: { markFlyable: true } });
        expect(await flags(W.STAFF_ONLY)).toMatchObject({ [String(HULL.mercy)]: { markFlyable: false } });
        failRepairs();
        expect(await flags(A.officer)).toMatchObject({ [String(HULL.albatross)]: { markFlyable: false }, [String(HULL.mercy)]: { markFlyable: false } });
    });
});

// The member who HOLDS a job works it from the ship's page: the record carries the job to them alone (its real assignee),
// each act as fleet_repairs' own row says it, and the writers take exactly those acts.
describe('the hull record’s job for its holder (repairJob)', () => {
    const job = async (actor: typeof A.owner, userShipId: number = HULL.albatross) => (await readHullRecord(ORG, actor, userShipId, null))?.repairJob;
    async function heldByPeer(): Promise<string> {
        const { repairId } = await raise(A.owner, HULL.albatross);
        expect(await job(A.peer)).toBeUndefined();
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: M.peer });
        return repairId;
    }

    it('the assignee alone: the job with work and no staff act; the owner, staff and any other viewer read the band as before', async () => {
        const repairId = await heldByPeer();
        const held = await job(A.peer);
        expect(held?.row).toMatchObject({ id: repairId, state: 'in_hand', assigneeId: M.peer, version: 1, report: 'Left wing scraped on landing.',
            can: { work: true, take: false, assign: false, withdraw: false, setAccount: false, sendCharge: false } });
        // Never who raised it, the account or the accounts list; the hull is the record's own.
        expect(JSON.stringify(held)).not.toMatch(/raised_?by|"account/i);
        expect(held?.row).not.toHaveProperty('hull');
        for (const actor of [A.owner, A.officer, A.admin, W.STAFF_ONLY]) expect(await job(actor), `user ${actor.id}`).toBeUndefined();
        const band = await readHullRecord(ORG, A.owner, HULL.albatross, null);
        expect(band?.repair).toMatchObject({ status: 'ok', repair: { id: repairId, state: 'in_hand' } });
        expect(JSON.stringify(band?.repair)).not.toMatch(/assignee/i);
        // Another org's officer: the ONE 404.
        expect(await readHullRecord(ORG, { ...A.other, permissions: [] }, HULL.albatross, null)).toBeNull();
        expect(await readHullRecord(OTHER, A.other, HULL.albatross, null)).toBeNull();
    });

    it('what it offers is what fleet_repairs offers the same viewer, and what the writers take', async () => {
        const repairId = await heldByPeer();
        await repairs.assignRepair({ organizationId: ORG, actor: A.admin, repairId, assigneeId: M.officer });
        const listed = await readRepairs(ORG, A.officer);
        const row = listed.inHand.status === 'ok' ? listed.inHand.rows[0] : null;
        expect((await job(A.officer))?.row).toMatchObject({ can: row?.can, version: row?.version, assigneeId: row?.assigneeId });
        // Given to someone else: the last holder reads the band again, and their next save is refused, nothing written.
        expect(await job(A.peer)).toBeUndefined();
        expect(await refusalOf(repairs.updateRepair({ organizationId: ORG, actor: A.peer, repairId, cost: 5, expectedVersion: 1 }))).toMatchObject({ kind: 'security' });
        expect(repairRow(repairId).cost).toBeNull();
    });

    it('gone with fleet:manage_own, with the job closed, and with the repairs unread (the band says so)', async () => {
        const repairId = await heldByPeer();
        expect(await job({ ...A.peer, permissions: ['fleet:view'] })).toBeUndefined();
        failRead();
        const unread = await readHullRecord(ORG, A.peer, HULL.albatross, null);
        expect(unread?.repair).toEqual({ status: 'unavailable' });
        expect(unread?.repairJob).toBeUndefined();
        const { version } = (await job(A.peer))!.row;
        await repairs.closeRepair({ organizationId: ORG, actor: A.peer, repairId, expectedVersion: version });
        expect(await job(A.peer)).toBeUndefined();
    });

    it('it widens nobody’s read: a holder without fleet:view gets the ONE 404 on a hull that is neither theirs nor lent to them', async () => {
        const { repairId } = await raise(A.owner, HULL.albatross);
        // Given while they could view Fleet; their role lost it since.
        h.register.add(L.borrower);
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: L.borrower });
        expect(await readHullRecord(ORG, BORROWER, HULL.albatross, null)).toBeNull();
    });

    it('the open loan’s borrower who holds the job works it, and withdraws the report they raised', async () => {
        await loans.issueLoan({ organizationId: ORG, actor: A.peer, userShipId: HULL.workhorse, borrower: { kind: 'member', userId: L.borrower }, dueAt: due(5) });
        const { repairId } = await raise(BORROWER, HULL.workhorse);
        await repairs.assignRepair({ organizationId: ORG, actor: A.officer, repairId, assigneeId: L.borrower });
        expect((await job(BORROWER, HULL.workhorse))?.row.can).toMatchObject({ work: true, withdraw: true, assign: false });
    });

    const failRead = () => h.db.failNext.push({ table: 'fleet_repairs', verb: 'select' });
});
