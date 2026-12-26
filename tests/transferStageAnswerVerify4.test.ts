// Driven over the row store (the real query chain), as tests/transferStageAnswerVerify3.test.ts. The races are injected at the
// real call sites.
//
// 1. A stage answered `declined` is on the request before the case is declined (applyAnswer writes the stage under its own
//    compare-and-set, then its line and the stage's notice, then declineCase). stageOf counts a declined answer as answered,
//    so in that window a gaining decline read as "both units have answered", and postTransfer (which checked only stageOf)
//    claimed and MOVED the member over the gaining lead's decline. The same state outlived a decline whose case write failed:
//    the lead's retry was told "Both units have answered", and People Ops' post moved the member over the decline.
//    Fix 4: the post moves a member only over two approvals (else 409 TRANSFER_CHANGED), and the next answer on such a case,
//    a lead's or People Ops', finishes THAT decline (declineCase in its own author's name, reason and voice).
// 2. An approval that lost the case to a withdrawal (or a close, or a court's transfer cancelled) was answered as the next
//    stage, and raised that stage's owed row for a case that is over: a dead "A transfer needs your answer" that no path
//    resolves (every resolver checks the case is open). Fix 4: a guarded touch on the case after the stage's write; a lost
//    one raises nothing and is refused 409 TRANSFER_CHANGED, and a case closed between the touch and the raise has the raised
//    row closed again.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const race = vi.hoisted(() => ({
    onDecline: null as null | (() => void),
    onApprove: null as null | (() => void),
    onStageResolve: null as null | (() => Promise<void>),
    onStageRaise: null as null | (() => void),
}));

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
                        if (race.onDecline && (p as { outcome?: unknown }).outcome === 'declined') { const f = race.onDecline; race.onDecline = null; f(); }
                        return update(p);
                    };
                }
                if (t === 'hr_transfer_requests') {
                    const update = q.update;
                    q.update = (p: unknown) => {
                        const v = p as { losing_answer?: unknown; gaining_answer?: unknown };
                        if (race.onApprove && (v.losing_answer === 'approved' || v.gaining_answer === 'approved')) { const f = race.onApprove; race.onApprove = null; f(); }
                        return update(p);
                    };
                }
                if (t === 'users') q.ilike = (c: string, v: unknown) => q.eq(c, v);
                return q;
            },
        },
    };
});
vi.mock('../lib/db/notifications', async () => {
    const base = (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications();
    return {
        ...base,
        // A stage's owed row raised: in applyAnswer this is after the case's guarded touch.
        notify: async (input: Record<string, unknown>) => {
            if (race.onStageRaise && input.source === 'hr_transfer_stage' && input.kind === 'action') { const f = race.onStageRaise; race.onStageRaise = null; f(); }
            return base.notify(input);
        },
        // The stage's notice closed: in applyAnswer this is after the stage's answer is written and before declineCase.
        resolveNotifications: async (input: Record<string, unknown>) => {
            if (race.onStageResolve && input.source === 'hr_transfer_stage') { const f = race.onStageResolve; race.onStageResolve = null; await f(); }
            return base.resolveNotifications(input);
        },
    };
});
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));
vi.mock('../lib/db/users', async (o) => (await import('./fixtures/sanctionsWorld')).mockUsers(await o()));
vi.mock('../lib/db/government/structure', async (o) => (await import('./fixtures/sanctionsWorld')).mockStructure(await o()));
vi.mock('../lib/db/personnelChanges', async (o) => ({ ...(await o() as Record<string, unknown>), recordChanges: async () => undefined }));

const { W, ORG, U, JUDGMENT, resetSanctionsWorld } = await import('./fixtures/sanctionsWorld');
const { rows } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const { applySanctions } = await import('../lib/db/sanctions');

const UNIT = { squad: 101, gamma: 102 } as const;
const hr = { userId: U.owner, permissions: ['hr:manager'] };
const me = (userId: number) => ({ userId, permissions: [] as string[] });
const DECLINE_WHY = 'Gamma has no berth for them.';
const GOV_CASE = '00000000-0000-4000-8000-0000000000c1';

beforeEach(() => {
    resetSanctionsWorld();
    race.onDecline = null;
    race.onApprove = null;
    race.onStageResolve = null;
    race.onStageRaise = null;
    const t = W.db.tables;
    t.units = [
        ...t.units.map((u) => (u.id === UNIT.squad ? { ...u, name: 'Squad' } : u)),
        { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' },
    ];
    t.hr_transfer_requests = [];
    t.personnel_positions = [];
    t.user_hr_position_history = [];
    t.notifications = [];
    t.government_judgments = [{ id: JUDGMENT, organization_id: ORG, case_id: GOV_CASE, state: 'entered' }];
    t.government_cases = [{ id: GOV_CASE, organization_id: ORG, state: 'decided', hearing_closed: true, accused_id: U.subject }];
});

/** The court's transfer of the subject (Squad, led by U.lead) to Gamma (led by U.other). */
const judgmentTransfer = async () => {
    const [res] = await applySanctions(ORG, { kind: 'court', id: U.owner }, { kind: 'judgment', id: JUDGMENT }, [
        { key: 'unit_transfer', kind: 'unit_transfer', mode: 'does', targetUserId: U.subject, params: { to_unit_id: UNIT.gamma } },
    ]);
    return rows('sanction_actions', { id: res.sanctionId })[0].transfer_case_id as string;
};
const subjectUnit = () => rows('users', { id: U.subject })[0].unit_id;
const courtRow = (caseId: string) => rows('sanction_actions', { transfer_case_id: caseId })[0];

describe('A stage declined but its case not yet declined reads as "both answered", and the post moves the member over it', () => {
    /** A court's transfer at the gaining stage (the squad's lead approved). */
    const atGaining = async () => {
        const caseId = await judgmentTransfer();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        return caseId;
    };

    it('People Ops posts inside the gaining lead\'s decline: the post must not move a member a unit declined', async () => {
        const caseId = await atGaining();
        let posted: unknown = null;
        // The gaining decline's answer is on the request; its stage notice closes; THEN the case is declined. People Ops'
        // post lands in between.
        race.onStageResolve = async () => {
            posted = await T.postTransfer(ORG, hr, caseId).catch((e: unknown) => e);
        };
        // Today the post claims the case and moves the member, and the lead's decline is refused 409 TRANSFER_CHANGED (fix 3's
        // words, true: the post won). The lead's answer is not pinned here: a fix may let either call finish the decline.
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'gaining' }).catch(() => undefined);

        expect(rows('hr_transfer_requests', { case_id: caseId })[0].gaining_answer).toBe('declined');
        expect.soft(posted, 'the post moved a member over a unit\'s decline (postTransfer checks only stageOf)')
            .toMatchObject({ httpStatus: 409 });
        expect.soft(subjectUnit(), 'the member was moved to a unit whose lead declined them').toBe(UNIT.squad);
        expect.soft(rows('hr_applications', { id: caseId })[0].outcome).toBe('declined');
        expect.soft(courtRow(caseId).state, 'the court\'s row answered done for a transfer a unit declined').not.toBe('done');
    });

    it('a decline whose case write failed: the lead cannot decline again, and People Ops can post over it', async () => {
        const caseId = await atGaining();
        race.onDecline = () => { throw new Error('transfers: 57014'); };
        await expect(T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'gaining' }))
            .rejects.toThrow();
        expect(rows('hr_applications', { id: caseId })[0].outcome).toBeNull();
        expect(rows('hr_transfer_requests', { case_id: caseId })[0].gaining_answer).toBe('declined');

        // The lead tries again. Today the request reads as both units answered: "Both units have answered: People Ops posts
        // it or declines it." (409 TRANSFER_WAITING_HR), and the decline they wrote never takes; nobody is owed anything.
        const again = await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'gaining' })
            .catch((e: unknown) => e);
        expect.soft(again, 'the lead\'s retry is told "Both units have answered", a decline they cannot finish')
            .not.toMatchObject({ clientCode: 'TRANSFER_WAITING_HR' });

        // People Ops' case file offers "Post the move" (a `transfer_gaining` line is on the log): the post moves the member
        // over the gaining lead's written decline.
        await expect.soft(T.postTransfer(ORG, hr, caseId), 'a post went through over a declined stage').rejects.toMatchObject({ httpStatus: 409 });
        expect.soft(subjectUnit(), 'the member was moved to a unit whose lead declined them').toBe(UNIT.squad);
        expect.soft(courtRow(caseId).state, 'the court\'s row answered done for a transfer a unit declined').not.toBe('done');
    });
});

describe('An approval that lost the case is answered as the next stage and leaves a dead owed row', () => {
    it('the squad\'s lead approves as the member withdraws: refused in words, and Gamma\'s lead is owed nothing', async () => {
        const { caseId } = await T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'Gamma flies more.' });
        // The withdrawal lands between the lead's read of the case and their stage's write (its writes, as withdrawTransfer's).
        race.onApprove = () => {
            rows('hr_applications', { id: caseId })[0].outcome = 'withdrawn';
            rows('hr_transfer_requests', { case_id: caseId })[0].status = 'Cancelled';
            W.resolves.push({ source: T.TRANSFER_STAGE_SOURCE, sourceId: caseId, by: 'withdrawal' });
        };
        const before = W.notices.length;
        const answer = await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' }).catch((e: unknown) => e);

        expect(rows('hr_applications', { id: caseId })[0].outcome).toBe('withdrawn');
        const raised = W.notices.slice(before).filter((n) => n.source === T.TRANSFER_STAGE_SOURCE && n.sourceId === caseId && n.kind === 'action');
        expect.soft(raised, 'a withdrawn transfer raised Gamma\'s lead an owed row nothing resolves').toEqual([]);
        expect.soft(answer, 'a lost approval is answered as the next stage, "Approved."')
            .toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED' });
    });
});

// ── Fix 4's pins: who finishes a decline the request carries, in whose name; the raise that lost the case ─────────────────

const HR_WHY = 'The posting cannot be made this cycle.';
const stuckDecline = async (caseId: string, call: () => Promise<unknown>) => {
    race.onDecline = () => { throw new Error('transfers: 57014'); };
    await expect(call()).rejects.toThrow();
    expect(rows('hr_applications', { id: caseId })[0].outcome).toBeNull();
};

describe('fix 4: a decline on the request of a case still open is finished, in its own name, by the next answer', () => {
    it('the losing twin: the squad lead\'s retry finishes their decline (never "waiting on the other unit")', async () => {
        const caseId = await judgmentTransfer();
        await stuckDecline(caseId, () => T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' }));
        await expect(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: 'Another reason.', stage: 'losing' }))
            .resolves.toEqual({ caseId, stage: 'declined' });
        // The decline the request carried, its first reason, a lead's voice: the court's row in the generic words.
        expect(rows('hr_applications', { id: caseId })[0]).toMatchObject({ outcome: 'declined', outcome_reason: DECLINE_WHY, decided_by: U.lead });
        expect(rows('hr_transfer_requests', { case_id: caseId })[0]).toMatchObject({ status: 'Denied', gaining_answer: null });
        expect(courtRow(caseId)).toMatchObject({ state: 'refused', answered_reason: T.TRANSFER_DECLINED_BY_UNIT, answered_by: U.lead });
    });

    it('the losing twin: the gaining lead\'s approval raises nothing, finishes the squad lead\'s decline and is refused as decided', async () => {
        const caseId = await judgmentTransfer();
        await stuckDecline(caseId, () => T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' }));
        const before = W.notices.length;
        await expect(T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved', stage: 'gaining' }))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_DECIDED' });
        expect(W.notices.slice(before).filter((n) => n.kind === 'action')).toEqual([]);
        expect(rows('hr_transfer_requests', { case_id: caseId })[0].gaining_answer).toBeNull();
        expect(rows('hr_applications', { id: caseId })[0]).toMatchObject({ outcome: 'declined', outcome_reason: DECLINE_WHY, decided_by: U.lead });
        expect(courtRow(caseId)).toMatchObject({ state: 'refused', answered_reason: T.TRANSFER_DECLINED_BY_UNIT, answered_by: U.lead });
    });

    it('People Ops\' Decline over a lead\'s stuck decline finishes the lead\'s, never in People Ops\' voice, and says decided', async () => {
        const caseId = await judgmentTransfer();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        await stuckDecline(caseId, () => T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'gaining' }));
        await expect(T.answerTransferForLead(ORG, hr, { caseId, answer: 'declined', reason: HR_WHY }))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_DECIDED' });
        expect(rows('hr_applications', { id: caseId })[0]).toMatchObject({ outcome: 'declined', outcome_reason: DECLINE_WHY, decided_by: U.other });
        expect(courtRow(caseId)).toMatchObject({ state: 'refused', answered_reason: T.TRANSFER_DECLINED_BY_UNIT, answered_by: U.other });
        expect(subjectUnit()).toBe(UNIT.squad);
    });

    it('People Ops\' own stuck decline (over the lead) is finished in People Ops\' voice: the court\'s row carries its reason', async () => {
        const caseId = await judgmentTransfer();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        await stuckDecline(caseId, () => T.answerTransferForLead(ORG, hr, { caseId, answer: 'declined', reason: HR_WHY }));
        await expect(T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved', stage: 'gaining' }))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_DECIDED' });
        expect(rows('hr_applications', { id: caseId })[0]).toMatchObject({ outcome: 'declined', outcome_reason: HR_WHY, decided_by: U.owner });
        expect(courtRow(caseId)).toMatchObject({ state: 'refused', answered_reason: HR_WHY, answered_by: U.owner });
    });

    it('a lead change re-raises no stage over a decline the request carries', async () => {
        const caseId = await judgmentTransfer();
        await stuckDecline(caseId, () => T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' }));
        const before = W.notices.length;
        expect(await T.reraiseTransferStagesForUnit(ORG, UNIT.gamma, U.other)).toBe(0);
        expect(W.notices.slice(before).filter((n) => n.kind === 'action')).toEqual([]);
    });
});

describe('fix 4: a case closed between the guarded touch and the raise has the raised row closed again', () => {
    it('the member withdraws as Gamma\'s lead is raised: the row is closed again and the approval refused in words', async () => {
        const { caseId } = await T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'Gamma flies more.' });
        race.onStageRaise = () => {
            rows('hr_applications', { id: caseId })[0].outcome = 'withdrawn';
            rows('hr_transfer_requests', { case_id: caseId })[0].status = 'Cancelled';
        };
        const resolvesBefore = W.resolves.length;
        await expect(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' }))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED' });
        expect(W.resolves.slice(resolvesBefore)).toContainEqual(expect.objectContaining({
            source: T.TRANSFER_STAGE_SOURCE, sourceId: caseId, resolvedBy: { by: 'system', reason: 'case_decided' }, signal: 'none',
        }));
    });
});
