// Review 1211, the lead view (readTransferLeadView, readPeopleCase's `lead`) and the endorse commit (b1783a10a), attacked on
// the REAL reads and writers over the row store (the repo's supabase mock, as tests/transferLeadView.test.ts). Each FIXED
// probe holds the fix; each HOLD probe passes while the property holds.
//
//         People Ops' acts: a caseworker lead (hr:recruiter) got no Endorse transfer on their own open stage (only Close),
//         and an hr:manager lead's Endorse went through hr:answer_transfer_for_lead, which asked them for "the reason you are
//         answering for their lead" and filed it as People Ops over the lead (`*_by_hr` true), so the joining lead never
//         read a losing lead's words. Fixed: the full read carries `leadStage` and the file offers the lead's own acts.
//   HOLD  The blank losing-stage endorsement is refused exactly there with nothing written; the gaining stage, People Ops for
//         a lead and a proposer's stage are unchanged; a non-lead's answers are the same as before (withheld by id, none).
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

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

const { W, ORG, U, resetSanctionsWorld } = await import('./fixtures/sanctionsWorld');
const { rows } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { readTransferStageFacts } = await import('../lib/db/peopleOpsReads/transferAnswer');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { decisionsFor, transferLeadAnswer } = await import('../components/views/peopleOps/caseFile/caseFileModel');
type TransferLeadStage = import('../lib/peopleOpsReads').TransferLeadStage;
const { permissionSatisfied } = await import('../lib/permissionImplications');

const UNIT = { squad: 101, gamma: 102 } as const;
const REASON = 'I fly with Gamma now.';
const COMMENTS = 'Good pilot, sorry to lose them.';
const as = (userId: number, permissions: string[] = []) => ({ userId, permissions });
const caseOf = (id: string) => rows('hr_applications', { id })[0];
const requestOf = (id: string) => rows('hr_transfer_requests', { case_id: id })[0];

beforeEach(() => {
    resetSanctionsWorld();
    const t = W.db.tables;
    t.units = [
        ...t.units.map((u) => (u.id === UNIT.squad ? { ...u, name: 'Squad' } : u)),
        { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' },
    ];
    t.hr_transfer_requests = [];
    t.personnel_positions = [];
    t.user_hr_position_history = [];
    t.notifications = [];
    t.settings = [];
});

const request = async (): Promise<string> => (await T.requestTransfer(ORG, as(U.subject), { toUnitId: UNIT.gamma, reason: REASON })).caseId;
const endorseLosing = (caseId: string) => T.answerTransferStage(ORG, as(U.lead), { caseId, answer: 'approved', reason: COMMENTS, stage: 'losing' });
const transferActs = (permissions: string[], canWrite: boolean, ladderStage: string) => decisionsFor({
    kind: 'transfer', outcome: null, ladderStage, canWrite, can: (p: string) => permissionSatisfied(permissions, p),
}).map((d) => d.key);

// The full read carries `leadStage` (readTransferLeadStage, the lead view's one rule), and the full file offers that lead
// their own Endorse transfer and Decline (hr:answer_transfer_stage, the stage shown) in place of People Ops' answer over a
// lead. Each probe drives the real read, the real decisionsFor with what the read carried, and the real writer with exactly
// the payload the file sends (transferLeadAnswer).
describe('A live lead who reads in full answers their own stage as its lead', () => {
    const leadActs = (permissions: string[], canWrite: boolean, ladderStage: string, leadStage: TransferLeadStage | undefined) => decisionsFor({
        kind: 'transfer', outcome: null, ladderStage, canWrite, can: (p: string) => permissionSatisfied(permissions, p), leadStage: leadStage ?? null,
    }).map((d) => d.key);

    it('the joining lead as a caseworker (hr:recruiter, Routine): full, `leadStage` gaining; Endorse transfer and Decline as the lead, beside Close', async () => {
        const caseId = await request();
        await endorseLosing(caseId);
        const viewer = as(U.other, ['hr:recruiter']);
        const r = await readPeopleCase(ORG, viewer, caseId);
        expect(r?.view).toBe('full');
        if (r?.view !== 'full') return;
        // Their own stage is open: Action required sends them its facts (so its Open lands here), and the full read says so.
        expect((await readTransferStageFacts(ORG, U.other, [caseId])).get(caseId)?.stage).toBe('gaining');
        expect(r.leadStage).toBe('gaining');
        const acts = leadActs(viewer.permissions, r.canWrite, String(caseOf(caseId).ladder_stage), r.leadStage);
        expect(acts).toEqual(['transfer_lead_endorse', 'transfer_lead_decline', 'close']);
        // The one press the file sends answers the stage as its lead.
        await T.answerTransferStage(ORG, viewer, transferLeadAnswer(caseId, 'gaining', 'approved', '') as never);
        expect(requestOf(caseId)).toMatchObject({ gaining_answer: 'approved', gaining_by: U.other, gaining_by_hr: false });
    });

    it('the joining lead as hr:manager: never offered People Ops\' answer over their own lead; their Endorse needs no reason and is filed as the lead\'s', async () => {
        const caseId = await request();
        await endorseLosing(caseId);
        const viewer = as(U.other, ['hr:manager']);
        const r = await readPeopleCase(ORG, viewer, caseId);
        expect(r?.view).toBe('full');
        if (r?.view !== 'full') return;
        expect(r.leadStage).toBe('gaining');
        const acts = leadActs(viewer.permissions, r.canWrite, String(caseOf(caseId).ladder_stage), r.leadStage);
        expect(acts).not.toContain('transfer_approve');
        expect(acts).not.toContain('transfer_decline');
        expect(acts).toEqual(expect.arrayContaining(['transfer_lead_endorse', 'transfer_lead_decline']));
        await T.answerTransferStage(ORG, viewer, transferLeadAnswer(caseId, 'gaining', 'approved', '') as never);
        expect(requestOf(caseId)).toMatchObject({ gaining_answer: 'approved', gaining_by: U.other, gaining_by_hr: false });
        const line = rows('hr_application_logs', { application_id: caseId }).map((l) => String(l.message)).find((m) => m.startsWith('Gaining unit'));
        expect(line).not.toContain('for its lead');
    });

    it('the losing lead in full (an override lifted their recusal, hr:manager): their comments go in as the lead\'s, and the joining lead reads them', async () => {
        const caseId = await request();
        const viewer = as(U.lead, ['hr:manager', 'hr:case:override_recusal']);
        W.db.tables.hr_case_overrides = [{ id: 'ov-lv1', organization_id: ORG, case_id: caseId, user_id: U.lead }];
        expect((await readCaseAccess(ORG, caseId, viewer))?.access.level).toBe('full');
        const r = await readPeopleCase(ORG, viewer, caseId);
        expect(r?.view).toBe('full');
        if (r?.view !== 'full') return;
        expect(r.leadStage).toBe('losing');
        expect(leadActs(viewer.permissions, r.canWrite, String(caseOf(caseId).ladder_stage), r.leadStage)).not.toContain('transfer_approve');
        // The losing stage asks for Comments: none is refused, as on Action required.
        await expect(T.answerTransferStage(ORG, viewer, transferLeadAnswer(caseId, 'losing', 'approved', '  ') as never)).rejects.toMatchObject({ clientCode: 'TRANSFER_COMMENTS' });
        await T.answerTransferStage(ORG, viewer, transferLeadAnswer(caseId, 'losing', 'approved', COMMENTS) as never);
        expect(requestOf(caseId)).toMatchObject({ losing_answer: 'approved', losing_by: U.lead, losing_by_hr: false });
        const joining = await readPeopleCase(ORG, as(U.other), caseId);
        expect(joining?.view).toBe('lead');
        if (joining?.view !== 'lead') return;
        expect(joining.lead.losingComments).toBe(COMMENTS);
        expect((await readTransferStageFacts(ORG, U.other, [caseId])).get(caseId)?.losingComments).toBe(COMMENTS);
    });

    it('People Ops who leads neither unit keeps People Ops\' acts (no `leadStage`); a lead whose stage is not open has none; a decided transfer none', async () => {
        const caseId = await request();
        const manager = as(U.owner, ['hr:manager', 'hr:recruiter']);
        const r = await readPeopleCase(ORG, manager, caseId);
        expect(r?.view).toBe('full');
        if (r?.view !== 'full') return;
        expect('leadStage' in r).toBe(false);
        expect(transferActs(manager.permissions, r.canWrite, String(caseOf(caseId).ladder_stage))).toEqual(['transfer_approve', 'transfer_decline', 'close']);
        // The joining lead in full while the losing unit answers: nothing of theirs is open.
        const joining = await readPeopleCase(ORG, as(U.other, ['hr:recruiter']), caseId);
        expect(joining?.view === 'full' && 'leadStage' in joining).toBe(false);
        caseOf(caseId).outcome = 'posted';
        const decided = await readPeopleCase(ORG, as(U.other, ['hr:recruiter']), caseId);
        expect(decided?.view === 'full' && 'leadStage' in decided).toBe(false);
    });
});

describe('HOLD: the endorse commit\'s refusal and its neighbours', () => {
    it('a blank or whitespace losing-stage endorsement by its lead is 400 TRANSFER_COMMENTS with nothing written; the stage stays open', async () => {
        const caseId = await request();
        const before = JSON.stringify({ req: requestOf(caseId), logs: rows('hr_application_logs', { application_id: caseId }).length, n: W.db.tables.notifications.length });
        for (const reason of [undefined, '', '   ']) {
            await expect(T.answerTransferStage(ORG, as(U.lead), { caseId, answer: 'approved', stage: 'losing', ...(reason === undefined ? {} : { reason }) }))
                .rejects.toMatchObject({ clientCode: 'TRANSFER_COMMENTS', httpStatus: 400 });
            await expect(T.answerTransferStage(ORG, as(U.lead), { caseId, answer: 'approved' })).rejects.toMatchObject({ clientCode: 'TRANSFER_COMMENTS' });
        }
        expect(JSON.stringify({ req: requestOf(caseId), logs: rows('hr_application_logs', { application_id: caseId }).length, n: W.db.tables.notifications.length })).toBe(before);
    });

    it('the other lead, a stale stage and a non-lead keep their own answers before the comments rule', async () => {
        const caseId = await request();
        await expect(T.answerTransferStage(ORG, as(U.other), { caseId, answer: 'approved' })).rejects.toMatchObject({ clientCode: 'TRANSFER_OTHER_LEAD' });
        await expect(T.answerTransferStage(ORG, as(U.lead), { caseId, answer: 'approved', stage: 'gaining' })).rejects.toMatchObject({ clientCode: 'TRANSFER_CHANGED' });
        await expect(T.answerTransferStage(ORG, as(U.worker), { caseId, answer: 'approved' })).rejects.toMatchObject({ clientCode: 'TRANSFER_NOT_FOUND' });
    });

    it('the gaining stage endorses with no words; People Ops for a leadless losing unit needs none; a lead\'s proposal answers its own stage', async () => {
        const caseId = await request();
        await endorseLosing(caseId);
        await T.answerTransferStage(ORG, as(U.other), { caseId, answer: 'approved', stage: 'gaining' });
        expect(requestOf(caseId)).toMatchObject({ gaining_answer: 'approved', gaining_reason: null });

        W.db.tables.hr_transfer_requests = [];
        caseOf(caseId).outcome = 'posted';
        const leadless = await request();
        W.db.tables.units = W.db.tables.units.map((u) => (u.id === UNIT.squad ? { ...u, leader_id: null } : u));
        await T.answerTransferForLead(ORG, as(U.owner, ['hr:manager']), { caseId: leadless, answer: 'approved' });
        expect(requestOf(leadless)).toMatchObject({ losing_answer: 'approved', losing_by_hr: true, losing_reason: null });
    });

    it('a non-lead reads exactly as before: withheld by id is the ONE null, none is null', async () => {
        const caseId = await request();
        caseOf(caseId).sensitivity = 'sealed';
        expect(await readPeopleCase(ORG, as(U.worker, ['hr:recruiter']), caseId)).toBeNull();
        expect(await readPeopleCase(ORG, as(U.glass), caseId)).toBeNull();
    });
});
