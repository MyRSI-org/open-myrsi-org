import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// =============================================================================
//   case_judgment_due      the bench         entry · that judge leaving the bench · the case ending
//   case_sign_due          the panel         their sign · their dissent · a new version (raised again) · entry · the end
//   judgment_entered       the parties       (fyi; never the entering judge)
//   sanction_action_owed   a Government desk the desk's act with sanctionId · the same act without one · refusal · the
//                                            target leaving
//                        the put-right kinds a replacing appeal owes: a reseat (gov:appoint_holder), a ban review
//                        (ban:lift; refusal; the member leaving), a rank restore (the rank writer with or without
//                        sanctionId; refusal)
// QUIET: a notice to named members signals nothing at write or resolve; a desk's owed row signals that desk's whole audience
// (never its recipients), and its resolve the same audience.

const stub = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));
// The desks' own writers have their own tests: here they only record that they ran.
vi.mock('../lib/db', () => ({
    removePositionHolder: async () => { stub.calls.push('unseat'); return { ok: true }; },
    revokeGovernmentOrder: async (_id: string, reason: string) => { stub.calls.push(`revoke:${reason}`); },
    voidElection: async (_id: number, _by: number, reason: string) => { stub.calls.push(`void:${reason}`); return null; },
    appointPositionHolder: async () => { stub.calls.push('appoint'); return null; },
    updateUser: async (_id: number, d: { rankId?: number }) => { stub.calls.push(`rank:${d.rankId}`); return {}; },
    liftBan: async (_org: string, banId: number) => { stub.calls.push(`lift:${banId}`); return { id: banId, userId: 20 }; },
}));

const {
    J, ORG, NOW, M, BODY, ORDER, ELECTION, ACCUSED_SEAT, OFFICE, resetJudgmentWorld, seedCase, judge, tracker, caseRow,
} = await import('./fixtures/judgmentWorld');
const { enterJudgment, signJudgment, dissentJudgment } = await import('../lib/db/government/justice/judgment');
const { withdrawCase } = await import('../lib/db/government/justice/lifecycle');
const { noticeJudgmentDue, CASE_NOTICE_TYPES } = await import('../lib/db/government/notices');
const { applySanctions, refuseSanction } = await import('../lib/db/sanctions');
const { withdrawOwedSanctionsOf } = await import('../lib/db/sanctionNotices');
const { governmentActions } = await import('../api/actions/government');
const { adminActions } = await import('../api/actions/admin');
const { banActions } = await import('../api/actions/bans');

const at = { now: new Date(NOW), rng: () => 0 };
const T = CASE_NOTICE_TYPES;
const resolvedBy = (type: string, userId: number) => J.inbox.of(type).filter((r) => r.userId === userId).map((r) => r.resolvedBy);
const caseSignals = () => [...J.notices, ...J.resolves].filter((n) => n.source === 'government').map((n) => n.signal);
const owedOpen = (sanctionId: unknown) => J.notices.filter((n) => n.type === 'sanction_action_owed' && n.sourceId === sanctionId);
const owedResolves = (sanctionId: unknown) => J.resolves.filter((r) => r.source === 'sanction_action' && r.sourceId === sanctionId);
const admin = (id: number, extra: string[] = []) => ({ id, permissions: ['gov:view', 'gov:admin', 'gov:manage', ...extra] });

beforeEach(() => { resetJudgmentWorld(); stub.calls = []; });

describe('case_judgment_due', () => {
    it('closes at the entry, by the entering judge, quietly', async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1] });
        await noticeJudgmentDue(ORG, caseId, [M.j1]);
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'not_proven', body: BODY }, at);
        expect(resolvedBy(T.judgmentDue, M.j1)).toEqual([`user:${M.j1}`]);
        expect(caseSignals().every((s) => s === 'none')).toBe(true);
    });

    it('closes for a judge who leaves the bench at the act (found unfit), and is raised for the judge drawn instead', async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1] });
        await noticeJudgmentDue(ORG, caseId, [M.j1]);
        J.db.tables.users.find((u) => u.id === M.j1)!.role_id = 1;
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'not_proven', body: BODY }, at).catch(() => undefined);
        expect(resolvedBy(T.judgmentDue, M.j1)).toEqual(['system:withdrawn']);
        expect(J.inbox.open(T.judgmentDue).map((r) => r.userId)).toEqual([M.j2]);
    });

    it('closes when the case ends', async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1] });
        await noticeJudgmentDue(ORG, caseId, [M.j1]);
        await withdrawCase(ORG, { id: M.filer, permissions: [] }, { caseId, reason: 'We settled it.' });
        expect(resolvedBy(T.judgmentDue, M.j1)).toEqual(['system:withdrawn']);
    });
});

describe('case_sign_due (a Tribunal)', () => {
    it('raised for the panel less the drafter; closed by a dissent (theirs alone) and by the entry', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'not_proven', body: BODY }, at);
        expect(J.inbox.open(T.signDue).map((r) => [r.userId, r.category, r.push]).sort()).toEqual([[M.j2, 'work', false], [M.j3, 'work', false]]);
        await dissentJudgment(ORG, judge(M.j3), { caseId, version: 1, text: 'Not on this record.' }, at);
        expect(resolvedBy(T.signDue, M.j3)).toEqual([`user:${M.j3}`]);
        expect(J.inbox.open(T.signDue).map((r) => r.userId)).toEqual([M.j2]);
        await signJudgment(ORG, judge(M.j2), { caseId, version: 1 }, at);
        expect(resolvedBy(T.signDue, M.j2)).toEqual([`user:${M.j2}`]);
        expect(caseSignals().every((s) => s === 'none')).toBe(true);
    });

    it('a new version closes every sign row and raises them again for the others', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'not_proven', body: BODY }, at);
        await enterJudgment(ORG, judge(M.j2), { caseId, version: 1, finding: 'not_proven', body: `${BODY} Again.` }, at);
        expect(J.inbox.of(T.signDue).filter((r) => r.resolvedBy !== null).map((r) => [r.userId, r.resolvedBy]).sort()).toEqual([[M.j2, 'system:withdrawn'], [M.j3, 'system:withdrawn']]);
        expect(J.inbox.open(T.signDue).map((r) => r.userId).sort()).toEqual([M.j1, M.j3]);
    });

    it('closes when the case ends', async () => {
        const caseId = seedCase({ mode: 'tribunal' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'not_proven', body: BODY }, at);
        await withdrawCase(ORG, { id: M.filer, permissions: [] }, { caseId, reason: 'We settled it.' });
        expect(J.inbox.open(T.signDue)).toEqual([]);
    });
});

describe('judgment_entered', () => {
    it('tells the parties and whoever brought it, pushed, never the entering judge', async () => {
        const caseId = seedCase({ mode: 'court', bench: [M.j1], referredById: M.complainant, putterId: M.complainant, otherPartyId: M.complainant });
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'not_proven', body: BODY }, at);
        const told = J.inbox.of(T.entered);
        expect(told.map((x) => x.userId).sort()).toEqual([M.accused, M.complainant].sort());
        expect(told.every((x) => x.kind === 'fyi' && x.category === 'about_me' && x.push && x.link === `?view=government&page=judgments&judgment=${r.judgmentId}`)).toBe(true);
        expect(told.map((x) => x.userId)).not.toContain(M.j1);
    });
});

describe("judgment_entered: a challenge's respondent", () => {
    it('is told with the parties, as they hold an appeal right too', async () => {
        const caseId = seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', orderId: ORDER, referredById: M.senator, bench: [M.j1] });
        const respondent = caseRow(caseId).respondent_id as number;
        expect(typeof respondent).toBe('number');
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'not_proven', body: BODY }, at);
        expect(J.inbox.of(T.entered).map((x) => x.userId)).toContain(respondent);
    });
});

describe('sanction_action_owed: the Government desks', () => {
    async function powerSeatRow(): Promise<string> {
        const caseId = seedCase({ mode: 'court' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'seat_removal', holderId: ACCUSED_SEAT.power }] }, at);
        return tracker({ kind: 'seat_removal' })[0].id as string;
    }
    async function orderRow(): Promise<string> {
        const caseId = seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', orderId: ORDER, referredById: M.senator });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'order_revoke' }] }, at);
        return tracker({ kind: 'order_revoke' })[0].id as string;
    }
    async function electionRow(): Promise<string> {
        const caseId = seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', electionId: ELECTION, referredById: M.filer });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'election_void' }] }, at);
        return tracker({ kind: 'election_void' })[0].id as string;
    }
    async function reseatRow(): Promise<string> {
        const [r] = await applySanctions(ORG, { kind: 'court', id: M.j1 }, { kind: 'judgment', id: '7d2f0c1e-0000-4000-8000-0000000000aa' }, [{
            key: 'reseat-x', kind: 'reseat', mode: 'owes', targetUserId: M.accused, params: { holder_id: ACCUSED_SEAT.title, position_id: OFFICE.title, desk: 'gov:manage' },
        }]);
        return r.sanctionId;
    }
    const answered = (id: string) => tracker({ id })[0];
    const quietAudience = (id: string, desk: string) => {
        for (const n of [...owedOpen(id), ...owedResolves(id)]) expect(n).toMatchObject({ signal: 'audience', signalAudience: { permission: desk } });
        expect(owedOpen(id)[0].excludeUserIds).toContain(answered(id).target_user_id);
    };

    it('a seat with a power: gov:remove_holder with sanctionId, or without one, answers it', async () => {
        const id = await powerSeatRow();
        await governmentActions['gov:remove_holder']({ holderId: ACCUSED_SEAT.power, organizationId: ORG, user: admin(M.officer), sanctionId: id });
        expect(answered(id)).toMatchObject({ state: 'done', answered_by: M.officer });
        quietAudience(id, 'gov:admin');
        resetJudgmentWorld();
        const again = await powerSeatRow();
        await governmentActions['gov:remove_holder']({ holderId: ACCUSED_SEAT.power, organizationId: ORG, user: admin(M.officer) });
        expect(answered(again).state).toBe('done');
    });

    it("an order: gov:revoke_order with sanctionId (its reason the judgment's words), or without one, answers it", async () => {
        const id = await orderRow();
        await governmentActions['gov:revoke_order']({ orderId: ORDER, organizationId: ORG, user: admin(M.officer), sanctionId: id, userId: M.officer, reason: undefined });
        expect(stub.calls).toEqual([`revoke:As judgment 2026-${String(caseRow(J.db.tables.government_cases[0].id as string).ref_seq).padStart(2, '0')} ordered.`]);
        expect(answered(id)).toMatchObject({ state: 'done', answered_by: M.officer });
        quietAudience(id, 'gov:admin');
        resetJudgmentWorld();
        const again = await orderRow();
        await governmentActions['gov:revoke_order']({ orderId: ORDER, organizationId: ORG, user: admin(M.officer), userId: M.officer, reason: 'Out of time.' });
        expect(answered(again).state).toBe('done');
    });

    it('an election: gov:void_election with sanctionId, or without one, answers it', async () => {
        const id = await electionRow();
        await governmentActions['gov:void_election']({ electionId: ELECTION, organizationId: ORG, userId: M.officer, sanctionId: id, reason: undefined });
        expect(answered(id)).toMatchObject({ state: 'done', answered_by: M.officer });
        quietAudience(id, 'gov:electoral_officer');
        resetJudgmentWorld();
        const again = await electionRow();
        await governmentActions['gov:void_election']({ electionId: ELECTION, organizationId: ORG, userId: M.officer, reason: 'Re-run it.' });
        expect(answered(again).state).toBe('done');
    });

    it('a reseat: gov:appoint_holder with sanctionId, or without one, answers it; a sanctionId of another subject is refused', async () => {
        const id = await reseatRow();
        expect(owedOpen(id)[0]).toMatchObject({ to: { permission: 'gov:manage' } });
        await expect(governmentActions['gov:appoint_holder']({ positionId: OFFICE.senate, targetUserId: M.accused, userId: M.officer, organizationId: ORG, user: admin(M.officer), sanctionId: id }))
            .rejects.toMatchObject({ clientCode: 'SANCTION_TARGET' });
        expect(stub.calls).toEqual([]);
        await governmentActions['gov:appoint_holder']({ positionId: OFFICE.title, targetUserId: M.accused, userId: M.officer, organizationId: ORG, user: admin(M.officer), sanctionId: id });
        expect(answered(id)).toMatchObject({ state: 'done' });
        quietAudience(id, 'gov:manage');
        resetJudgmentWorld();
        const again = await reseatRow();
        await governmentActions['gov:appoint_holder']({ positionId: OFFICE.title, targetUserId: M.accused, userId: M.officer, organizationId: ORG, user: admin(M.officer) });
        expect(answered(again).state).toBe('done');
    });

    // The put-right kinds a replacing appeal writes: each owed to its desk, with its resolve paths.
    let putRightKey = 0;
    async function putRightRow(kind: 'ban_review' | 'rank_restore', params: Record<string, string | number | boolean | null> = {}): Promise<string> {
        const [r] = await applySanctions(ORG, { kind: 'court', id: M.j1 }, { kind: 'judgment', id: '7d2f0c1e-0000-4000-8000-0000000000bb' }, [{
            key: `${kind.replace('_', '-')}-${++putRightKey}`, kind, mode: 'owes', targetUserId: M.accused, params,
        }]);
        return r.sanctionId;
    }

    it('a ban review: owed to admin:user:ban, answered by the lift, refused with a reason, withdrawn when its member leaves', async () => {
        const id = await putRightRow('ban_review');
        expect(answered(id).state).toBe('owed');
        expect(owedOpen(id)[0]).toMatchObject({ to: { permission: 'admin:user:ban' } });
        quietAudience(id, 'admin:user:ban');
        await banActions['ban:lift']({ organizationId: ORG, userId: M.officer, banId: 9 } as never);
        expect(answered(id)).toMatchObject({ state: 'done', answered_by: M.officer });
        expect(owedResolves(id)).toHaveLength(1);
        const refused = await putRightRow('ban_review');
        await refuseSanction(ORG, { userId: M.officer, permissions: ['admin:user:ban'] }, { sanctionId: refused, reason: 'The ban stands on its own grounds.' });
        expect(answered(refused).state).toBe('refused');
        const gone = await putRightRow('ban_review');
        await withdrawOwedSanctionsOf(ORG, M.accused, { by: 'system', reason: 'closed' });
        expect(answered(gone).state).toBe('withdrawn');
    });

    it('a rank restore: owed to admin:user:update, answered by the rank writer with sanctionId or by the rank change, refused with a reason', async () => {
        const id = await putRightRow('rank_restore', { to_rank_id: 9 });
        expect(owedOpen(id)[0]).toMatchObject({ to: { permission: 'admin:user:update' } });
        await expect(adminActions['admin:update_user']({ targetUserId: M.accused, organizationId: ORG, user: { id: M.officer }, sanctionId: id, rankId: 8 } as never))
            .rejects.toMatchObject({ clientCode: 'SANCTION_RANK' });
        expect(stub.calls).toEqual([]);
        await adminActions['admin:update_user']({ targetUserId: M.accused, organizationId: ORG, user: { id: M.officer }, sanctionId: id, rankId: 9 } as never);
        expect(answered(id)).toMatchObject({ state: 'done', answered_by: M.officer });
        // A restore that kept no rank to go back to is answered by any rank change.
        const any = await putRightRow('rank_restore', { to_rank_id: null });
        await adminActions['admin:update_user']({ targetUserId: M.accused, organizationId: ORG, user: { id: M.officer }, rankId: 4 } as never);
        expect(answered(any).state).toBe('done');
        const refused = await putRightRow('rank_restore', { to_rank_id: 9 });
        await refuseSanction(ORG, { userId: M.officer, permissions: ['admin:user:update'] }, { sanctionId: refused, reason: 'They asked to keep the new rank.' });
        expect(answered(refused).state).toBe('refused');
    });

    it('refused with a reason on its desk (personnel:refuse_sanction), and withdrawn when its target leaves', async () => {
        const order = await orderRow();
        await refuseSanction(ORG, { userId: M.officer, permissions: ['gov:admin'] }, { sanctionId: order, reason: 'The order already lapsed.' });
        expect(answered(order)).toMatchObject({ state: 'refused' });
        expect(owedResolves(order)).toHaveLength(1);
        const election = await electionRow();
        // The electoral officers' row is theirs to refuse (its desk is the void's own permission).
        await refuseSanction(ORG, { userId: M.officer2, permissions: ['gov:electoral_officer'] }, { sanctionId: election, reason: 'Nothing to void.' });
        expect(answered(election).state).toBe('refused');
        const seat = await powerSeatRow();
        await withdrawOwedSanctionsOf(ORG, M.accused, { by: 'system', reason: 'closed' });
        expect(answered(seat).state).toBe('withdrawn');
        expect(owedResolves(seat)).toEqual([expect.objectContaining({ signal: 'audience', signalAudience: { permission: 'gov:admin' } })]);
    });
});
