// The lead's call: a LEAD VIEW. `people_case` by a transfer's id answers `lead` (readPeopleCase,
// lib/db/peopleOpsReads/transferAnswer.ts readTransferLeadView) to the LIVE lead of the unit the member leaves or the unit
// they join, while the transfer is open, over any access short of full: a caseworker the chain of command recuses (either
// scope), a lead with no People Ops permission at all, a caseworker on a Restricted transfer. Recusal never caps it. A reader
// in full keeps the full file; a lead of neither unit, a lead who left or is a Client by role id, the member as their own
// unit's lead, a decided transfer and another org's case answer as before (the ONE 404). The view holds only what a lead acts
// on: never the log, a note, the owner, the tier, the access list, where the transfer came from, a decline's reason or anyone
// else's; the losing unit's comments go to the joining unit's lead alone, on the endorsed-by-their-lead rule. Driven over the
// row store (the real query chain), as tests/transferStageAnswer.test.ts.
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

const { W, ORG, OTHER_ORG, U, resetSanctionsWorld } = await import('./fixtures/sanctionsWorld');
const { ROLE, rows } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
const { readTransferLeadView } = await import('../lib/db/peopleOpsReads/transferAnswer');
const { readCaseAccess } = await import('../lib/db/caseAccess');
const { RECUSAL_SETTINGS_KEY } = await import('../lib/db/recusal');
const { TRANSFER_LEAD_STAGES } = await import('../lib/peopleOpsReads');

/** The subject's squad (101) is led by U.lead: the losing lead, in the subject's chain of command. GAMMA by U.other. */
const UNIT = { wing: 100, squad: 101, gamma: 102 } as const;
const REASON = 'I fly with Gamma now.';
const COMMENTS = 'Good pilot, sorry to lose them.';
const DECLINE_WHY = 'Mid-deployment, ask again in a month.';
const NOTE = 'Internal note only People Ops reads.';
const as = (userId: number, permissions: string[] = []) => ({ userId, permissions });
const caseOf = (id: string) => rows('hr_applications', { id })[0];
const requestOf = (id: string) => rows('hr_transfer_requests', { case_id: id })[0];
const userOf = (id: number) => rows('users', { id, organization_id: ORG })[0];
const unitRow = (id: number) => W.db.tables.units.find((u) => u.id === id) as Record<string, unknown>;
const setScope = (scope: 'chain' | 'direct') => {
    W.db.tables.settings = (W.db.tables.settings ?? []).filter((r) => r.key !== RECUSAL_SETTINGS_KEY);
    W.db.tables.settings.push({ organization_id: ORG, key: RECUSAL_SETTINGS_KEY, value: { scope } });
};

/** Exactly the lead view's keys (TransferLeadView), and the stages' three. */
const LEAD_KEYS = ['answers', 'caseId', 'dueAt', 'fromUnit', 'losingComments', 'member', 'stages', 'toUnit', 'why'];

beforeEach(() => {
    resetSanctionsWorld();
    const t = W.db.tables;
    t.units = [
        ...t.units.map((u) => (u.id === UNIT.squad ? { ...u, name: 'Squad' } : u.id === UNIT.wing ? { ...u, name: 'Wing' } : u)),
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
const read = (viewer: { userId: number; permissions: string[] }, caseId: string, org = ORG) => readPeopleCase(org, viewer, caseId);
async function leadOf(viewer: { userId: number; permissions: string[] }, caseId: string) {
    const r = await read(viewer, caseId);
    expect(r?.view).toBe('lead');
    if (r?.view !== 'lead') throw new Error('not the lead view');
    return r.lead;
}

describe('who gets the lead view: the live lead of either unit, over any access short of full', () => {
    it('the losing lead, a caseworker the chain of command recuses, under Whole chain: withheld by caseAccess, the lead view by the case', async () => {
        const caseId = await request();
        const viewer = as(U.lead, ['hr:recruiter']);
        const access = await readCaseAccess(ORG, caseId, viewer);
        expect(access?.access).toMatchObject({ level: 'withheld', why: 'recused' });
        const lead = await leadOf(viewer, caseId);
        expect(lead).toMatchObject({ caseId, member: { userId: U.subject }, fromUnit: 'Squad', toUnit: 'Gamma', answers: 'losing' });
    });

    it('the same lead under Direct lead only (they are the subject\'s direct lead): still recused, still the lead view', async () => {
        setScope('direct');
        const caseId = await request();
        const viewer = as(U.lead, ['hr:recruiter', 'hr:case:override_recusal']);
        expect((await readCaseAccess(ORG, caseId, viewer))?.access).toMatchObject({ level: 'withheld', why: 'recused' });
        expect((await leadOf(viewer, caseId)).answers).toBe('losing');
    });

    it('a lead with no People Ops permission at all (no reader path, caseAccess none): the lead view, on either side', async () => {
        const caseId = await request();
        expect((await readCaseAccess(ORG, caseId, as(U.other)))?.access.level).toBe('none');
        expect(await leadOf(as(U.other), caseId)).toMatchObject({ answers: null, stages: { losing: 'waiting', gaining: 'waiting', peopleOps: 'not_yet' } });
        expect((await leadOf(as(U.lead), caseId)).answers).toBe('losing');
    });

    it('a caseworker lead on a Restricted transfer (caseAccess row) gets the lead view, never the register row with its owner and tier', async () => {
        const caseId = await request();
        caseOf(caseId).sensitivity = 'restricted';
        const viewer = as(U.other, ['hr:recruiter']);
        expect((await readCaseAccess(ORG, caseId, viewer))?.access.level).toBe('row');
        expect((await read(viewer, caseId))?.view).toBe('lead');
    });

    it('a lead the case\'s own relations recuse (a statement giver) gets it too: recusal never caps the lead view', async () => {
        const caseId = await request();
        W.db.tables.hr_application_logs.push({
            id: 'log-statement', organization_id: ORG, application_id: caseId, user_id: U.other, action_type: 'entry', message: 'What I saw.',
            entry_kind: 'statement', internal: true, statement_by_user_id: U.other, named_user_ids: null, link_source: null, link_id: null,
            edited_at: null, created_at: '2026-12-02T00:00:00.000Z',
        });
        const viewer = as(U.other, ['hr:recruiter']);
        expect((await readCaseAccess(ORG, caseId, viewer))?.access.level).toBe('withheld');
        expect((await read(viewer, caseId))?.view).toBe('lead');
    });

    it('a reader in full keeps the full file: the joining lead holding hr:recruiter on a Routine transfer', async () => {
        const caseId = await request();
        expect((await read(as(U.other, ['hr:recruiter']), caseId))?.view).toBe('full');
    });

    // The full file tells a live lead which stage is theirs (`leadStage`, the lead view's rule, readAsLead), so it offers
    // their own answer, never People Ops' over a lead; absent for anyone else and once nothing of theirs is open.
    it('the full read carries `leadStage` exactly where the lead view would carry `answers`', async () => {
        const caseId = await request();
        const full = async (viewer: { userId: number; permissions: string[] }) => {
            const r = await read(viewer, caseId);
            expect(r?.view).toBe('full');
            return r?.view === 'full' ? r : null;
        };
        // The joining lead in full while the losing unit answers: nothing of theirs is open.
        expect(await full(as(U.other, ['hr:recruiter']))).not.toHaveProperty('leadStage');
        await endorseLosing(caseId);
        expect((await full(as(U.other, ['hr:recruiter'])))?.leadStage).toBe('gaining');
        // People Ops who leads neither unit: none.
        expect(await full(as(U.owner, ['hr:manager']))).not.toHaveProperty('leadStage');
        // A lead who left, or is the member, or a Client by role id, reads no stage of theirs (as the lead view).
        userOf(U.other).departed_at = '2026-12-05T00:00:00.000Z';
        const departed = await read(as(U.other, ['hr:recruiter']), caseId);
        expect(departed !== null && departed.view === 'full' && 'leadStage' in departed).toBe(false);
        userOf(U.other).departed_at = null;
        await T.answerTransferStage(ORG, as(U.other), { caseId, answer: 'approved', stage: 'gaining' });
        // At the post no lead answers: none.
        expect(await full(as(U.other, ['hr:recruiter']))).not.toHaveProperty('leadStage');
    });

    it('a new lead reads it once they lead the unit; the one they replaced reads it no longer', async () => {
        const caseId = await request();
        unitRow(UNIT.squad).leader_id = U.worker;
        expect(await read(as(U.lead), caseId)).toBeNull();
        expect((await leadOf(as(U.worker), caseId)).answers).toBe('losing');
    });
});

describe('who does not: everyone else answers exactly as before', () => {
    it('a lead of neither unit, with no reader path: the ONE 404', async () => {
        const caseId = await request();
        expect(await read(as(U.worker), caseId)).toBeNull();
        expect(await read(as(U.glass), caseId)).toBeNull();
    });

    it('a lead who left, or is on the Client role by id: none', async () => {
        const caseId = await request();
        userOf(U.other).departed_at = '2026-12-05T00:00:00.000Z';
        expect(await read(as(U.other), caseId)).toBeNull();
        expect(await readTransferLeadView(ORG, U.other, caseId)).toBeNull();
        userOf(U.other).departed_at = null;
        userOf(U.other).role_id = ROLE.client;
        expect(await read(as(U.other), caseId)).toBeNull();
        expect(await readTransferLeadView(ORG, U.other, caseId)).toBeNull();
        userOf(U.other).role_id = ROLE.member;
        expect((await read(as(U.other), caseId))?.view).toBe('lead');
    });

    it('the member as their own unit\'s lead counts as none: they read no lead view of their own transfer', async () => {
        const caseId = await request();
        unitRow(UNIT.gamma).leader_id = U.subject;
        expect(await readTransferLeadView(ORG, U.subject, caseId)).toBeNull();
        expect(await read(as(U.subject), caseId)).toBeNull();
        unitRow(UNIT.squad).leader_id = U.subject;
        expect(await readTransferLeadView(ORG, U.subject, caseId)).toBeNull();
    });

    it('a decided transfer gives a lead nothing new: the plain lead 404, the recused caseworker 404 by its id', async () => {
        const caseId = await request();
        await T.answerTransferStage(ORG, as(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' });
        expect(caseOf(caseId).outcome).toBe('declined');
        expect(await read(as(U.other), caseId)).toBeNull();
        expect(await read(as(U.lead), caseId)).toBeNull();
        expect(await read(as(U.lead, ['hr:recruiter']), caseId)).toBeNull();
        expect(await readTransferLeadView(ORG, U.other, caseId)).toBeNull();
    });

    it('another org: the case read from another org is the ONE 404, and its lead view none', async () => {
        const caseId = await request();
        expect(await read(as(U.other), caseId, OTHER_ORG)).toBeNull();
        expect(await readTransferLeadView(OTHER_ORG, U.other, caseId)).toBeNull();
        caseOf(caseId).organization_id = OTHER_ORG;
        expect(await read(as(U.other), caseId)).toBeNull();
    });

    it('a case that is no transfer answers as before (a lead of the subject\'s unit is still recused from their conduct case)', async () => {
        const { CASE } = await import('./fixtures/sanctionsWorld');
        expect(await read(as(U.lead), CASE.routine)).toBeNull();
        expect(await read(as(U.lead, ['hr:recruiter']), CASE.routine)).toBeNull();
    });

    it('named by a withheld row\'s handle, the recused caseworker still reads the withheld row (the handle names that row only)', async () => {
        const caseId = await request();
        const r = await readPeopleCase(ORG, as(U.lead, ['hr:recruiter']), caseId, null, Date.now(), 'handle');
        expect(r?.view).toBe('withheld');
    });

    it('it is no caseAccess level: the plain lead\'s caseAccess stays none, and the recused lead\'s withheld', async () => {
        const caseId = await request();
        await leadOf(as(U.other), caseId);
        expect((await readCaseAccess(ORG, caseId, as(U.other)))?.access.level).toBe('none');
        expect((await readCaseAccess(ORG, caseId, as(U.lead, ['hr:recruiter'])))?.access.level).toBe('withheld');
    });
});

describe('what it holds: only what a lead acts on', () => {
    it('exactly its keys; the member\'s reason, both units, each stage, the open stage\'s due date and the stage they answer', async () => {
        const caseId = await request();
        const lead = await leadOf(as(U.lead), caseId);
        expect(Object.keys(lead).sort()).toEqual(LEAD_KEYS);
        expect(Object.keys(lead.stages).sort()).toEqual(['gaining', 'losing', 'peopleOps']);
        expect(Object.keys(lead.member).sort()).toEqual(['handle', 'name', 'userId']);
        expect(lead).toMatchObject({ why: REASON, losingComments: null, answers: 'losing' });
        expect(lead.dueAt).not.toBeNull();
        expect(lead.dueAt).toBe(caseOf(caseId).stage_due_at);
        expect(TRANSFER_LEAD_STAGES).toContain(lead.answers);
    });

    it('never the log, a note, the owner, the tier, the access list, the origin or anyone\'s reason', async () => {
        const caseId = await request();
        const c = caseOf(caseId);
        c.assigned_recruiter_id = U.owner;
        c.sensitivity = 'restricted';
        c.origin = 'judgment';
        c.origin_id = '00000000-0000-4000-8000-0000000000aa';
        c.notes = NOTE;
        W.db.tables.hr_application_logs.push({
            id: 'log-note', organization_id: ORG, application_id: caseId, user_id: U.owner, action_type: 'entry', message: NOTE,
            entry_kind: 'note', internal: true, statement_by_user_id: null, named_user_ids: null, link_source: null, link_id: null,
            edited_at: null, created_at: '2026-12-02T00:00:00.000Z',
        });
        W.db.tables.hr_case_access.push({ id: 901, organization_id: ORG, case_id: caseId, user_id: U.worker, can_write: true, removed_at: null });
        // A decline's reason on the request while its case is still open (the decline in flight).
        Object.assign(requestOf(caseId), { losing_answer: 'declined', losing_reason: DECLINE_WHY, losing_by: U.lead, losing_by_hr: false });
        const r = await read(as(U.other, ['hr:recruiter']), caseId);
        expect(r?.view).toBe('lead');
        const text = JSON.stringify(r);
        for (const never of [NOTE, DECLINE_WHY, 'judgment', '0000000000aa', 'restricted', 'entries', 'accessList', 'ownerId', 'sensitivity', 'tier', 'origin', 'recused', 'outcome']) {
            expect(text, never).not.toContain(never);
        }
        expect(text).not.toContain(`"userId":${U.owner}`);
        expect(text).not.toContain(`"userId":${U.worker}`);
        if (r?.view !== 'lead') return;
        // Not from a self request any more: no reason of the member's (the origin itself is never said).
        expect(r.lead.why).toBeNull();
        expect(r.lead).toMatchObject({ stages: { losing: 'declined', gaining: 'waiting', peopleOps: 'not_yet' }, answers: null, dueAt: null, losingComments: null });
    });

    it('a member with no unit: no losing stage; the joining lead answers first', async () => {
        userOf(U.subject).unit_id = null;
        const caseId = await request();
        const lead = await leadOf(as(U.other), caseId);
        expect(lead).toMatchObject({ fromUnit: null, toUnit: 'Gamma', answers: 'gaining', stages: { losing: 'none', gaining: 'waiting', peopleOps: 'not_yet' } });
        expect(await read(as(U.lead), caseId)).toBeNull();
    });

    it('the stages move: each lead answers only their own open stage; at the post nobody does and there is no lead due date', async () => {
        const caseId = await request();
        expect((await leadOf(as(U.other), caseId)).answers).toBeNull();
        await endorseLosing(caseId);
        const losing = await leadOf(as(U.lead), caseId);
        expect(losing).toMatchObject({ answers: null, stages: { losing: 'endorsed', gaining: 'waiting', peopleOps: 'not_yet' } });
        const gaining = await leadOf(as(U.other), caseId);
        expect(gaining).toMatchObject({ answers: 'gaining', stages: { losing: 'endorsed', gaining: 'waiting' } });
        expect(gaining.dueAt).toBe(caseOf(caseId).stage_due_at);
        await T.answerTransferStage(ORG, as(U.other), { caseId, answer: 'approved', stage: 'gaining' });
        for (const viewer of [U.lead, U.other]) {
            expect(await leadOf(as(viewer), caseId)).toMatchObject({ answers: null, dueAt: null, stages: { losing: 'endorsed', gaining: 'endorsed', peopleOps: 'waiting' } });
        }
    });
});

describe('the losing unit\'s comments: to the joining unit\'s lead alone, only where their lead endorsed it themself', () => {
    it('the joining lead reads them; the losing lead, who wrote them, reads none on their view', async () => {
        const caseId = await request();
        await endorseLosing(caseId);
        expect((await leadOf(as(U.other), caseId)).losingComments).toBe(COMMENTS);
        expect((await leadOf(as(U.lead), caseId)).losingComments).toBeNull();
        expect((await leadOf(as(U.lead, ['hr:recruiter']), caseId)).losingComments).toBeNull();
    });

    it('still theirs at the post, after the joining stage is answered', async () => {
        const caseId = await request();
        await endorseLosing(caseId);
        await T.answerTransferStage(ORG, as(U.other), { caseId, answer: 'approved', stage: 'gaining' });
        expect((await leadOf(as(U.other), caseId)).losingComments).toBe(COMMENTS);
    });

    it('never People Ops\' reason answering over a lead', async () => {
        const caseId = await request();
        await T.answerTransferForLead(ORG, as(U.owner, ['hr:manager']), { caseId, answer: 'approved', reason: 'People Ops answered over the lead.' });
        expect(requestOf(caseId).losing_by_hr).toBe(true);
        const lead = await leadOf(as(U.other), caseId);
        expect(lead.losingComments).toBeNull();
        expect(JSON.stringify(lead)).not.toContain('People Ops answered');
    });

    it('never a proposer\'s own stage (origin lead, answered at opening)', async () => {
        const { caseId } = await T.proposeTransfer(ORG, as(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'They asked me to move them.' });
        expect(requestOf(caseId).losing_answer).toBe('approved');
        const lead = await leadOf(as(U.other), caseId);
        expect(lead).toMatchObject({ losingComments: null, why: null, answers: 'gaining' });
        expect(JSON.stringify(lead)).not.toContain('They asked me');
    });

    it('the comments\' column is read only for the joining lead', async () => {
        const caseId = await request();
        await endorseLosing(caseId);
        W.db.calls.length = 0;
        await leadOf(as(U.lead), caseId);
        expect(W.db.calls.some((c) => c.table === 'hr_transfer_requests' && String(c.columns).includes('losing_reason'))).toBe(false);
        await leadOf(as(U.other), caseId);
        expect(W.db.calls.some((c) => c.table === 'hr_transfer_requests' && String(c.columns).includes('losing_reason'))).toBe(true);
    });
});

describe('how it reads: explicit columns, org-scoped, strict', () => {
    it('every read the lead view makes names its columns and the org', async () => {
        const caseId = await request();
        await endorseLosing(caseId);
        W.db.calls.length = 0;
        await readTransferLeadView(ORG, U.other, caseId, { departed: false, isClient: false });
        const reads = W.db.calls.filter((c) => c.verb === 'select');
        expect(reads.length).toBeGreaterThan(0);
        for (const c of reads) {
            expect(String(c.columns), c.table).not.toContain('*');
            expect(c.preds, c.table).toEqual(expect.arrayContaining([{ op: 'eq', col: 'organization_id', val: ORG }]));
        }
    });

    it('a read that fails refuses the answer: never a 404 or a lead view on a read that could not tell', async () => {
        const caseId = await request();
        for (const table of ['hr_transfer_requests', 'units', 'hr_application_logs']) {
            W.db.fail = (c) => (c.table === table && c.verb === 'select' ? { code: '57014', message: 'timeout' } : null);
            await expect(read(as(U.other), caseId), table).rejects.toThrow();
            W.db.fail = () => null;
        }
    });
});
