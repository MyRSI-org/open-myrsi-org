// ONE tracker for both sources, one owed notice type, one refuse action, and every path that answers a row. A People Ops
// finding and a court's judgment write the same table; every owed row raises `sanction_action_owed` (source
// `sanction_action`, the row's id) to its desk once; personnel:refuse_sanction refuses a row of either source on the row's
// desk permission; the desk writers' `sanctionId` (the rank writer, ban:place, gov:remove_holder) answers the row they
// carried out; any act that does the same thing answers it too; the target leaving withdraws what is still owed.
// Behavioural: the real writers and handlers against the row store.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/sanctionsWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));

const { W, ORG, U, CASE, HELD, SEAT, RANK, JUDGMENT, S, resetSanctionsWorld, tracker, owedNotices, manager, upheld } = await import('./fixtures/sanctionsWorld');
const { refusal } = await import('./fixtures/peopleOpsCaseWorld');
const { recordFinding } = await import('../lib/db/hrCases');
const S_ = await import('../lib/db/sanctions');
const { withdrawOwedSanctionsOf, TARGET_LEFT_REASON } = await import('../lib/db/sanctionNotices');
const { SANCTION_DESKS } = await import('../lib/sanctions');
const { SANCTION_OWED_NOTICE_TYPE, SANCTION_NOTICE_SOURCE, SANCTION_REFUSE_ACTION } = await import('../lib/peopleOpsContract');
const { personnelActions } = await import('../api/actions/personnel');
const { adminActions } = await import('../api/actions/admin');
const { governmentActions } = await import('../api/actions/government');
const { permissionCatalogue } = await import('./fixtures/permissionCatalogue');

const COURT = { kind: 'court' as const, id: U.owner };
const JSRC = { kind: 'judgment' as const, id: JUDGMENT };
const item = (kind: 'org_removal' | 'rank_demotion' | 'seat_removal', params: Record<string, string | number> = {}) =>
    ({ key: kind, kind, mode: 'owes' as const, targetUserId: U.subject, params });
const refuse = (userId: number, permissions: string[], sanctionId: unknown, reason: unknown = 'Not warranted on review.') =>
    personnelActions[SANCTION_REFUSE_ACTION]({ organizationId: ORG, userId, user: { permissions }, sanctionId, reason });

let held: string[];
beforeEach(() => { resetSanctionsWorld(); held = HELD[U.owner]; });
afterEach(() => { HELD[U.owner] = held; });

describe('one list for both sources', () => {
    it("a finding's and a judgment's removals sit in the one table, and the Bans page reads both", async () => {
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'org_removal' }]));
        await S_.applySanctions(ORG, COURT, JSRC, [item('org_removal')]);
        expect(tracker({ kind: 'org_removal' }).map((r) => r.source).sort()).toEqual(['hr_case', 'judgment']);
        const rows = await S_.readOwedOrgRemovals(ORG);
        expect(rows.map((r) => [r.source, r.sourceId]).sort()).toEqual([['hr_case', CASE.routine], ['judgment', JUDGMENT]]);
        expect(rows.every((r) => r.targetUserId === U.subject)).toBe(true);
        // The page's read (owed_removals) answers both, ids and the source's kind only: no case or judgment id.
        const { readOwedRemovals } = await import('../lib/db/peopleOpsReads/owedRemovals');
        const page = await readOwedRemovals(ORG);
        expect(page.cut).toBe(false);
        expect(page.rows.map((r) => r.source).sort()).toEqual(['hr_case', 'judgment']);
        for (const r of page.rows) expect(Object.keys(r).sort()).toEqual(['createdAt', 'sanctionId', 'source', 'targetUserId']);
    });
});

describe('one owed notice type', () => {
    it('every owed row, of either source, is told to its desk once, as sanction_action_owed on the row', async () => {
        await recordFinding(ORG, CASE.routine, manager([]), upheld([{ kind: 'org_removal' }, { kind: 'rank_demotion', params: { toRankId: RANK.private } }]));
        await S_.applySanctions(ORG, COURT, JSRC, [item('org_removal')]);
        await S_.applySanctions(ORG, COURT, JSRC, [item('org_removal')]); // a replay tells nobody again
        const owed = owedNotices();
        expect(owed).toHaveLength(3);
        for (const n of owed) {
            expect(n).toMatchObject({ type: SANCTION_OWED_NOTICE_TYPE, source: SANCTION_NOTICE_SOURCE, kind: 'action', category: 'work', push: false, signal: 'audience' });
            expect(tracker({ id: n.sourceId })).toHaveLength(1);
        }
        expect(tracker().every((r) => r.notified_at !== null)).toBe(true);
    });

    it('every desk is a real permission', () => {
        const catalogue = permissionCatalogue();
        for (const desk of Object.values(SANCTION_DESKS)) if (desk !== null) expect(catalogue.has(desk)).toBe(true);
    });
});

describe('one refuse action: personnel:refuse_sanction', () => {
    it("refuses a finding's row and a judgment's row on the row's desk permission, closing each notice", async () => {
        await recordFinding(ORG, CASE.routine, manager([]), upheld([{ kind: 'rank_demotion', params: { toRankId: RANK.private } }]));
        await S_.applySanctions(ORG, COURT, JSRC, [item('org_removal')]);
        const [rank] = tracker({ kind: 'rank_demotion' });
        const [removal] = tracker({ kind: 'org_removal' });
        await refuse(U.worker, ['admin:user:update'], rank.id);
        await refuse(U.worker, ['admin:user:ban'], removal.id);
        expect([rank.state, removal.state]).toEqual(['refused', 'refused']);
        expect(rank).toMatchObject({ answered_by: U.worker, answered_reason: 'Not warranted on review.' });
        expect(W.resolves.filter((r) => r.source === SANCTION_NOTICE_SOURCE).map((r) => [r.sourceId, (r.signalAudience as { permission: string }).permission]))
            .toEqual([[rank.id, 'admin:user:update'], [removal.id, 'admin:user:ban']]);
    });

    it("a member without the row's desk gets the same 404 as a missing row; the target never answers their own", async () => {
        await S_.applySanctions(ORG, COURT, JSRC, [item('org_removal')]);
        const [row] = tracker();
        expect(await refusal(refuse(U.worker, ['admin:user:update'], row.id))).toMatchObject({ httpStatus: 404, message: S_.SANCTION_WORDS.notFound });
        expect(await refusal(refuse(U.worker, ['admin:user:ban'], '00000000-0000-4000-8000-00000000ffff'))).toMatchObject({ httpStatus: 404, message: S_.SANCTION_WORDS.notFound });
        expect(await refusal(refuse(U.subject, ['admin:user:ban'], row.id))).toMatchObject({ httpStatus: 403, message: S_.SANCTION_WORDS.self });
        expect(await refusal(refuse(U.worker, ['admin:user:ban'], row.id, ''))).toMatchObject({ httpStatus: 400 });
        expect(row.state).toBe('owed');
    });

    it('a Government kind is refused while Government is off; a refused row cannot be refused again', async () => {
        await recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'seat_removal', params: { holderId: SEAT.withPower } }]));
        const [row] = tracker({ kind: 'seat_removal' });
        S.govOn = false;
        expect(await refusal(refuse(U.worker, ['gov:admin'], row.id))).toMatchObject({ httpStatus: 409, message: S_.SANCTION_WORDS.governmentOff });
        S.govOn = true;
        await refuse(U.worker, ['gov:admin'], row.id);
        expect(await refusal(refuse(U.worker, ['gov:admin'], row.id))).toMatchObject({ httpStatus: 409 });
    });
});

describe('answers: a compare-and-set, and every path', () => {
    it('two answers never both land', async () => {
        await S_.applySanctions(ORG, COURT, JSRC, [item('org_removal')]);
        const [row] = tracker();
        await S_.answerSanctionAction(ORG, row.id as string, U.worker, 'done');
        expect(await refusal(S_.answerSanctionAction(ORG, row.id as string, U.worker, 'withdrawn'))).toMatchObject({ httpStatus: 409, message: S_.SANCTION_WORDS.answered });
        expect(row.state).toBe('done');
        await S_.answerSanctionAction(ORG, row.id as string, U.worker, 'undone', 'The appeal replaced it.');
        expect(row.state).toBe('undone');
    });

    it('the rank writer with sanctionId answers its row; a different rank, or a row about the actor, is refused first', async () => {
        await recordFinding(ORG, CASE.routine, manager([]), upheld([{ kind: 'rank_demotion', params: { toRankId: RANK.private } }]));
        const [row] = tracker({ kind: 'rank_demotion' });
        const desk = { id: U.worker, permissions: ['admin:user:update'] };
        expect(await refusal(adminActions['admin:update_user']({ organizationId: ORG, targetUserId: U.subject, user: desk as never, rankId: RANK.corporal, sanctionId: row.id })))
            .toMatchObject({ httpStatus: 409, message: S_.SANCTION_WORDS.otherRank });
        expect(S.rankWrites).toHaveLength(0);
        expect(await refusal(adminActions['admin:update_user']({ organizationId: ORG, targetUserId: U.subject, user: { id: U.subject, permissions: [] } as never, rankId: RANK.private, sanctionId: row.id })))
            .toMatchObject({ httpStatus: 403, message: S_.SANCTION_WORDS.self });
        W.db.tables.users.find((u) => u.id === U.subject)!.rank_id = RANK.corporal;
        await adminActions['admin:update_user']({ organizationId: ORG, targetUserId: U.subject, user: desk as never, rankId: RANK.private, sanctionId: row.id });
        expect(S.rankWrites).toHaveLength(1);
        expect(row).toMatchObject({ state: 'done', answered_by: U.worker });
        // The sweep: the rank it moved the member from is kept, as the app's own carry-out keeps it, so an undo owes that
        // rank back by name.
        expect(row.params).toMatchObject({ to_rank_id: RANK.private, from_rank_id: RANK.corporal });
    });

    it('any act that does the same thing answers the row: a rank change to that rank, a seat ended', async () => {
        await recordFinding(ORG, CASE.routine, manager([]), upheld([{ kind: 'rank_demotion', params: { toRankId: RANK.private } }]));
        const [rank] = tracker({ kind: 'rank_demotion' });
        const desk = { id: U.worker, permissions: ['admin:user:update'] };
        await adminActions['admin:update_user']({ organizationId: ORG, targetUserId: U.subject, user: desk as never, rankId: RANK.corporal });
        expect(rank.state).toBe('owed');
        await adminActions['admin:update_user']({ organizationId: ORG, targetUserId: U.subject, user: desk as never, rankId: RANK.private });
        expect(rank.state).toBe('done');
        expect(rank.params).toMatchObject({ from_rank_id: RANK.corporal });

        await S_.applySanctions(ORG, COURT, JSRC, [{ ...item('seat_removal'), holderId: SEAT.withPower }]);
        const [seat] = tracker({ kind: 'seat_removal' });
        expect(seat.state).toBe('owed');
        await governmentActions['gov:remove_holder']({ organizationId: ORG, holderId: SEAT.withPower, user: { id: U.worker, permissions: ['gov:admin'] } });
        expect(seat.state).toBe('done');
    });

    it('gov:remove_holder with sanctionId answers that seat only; another seat is refused before the unseat', async () => {
        await S_.applySanctions(ORG, COURT, JSRC, [{ ...item('seat_removal'), holderId: SEAT.withPower }]);
        const [seat] = tracker({ kind: 'seat_removal' });
        const admin = { id: U.worker, permissions: ['gov:admin'] };
        expect(await refusal(governmentActions['gov:remove_holder']({ organizationId: ORG, holderId: SEAT.titleOnly, user: admin, sanctionId: seat.id })))
            .toMatchObject({ httpStatus: 409, message: S_.SANCTION_WORDS.wrongTarget });
        expect(S.unseats).toHaveLength(0);
        await governmentActions['gov:remove_holder']({ organizationId: ORG, holderId: SEAT.withPower, user: admin, sanctionId: seat.id });
        expect(S.unseats.map((u) => u.holderId)).toEqual([SEAT.withPower]);
        expect(seat.state).toBe('done');
    });

    it('the target leaving withdraws what is still owed about them and closes its notices; due work stays', async () => {
        await S_.applySanctions(ORG, COURT, JSRC, [item('org_removal'), { key: 'unit_transfer', kind: 'unit_transfer', mode: 'does', targetUserId: U.subject, params: { to_unit_id: 100 } }]);
        expect(await withdrawOwedSanctionsOf(ORG, U.subject, { by: 'system', reason: 'member_left' })).toBe(1);
        expect(tracker({ kind: 'org_removal' })).toEqual([expect.objectContaining({ state: 'withdrawn', answered_reason: TARGET_LEFT_REASON })]);
        expect(tracker({ kind: 'unit_transfer' })).toEqual([expect.objectContaining({ state: 'due' })]);
        expect(W.resolves.filter((r) => r.source === SANCTION_NOTICE_SOURCE)).toHaveLength(1);
    });
});
