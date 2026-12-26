// @vitest-environment node
// The console's People setup writers. Each is hr:admin (re-checked in the writer against the RESOLVED set), on a
// compare-and-set (hr_settings.version for the settings and the checklist; a protocol's updated_at), validated as 028
// checks it before any write, and audited once per accepted write. A moved base writes nothing.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o()));
vi.mock('../lib/db/notifications', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockNotifications());
vi.mock('../lib/db/permissionHolders', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockHolders());
vi.mock('../lib/db/absences', async () => (await import('./fixtures/peopleOpsCaseWorld')).mockAbsences());
vi.mock('../lib/audit', async (o) => (await import('./fixtures/peopleOpsCaseWorld')).mockAudit(await o()));

const { W, ORG, OTHER_ORG, U, resetWorld, refusal, writesSoFar } = await import('./fixtures/peopleOpsCaseWorld');
const S = await import('../lib/db/peopleOpsSetup');
const H = await import('../lib/db/hr');
const { fullPermissionMap } = await import('../api/services');

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ITEM = { a: uuid(901), b: uuid(902), foreign: uuid(909) } as const;
const admin = { userId: U.owner, permissions: ['hr:admin'] };
const manager = { userId: U.owner, permissions: ['hr:manager'] };
const settings = () => W.db.tables.hr_settings.find((r) => r.organization_id === ORG) as Record<string, unknown> | undefined;
const STAMP = '2026-10-10T10:00:00.000Z';

beforeEach(() => {
    resetWorld();
    const t = W.db.tables;
    t.hr_settings = [{ organization_id: ORG, sponsorship_mode: 'not_required', decline_cooldown_days: 0, openings_model: 'named', probation_days: 30, case_sla_days: 7, version: 4 }];
    t.hr_onboarding_checklist_items = [
        { id: ITEM.a, organization_id: ORG, label: 'Kit issued', position: 1, archived_at: null },
        { id: ITEM.b, organization_id: ORG, label: 'On comms', position: 2, archived_at: null },
        { id: ITEM.foreign, organization_id: OTHER_ORG, label: 'Theirs', position: 1, archived_at: null },
    ];
    t.hr_interview_templates = [{ id: 70, organization_id: ORG, name: 'Joining chat', description: null, updated_at: STAMP }];
    t.hr_interview_questions = [
        { id: 701, template_id: 70, question_text: 'Why us?', order_index: 1 },
        { id: 702, template_id: 70, question_text: 'What do you fly?', order_index: 2 },
    ];
    t.hr_interview_responses = [];
    t.hr_interviews = [];
});

describe('the map', () => {
    it('every People setup writer is hr:admin', () => {
        for (const a of ['hr:update_settings', 'hr:set_checklist', 'hr:set_pipeline', 'hr:create_template', 'hr:update_template', 'hr:delete_template']) {
            expect(fullPermissionMap[a], a).toBe('hr:admin');
        }
    });
});

describe('hr:update_settings', () => {
    it('writes the fields sent on the version read, moves the version, audits once with the fields changed', async () => {
        const r = await S.updatePeopleOpsSettings(ORG, admin, { baseVersion: 4, sponsorshipMode: 'required', declineCooldownDays: 14, probationDays: 45, defaultTiers: { conduct: 'sealed' } });
        expect(r).toEqual({ version: 5 });
        expect(settings()).toMatchObject({ sponsorship_mode: 'required', decline_cooldown_days: 14, probation_days: 45, default_tier_conduct: 'sealed', version: 5, updated_by: U.owner, openings_model: 'named' });
        expect(W.audits).toEqual([expect.objectContaining({ event: 'hr.settings.updated', organizationId: ORG, actorUserId: U.owner, changed: ['decline_cooldown_days', 'default_tier_conduct', 'probation_days', 'sponsorship_mode'] })]);
    });

    it('a moved version, a manager, and every value 028 refuses write nothing', async () => {
        const before = writesSoFar();
        expect((await refusal(S.updatePeopleOpsSettings(ORG, admin, { baseVersion: 3, probationDays: 45 }))).clientCode).toBe('STALE_SETTINGS');
        expect((await refusal(S.updatePeopleOpsSettings(ORG, manager, { baseVersion: 4, probationDays: 45 }))).httpStatus).toBe(403);
        for (const bad of [
            { probationDays: 0 }, { probationDays: 366 }, { caseSlaDays: 91 }, { declineCooldownDays: -1 }, { sponsorshipMode: 'maybe' },
            { openingsModel: 'any' }, { defaultTiers: { application: 'sealed' } }, { defaultTiers: { nope: 'routine' } }, {},
        ]) {
            expect((await refusal(S.updatePeopleOpsSettings(ORG, admin, { baseVersion: 4, ...bad }))).httpStatus, JSON.stringify(bad)).toBe(400);
        }
        expect((await refusal(S.updatePeopleOpsSettings(ORG, admin, { probationDays: 45 }))).httpStatus).toBe(400);
        expect(writesSoFar()).toBe(before);
        expect(W.audits).toEqual([]);
        expect(settings()?.version).toBe(4);
    });

    it('an org with no row yet is version 0: base 0 writes the row at version 1, any other base is stale', async () => {
        W.db.tables.hr_settings = [];
        expect((await refusal(S.updatePeopleOpsSettings(ORG, admin, { baseVersion: 2, caseSlaDays: 10 }))).clientCode).toBe('STALE_SETTINGS');
        expect(W.db.tables.hr_settings).toEqual([]);
        await S.updatePeopleOpsSettings(ORG, admin, { baseVersion: 0, caseSlaDays: 10 });
        expect(settings()).toMatchObject({ case_sla_days: 10, version: 1 });
    });
});

describe('hr:set_checklist', () => {
    it('renames, reorders and adds; a live item left out is archived, never deleted; one audit', async () => {
        const r = await S.setOnboardingChecklist(ORG, admin, { baseVersion: 4, items: [{ id: ITEM.b, label: 'On comms (voice)' }, { label: 'Flew with the wing' }] });
        expect(r.version).toBe(5);
        expect(r.checklist.map((i) => [i.label, i.position])).toEqual([['On comms (voice)', 1], ['Flew with the wing', 2]]);
        expect(W.db.tables.hr_onboarding_checklist_items.find((i) => i.id === ITEM.a)?.archived_at).toEqual(expect.any(String));
        expect(W.audits).toEqual([expect.objectContaining({ event: 'hr.checklist.updated', added: 1, archived: 1, kept: 1, version: 5 })]);
    });

    it('a moved version, another org\'s item id, a bad label and a manager write nothing', async () => {
        const before = writesSoFar();
        expect((await refusal(S.setOnboardingChecklist(ORG, admin, { baseVersion: 3, items: [] }))).clientCode).toBe('STALE_SETTINGS');
        expect((await refusal(S.setOnboardingChecklist(ORG, admin, { baseVersion: 4, items: [{ id: ITEM.foreign, label: 'Theirs' }] }))).httpStatus).toBe(400);
        expect((await refusal(S.setOnboardingChecklist(ORG, admin, { baseVersion: 4, items: [{ label: 'x'.repeat(81) }] }))).httpStatus).toBe(400);
        expect((await refusal(S.setOnboardingChecklist(ORG, manager, { baseVersion: 4, items: [] }))).httpStatus).toBe(403);
        expect(writesSoFar()).toBe(before);
        expect(W.db.tables.hr_onboarding_checklist_items.every((i) => i.archived_at === null)).toBe(true);
    });
});

describe('Interview protocols', () => {
    it('an update on a moved base writes nothing; on the base read it keeps a kept question\'s id and audits once', async () => {
        const before = writesSoFar();
        const stale = await refusal(H.updateInterviewTemplate({ id: 70, name: 'Chat', questions: [{ id: 701, text: 'Why us?' }], baseVersion: '2026-10-09T00:00:00.000Z', userId: U.owner }, ORG));
        expect(stale.clientCode).toBe('STALE_PROTOCOL');
        expect(writesSoFar()).toBe(before);
        const r = await H.updateInterviewTemplate({ id: 70, name: 'Chat', questions: [{ id: 702, text: 'What do you fly?' }, { id: 701, text: 'Why this org?' }, { text: 'Anything else?' }], baseVersion: STAMP, userId: U.owner }, ORG);
        expect(r.updatedAt).not.toBe(STAMP);
        const qs = W.db.tables.hr_interview_questions.filter((q) => q.template_id === 70).sort((a, b) => Number(a.order_index) - Number(b.order_index));
        expect(qs.map((q) => [q.id, q.question_text, q.order_index]).slice(0, 2)).toEqual([[702, 'What do you fly?', 1], [701, 'Why this org?', 2]]);
        expect(qs[2]).toMatchObject({ question_text: 'Anything else?', order_index: 3 });
        expect(W.audits).toEqual([expect.objectContaining({ event: 'hr.protocol.updated', templateId: 70, added: 1, removed: 0 })]);
    });

    it('a question with answers is never removed, and a protocol an interview uses is never deleted', async () => {
        W.db.tables.hr_interview_responses.push({ id: 1, interview_id: 'iv', question_id: 702, scorer_id: U.worker, response_body: 'x', score: 3 });
        W.db.tables.hr_interviews.push({ id: 'iv', application_id: null, template_id: 70 });
        const before = writesSoFar();
        expect((await refusal(H.updateInterviewTemplate({ id: 70, name: 'Chat', questions: [{ id: 701, text: 'Why us?' }], baseVersion: STAMP }, ORG))).clientCode).toBe('PROTOCOL_ANSWERED');
        expect((await refusal(H.deleteInterviewTemplate(70, ORG, { baseVersion: STAMP }))).clientCode).toBe('PROTOCOL_IN_USE');
        expect(writesSoFar()).toBe(before);
        expect(W.db.tables.hr_interview_questions.filter((q) => q.template_id === 70)).toHaveLength(2);
    });

    it('the mounted v15 editor (bare strings, no ids) saves a used protocol: each string keeps the question with its text', async () => {
        W.db.tables.hr_interview_responses.push({ id: 1, interview_id: 'iv', question_id: 702, scorer_id: U.worker, response_body: 'x', score: 3 });
        // A rename resending the same questions, reordered, plus one new.
        await H.updateInterviewTemplate({ id: 70, name: 'Joining chat v2', description: '', questions: ['What do you fly?', 'Why us?', 'Anything else?'] }, ORG);
        const qs = () => W.db.tables.hr_interview_questions.filter((q) => q.template_id === 70).sort((a, b) => Number(a.order_index) - Number(b.order_index));
        expect(qs().map((q) => [q.question_text, q.order_index])).toEqual([['What do you fly?', 1], ['Why us?', 2], ['Anything else?', 3]]);
        expect(qs().slice(0, 2).map((q) => q.id)).toEqual([702, 701]);
        expect(W.db.tables.hr_interview_templates.find((t) => t.id === 70)?.name).toBe('Joining chat v2');
        // The answered question left out of the strings is still refused, and nothing is written.
        const before = writesSoFar();
        expect((await refusal(H.updateInterviewTemplate({ id: 70, name: 'Chat', questions: ['Why us?', 'What do you fly now?'] }, ORG))).clientCode).toBe('PROTOCOL_ANSWERED');
        expect(writesSoFar()).toBe(before);
        // An unanswered one may go.
        await H.updateInterviewTemplate({ id: 70, name: 'Chat', questions: ['What do you fly?'] }, ORG);
        expect(qs().map((q) => q.id)).toEqual([702]);
    });

    it('an unused protocol is deleted with its questions, audited; another org\'s is the cross-org denial', async () => {
        await expect(H.deleteInterviewTemplate(79, ORG)).rejects.toThrow();
        await H.deleteInterviewTemplate(70, ORG, { baseVersion: STAMP, userId: U.owner });
        expect(W.db.tables.hr_interview_templates).toEqual([]);
        expect(W.db.tables.hr_interview_questions).toEqual([]);
        expect(W.audits).toEqual([expect.objectContaining({ event: 'hr.protocol.deleted', templateId: 70, actorUserId: U.owner })]);
    });
});
