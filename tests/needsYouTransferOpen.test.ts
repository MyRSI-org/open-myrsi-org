// A unit lead's transfer row on Action required opens its case beside Endorse transfer and Decline. Since ("if the case file
// requires my action I shouldn't be recused. Or I should be given a limited view") the case answers every lead of an open stage
// (the lead view, lib/db/peopleOpsReads/transferAnswer.ts readTransferLeadView; or their full read), so people_needs_you marks
// EVERY row it sent the transfer's facts for (`opensCase`): the facts are read only for the stage's live lead, and that lead is
// exactly who the lead view answers. No read of its own, so nothing to fail. Home's read (marks off) marks nothing. A stage row
// the viewer does not answer (no facts) and every other owed row carry no mark. Driven over the row store (the real query
// chain), as tests/transferStageAnswer.test.ts.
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
const { ROLE, rows } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { readCaseAccess } = await import('../lib/db/caseAccess');

/** The subject's squad is led by U.lead (the losing lead: in the subject's chain of command); GAMMA by U.other. */
const UNIT = { gamma: 102 } as const;
const as = (userId: number, permissions: string[] = []) => ({ userId, permissions });
const caseOf = (id: string) => rows('hr_applications', { id })[0];
const userOf = (id: number) => rows('users', { id, organization_id: ORG })[0];

beforeEach(() => {
    resetSanctionsWorld();
    const t = W.db.tables;
    t.units = [...t.units, { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' }];
    t.hr_transfer_requests = [];
    t.personnel_positions = [];
    t.user_hr_position_history = [];
    t.notifications = [];
});

/** The viewer's own open stage row naming the case (as notify() writes it; notify is captured here). */
function owe(userId: number, caseId: string, id = 1): void {
    W.db.tables.notifications.push({
        id, organization_id: ORG, user_id: userId, kind: 'action', resolved_at: null, source: T.TRANSFER_STAGE_SOURCE, source_id: caseId,
        type: 'hr_transfer_stage', title: 'A transfer needs your answer', link: '?view=people-ops&page=needs-you', created_at: '2026-12-01T00:00:00.000Z',
    });
}

/** A member's transfer to Gamma, its losing stage approved: the gaining stage is U.other's to answer now, and owed to them. */
async function atGaining(): Promise<string> {
    const { caseId } = await T.requestTransfer(ORG, as(U.subject), { toUnitId: UNIT.gamma, reason: 'I fly with Gamma now.' });
    await T.answerTransferStage(ORG, as(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
    owe(U.other, caseId);
    return caseId;
}

/** The viewer's one owed row as people_needs_you sends it. */
async function rowFor(viewer: { userId: number; permissions: string[] }) {
    const n = await readNeedsYou(ORG, viewer);
    expect(n.owed.rows).toHaveLength(1);
    return n.owed.rows[0];
}

/** What the case page answers this viewer by the case's id (null: the ONE 404). */
const pageView = async (viewer: { userId: number; permissions: string[] }, caseId: string) => (await readPeopleCase(ORG, viewer, caseId))?.view ?? null;

describe('every row a lead answers is marked, and the case page opens it for them', () => {
    it('a lead on no reader path (no People Ops permission, not on its list): marked; the case page answers the lead view', async () => {
        const caseId = await atGaining();
        expect((await readCaseAccess(ORG, caseId, as(U.other)))?.access.level).toBe('none');
        const r = await rowFor(as(U.other));
        expect(r.transfer).toMatchObject({ stage: 'gaining' });
        expect(r.opensCase).toBe(true);
        expect(await pageView(as(U.other), caseId)).toBe('lead');
    });

    it('a recused lead (the losing lead, in the subject\'s chain of command): marked; the lead view, not the withheld row', async () => {
        const { caseId } = await T.requestTransfer(ORG, as(U.subject), { toUnitId: UNIT.gamma, reason: 'I fly with Gamma now.' });
        owe(U.lead, caseId);
        const losing = as(U.lead, ['hr:recruiter']);
        expect((await readCaseAccess(ORG, caseId, losing))?.access).toMatchObject({ level: 'withheld', why: 'recused' });
        const r = await rowFor(losing);
        expect(r.transfer).toMatchObject({ stage: 'losing' });
        expect(r.opensCase).toBe(true);
        expect(await pageView(losing, caseId)).toBe('lead');
    });

    it('a lead who gave a statement on it, and a Sealed transfer withheld from a caseworker lead: marked, the lead view', async () => {
        const caseId = await atGaining();
        W.db.tables.hr_application_logs.push({
            id: 'log-statement', organization_id: ORG, application_id: caseId, user_id: U.other, action_type: 'entry', message: 'What I saw.',
            entry_kind: 'statement', internal: true, statement_by_user_id: U.other, named_user_ids: null, link_source: null, link_id: null,
            edited_at: null, created_at: '2026-12-02T00:00:00.000Z',
        });
        const gaining = as(U.other, ['hr:recruiter']);
        expect((await rowFor(gaining)).opensCase).toBe(true);
        expect(await pageView(gaining, caseId)).toBe('lead');
        W.db.tables.hr_application_logs = W.db.tables.hr_application_logs.filter((l) => l.id !== 'log-statement');
        caseOf(caseId).sensitivity = 'sealed';
        expect((await rowFor(gaining)).opensCase).toBe(true);
        expect(await pageView(gaining, caseId)).toBe('lead');
    });

    it('a caseworker lead who reads it in full keeps the full file; one who reads only its row (Restricted) gets the lead view', async () => {
        const caseId = await atGaining();
        const viewer = as(U.other, ['hr:recruiter']);
        expect((await rowFor(viewer)).opensCase).toBe(true);
        expect(await pageView(viewer, caseId)).toBe('full');
        caseOf(caseId).sensitivity = 'restricted';
        expect((await rowFor(viewer)).opensCase).toBe(true);
        expect(await pageView(viewer, caseId)).toBe('lead');
    });

    it('the mark reads nothing of its own: no case or access read beyond the facts\' own', async () => {
        await atGaining();
        W.db.calls.length = 0;
        await readNeedsYou(ORG, as(U.other));
        const marked = W.db.calls.map((c) => c.table);
        W.db.calls.length = 0;
        await readNeedsYou(ORG, as(U.other), Date.now(), { marks: false });
        expect(marked).toEqual(W.db.calls.map((c) => c.table));
        expect(marked.some((t) => t === 'hr_case_access' || t === 'hr_case_glass')).toBe(false);
    });
});

describe('no mark where no facts were sent', () => {
    it('a stage row they do not answer, and every other owed row, carry none', async () => {
        const caseId = await atGaining();
        // U.worker holds a stage row on the same case but leads neither unit: no facts, no mark, whatever they may read.
        owe(U.worker, caseId, 3);
        const other = await rowFor(as(U.worker, ['hr:recruiter']));
        expect(other.transfer).toBeUndefined();
        expect(Object.keys(other).sort()).toEqual(['createdAt', 'id', 'link', 'source', 'sourceId', 'title', 'type']);
        expect(await pageView(as(U.worker), caseId)).toBeNull();
    });

    it('a Client or a departed lead: no facts, so no answer, no mark, and the case page the ONE 404', async () => {
        const caseId = await atGaining();
        userOf(U.other).role_id = ROLE.client;
        expect(await rowFor(as(U.other))).not.toHaveProperty('opensCase');
        expect(await pageView(as(U.other), caseId)).toBeNull();
        userOf(U.other).role_id = ROLE.member;
        userOf(U.other).departed_at = '2026-12-05T00:00:00.000Z';
        expect(await rowFor(as(U.other))).not.toHaveProperty('opensCase');
        expect(await pageView(as(U.other), caseId)).toBeNull();
    });

    it('Home\'s read (marks off) marks nothing; the page\'s read of the same rows does', async () => {
        await atGaining();
        const n = await readNeedsYou(ORG, as(U.other, ['hr:recruiter']), Date.now(), { marks: false });
        expect(n.owed.rows).toHaveLength(1);
        expect(n.owed.rows[0].transfer).toMatchObject({ stage: 'gaining' });
        expect(n.owed.rows[0]).not.toHaveProperty('opensCase');
        expect((await rowFor(as(U.other, ['hr:recruiter']))).opensCase).toBe(true);
    });

    it('a band\'s own read failing still refuses: the owed rows themselves are strict', async () => {
        await atGaining();
        W.db.fail = (c) => (c.table === 'notifications' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        await expect(readNeedsYou(ORG, as(U.other, ['hr:recruiter']))).rejects.toThrow();
    });
});
