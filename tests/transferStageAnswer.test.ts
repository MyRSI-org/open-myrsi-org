// And "A declined transfer tells nobody ... We should give notice perhaps a simple notification." A lead answers on their own
// People Ops › Action required row: people_needs_you's owed band carries the facts (readTransferStageFacts) on the lead's OWN open
// `hr_transfer_stage` rows, only while the viewer is the LIVE lead of the unit the transfer waits on, in their org, never a
// Client. The answer is hr:answer_transfer_stage with the stage the row showed (a compare-and-set). Every decline tells the member
// and the live leads of both units but the decider (fyi, bell only, generic words: no reason, no name), through notify() alone.
// Driven over the row store (the real query chain), as tests/transferLeadStages.test.ts.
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
                // A second decider lands between our read and our decline's compare-and-set.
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

const { W, ORG, OTHER_ORG, U, JUDGMENT, resetSanctionsWorld } = await import('./fixtures/sanctionsWorld');
const { ROLE, rows, refusal } = await import('./fixtures/peopleOpsCaseWorld');
const T = await import('../lib/db/transfers');
const C = await import('../lib/db/hrCases');
const { readTransferStageFacts } = await import('../lib/db/peopleOpsReads/transferAnswer');
const { readNeedsYou } = await import('../lib/db/peopleOpsReads/needsYou');
const { applySanctions } = await import('../lib/db/sanctions');
const { hrActions } = await import('../api/actions/hr');

/** The squad (the subject's) is led by U.lead; GAMMA by U.other; the wing has no lead; FOREIGN is another org's. */
const UNIT = { wing: 100, squad: 101, gamma: 102, foreign: 199 } as const;
const hr = { userId: U.owner, permissions: ['hr:manager'] };
const me = (userId: number) => ({ userId, permissions: [] as string[] });
const REASON = 'I fly with Gamma now.';
const DECLINE_WHY = 'Mid-deployment, ask again in a month.';

beforeEach(() => {
    resetSanctionsWorld();
    race.onDecline = null;
    const t = W.db.tables;
    t.units = [
        ...t.units.map((u) => (u.id === UNIT.squad ? { ...u, name: 'Squad' } : u.id === UNIT.wing ? { ...u, name: 'Wing' } : u)),
        { id: UNIT.gamma, organization_id: ORG, parent_unit_id: null, leader_id: U.other, name: 'Gamma' },
        { id: UNIT.foreign, organization_id: OTHER_ORG, parent_unit_id: null, leader_id: null, name: 'Elsewhere' },
    ];
    t.hr_transfer_requests = [];
    t.personnel_positions = [];
    t.user_hr_position_history = [];
    t.notifications = [];
});

const request = () => T.requestTransfer(ORG, me(U.subject), { toUnitId: UNIT.gamma, reason: REASON });
const facts = async (viewer: number, caseId: string, org = ORG) => (await readTransferStageFacts(org, viewer, [caseId])).get(caseId) ?? null;
const userOf = (id: number) => rows('users', { id, organization_id: ORG })[0];
const unitRow = (id: number) => W.db.tables.units.find((u) => u.id === id) as Record<string, unknown>;
const caseOf = (id: string) => rows('hr_applications', { id })[0];
const requestOf = (id: string) => rows('hr_transfer_requests', { case_id: id })[0];
const declined = () => W.notices.filter((n) => n.source === T.TRANSFER_DECLINED_SOURCE);
const toMember = () => declined().filter((n) => n.category === 'about_me');
const toLeads = () => declined().filter((n) => n.category === 'org_business');

describe('the facts a lead answers on: the addressed live lead alone', () => {
    it('the losing lead: the member, both units, the stage, the member\'s own reason and the due date', async () => {
        const { caseId } = await request();
        const f = await facts(U.lead, caseId);
        expect(f).toMatchObject({
            stage: 'losing', member: { userId: U.subject }, fromUnit: 'Squad', toUnit: 'Gamma', why: REASON,
        });
        expect(typeof f?.dueAt).toBe('string');
        expect(f?.dueAt).toBe(caseOf(caseId).stage_due_at);
        expect(Object.keys(f ?? {}).sort()).toEqual(['dueAt', 'fromUnit', 'losingComments', 'member', 'stage', 'toUnit', 'why']);
    });

    it('nobody else: the gaining lead before their stage, any member, the member, People Ops, another org', async () => {
        const { caseId } = await request();
        for (const viewer of [U.other, U.worker, U.subject, U.owner, U.glass]) expect(await facts(viewer, caseId), String(viewer)).toBeNull();
        expect(await facts(U.lead, caseId, OTHER_ORG)).toBeNull();
    });

    it('the stage moves: the losing lead has nothing left, the gaining lead has theirs; the post is People Ops\'', async () => {
        const { caseId } = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        expect(await facts(U.lead, caseId)).toBeNull();
        expect(await facts(U.other, caseId)).toMatchObject({ stage: 'gaining', fromUnit: 'Squad', toUnit: 'Gamma' });
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved', stage: 'gaining' });
        expect(await facts(U.other, caseId)).toBeNull();
        expect(await facts(U.lead, caseId)).toBeNull();
    });

    it('re-checked at read time: a lead replaced, gone, or made a Client reads nothing; the new lead reads it', async () => {
        const { caseId } = await request();
        unitRow(UNIT.squad).leader_id = U.worker;
        expect(await facts(U.lead, caseId)).toBeNull();
        expect(await facts(U.worker, caseId)).toMatchObject({ stage: 'losing' });
        userOf(U.worker).role_id = ROLE.client;
        expect(await facts(U.worker, caseId)).toBeNull();
        userOf(U.worker).role_id = ROLE.member;
        userOf(U.worker).departed_at = '2026-12-01T00:00:00.000Z';
        expect(await facts(U.worker, caseId)).toBeNull();
    });

    it('a decided case, a stage on People Ops, an id that is no case: nothing', async () => {
        const { caseId } = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY });
        expect(await facts(U.lead, caseId)).toBeNull();
        expect(await facts(U.other, caseId)).toBeNull();
        // A lead asking to leave their own unit: that stage is People Ops' (never the member's), so they read nothing.
        unitRow(UNIT.wing).leader_id = U.lead;
        userOf(U.lead).unit_id = UNIT.wing;
        const own = await T.requestTransfer(ORG, me(U.lead), { toUnitId: UNIT.gamma, reason: 'Gamma.' });
        expect(await facts(U.lead, own.caseId)).toBeNull();
        expect((await readTransferStageFacts(ORG, U.lead, ['transfer-1', '', 'x'])).size).toBe(0);
    });

    it('a proposal carries no reason (the member did not write one)', async () => {
        const { caseId } = await T.proposeTransfer(ORG, hr, { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Rebalancing the wings.' });
        expect(await facts(U.lead, caseId)).toMatchObject({ stage: 'losing', why: null });
    });

    it('people_needs_you: the facts ride the lead\'s own open stage row only; a row naming a case not theirs carries none', async () => {
        const { caseId } = await request();
        const owe = (userId: number, id: number) => W.db.tables.notifications.push({
            id, organization_id: ORG, user_id: userId, kind: 'action', resolved_at: null, source: T.TRANSFER_STAGE_SOURCE, source_id: caseId,
            type: 'hr_transfer_stage', title: 'A transfer needs your answer', link: '?view=people-ops&page=needs-you', created_at: '2026-12-01T00:00:00.000Z',
        });
        owe(U.lead, 1);
        owe(U.worker, 2);
        const lead = await readNeedsYou(ORG, me(U.lead));
        expect(lead.owed.rows).toHaveLength(1);
        expect(lead.owed.rows[0].transfer).toMatchObject({ stage: 'losing', member: { userId: U.subject } });
        const other = await readNeedsYou(ORG, me(U.worker));
        expect(other.owed.rows).toHaveLength(1);
        expect(other.owed.rows[0].transfer).toBeUndefined();
        expect(Object.keys(other.owed.rows[0]).sort()).toEqual(['createdAt', 'id', 'link', 'source', 'sourceId', 'title', 'type']);
    });
});

describe('the lead\'s answer: the stage the row showed is a compare-and-set', () => {
    it('a stage that moved is a 409 in words, nothing written; a stage that is no stage is a 400', async () => {
        const { caseId } = await request();
        const moved = await refusal(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', stage: 'gaining' }));
        expect(moved).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED' });
        expect(requestOf(caseId).losing_answer).toBeNull();
        expect((await refusal(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', stage: 'post' }))).httpStatus).toBe(400);
        // Anyone who leads neither unit is still the ONE 404, whatever stage they name.
        expect((await refusal(T.answerTransferStage(ORG, me(U.worker), { caseId, answer: 'approved', stage: 'losing' }))).httpStatus).toBe(404);
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        expect(requestOf(caseId)).toMatchObject({ losing_answer: 'approved', losing_by: U.lead });
    });

    it('the action passes the stage through to the writer', async () => {
        const { caseId } = await request();
        const act = hrActions['hr:answer_transfer_stage'] as (p: unknown) => Promise<unknown>;
        await expect(act({ organizationId: ORG, user: { id: U.lead, permissions: [] }, caseId, answer: 'approved', stage: 'gaining' }))
            .rejects.toMatchObject({ httpStatus: 409 });
        await act({ organizationId: ORG, user: { id: U.lead, permissions: [] }, caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' });
        expect(caseOf(caseId).outcome).toBe('declined');
    });
});

describe('a decline tells the member and the leads, generically, on every path', () => {
    const expectGeneric = () => {
        for (const n of declined()) {
            expect(n).toMatchObject({ kind: 'fyi', type: T.TRANSFER_DECLINED_TYPE, push: false, signal: 'none' });
            expect(n.sourceId ?? null).toBeNull();
            const words = `${String(n.title)} ${String(n.body)}`;
            for (const leak of [DECLINE_WHY, REASON, 'Gamma', 'Squad', 'Member 20', 'handle20']) expect(words).not.toContain(leak);
        }
    };

    it('the losing lead declines: the member at Me › Requests, the gaining lead at the member\'s record; never the decider', async () => {
        const { caseId } = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' });
        expect(toMember()).toEqual([expect.objectContaining({ to: { users: [U.subject] }, ...T.TRANSFER_DECLINED_WORDS.member, link: T.OWN_REQUESTS_LINK })]);
        expect(toLeads()).toEqual([expect.objectContaining({ to: { users: [U.other] }, ...T.TRANSFER_DECLINED_WORDS.lead, link: `?view=member-record&member=${U.subject}` })]);
        expectGeneric();
    });

    it('the gaining lead declines: the member, and the losing lead', async () => {
        const { caseId } = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.' });
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'declined', reason: DECLINE_WHY });
        expect(toMember().map((n) => n.to)).toEqual([{ users: [U.subject] }]);
        expect(toLeads().map((n) => n.to)).toEqual([{ users: [U.lead] }]);
        expectGeneric();
    });

    it('People Ops declines over a lead, and at the post: the member and both leads', async () => {
        const first = await request();
        await T.answerTransferForLead(ORG, hr, { caseId: first.caseId, answer: 'declined', reason: DECLINE_WHY });
        expect(toMember().map((n) => n.to)).toEqual([{ users: [U.subject] }]);
        expect(toLeads().map((n) => n.to)).toEqual([{ users: [U.lead, U.other] }]);

        W.notices.length = 0;
        const second = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId: second.caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.' });
        await T.answerTransferStage(ORG, me(U.other), { caseId: second.caseId, answer: 'approved' });
        await T.answerTransferForLead(ORG, hr, { caseId: second.caseId, answer: 'declined', reason: DECLINE_WHY });
        expect(caseOf(second.caseId).outcome).toBe('declined');
        expect(toMember().map((n) => n.to)).toEqual([{ users: [U.subject] }]);
        expect(toLeads().map((n) => n.to)).toEqual([{ users: [U.lead, U.other] }]);
        expectGeneric();
    });

    it('a transfer the member did not ask for: their notice opens their own record', async () => {
        const { caseId } = await T.proposeTransfer(ORG, hr, { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Rebalancing.' });
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY });
        expect(toMember().map((n) => n.link)).toEqual(['member-record']);
        expectGeneric();
    });

    it('a sanction\'s transfer declined by its lead: the member told at their record, the tracker row refused in generic words', async () => {
        const [res] = await applySanctions(ORG, { kind: 'court', id: U.owner }, { kind: 'judgment', id: JUDGMENT }, [
            { key: 'unit_transfer', kind: 'unit_transfer', mode: 'does', targetUserId: U.subject, params: { to_unit_id: UNIT.gamma } },
        ]);
        const caseId = rows('sanction_actions', { id: res.sanctionId })[0].transfer_case_id as string;
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY });
        expect(toMember().map((n) => [n.to, n.link])).toEqual([[{ users: [U.subject] }, 'member-record']]);
        expect(toLeads().map((n) => n.to)).toEqual([{ users: [U.other] }]);
        expect(rows('sanction_actions', { id: res.sanctionId })[0]).toMatchObject({ state: 'refused', answered_reason: T.TRANSFER_DECLINED_BY_UNIT });
        expectGeneric();
    });

    it('a decline that lost its compare-and-set tells nobody and is refused in words; withdraw and close are no decline', async () => {
        const raced = await request();
        race.onDecline = () => { caseOf(raced.caseId).outcome = 'withdrawn'; };
        await expect(T.answerTransferStage(ORG, me(U.lead), { caseId: raced.caseId, answer: 'declined', reason: DECLINE_WHY }))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED', message: T.TRANSFER_WORDS.changed });
        expect(declined()).toEqual([]);

        W.db.tables.hr_transfer_requests = [];
        const withdrawn = await request();
        await T.withdrawTransfer(ORG, me(U.subject), withdrawn.caseId);
        const closed = await request();
        await C.closeCase(ORG, closed.caseId, { userId: U.owner, permissions: ['hr:recruiter'] }, 'Opened in error');
        expect(declined()).toEqual([]);
    });

    it('a member gone or a Client is told nothing, nor are the leads about them; a lead gone is left out', async () => {
        const { caseId } = await request();
        userOf(U.other).departed_at = '2026-12-01T00:00:00.000Z';
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY });
        expect(toMember()).toHaveLength(1);
        expect(toLeads()).toEqual([]);

        W.notices.length = 0;
        await T.tellDeclined(ORG, U.client, U.owner, T.OWN_REQUESTS_LINK, [UNIT.squad, UNIT.gamma]);
        await T.tellDeclined(ORG, U.departed, U.owner, T.OWN_REQUESTS_LINK, [UNIT.squad, UNIT.gamma]);
        await T.tellDeclined(ORG, null, U.owner, T.OWN_REQUESTS_LINK, [UNIT.squad]);
        expect(declined()).toEqual([]);
    });

    it('the member who declines their own (People Ops declining a transfer they asked for) is not told; the leads are', async () => {
        await T.tellDeclined(ORG, U.subject, U.subject, T.OWN_REQUESTS_LINK, [UNIT.squad, UNIT.gamma, UNIT.squad]);
        expect(toMember()).toEqual([]);
        expect(toLeads().map((n) => n.to)).toEqual([{ users: [U.lead, U.other] }]);
    });
});

describe('the transfer answer review (2026-12-10): who reads a reason, which reason, which due date', () => {
    const judgmentTransfer = async () => {
        const [res] = await applySanctions(ORG, { kind: 'court', id: U.owner }, { kind: 'judgment', id: JUDGMENT }, [
            { key: 'unit_transfer', kind: 'unit_transfer', mode: 'does', targetUserId: U.subject, params: { to_unit_id: UNIT.gamma } },
        ]);
        return { sanctionId: res.sanctionId as string, caseId: rows('sanction_actions', { id: res.sanctionId })[0].transfer_case_id as string };
    };

    // A lead's screens, notices and refusals say nothing of where a transfer came from (a court's transfer from a closed
    // hearing is named to nobody outside it; the Justice relay's id-less signal is the documented exception,
    // tests/transferStageAnswerVerify3.test.ts), so the row's one hint must hold for every origin.
    it('a court\'s transfer looks like any other to its lead; their decline leaves their reason on the case alone', async () => {
        const { sanctionId, caseId } = await judgmentTransfer();
        expect(await facts(U.lead, caseId)).toMatchObject({ stage: 'losing', why: null });
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined', reason: DECLINE_WHY, stage: 'losing' });
        // The judgment's record (its sanction row) gets the unit's generic words; the reason is the case's (People Ops').
        expect(rows('sanction_actions', { id: sanctionId })[0]).toMatchObject({ state: 'refused', answered_reason: T.TRANSFER_DECLINED_BY_UNIT, answered_by: U.lead });
        expect(caseOf(caseId)).toMatchObject({ outcome: 'declined', outcome_reason: DECLINE_WHY });
    });

    it('the facts are the same keys whatever the origin: asked for, proposed, or a court\'s', async () => {
        const keys = ['dueAt', 'fromUnit', 'losingComments', 'member', 'stage', 'toUnit', 'why'];
        const own = await request();
        expect(Object.keys((await facts(U.lead, own.caseId)) ?? {}).sort()).toEqual(keys);
        await T.withdrawTransfer(ORG, me(U.subject), own.caseId);
        const proposed = await T.proposeTransfer(ORG, hr, { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Rebalancing the wings.' });
        expect(Object.keys((await facts(U.lead, proposed.caseId)) ?? {}).sort()).toEqual(keys);
        await T.withdrawTransfer(ORG, hr, proposed.caseId);
        const court = await judgmentTransfer();
        expect(Object.keys((await facts(U.lead, court.caseId)) ?? {}).sort()).toEqual(keys);
    });

    it('The member\'s reason is the shown statement they opened it with', async () => {
        const own = await request();
        expect((await facts(U.lead, own.caseId))?.why).toBe(REASON);
        // The statement is what is read, not the request's reason column.
        requestOf(own.caseId).reason = 'Something else entirely.';
        expect((await facts(U.lead, own.caseId))?.why).toBe(REASON);

        // 028's shape: a case (origin self, at the losing unit) and its Pending request with the v15 reason, no opening line.
        const v15 = '00000000-0000-4000-8000-00000000f015';
        W.db.tables.hr_applications.push({
            id: v15, organization_id: ORG, kind: 'transfer', outcome: null, origin: 'self', origin_id: null, ladder_stage: 'losing_unit',
            subject_user_id: U.subject, linked_user_id: U.subject, applicant_name: 'Member 20', rsi_handle: 'handle20',
            sensitivity: 'routine', stage_due_at: null, created_at: '2026-01-01T00:00:00.000Z',
        });
        W.db.tables.hr_transfer_requests.push({
            id: '00000000-0000-4000-8000-00000000f016', organization_id: ORG, case_id: v15, user_id: U.subject,
            current_unit_id: UNIT.squad, target_unit_id: UNIT.gamma, losing_answer: null, gaining_answer: null,
            reason: 'Written in v15, before the leads were promised anything.', status: 'Pending',
        });
        expect(await facts(U.lead, v15)).toMatchObject({ stage: 'losing', why: null });

        // A line that is not the member's shown statement is never their reason (an internal note, someone else's words).
        W.db.tables.hr_application_logs.push(
            { id: 'log-a', organization_id: ORG, application_id: v15, user_id: U.owner, action_type: 'opened', entry_kind: 'statement', internal: true, statement_by_user_id: U.subject, message: 'Internal.' },
            { id: 'log-b', organization_id: ORG, application_id: v15, user_id: U.owner, action_type: 'opened', entry_kind: 'statement', internal: false, statement_by_user_id: U.owner, message: 'Not theirs.' },
            { id: 'log-c', organization_id: ORG, application_id: v15, user_id: U.owner, action_type: 'opened', entry_kind: 'note', internal: false, statement_by_user_id: U.subject, message: 'A note.' },
        );
        expect((await facts(U.lead, v15))?.why).toBeNull();
    });

    it('the gaining stage runs its own clock: its lead never arrives overdue on the losing lead\'s days', async () => {
        const { caseId } = await request();
        const opened = caseOf(caseId);
        const sla = Date.parse(String(opened.stage_due_at)) - Date.parse(String(opened.stage_entered_at));
        // The losing lead sat on it well past its due date.
        opened.stage_due_at = '2026-01-01T00:00:00.000Z';
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', reason: 'Good pilot, sorry to lose them.', stage: 'losing' });
        const moved = caseOf(caseId);
        expect(moved.ladder_stage).toBe('gaining_unit');
        expect(Date.parse(String(moved.stage_due_at)) - Date.parse(String(moved.stage_entered_at))).toBe(sla);
        expect(Date.parse(String(moved.stage_due_at))).toBeGreaterThan(Date.now());
        expect((await facts(U.other, caseId))?.dueAt).toBe(moved.stage_due_at);
    });
});

// =============================================================================
// The losing unit's lead endorses with comments (required: 400 in words, nothing written); the gaining stage's stay
// optional. The comments are the case's internal stage line ("Losing unit endorsed by X. Comments: ...", People Ops' to
// read) and the gaining stage's live lead's `losingComments`, sent only where the losing lead endorsed it themself: never
// People Ops' reason over a lead, a proposer's own stage, a decline's reason, the losing stage's facts, the member or any
// other lead.
// =============================================================================

describe('the losing unit\'s comments: required of its lead, read by the gaining lead and People Ops alone', () => {
    const COMMENTS = 'Reliable wingman; due a flight check in January.';
    const HR_WHY = 'Their lead is on leave this month.';
    const stageLines = (caseId: string) => rows('hr_application_logs', { application_id: caseId })
        .filter((l) => String(l.action_type).startsWith('transfer_'));

    it('a losing lead\'s endorsement with no comments is a 400 in plain words, and nothing is written', async () => {
        const { caseId } = await request();
        const noticesBefore = W.notices.length;
        const resolvesBefore = W.resolves.length;
        for (const reason of [undefined, '', '   ']) {
            const r = await refusal(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', stage: 'losing', ...(reason === undefined ? {} : { reason }) }));
            expect(r, String(reason)).toMatchObject({ httpStatus: 400, clientCode: 'TRANSFER_COMMENTS', message: T.TRANSFER_WORDS.commentsRequired });
        }
        // Absent a stage (the v15 callers), the same.
        expect(await refusal(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved' }))).toMatchObject({ httpStatus: 400, clientCode: 'TRANSFER_COMMENTS' });
        // Through the action, as the row sends it.
        const act = hrActions['hr:answer_transfer_stage'] as (p: unknown) => Promise<unknown>;
        await expect(act({ organizationId: ORG, user: { id: U.lead, permissions: [] }, caseId, answer: 'approved', stage: 'losing' }))
            .rejects.toMatchObject({ httpStatus: 400, clientCode: 'TRANSFER_COMMENTS' });
        // Words, never an identifier and a colon (tests/refusalWordsPlain.test.ts).
        expect(T.TRANSFER_WORDS.commentsRequired).toBe('Add your comments for the lead of the unit they are joining (up to 500 characters).');
        expect(T.TRANSFER_WORDS.commentsRequired).not.toMatch(/^[A-Za-z_$][\w$.]*: /);
        // Nothing written: the stage, the case, the log, the notices.
        expect(requestOf(caseId)).toMatchObject({ losing_answer: null, losing_by: null });
        expect(requestOf(caseId).losing_reason ?? null).toBeNull();
        expect(caseOf(caseId)).toMatchObject({ ladder_stage: 'losing_unit', outcome: null });
        expect(stageLines(caseId)).toEqual([]);
        expect(W.notices.length).toBe(noticesBefore);
        expect(W.resolves.length).toBe(resolvesBefore);
        expect(await facts(U.lead, caseId)).toMatchObject({ stage: 'losing' });
        expect(await facts(U.other, caseId)).toBeNull();
        // Over the cap is the reason's own refusal; with comments it goes through.
        expect((await refusal(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', stage: 'losing', reason: 'x'.repeat(501) }))).clientCode).toBe('TRANSFER_REASON');
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', stage: 'losing', reason: `  ${COMMENTS}  ` });
        expect(requestOf(caseId)).toMatchObject({ losing_answer: 'approved', losing_by: U.lead, losing_by_hr: false, losing_reason: COMMENTS });
    });

    it('the moved-stage and wrong-lead answers keep their own refusals ahead of the comments rule', async () => {
        const { caseId } = await request();
        expect(await refusal(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', stage: 'gaining' }))).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_CHANGED' });
        expect(await refusal(T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved' }))).toMatchObject({ httpStatus: 409, clientCode: 'TRANSFER_OTHER_LEAD' });
        expect((await refusal(T.answerTransferStage(ORG, me(U.worker), { caseId, answer: 'approved' }))).httpStatus).toBe(404);
        // A decline still needs its reason, not comments.
        expect(await refusal(T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'declined' }))).toMatchObject({ httpStatus: 400, clientCode: 'TRANSFER_REASON' });
    });

    it('the gaining stage needs none; People Ops for a leadless stage needs none; over a lead, its reason; a proposer answered at opening', async () => {
        const own = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId: own.caseId, answer: 'approved', reason: COMMENTS });
        await T.answerTransferStage(ORG, me(U.other), { caseId: own.caseId, answer: 'approved', stage: 'gaining' });
        expect(requestOf(own.caseId)).toMatchObject({ gaining_answer: 'approved', gaining_reason: null });
        await T.withdrawTransfer(ORG, me(U.subject), own.caseId);

        // Over the lead: People Ops' own reason rule, untouched.
        const over = await request();
        expect((await refusal(T.answerTransferForLead(ORG, hr, { caseId: over.caseId, answer: 'approved' }))).clientCode).toBe('TRANSFER_OVER_LEAD');
        await T.answerTransferForLead(ORG, hr, { caseId: over.caseId, answer: 'approved', reason: HR_WHY });
        expect(requestOf(over.caseId)).toMatchObject({ losing_answer: 'approved', losing_by_hr: true, losing_reason: HR_WHY });
        await T.withdrawTransfer(ORG, me(U.subject), over.caseId);

        // A leadless losing stage: People Ops answers with no words.
        unitRow(UNIT.squad).leader_id = null;
        const leadless = await request();
        await T.answerTransferForLead(ORG, hr, { caseId: leadless.caseId, answer: 'approved' });
        expect(requestOf(leadless.caseId)).toMatchObject({ losing_answer: 'approved', losing_by_hr: true });
        await T.withdrawTransfer(ORG, me(U.subject), leadless.caseId);
        unitRow(UNIT.squad).leader_id = U.lead;

        // A lead who proposes the move answered their own stage at opening, with no comments asked.
        const proposed = await T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' });
        expect(requestOf(proposed.caseId)).toMatchObject({ losing_answer: 'approved', losing_by: U.lead, losing_by_hr: false });
        expect(requestOf(proposed.caseId).losing_reason ?? null).toBeNull();
    });

    it('the case\'s line reads as an endorsement with comments, internal; every other answer in its own words', async () => {
        const { caseId } = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', stage: 'losing', reason: COMMENTS });
        await T.answerTransferStage(ORG, me(U.other), { caseId, answer: 'approved', stage: 'gaining' });
        expect(stageLines(caseId).map((l) => [l.action_type, l.entry_kind, l.internal, l.message])).toEqual([
            ['transfer_losing', 'stage', true, `Losing unit endorsed by Member ${U.lead}. Comments: ${COMMENTS}`],
            ['transfer_gaining', 'stage', true, `Gaining unit endorsed by Member ${U.other}.`],
        ]);
        await T.withdrawTransfer(ORG, me(U.subject), caseId);

        const over = await request();
        await T.answerTransferForLead(ORG, hr, { caseId: over.caseId, answer: 'approved', reason: HR_WHY });
        expect(stageLines(over.caseId).map((l) => l.message)).toEqual([`Losing unit endorsed by Member ${U.owner} for its lead. Reason: ${HR_WHY}`]);
        await T.withdrawTransfer(ORG, me(U.subject), over.caseId);

        const declinedOne = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId: declinedOne.caseId, answer: 'declined', reason: DECLINE_WHY });
        expect(stageLines(declinedOne.caseId).map((l) => [l.entry_kind, l.message])).toEqual([['decision', `Losing unit declined by Member ${U.lead}. Reason: ${DECLINE_WHY}`]]);

        const proposed = await T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' });
        expect(stageLines(proposed.caseId).map((l) => l.message)).toEqual([`Losing unit endorsed by Member ${U.lead}, who proposed it.`]);
        // No line says Approved any more.
        expect(rows('hr_application_logs').map((l) => String(l.message)).filter((m) => /approved/i.test(m))).toEqual([]);
    });

    it('the gaining lead reads the losing lead\'s comments on their facts (and their Action required row); nobody else does', async () => {
        const { caseId } = await request();
        expect((await facts(U.lead, caseId))?.losingComments).toBeNull();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', stage: 'losing', reason: COMMENTS });
        expect(await facts(U.other, caseId)).toMatchObject({ stage: 'gaining', why: REASON, losingComments: COMMENTS });
        // The losing lead (no longer their stage), the member, any other member, People Ops: no facts at all.
        for (const viewer of [U.lead, U.subject, U.worker, U.owner, U.glass]) expect(await facts(viewer, caseId), String(viewer)).toBeNull();
        expect(await facts(U.other, caseId, OTHER_ORG)).toBeNull();
        // On the gaining lead's own Action required row, and on nobody else's.
        const owe = (userId: number, id: number) => W.db.tables.notifications.push({
            id, organization_id: ORG, user_id: userId, kind: 'action', resolved_at: null, source: T.TRANSFER_STAGE_SOURCE, source_id: caseId,
            type: 'hr_transfer_stage', title: 'A transfer needs your answer', link: '?view=people-ops&page=needs-you', created_at: '2026-12-01T00:00:00.000Z',
        });
        owe(U.other, 901);
        owe(U.subject, 902);
        owe(U.lead, 903);
        expect((await readNeedsYou(ORG, me(U.other))).owed.rows.find((r) => r.id === 901)?.transfer).toMatchObject({ losingComments: COMMENTS });
        for (const viewer of [U.subject, U.lead]) expect(JSON.stringify(await readNeedsYou(ORG, me(viewer))), String(viewer)).not.toContain(COMMENTS);
        // No notice carries them: the gaining stage's is generic.
        expect(JSON.stringify(W.notices)).not.toContain(COMMENTS);
        expect(W.notices.filter((n) => n.source === T.TRANSFER_STAGE_SOURCE).map((n) => n.body)).toContain(T.TRANSFER_STAGE_WORDS.body);
        expect(T.TRANSFER_STAGE_WORDS.body).toBe('Open it to endorse or decline.');
    });

    it('never People Ops\' reason over a lead, a leadless stage\'s answer, a proposer\'s own stage, or a decline\'s reason', async () => {
        const over = await request();
        await T.answerTransferForLead(ORG, hr, { caseId: over.caseId, answer: 'approved', reason: HR_WHY });
        expect(await facts(U.other, over.caseId)).toMatchObject({ stage: 'gaining', losingComments: null });
        // Even with words on the row: the voice is People Ops'.
        requestOf(over.caseId).losing_reason = HR_WHY;
        expect(JSON.stringify(await facts(U.other, over.caseId))).not.toContain(HR_WHY);
        await T.withdrawTransfer(ORG, me(U.subject), over.caseId);

        const proposed = await T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' });
        expect(await facts(U.other, proposed.caseId)).toMatchObject({ stage: 'gaining', losingComments: null });
        // A proposer's stage is never read as comments, whatever its row holds.
        requestOf(proposed.caseId).losing_reason = 'Words a proposer never wrote here.';
        expect((await facts(U.other, proposed.caseId))?.losingComments).toBeNull();
        await T.withdrawTransfer(ORG, me(U.lead), proposed.caseId);

        // A losing stage's decline on a case still open (its case write in flight): the gaining lead never reads its reason.
        const stuck = await request();
        Object.assign(requestOf(stuck.caseId), { losing_answer: 'declined', losing_by: U.lead, losing_by_hr: false, losing_reason: DECLINE_WHY });
        const f = await facts(U.other, stuck.caseId);
        expect(f?.losingComments ?? null).toBeNull();
        expect(JSON.stringify(f)).not.toContain(DECLINE_WHY);
    });

    it('the comments column is read only for a gaining stage a lead endorsed: never for the losing stage, a proposal, a decline', async () => {
        const common = (await import('../lib/db/common')) as unknown as { supabase: { from: (t: string) => Record<string, unknown> } };
        const real = common.supabase.from;
        const selects: string[] = [];
        const spy = vi.spyOn(common.supabase, 'from').mockImplementation((t: string) => {
            const q = real(t) as Record<string, unknown> & { select: (c: string, ...r: unknown[]) => unknown };
            if (t === 'hr_transfer_requests') {
                const select = q.select;
                q.select = (c: string, ...r: unknown[]) => { selects.push(c); return select.call(q, c, ...r); };
            }
            return q;
        });
        const readsComments = () => selects.some((c) => c.includes('losing_reason'));
        try {
            const proposed = await T.proposeTransfer(ORG, me(U.lead), { memberId: U.subject, toUnitId: UNIT.gamma, reason: 'Gamma needs a pilot.' });
            selects.length = 0;
            expect(await facts(U.other, proposed.caseId)).toMatchObject({ stage: 'gaining' });
            expect(readsComments(), 'a proposer\'s own stage').toBe(false);
            await T.withdrawTransfer(ORG, me(U.lead), proposed.caseId);

            const own = await request();
            selects.length = 0;
            expect(await facts(U.lead, own.caseId)).toMatchObject({ stage: 'losing' });
            expect(readsComments(), 'the losing stage').toBe(false);
            Object.assign(requestOf(own.caseId), { losing_answer: 'declined', losing_by: U.lead, losing_by_hr: false, losing_reason: DECLINE_WHY });
            selects.length = 0;
            expect(await facts(U.other, own.caseId)).toMatchObject({ stage: 'gaining' });
            expect(readsComments(), 'a declined losing stage').toBe(false);
            caseOf(own.caseId).outcome = 'withdrawn';

            // The one case it is read for (the spy sees the read).
            const endorsed = await request();
            await T.answerTransferStage(ORG, me(U.lead), { caseId: endorsed.caseId, answer: 'approved', stage: 'losing', reason: COMMENTS });
            selects.length = 0;
            expect((await facts(U.other, endorsed.caseId))?.losingComments).toBe(COMMENTS);
            expect(selects.filter((c) => c.includes('losing_reason'))).toEqual(['case_id, losing_answer, losing_reason, losing_by_hr']);
        } finally {
            spy.mockRestore();
        }
    });

    it('the losing stage\'s facts never carry comments, whatever the row holds', async () => {
        const { caseId } = await request();
        requestOf(caseId).losing_reason = 'Stray words before any answer.';
        expect(await facts(U.lead, caseId)).toMatchObject({ stage: 'losing', losingComments: null });
    });

    it('People Ops reads them on the case\'s log; the member never does (their requests, their case, their notices)', async () => {
        const { readPeopleCase } = await import('../lib/db/peopleOpsReads/case');
        const { readMyRequests } = await import('../lib/db/peopleOpsReads/myRequests');
        const { caseId } = await request();
        await T.answerTransferStage(ORG, me(U.lead), { caseId, answer: 'approved', stage: 'losing', reason: COMMENTS });
        const staff = await readPeopleCase(ORG, { userId: U.owner, permissions: ['hr:recruiter', 'hr:manager'] }, caseId);
        expect(staff?.view).toBe('full');
        expect(JSON.stringify(staff)).toContain(`Comments: ${COMMENTS}`);
        const own = await readPeopleCase(ORG, me(U.subject), caseId);
        expect(JSON.stringify(own ?? null)).not.toContain(COMMENTS);
        const mine = await readMyRequests(ORG, U.subject);
        expect(mine.open.map((r) => r.id)).toContain(caseId);
        expect(JSON.stringify(mine)).not.toContain(COMMENTS);
        expect(JSON.stringify(W.notices.filter((n) => JSON.stringify(n.to).includes(String(U.subject))))).not.toContain(COMMENTS);
    });
});
