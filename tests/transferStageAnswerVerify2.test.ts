// Driven over the row store (the real query chain), as tests/transferStageAnswer.test.ts.
//
// 1. A closed hearing is absent for everyone outside it (the accused alone holds the switch, gov:set_hearing_closed). A unit
//    lead learns nothing of where a transfer came from: their Action required facts carry no origin (no `byJudgment`) and
//    their row draws none, for every origin. So the row's one hint ("People Ops sees your reason ...") is true on every lead
//    row, a LEAD's decline of a sanction's transfer (origin judgment or hr_case) refuses the tracker row in generic words
//    (TRANSFER_DECLINED_BY_UNIT) and the lead's reason stays on the case. People Ops, who reads the case's origin, declines
//    with its own reason on the row, as its case file's Decline the move says (transferDeclineConsequence).
// 2. declineCase: only the call whose compare-and-set declined the case writes the decline's other effects. A decline that
//    lost to a post leaves the request Approved and the judgment's sanction row unanswered (the post answers it done).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const race = vi.hoisted(() => ({ onDecline: null as null | (() => void) }));

vi.mock('../lib/db/common', async (o) => {
    const base = (await import('./fixtures/sanctionsWorld')).mockCommon(await o()) as Record<string, unknown> & {
        supabase: { from: (t: string) => Record<string, unknown>; rpc: unknown };
    };
    const from = base.supabase.from;
    return {
        ...base,
        supabase: {
            ...base.supabase,
            from: (t: string) => {
                const q = from(t) as { insert: (r: unknown) => unknown; update: (p: unknown) => unknown; ilike: unknown; eq: (c: string, v: unknown) => unknown };
                if (t === 'hr_applications' || t === 'hr_transfer_requests') {
                    const insert = q.insert;
                    q.insert = (r: unknown) => insert(Array.isArray(r) ? r.map((x) => ({ id: randomUUID(), ...x })) : { id: randomUUID(), ...(r as object) });
                }
                if (t === 'hr_applications') {
                    const update = q.update;
                    q.update = (p: unknown) => {
                        if (race.onDecline && (p as { outcome?: unknown }).outcome === 'declined') { race.onDecline(); race.onDecline = null; }
                        return update(p);
                    };
                }
                if (t === 'users') q.ilike = (c: string, v: unknown) => q.eq(c, v);
                return q;
            },
        },
    };
});
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));
vi.mock('../lib/db/personnelChanges', async (o) => ({ ...(await o() as Record<string, unknown>), recordChanges: async () => undefined }));

const { W, ORG, U, CASE, JUDGMENT, resetSanctionsWorld, tracker, upheld, manager } = await import('./fixtures/sanctionsWorld');
const { rows } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const C = await import('../lib/db/hrCases');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { applySanctions } = await import('../lib/db/sanctions');
const { mayReadCase } = await import('../lib/db/government/justice/caseRow');
const { owedItem } = await import('../components/views/peopleOps/needsYou/needsYouModel');

const UNIT = { squad: 101, gamma: 102 } as const;
const hr = { userId: U.owner, permissions: ['hr:manager'] };
const me = (userId: number) => ({ userId, permissions: [] as string[] });
const DECLINE_WHY = 'Not while the wing is deployed.';
const HR_WHY = 'The posting cannot be made this cycle.';
const GOV_CASE = '00000000-0000-4000-8000-0000000000c1';
/** Exactly what a lead's facts hold, whatever the transfer's origin (the losing unit's comments: null but on a gaining row). */
const LEAD_FACT_KEYS = ['dueAt', 'fromUnit', 'losingComments', 'member', 'stage', 'toUnit', 'why'];

beforeEach(() => {
    resetSanctionsWorld();
    race.onDecline = null;
    const t = W.db.tables;
    t.units = [
        ...t.units.map((u) => (u.id === UNIT.squad ? { ...u, name: 'Squad' } : u)),
        { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' },
    ];
    t.hr_transfer_requests = [];
    t.personnel_positions = [];
    t.user_hr_position_history = [];
    t.notifications = [];
});

/** The court's transfer of the subject to Gamma (sanction source judgment JUDGMENT): its tracker row and its People Ops case. */
const judgmentTransfer = async () => {
    const [res] = await applySanctions(ORG, { kind: 'court', id: U.owner }, { kind: 'judgment', id: JUDGMENT }, [
        { key: 'unit_transfer', kind: 'unit_transfer', mode: 'does', targetUserId: U.subject, params: { to_unit_id: UNIT.gamma } },
    ]);
    return { sanctionId: res.sanctionId as string, caseId: rows('sanction_actions', { id: res.sanctionId })[0].transfer_case_id as string };
};

/** People Ops' finding's transfer (origin hr_case): its tracker row and its case. */
const findingTransfer = async () => {
    await C.recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'unit_transfer', params: { toUnitId: UNIT.gamma } }]));
    const [row] = tracker({ kind: 'unit_transfer' });
    return { sanctionId: row.id as string, caseId: row.transfer_case_id as string };
};

/** The stage notices the writer raised (notify() is the world's recorder), landed as the spine's rows people_needs_you reads. */
const landStageNotices = () => {
    for (const n of W.notices.splice(0)) {
        const to = (n.to as { users?: number[] } | undefined)?.users ?? [];
        if (n.source !== T.TRANSFER_STAGE_SOURCE || n.kind !== 'action') continue;
        for (const userId of to) {
            W.db.tables.notifications.push({
                id: W.db.tables.notifications.length + 1, organization_id: ORG, user_id: userId, kind: 'action', resolved_at: null,
                source: n.source, source_id: n.sourceId, type: n.type, title: n.title, link: n.link, created_at: '2026-12-01T00:00:00.000Z',
            });
        }
    }
};

/** A lead's own stage row for `caseId`, read through people_needs_you, and the row the page draws from it. */
const leadRow = async (viewer: number, caseId: string) => {
    landStageNotices();
    const read = await readNeedsYou(ORG, me(viewer));
    const row = read.owed.rows.find((r) => r.source === T.TRANSFER_STAGE_SOURCE && r.sourceId === caseId);
    return { row, item: row ? owedItem(row, Date.now()) : null };
};

/** Nothing a lead's row holds names a judgment, a court, a finding or a sanction. */
const namesNoOrigin = (v: unknown) => expect(JSON.stringify(v)).not.toMatch(/judg|court|sanction|finding|ordered/i);

/** The judgment's hearing, as Justice reads it: the subject accused, a bench of one, CLOSED by the accused. */
const closedHearing = {
    row: {
        id: GOV_CASE, kind: 'conduct', mode: 'court', state: 'decided', basis: 'conduct', referred_by_id: U.owner, putter_id: U.owner,
        accused_id: U.subject, other_party_id: null, order_id: null, election_id: null, hr_case_id: null, hearing_closed: true,
        advocate_id: null, advocate_state: null, advocate_answers: false, called_id: null, turn: 0, turn_due_at: null,
        answer_due_at: null, paused_at: null, appeal_of_judgment_id: null, respondent_id: null,
    },
    bench: [U.worker],
} as unknown as Parameters<typeof mayReadCase>[0];

describe('A lead learns nothing of where a transfer came from', () => {
    it('the losing lead, outside the closed hearing: their row names no judgment; their decline refuses the row in generic words', async () => {
        const { sanctionId, caseId } = await judgmentTransfer();
        // Justice's own rule: the lead is not in the case; closed, so not even gov:view reads it.
        expect(mayReadCase(closedHearing, { permissions: ['gov:view'] }, U.lead)).toBe(false);
        expect(mayReadCase(closedHearing, { permissions: ['gov:view'] }, U.subject)).toBe(true);

        const { row, item } = await leadRow(U.lead, caseId);
        expect(row?.transfer).toMatchObject({ stage: 'losing', member: { userId: U.subject }, why: null });
        expect(Object.keys(row!.transfer!).sort(), 'the facts carry no origin').toEqual(LEAD_FACT_KEYS);
        // `open` is the case to open beside the answer (the server's opensCase mark, tests/needsYouTransferOpen.test.ts): every
        // lead's row opens its case as the lead view, which carries no origin either.
        expect(Object.keys(item!.transfer!).sort(), 'the drawn row carries no origin line or origin hint').toEqual(['caseId', 'due', 'facts', 'move', 'open', 'stageWords']);
        expect(item!.transfer!.open).toBe(caseId);
        expect(row?.opensCase).toBe(true);
        namesNoOrigin(row);
        namesNoOrigin(item);
        const leadView = await readPeopleCase(ORG, me(U.lead), caseId);
        expect(leadView?.view).toBe('lead');
        namesNoOrigin(leadView);

        // The decline: the hint (People Ops sees your reason) holds. The judgment's record gets generic words; the lead's
        // reason stays on the case, People Ops' to read.
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' });
        const refused = rows('sanction_actions', { id: sanctionId })[0];
        expect(refused).toMatchObject({ state: 'refused', answered_reason: T.TRANSFER_DECLINED_BY_UNIT, answered_by: U.lead });
        expect(String(refused.answered_reason)).not.toContain(DECLINE_WHY);
        expect(T.TRANSFER_DECLINED_BY_UNIT).toBe('Declined by the unit.');
        expect(rows('hr_applications', { id: caseId })[0]).toMatchObject({ outcome: 'declined', outcome_reason: DECLINE_WHY, decided_by: U.lead });
        expect(rows('hr_application_logs', { application_id: caseId }).some((l) => l.internal === true && String(l.message).includes(DECLINE_WHY))).toBe(true);
    });

    it('the gaining lead, once the losing lead approves: the same facts, the same generic words on their decline', async () => {
        const { sanctionId, caseId } = await judgmentTransfer();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        expect(mayReadCase(closedHearing, { permissions: ['gov:view'] }, U.other)).toBe(false);
        const { row, item } = await leadRow(U.other, caseId);
        // The losing lead's comments reach the gaining lead as on any other transfer: their words, nothing of the origin.
        expect(row?.transfer).toMatchObject({ stage: 'gaining', losingComments: 'Good pilot, sorry to lose them.' });
        expect(Object.keys(row!.transfer!).sort()).toEqual(LEAD_FACT_KEYS);
        namesNoOrigin(row);
        namesNoOrigin(item);
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'gaining' });
        expect(rows('sanction_actions', { id: sanctionId })[0]).toMatchObject({ state: 'refused', answered_reason: T.TRANSFER_DECLINED_BY_UNIT, answered_by: U.other });
    });

    it('People Ops\' finding\'s transfer (origin hr_case): a lead\'s decline refuses it in the same generic words', async () => {
        const { sanctionId, caseId } = await findingTransfer();
        expect(rows('hr_applications', { id: caseId })[0]).toMatchObject({ origin: 'hr_case' });
        const { row } = await leadRow(U.lead, caseId);
        expect(Object.keys(row!.transfer!).sort()).toEqual(LEAD_FACT_KEYS);
        namesNoOrigin(row);
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' });
        expect(tracker({ id: sanctionId })[0]).toMatchObject({ state: 'refused', answered_reason: T.TRANSFER_DECLINED_BY_UNIT });
    });

    it('People Ops declines a court\'s transfer over its lead: its own reason and name on the row, as its Decline the move says', async () => {
        const { sanctionId, caseId } = await judgmentTransfer();
        await T.answerTransferForLead(ORG, hr, { caseId, answer: 'declined', reason: HR_WHY });
        expect(rows('sanction_actions', { id: sanctionId })[0]).toMatchObject({ state: 'refused', answered_reason: HR_WHY, answered_by: U.owner });
    });

    it('People Ops declines a court\'s transfer at the post: its own reason and name on the row', async () => {
        const { sanctionId, caseId } = await judgmentTransfer();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved', stage: 'gaining' });
        await T.answerTransferForLead(ORG, hr, { caseId, answer: 'declined', reason: HR_WHY });
        expect(rows('sanction_actions', { id: sanctionId })[0]).toMatchObject({ state: 'refused', answered_reason: HR_WHY, answered_by: U.owner });
    });
});

describe('A decline that lost its compare-and-set writes nothing else', () => {
    it('People Ops declines at the post while the post claims it: the request stays Approved, the sanction row is not refused', async () => {
        const { sanctionId, caseId } = await judgmentTransfer();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved', stage: 'gaining' });
        // The post wins the case first (its claim, then its request Approved), between the decline's read and its write.
        race.onDecline = () => {
            rows('hr_applications', { id: caseId })[0].outcome = 'posted';
            rows('hr_transfer_requests', { case_id: caseId })[0].status = 'Approved';
        };
        // The lost decline is refused in words, never answered "declined".
        await expect(T.answerTransferForLead(ORG, hr, { caseId, answer: 'declined', reason: DECLINE_WHY }))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED' });
        expect(rows('hr_applications', { id: caseId })[0].outcome).toBe('posted');
        // Nobody is told, the request keeps the post's Approved, and the judgment's row is left for the post to answer done.
        expect(W.notices.filter((n) => n.source === T.TRANSFER_DECLINED_SOURCE)).toEqual([]);
        expect(rows('hr_transfer_requests', { case_id: caseId })[0].status).toBe('Approved');
        expect(rows('sanction_actions', { id: sanctionId })[0]).not.toMatchObject({ state: 'refused' });
        expect(rows('sanction_actions', { id: sanctionId })[0].answered_reason ?? null).toBeNull();
    });

    it('a lead\'s decline that lost to a withdrawal leaves the request as the withdrawal wrote it', async () => {
        const { caseId } = await T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'Gamma.' });
        race.onDecline = () => {
            rows('hr_applications', { id: caseId })[0].outcome = 'withdrawn';
            rows('hr_transfer_requests', { case_id: caseId })[0].status = 'Cancelled';
        };
        await expect(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' }))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED' });
        expect(rows('hr_applications', { id: caseId })[0].outcome).toBe('withdrawn');
        expect(rows('hr_transfer_requests', { case_id: caseId })[0].status).toBe('Cancelled');
        expect(W.notices.filter((n) => n.source === T.TRANSFER_DECLINED_SOURCE)).toEqual([]);
    });
});
