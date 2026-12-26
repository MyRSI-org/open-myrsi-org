// A transfer is ONE case through its unit leads. Each stage is its unit's LIVE lead's owed work (People Ops' for a unit
// with no lead, or over a lead with a written reason), People Ops posts it, whoever opened it may withdraw it, and a
// transfer a sanction opened (origin hr_case or judgment) ends posted or declined, answering its tracker row. Every open
// stage is ONE `hr_transfer_stage` notice, closed by each path that resolves it. Driven over the row store (the real query
// chain); the record lines are captured where recordChanges writes them.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const cap = vi.hoisted(() => ({ changes: [] as Array<Record<string, unknown>> }));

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
                const q = from(t) as { insert: (r: unknown) => unknown; ilike: unknown; eq: (c: string, v: unknown) => unknown };
                if (t === 'hr_applications' || t === 'hr_transfer_requests') {
                    const insert = q.insert;
                    q.insert = (r: unknown) => insert(Array.isArray(r) ? r.map((x) => ({ id: randomUUID(), ...x })) : { id: randomUUID(), ...(r as object) });
                }
                // The handle lookup's ilike, as an exact match (the fixture handles carry no pattern characters).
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
vi.mock('../lib/db/personnelChanges', async (o) => ({
    ...(await o() as Record<string, unknown>),
    recordChanges: async (c: Array<Record<string, unknown>>) => { cap.changes.push(...c); },
}));

const { W, ORG, OTHER_ORG, U, CASE, JUDGMENT, resetSanctionsWorld, tracker, upheld, manager } = await import('./fixtures/sanctionsWorld');
const { rows, lines, refusal } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const C = await import('../lib/db/hrCases');
const { applySanctions } = await import('../lib/db/sanctions');

/** The squad (the subject's) is led by U.lead; GAMMA by U.other; the wing has no lead; FOREIGN is another org's. */
const UNIT = { wing: 100, squad: 101, gamma: 102, foreign: 199 } as const;
const POS = { squadPilot: 1001, medic: 1002 } as const;
const hr = { userId: U.owner, permissions: ['hr:manager'] };
const me = (userId: number) => ({ userId, permissions: [] as string[] });

beforeEach(() => {
    resetSanctionsWorld();
    cap.changes = [];
    const t = W.db.tables;
    t.units = [...t.units, { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' },
        { id: UNIT.foreign, organization_id: OTHER_ORG, parent_unit_id: null, leader_id: null, name: 'Elsewhere' }];
    t.hr_transfer_requests = [];
    t.personnel_positions = [
        { id: POS.squadPilot, organization_id: ORG, unit_id: UNIT.squad, name: 'Squad pilot' },
        { id: POS.medic, organization_id: ORG, unit_id: null, name: 'Medic' },
    ];
    t.user_hr_position_history = [
        { id: 1, organization_id: ORG, user_id: U.subject, position_id: POS.squadPilot, position_label: 'Squad pilot', ended_at: null, end_reason: null },
        { id: 2, organization_id: ORG, user_id: U.subject, position_id: POS.medic, position_label: 'Medic', ended_at: null, end_reason: null },
    ];
});

const stageNotices = () => W.notices.filter((n) => n.source === 'hr_transfer_stage');
const stageResolves = () => W.resolves.filter((r) => r.source === 'hr_transfer_stage');
const caseOf = (id: string) => rows('hr_applications', { id })[0];
const requestOf = (id: string) => rows('hr_transfer_requests', { case_id: id })[0];
const userOf = (id: number) => rows('users', { id, organization_id: ORG })[0];
const request = () => T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: 'I fly with Gamma now.' });

describe('the lead stages', () => {
    it('opens ONE case and its request, and tells the losing lead (bell, generic, nobody signalled)', async () => {
        const { caseId } = await request();
        expect(caseOf(caseId)).toMatchObject({ kind: 'transfer', ladder_stage: 'losing_unit', origin: 'self', origin_id: String(U.subject), outcome: null, subject_user_id: U.subject, referral_source: 'INTERNAL_TRANSFER' });
        expect(requestOf(caseId)).toMatchObject({ user_id: U.subject, current_unit_id: UNIT.squad, target_unit_id: UNIT.gamma, status: 'Pending', losing_answer: null });
        expect(stageNotices()).toHaveLength(1);
        const n = stageNotices()[0];
        expect(n).toMatchObject({ kind: 'action', to: { users: [U.lead] }, sourceId: caseId, push: false, signal: 'none' });
        expect(`${n.title} ${n.body}`).not.toContain('Gamma');
        expect(`${n.title} ${n.body}`).not.toContain('I fly');
    });

    it('each lead answers in turn; then People Ops posts: the unit moves, the losing unit\'s position is left, the record told', async () => {
        const { caseId } = await request();
        expect((await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.' })).stage).toBe('gaining');
        expect(caseOf(caseId).ladder_stage).toBe('gaining_unit');
        expect(stageNotices()[1]).toMatchObject({ to: { users: [U.other] }, sourceId: caseId });
        expect((await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved' })).stage).toBe('post');
        expect(stageNotices()[2]).toMatchObject({ to: { permission: 'hr:manager' }, signal: 'audience', excludeUserIds: [U.subject] });

        await T.postTransfer(ORG, hr, caseId);
        expect(userOf(U.subject).unit_id).toBe(UNIT.gamma);
        expect(caseOf(caseId).outcome).toBe('posted');
        expect(requestOf(caseId).status).toBe('Approved');
        const held = rows('user_hr_position_history', { user_id: U.subject });
        expect(held.find((h) => h.position_id === POS.squadPilot)).toMatchObject({ end_reason: 'transferred' });
        expect(held.find((h) => h.position_id === POS.medic)?.ended_at).toBeNull();
        expect(cap.changes.map((c) => c.kind)).toEqual(['unit', 'position']);
        expect(cap.changes[0]).toMatchObject({ source: 'hr_transfer', unitMove: { fromUnitId: UNIT.squad, toUnitId: UNIT.gamma }, actorUserId: U.owner });
        // Every stage's notice closed by what answered it: the two leads and the post.
        expect(stageResolves().map((r) => r.resolvedBy)).toEqual([
            { by: 'user', userId: U.lead }, { by: 'user', userId: U.other }, { by: 'user', userId: U.owner },
        ]);
    });

    it('only the stage\'s lead answers it: anyone else ONE 404, the other unit\'s lead 409, a post early 409', async () => {
        const { caseId } = await request();
        expect((await refusal(T.answerTransferStage(ORG, me(U.worker), { caseId, answer: 'approved' }))).httpStatus).toBe(404);
        expect((await refusal(T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved' }))).httpStatus).toBe(409);
        expect((await refusal(T.postTransfer(ORG, hr, caseId))).httpStatus).toBe(409);
        expect((await refusal(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined' }))).httpStatus).toBe(400);
        expect(requestOf(caseId).losing_answer).toBeNull();
    });

    it('a decline ends it: the case declined, the request Denied, the stage closed', async () => {
        const { caseId } = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: 'Mid-deployment.' });
        expect(caseOf(caseId)).toMatchObject({ outcome: 'declined', decided_by: U.lead });
        expect(requestOf(caseId)).toMatchObject({ status: 'Denied', losing_answer: 'declined', losing_reason: 'Mid-deployment.' });
        expect(stageResolves()).toHaveLength(1);
        expect(stageNotices()).toHaveLength(1);
        expect((await refusal(T.postTransfer(ORG, hr, caseId))).httpStatus).toBe(409);
    });

    it('a unit with no lead is People Ops\' stage; over a lead People Ops must give a reason', async () => {
        const { caseId } = await T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.wing, reason: 'Back to the wing.' });
        expect((await refusal(T.answerTransferForLead(ORG, hr, { caseId, answer: 'approved' }))).clientCode).toBe('TRANSFER_OVER_LEAD');
        await T.answerTransferForLead(ORG, hr, { caseId, answer: 'approved', reason: 'The lead is on leave.' });
        expect(requestOf(caseId)).toMatchObject({ losing_answer: 'approved', losing_by: U.owner, losing_by_hr: true });
        // The wing has no lead: its stage went to People Ops, who answer it with no reason needed.
        expect(stageNotices()[1]).toMatchObject({ to: { permission: 'hr:manager' }, signal: 'audience' });
        await T.answerTransferForLead(ORG, hr, { caseId, answer: 'approved' });
        expect(requestOf(caseId)).toMatchObject({ gaining_answer: 'approved', gaining_by_hr: true });
        expect(stageResolves().map((r) => r.signal)).toEqual(['none', 'audience']);
    });

    it('a member with no unit has no losing stage', async () => {
        const { caseId } = await T.requestTransfer(ORG, me(U.worker), { toUnitId: UNIT.gamma, reason: 'Joining Gamma.' });
        expect(caseOf(caseId).ladder_stage).toBe('gaining_unit');
        expect(stageNotices()[0]).toMatchObject({ to: { users: [U.other] } });
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved' });
        await T.postTransfer(ORG, hr, caseId);
        expect(userOf(U.worker).unit_id).toBe(UNIT.gamma);
    });

    it('a member who left before the post is not moved', async () => {
        const { caseId } = await T.requestTransfer(ORG, me(U.worker), { toUnitId: UNIT.gamma, reason: 'Joining Gamma.' });
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved' });
        userOf(U.worker).departed_at = '2026-10-16T00:00:00.000Z';
        expect((await refusal(T.postTransfer(ORG, hr, caseId))).clientCode).toBe('TRANSFER_MEMBER_LEFT');
        expect(userOf(U.worker).unit_id).toBeNull();
        expect(caseOf(caseId).outcome).toBeNull();
    });

    it('the lead changing mid-case: the stage is closed and raised again to the new lead, who alone may answer it', async () => {
        const { caseId } = await request();
        const squad = W.db.tables.units.find((u) => u.id === UNIT.squad) as Record<string, unknown>;
        squad.leader_id = U.worker;
        expect(await T.reraiseTransferStagesForUnit(ORG, UNIT.squad, U.lead)).toBe(1);
        expect(stageResolves()[0]).toMatchObject({ resolvedBy: { by: 'system', reason: 'lead_changed' }, signal: 'none' });
        expect(stageNotices()[1]).toMatchObject({ to: { users: [U.worker] }, sourceId: caseId });
        expect((await refusal(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved' }))).httpStatus).toBe(404);
        await T.answerTransferStage(ORG, me(U.worker), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.' });
        expect(requestOf(caseId).losing_by).toBe(U.worker);
    });

    it('the unit writer re-raises when it changes the lead, and not when the lead stays', async () => {
        const { updateUnit } = await import('../lib/db/system');
        await request();
        await updateUnit({ id: UNIT.squad, leaderId: U.lead }, ORG);
        expect(stageNotices()).toHaveLength(1);
        await updateUnit({ id: UNIT.squad, leaderId: null }, ORG);
        expect(stageResolves()).toHaveLength(1);
        expect(stageNotices()[1]).toMatchObject({ to: { permission: 'hr:manager' } });
    });
});

describe('who opens it', () => {
    it('a member has one open transfer of their own; a unit they are in is refused', async () => {
        await request();
        expect((await refusal(request())).clientCode).toBe('TRANSFER_OPEN');
        expect((await refusal(T.requestTransfer(ORG, me(U.lead), { toUnitId: UNIT.wing, reason: 'x' }))).clientCode).toBe('TRANSFER_SAME_UNIT');
    });

    it('the member\'s unit lead proposes (their own stage answered); People Ops proposes as staff; anyone else 403', async () => {
        const lead = await T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' });
        expect(caseOf(lead.caseId)).toMatchObject({ origin: 'lead', origin_id: String(U.lead), ladder_stage: 'gaining_unit' });
        expect(requestOf(lead.caseId)).toMatchObject({ losing_answer: 'approved', losing_by: U.lead, losing_by_hr: false });
        expect(stageNotices()[0]).toMatchObject({ to: { users: [U.other] } });
        await T.withdrawTransfer(ORG, me(U.lead), lead.caseId);

        const staff = await T.proposeTransfer(ORG, hr, { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Rebalancing.' });
        expect(caseOf(staff.caseId)).toMatchObject({ origin: 'staff', origin_id: String(U.owner), ladder_stage: 'losing_unit' });
        expect((await refusal(T.proposeTransfer(ORG, me(U.worker), { memberId: U.subject, toUnitId: UNIT.wing, reason: 'x' }))).httpStatus).toBe(403);
    });

    it('withdrawn at any stage by whoever opened it, and by nobody else', async () => {
        const { caseId } = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.' });
        expect((await refusal(T.withdrawTransfer(ORG, me(U.lead), caseId))).httpStatus).toBe(404);
        await T.withdrawTransfer(ORG, me(U.subject), caseId);
        expect(caseOf(caseId).outcome).toBe('withdrawn');
        expect(requestOf(caseId).status).toBe('Cancelled');
        expect(stageResolves().at(-1)).toMatchObject({ resolvedBy: { by: 'user', userId: U.subject } });
    });

    it('closing the case closes its stage and cancels the request', async () => {
        const { caseId } = await request();
        await C.closeCase(ORG, caseId, { userId: U.owner, permissions: ['hr:recruiter'] }, 'Opened in error');
        expect(requestOf(caseId).status).toBe('Cancelled');
        expect(stageResolves()).toHaveLength(1);
    });

    it('every id in the org: a foreign unit, member or case', async () => {
        await expect(T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.foreign, reason: 'x' })).rejects.toMatchObject({ name: 'SecurityDenial' });
        // A member of another org is the one 404.
        await expect(T.proposeTransfer(ORG, hr, { memberId: U.foreign, toUnitId: UNIT.gamma, reason: 'x' })).rejects.toMatchObject({ name: 'RenderableDenial', httpStatus: 404 });
        const { caseId } = await request();
        expect((await refusal(T.answerTransferStage(OTHER_ORG, me(U.lead), { caseId, answer: 'approved' }))).httpStatus).toBe(404);
        expect(rows('hr_transfer_requests')).toHaveLength(1);
    });
});

describe('a sanction\'s transfer answers its tracker row', () => {
    const finding = () => C.recordFinding(ORG, CASE.routine, manager(), upheld([{ kind: 'unit_transfer', params: { toUnitId: UNIT.gamma } }]));

    it('origin hr_case: the finding opens it once; posted answers the row done', async () => {
        await finding();
        const [row] = tracker({ kind: 'unit_transfer' });
        expect(row.state).toBe('due');
        const caseId = row.transfer_case_id as string;
        expect(caseOf(caseId)).toMatchObject({ origin: 'hr_case', origin_id: CASE.routine, subject_user_id: U.subject });
        expect(lines(caseId).map((l) => l.message)).not.toContain('Struck a member during the muster.');
        await applySanctions(ORG, { kind: 'hr', id: U.owner }, { kind: 'hr_case', id: CASE.routine }, [
            { key: 'unit_transfer', kind: 'unit_transfer', mode: 'does', targetUserId: U.subject, params: { to_unit_id: UNIT.gamma } },
        ]);
        expect(rows('hr_applications', { kind: 'transfer' })).toHaveLength(1);

        expect((await refusal(T.withdrawTransfer(ORG, me(U.subject), caseId))).clientCode).toBe('TRANSFER_SANCTION');
        expect((await refusal(C.closeCase(ORG, caseId, { userId: U.owner, permissions: ['hr:recruiter'] }, 'No'))).clientCode).toBe('TRANSFER_SANCTION');
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.' });
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved' });
        await T.postTransfer(ORG, hr, caseId);
        expect(tracker({ kind: 'unit_transfer' })[0]).toMatchObject({ state: 'done', answered_by: U.owner });
    });

    it('origin judgment: a lead\'s decline answers the row refused, in the unit\'s generic words (the reason stays on the case)', async () => {
        const [res] = await applySanctions(ORG, { kind: 'court', id: U.owner }, { kind: 'judgment', id: JUDGMENT }, [
            { key: 'unit_transfer', kind: 'unit_transfer', mode: 'does', targetUserId: U.subject, params: { to_unit_id: UNIT.gamma } },
        ]);
        const row = tracker({ id: res.sanctionId })[0];
        const caseId = row.transfer_case_id as string;
        expect(caseOf(caseId)).toMatchObject({ origin: 'judgment', origin_id: JUDGMENT });
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: 'Gamma is disbanding.' });
        expect(tracker({ id: res.sanctionId })[0]).toMatchObject({ state: 'refused', answered_reason: T.TRANSFER_DECLINED_BY_UNIT });
        expect(caseOf(caseId)).toMatchObject({ outcome: 'declined', outcome_reason: 'Gamma is disbanding.' });
    });
});

describe('the v15 names, routed', () => {
    it('v15\'s second call (hr:create_application INTERNAL_TRANSFER) answers the open transfer, filing no twin', async () => {
        const { createHRApplication } = await import('../lib/db/hr');
        const { caseId } = await request();
        const before = rows('hr_applications').length;
        const made = await createHRApplication({
            name: 'Member 20', rsiHandle: 'handle20', referral: 'INTERNAL_TRANSFER', notes: 'x', userId: U.subject, assignedRecruiterId: null,
            user: { id: U.subject, permissions: [], rsiHandle: 'handle20' },
        } as never, ORG);
        expect(made).toEqual({ id: caseId });
        expect(rows('hr_applications')).toHaveLength(before);
    });
});
