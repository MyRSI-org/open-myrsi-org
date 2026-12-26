import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The split
// =============================================================================
// A judgment's sanctions are rows of People Ops' ONE tracker, carried out through applySanctions only. The app does a
// conduct entry, a suspension and a title-only seat (vacateSeatBySanction) now; a seat with a power and an order are owed to
// gov:admin, an election to its electoral officers less its standing candidates, removal from the org to admin:user:ban
// (never a ban by the court), a demotion to the rank desk, a transfer to the unit leads as a transfer case. The member a
// row is about is never told of their own owed row. The case stays decided until every row is settled, then concludes.

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/judgmentWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/judgmentWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/judgmentWorld')).mockHolders());
vi.mock('../lib/db/absences', async (o) => (await import('./fixtures/judgmentWorld')).mockAbsences(await o()));
vi.mock('../lib/db/hrCases', async (o) => (await import('./fixtures/judgmentWorld')).mockHrCases(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/judgmentWorld')).mockStructure(await o()));
vi.mock('../lib/db/transfers', async (o) => (await import('./fixtures/judgmentWorld')).mockTransfers(await o()));
vi.mock('../lib/audit', async (o) => (await import('./fixtures/judgmentWorld')).mockAudit(await o()));

const {
    J, ORG, NOW, M, BODY, ORDER, ELECTION, RANK, UNIT, ACCUSED_SEAT, resetJudgmentWorld, seedCase, judge, tracker, caseRow, refusal,
} = await import('./fixtures/judgmentWorld');
const { enterJudgment } = await import('../lib/db/government/justice/judgment');
const { answerSanctionAction, refuseSanction } = await import('../lib/db/sanctions');
const { JUDGMENT_LINE_WORDS } = await import('../lib/justice');

const at = { now: new Date(NOW), rng: () => 0 };
const owedNotices = () => J.notices.filter((n) => n.type === 'sanction_action_owed');
const owedFor = (sanctionId: unknown) => owedNotices().filter((n) => n.sourceId === sanctionId);

const PERSONAL = [
    { kind: 'conduct', type: 'Warning' },
    { kind: 'suspension', privilege: 'kit', days: 7 },
    { kind: 'seat_removal', holderId: ACCUSED_SEAT.title },
    { kind: 'seat_removal', holderId: ACCUSED_SEAT.power },
    { kind: 'org_removal' },
    { kind: 'rank_demotion', toRankId: RANK.private },
    { kind: 'unit_transfer', toUnitId: UNIT.other },
];

beforeEach(() => resetJudgmentWorld());

describe('what the app does now', () => {
    it('a conduct entry, a suspension and a title-only seat are carried out in the entry\'s own request', async () => {
        const caseId = seedCase({ mode: 'court' });
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: PERSONAL }, at);
        expect(tracker({ kind: 'conduct' })[0]).toMatchObject({ source: 'judgment', state: 'done' });
        expect(J.db.tables.conduct_records.filter((c) => c.judgment_id === r.judgmentId)).toEqual([expect.objectContaining({ user_id: M.accused, type: 'Warning' })]);
        expect(tracker({ kind: 'suspension' })[0]).toMatchObject({ state: 'done' });
        expect(J.db.tables.member_suspensions).toEqual([expect.objectContaining({ user_id: M.accused, privilege: 'kit', source: 'judgment', source_id: r.judgmentId })]);
        expect(tracker({ kind: 'seat_removal', holder_id: ACCUSED_SEAT.title })[0]).toMatchObject({ mode: 'does', state: 'done' });
        expect(J.unseats).toEqual([ACCUSED_SEAT.title]);
        expect(r.lines.find((l) => l.kind === 'seat_removal' && l.words === JUDGMENT_LINE_WORDS.seatNow)).toBeDefined();
    });
});

describe('what goes to a desk', () => {
    it('a seat with a power, removal from the org, a demotion and a transfer are owed rows on their desks; never a ban', async () => {
        const caseId = seedCase({ mode: 'court' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: PERSONAL }, at);
        const power = tracker({ kind: 'seat_removal', holder_id: ACCUSED_SEAT.power })[0];
        expect(power).toMatchObject({ mode: 'owes', state: 'owed' });
        expect(J.unseats).not.toContain(ACCUSED_SEAT.power);
        expect(owedFor(power.id)).toEqual([expect.objectContaining({ to: { permission: 'gov:admin' }, kind: 'action', excludeUserIds: [M.accused], signal: 'audience' })]);

        const removal = tracker({ kind: 'org_removal' })[0];
        expect(removal).toMatchObject({ mode: 'owes', state: 'owed' });
        expect(owedFor(removal.id)).toEqual([expect.objectContaining({ to: { permission: 'admin:user:ban' }, excludeUserIds: [M.accused] })]);
        expect(J.db.tables.organization_bans).toEqual([]);

        const rank = tracker({ kind: 'rank_demotion' })[0];
        expect(rank).toMatchObject({ mode: 'owes', state: 'owed' });
        expect(owedFor(rank.id)).toEqual([expect.objectContaining({ to: { permission: 'admin:user:update' } })]);
        expect(J.db.tables.users.find((u) => u.id === M.accused)?.rank_id ?? null).toBe(null);

        const transfer = tracker({ kind: 'unit_transfer' })[0];
        expect(transfer).toMatchObject({ state: 'due' });
        expect(J.transfers).toEqual([expect.objectContaining({ memberId: M.accused, toUnitId: UNIT.other, origin: { kind: 'judgment', id: transfer.judgment_id } })]);
    });

    it("an order's revoke is owed to gov:admin, the one who issued it never told", async () => {
        const caseId = seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', orderId: ORDER, referredById: M.senator });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'order_revoke' }] }, at);
        const row = tracker({ kind: 'order_revoke' })[0];
        expect(row).toMatchObject({ mode: 'owes', state: 'owed', order_id: ORDER, target_user_id: M.author });
        expect(owedFor(row.id)).toEqual([expect.objectContaining({ to: { permission: 'gov:admin' }, excludeUserIds: [M.author] })]);
    });

    it("an election's void is owed to its electoral officers less its standing candidates", async () => {
        const caseId = seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', electionId: ELECTION, referredById: M.filer });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: [{ kind: 'election_void' }] }, at);
        const row = tracker({ kind: 'election_void' })[0];
        expect(row).toMatchObject({ mode: 'owes', state: 'owed', election_id: ELECTION });
        const [n] = owedFor(row.id);
        expect(n).toMatchObject({ to: { permission: 'gov:electoral_officer' }, signalAudience: { permission: 'gov:electoral_officer' } });
        // The one who called it (the target) and the candidate still standing are left out; one who withdrew before the close is not.
        expect([...(n.excludeUserIds as number[])].sort()).toEqual([M.senator, M.author].sort());
    });
});

describe('remedies by kind', () => {
    it('a challenge offers only its own revoke or void; Not proven and Proven, no sanction carry none; nothing is written', async () => {
        const order = seedCase({ mode: 'court', kind: 'order_or_election', basis: 'seat', orderId: ORDER, referredById: M.senator });
        expect(await refusal(enterJudgment(ORG, judge(M.j1), { caseId: order, finding: 'proven', body: BODY, sanctions: [{ kind: 'conduct', type: 'Warning' }] }, at))).toMatchObject({ httpStatus: 400, clientCode: 'BAD_SANCTION' });
        expect(await refusal(enterJudgment(ORG, judge(M.j1), { caseId: order, finding: 'proven', body: BODY, sanctions: [{ kind: 'election_void' }] }, at))).toMatchObject({ clientCode: 'BAD_SANCTION' });
        const dispute = seedCase({ mode: 'court', bench: [M.j2] });
        for (const finding of ['not_proven', 'proven_no_sanction']) {
            expect(await refusal(enterJudgment(ORG, judge(M.j2), { caseId: dispute, finding, body: BODY, sanctions: [{ kind: 'org_removal' }] }, at))).toMatchObject({ clientCode: 'BAD_SANCTION' });
        }
        expect(J.db.tables.government_judgments).toEqual([]);
        expect(tracker()).toEqual([]);
    });
});

describe('the case stays decided until every action is settled', () => {
    it('concludes only when the last owed or due row is answered', async () => {
        const caseId = seedCase({ mode: 'court' });
        await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'proven', body: BODY, sanctions: PERSONAL }, at);
        expect(caseRow(caseId).state).toBe('decided');
        const open = tracker().filter((r) => r.state === 'owed' || r.state === 'due');
        expect(open.map((r) => r.kind).sort()).toEqual(['org_removal', 'rank_demotion', 'seat_removal', 'unit_transfer']);
        await refuseSanction(ORG, { userId: M.officer, permissions: ['admin:user:update'] }, { sanctionId: tracker({ kind: 'rank_demotion' })[0].id, reason: 'The rank stays.' });
        await answerSanctionAction(ORG, tracker({ kind: 'org_removal' })[0].id as string, M.officer, 'done');
        await answerSanctionAction(ORG, tracker({ kind: 'seat_removal', holder_id: ACCUSED_SEAT.power })[0].id as string, M.officer, 'done');
        expect(caseRow(caseId).state).toBe('decided');
        await answerSanctionAction(ORG, tracker({ kind: 'unit_transfer' })[0].id as string, M.officer, 'done');
        expect(caseRow(caseId).state).toBe('concluded');
    });

    it('a judgment with nothing to carry out concludes at entry', async () => {
        const caseId = seedCase({ mode: 'court' });
        const r = await enterJudgment(ORG, judge(M.j1), { caseId, finding: 'not_proven', body: BODY }, at);
        expect(r.effects?.concluded).toBe(true);
        expect(caseRow(caseId).state).toBe('concluded');
    });
});
