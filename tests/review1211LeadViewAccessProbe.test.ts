// Paths the build's own tests do not drive.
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
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');

const UNIT = { wing: 100, squad: 101, gamma: 102 } as const;
const REASON = 'I fly with Gamma now.';
const COMMENTS = 'Good pilot, sorry to lose them.';
const as = (userId: number, permissions: string[] = []) => ({ userId, permissions });
const caseOf = (id: string) => rows('hr_applications', { id })[0];
const unitRow = (id: number) => W.db.tables.units.find((u) => u.id === id) as Record<string, unknown>;
const userOf = (id: number) => rows('users', { id, organization_id: ORG })[0];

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

describe('probe: a lead above the unit (the wing) is no lead of the transfer', () => {
    it('the wing lead, a recused caseworker, reads the ONE 404 by id; the plain wing lead too', async () => {
        unitRow(UNIT.wing).leader_id = U.worker;
        const caseId = await request();
        expect((await readCaseAccess(ORG, caseId, as(U.worker, ['hr:recruiter'])))?.access.level).toBe('withheld');
        expect(await readPeopleCase(ORG, as(U.worker, ['hr:recruiter']), caseId)).toBeNull();
        expect(await readPeopleCase(ORG, as(U.worker), caseId)).toBeNull();
    });
});

describe('probe: Sealed transfer', () => {
    it('a plain joining lead reads the lead view of a Sealed transfer (the brief allows it: no tier in it)', async () => {
        const caseId = await request();
        caseOf(caseId).sensitivity = 'sealed';
        const r = await readPeopleCase(ORG, as(U.other), caseId);
        expect(r?.view).toBe('lead');
        expect(JSON.stringify(r)).not.toContain('sealed');
    });
});

describe('probe: the losing lead never reads the comments, even after leading the joining unit stops', () => {
    it('a losing lead replaced after endorsing: the new losing lead reads no comments', async () => {
        const caseId = await request();
        await T.answerTransferStage(ORG, as(U.lead), { caseId, answer: 'approved', reason: COMMENTS, stage: 'losing' });
        unitRow(UNIT.squad).leader_id = U.worker;
        const r = await readPeopleCase(ORG, as(U.worker), caseId);
        expect(r?.view).toBe('lead');
        expect(JSON.stringify(r)).not.toContain(COMMENTS);
        // The member, reading their own transfer, never.
        expect(await readPeopleCase(ORG, as(U.subject, ['hr:recruiter', 'hr:case:override_recusal', 'hr:case:break_glass']), caseId)).toBeNull();
    });
});

// FIXED: a stage with no live lead is People Ops' (transfers.ts ownerOf: leadOf null), and the lead view carries only
// `waiting`, so the joining lead's step and Now box once said "Waiting on the lead of Squad." for a lead who does not exist
// (no leader_id, or one who left, is a Client by role id, or is the member). A lead stage is now said in its unit's voice
// ("Waiting on Squad's answer."), true whoever answers for the unit.
describe('probe: where it stands when the losing unit has no live lead (People Ops owes the stage)', () => {
    it('the joining lead is not told it waits on a lead the unit does not have (no leader_id)', async () => {
        unitRow(UNIT.squad).leader_id = null;
        const caseId = await request();
        const r = await readPeopleCase(ORG, as(U.other), caseId);
        if (r?.view !== 'lead') throw new Error('no lead view');
        const { leadStepsOf } = await import('../components/views/peopleOps/caseFile/transferLeadModel');
        const line = leadStepsOf(r.lead, Date.now())[0].line;
        expect(line).not.toBe('Waiting on the lead of Squad.');
        expect(line).toBe("Waiting on Squad's answer.");
    });

    it('nor when the losing unit\'s lead has left', async () => {
        const caseId = await request();
        userOf(U.lead).departed_at = '2026-12-05T00:00:00.000Z';
        const r = await readPeopleCase(ORG, as(U.other), caseId);
        if (r?.view !== 'lead') throw new Error('no lead view');
        const { leadStepsOf, leadNowOf } = await import('../components/views/peopleOps/caseFile/transferLeadModel');
        const steps = leadStepsOf(r.lead, Date.now());
        const prefix = leadNowOf(r.lead, steps).prefix;
        expect(prefix).not.toBe('Waiting on the lead of Squad');
        expect(prefix).toBe("Waiting on Squad's answer");
        expect(steps.map((s) => s.line).join(' ')).not.toMatch(/lead of/);
    });

    it('a stage People Ops endorsed for a leadless unit is the unit\'s endorsement, never "the lead of Squad endorsed it"', async () => {
        unitRow(UNIT.squad).leader_id = null;
        const caseId = await request();
        await T.answerTransferForLead(ORG, as(U.owner, ['hr:manager']), { caseId, answer: 'approved' });
        const r = await readPeopleCase(ORG, as(U.other), caseId);
        if (r?.view !== 'lead') throw new Error('no lead view');
        const { leadStepsOf } = await import('../components/views/peopleOps/caseFile/transferLeadModel');
        expect(leadStepsOf(r.lead, Date.now())[0].line).toBe('Squad endorsed it.');
    });
});

describe('probe: Action required marks Open only on rows the lead view answers', () => {
    it('the losing lead\'s row opens to the lead view; Home marks nothing', async () => {
        const caseId = await request();
        W.db.tables.notifications.push({
            id: 1, organization_id: ORG, user_id: U.lead, kind: 'action', resolved_at: null, source: T.TRANSFER_STAGE_SOURCE, source_id: caseId,
            type: 'hr_transfer_stage', title: 'A transfer needs your answer', link: '?view=people-ops&page=needs-you', created_at: '2026-12-01T00:00:00.000Z',
        });
        const page = await readNeedsYou(ORG, as(U.lead, ['hr:recruiter']), Date.now());
        const row = page.owed.rows.find((r) => r.sourceId === caseId);
        expect(row?.opensCase).toBe(true);
        expect((await readPeopleCase(ORG, as(U.lead, ['hr:recruiter']), caseId))?.view).toBe('lead');
        const home = await readNeedsYou(ORG, as(U.lead, ['hr:recruiter']), Date.now(), { marks: false });
        expect(home.owed.rows.find((r) => r.sourceId === caseId)?.opensCase).toBeUndefined();
    });
});
