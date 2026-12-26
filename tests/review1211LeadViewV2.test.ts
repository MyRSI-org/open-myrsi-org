// Drives the REAL reads and writers over the row store (the repo's supabase mock, as tests/review1211LeadView.test.ts). Each
// HOLD probe passes while the property holds; it guards a case the fix's own tests do not name.
//
//   HOLD 1  A joining lead with no People Ops permission, on the case's access list read-only, reads the transfer in full
//           (canWrite false): the full read carries `leadStage`, the file offers exactly their own two acts (no Close, no
//           People Ops answer), and the one press it sends is filed as the lead's. The access list is the one non-caseworker
//           road to a full read, and the lead branch is the one decisionsFor branch that offers acts without write.
//   HOLD 2  A decline in flight (a stage answered `declined` on a case still open): no `leadStage` on any full read, and the
//           other lead's lead view shows the stage declined with nothing open, no due date, no comments and no reason.
//   HOLD 3  The full answer's keys for a reader who leads neither unit are exactly as before the fix (no `leadStage` key),
//           and for the live lead only `leadStage` is added: no lead-view key (no `losingComments`, no `answers`) rides it.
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
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { decisionsFor, transferLeadAnswer } = await import('../components/views/peopleOps/caseFile/caseFileModel');
const { permissionSatisfied } = await import('../lib/permissionImplications');

const UNIT = { squad: 101, gamma: 102 } as const;
const REASON = 'I fly with Gamma now.';
const COMMENTS = 'Good pilot, sorry to lose them.';
const DECLINE_WHY = 'Mid-deployment, ask again in a month.';
const as = (userId: number, permissions: string[] = []) => ({ userId, permissions });
const caseOf = (id: string) => rows('hr_applications', { id })[0];
const requestOf = (id: string) => rows('hr_transfer_requests', { case_id: id })[0];
/** The full answer's keys before the fix round (PeopleCaseAnswer's full arm, CaseFileExtras without `leadStage`). */
const FULL_KEYS = ['accessList', 'appealId', 'canWrite', 'caseFile', 'courtRef', 'decide', 'entries', 'entriesMeta', 'entriesNext', 'recused', 'recusedComplete', 'trackId', 'view'];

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

describe('HOLD 1: a read-only access-list joining lead in full answers their own stage, and nothing else', () => {
    it('full with canWrite false, `leadStage` gaining, exactly Endorse and Decline, and the one press is the lead\'s', async () => {
        const caseId = await request();
        await endorseLosing(caseId);
        W.db.tables.hr_case_access.push({ id: 951, organization_id: ORG, case_id: caseId, user_id: U.other, can_write: false, removed_at: null });
        const viewer = as(U.other);
        expect((await readCaseAccess(ORG, caseId, viewer))?.access).toMatchObject({ level: 'full', canWrite: false });
        const r = await readPeopleCase(ORG, viewer, caseId);
        expect(r?.view).toBe('full');
        if (r?.view !== 'full') return;
        expect(r.canWrite).toBe(false);
        expect(r.leadStage).toBe('gaining');
        const acts = decisionsFor({
            kind: 'transfer', outcome: null, ladderStage: String(caseOf(caseId).ladder_stage), canWrite: r.canWrite,
            can: (p: string) => permissionSatisfied(viewer.permissions, p), leadStage: r.leadStage,
        }).map((d) => d.key);
        expect(acts).toEqual(['transfer_lead_endorse', 'transfer_lead_decline']);
        await T.answerTransferStage(ORG, viewer, transferLeadAnswer(caseId, 'gaining', 'approved', '') as never);
        expect(requestOf(caseId)).toMatchObject({ gaining_answer: 'approved', gaining_by: U.other, gaining_by_hr: false });
        // The stage moved on: no stage of theirs is open, so the next read carries no `leadStage` and the file offers nothing.
        const after = await readPeopleCase(ORG, viewer, caseId);
        expect(after?.view === 'full' && 'leadStage' in after).toBe(false);
    });
});

describe('HOLD 2: a decline in flight opens no stage to anyone, and its reason reaches no lead', () => {
    it('no `leadStage` on a full read; the other lead\'s view shows the stage declined, nothing open, no comments, no reason', async () => {
        const caseId = await request();
        // A losing-stage decline written to the request, its case not yet declined.
        Object.assign(requestOf(caseId), { losing_answer: 'declined', losing_reason: DECLINE_WHY, losing_by: U.lead, losing_by_hr: false });
        expect(caseOf(caseId).outcome).toBeNull();
        // The joining lead as a full reader (a caseworker on a Routine transfer): nothing of theirs is open.
        const full = await readPeopleCase(ORG, as(U.other, ['hr:recruiter']), caseId);
        expect(full?.view).toBe('full');
        expect(full?.view === 'full' && 'leadStage' in full).toBe(false);
        // The same lead with no People Ops permission: the lead view, the decline said as a state alone.
        const lead = await readPeopleCase(ORG, as(U.other), caseId);
        expect(lead?.view).toBe('lead');
        if (lead?.view !== 'lead') return;
        expect(lead.lead).toMatchObject({ answers: null, dueAt: null, losingComments: null, stages: { losing: 'declined', gaining: 'waiting', peopleOps: 'not_yet' } });
        expect(JSON.stringify(lead)).not.toContain(DECLINE_WHY);
        // The losing lead (recused caseworker) reads the same shape: nothing open, no reason echoed back.
        const losing = await readPeopleCase(ORG, as(U.lead, ['hr:recruiter']), caseId);
        expect(losing?.view).toBe('lead');
        expect(JSON.stringify(losing)).not.toContain(DECLINE_WHY);
    });
});

describe('HOLD 3: the full answer gains `leadStage` for the live lead alone, and nothing of the lead view rides it', () => {
    it('People Ops who leads neither unit: the full answer\'s keys are exactly the pre-fix set', async () => {
        const caseId = await request();
        const r = await readPeopleCase(ORG, as(U.owner, ['hr:manager', 'hr:recruiter']), caseId);
        expect(r?.view).toBe('full');
        expect(Object.keys(r ?? {}).sort()).toEqual(FULL_KEYS);
    });

    it('the live joining lead in full: the pre-fix set plus `leadStage` only; no `answers`, `losingComments` or `lead`', async () => {
        const caseId = await request();
        await endorseLosing(caseId);
        const r = await readPeopleCase(ORG, as(U.other, ['hr:recruiter']), caseId);
        expect(r?.view).toBe('full');
        expect(Object.keys(r ?? {}).sort()).toEqual([...FULL_KEYS, 'leadStage'].sort());
    });
});
