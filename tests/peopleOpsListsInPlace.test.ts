// The other People Ops lists through caseAccess. Recruitment: a card's facts only for a reader in full, a Restricted
// application its row, a withheld one left out uncounted (no meta). A member's casework: the readable cases about them;
// ONE null for an id not here; nothing for the viewer's own id. My requests: the viewer's own self-filed cases only,
// never the tier or the notes. Onboarding: the open tracks with their ticks, a case id only where the viewer reads that
// case. Setup: the column defaults, marked not stored, when the org has no settings row. (What a withheld row would
// answer on each of these is pinned in tests/peopleOpsWithheldAnswersNothing.test.ts.)
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, SECRET, NOW, W, actor, resetWorld, uuid } = await import('./fixtures/peopleOpsReadsWorld');
const { readRecruitment } = await import('../lib/db/peopleOpsReads/recruitment');
const { readMemberCasework } = await import('../lib/db/peopleOpsReads/memberCasework');
const { readMyRequests } = await import('../lib/db/peopleOpsReads/myRequests');
const { readOnboarding } = await import('../lib/db/peopleOpsReads/onboarding');
const { readPeopleOpsSetup } = await import('../lib/db/peopleOpsReads/setup');

beforeEach(() => { resetWorld(); });

const { parseCreatedCursor } = await import('../lib/peopleOpsReads');
const { openCaseHandle } = await import('../lib/caseHandle');

const worker = actor(U.worker, ['hr:recruiter']);
const mc = { limit: 25, before: null };
const board ={ view: 'board' as const, limit: 25, before: null, vacancyId: null, source: null, search: null };

describe('recruitment', () => {
    it('a card rides only at full; a Restricted application is its row; oldest first; never a meta', async () => {
        const r = await readRecruitment(ORG, worker, board, NOW);
        expect(r.rows.map((x) => x.id)).toEqual([CASE.application, CASE.restrictedApp]);
        const [full, row] = r.rows;
        expect(full).toMatchObject({ level: 'full', card: { source: 'member' } });
        expect(row).toMatchObject({ level: 'row', card: null });
        expect(r.meta).toBeNull();
        expect(r.next).toBeNull();
    });

    it('a sealed application is left out, uncounted', async () => {
        W.db.tables.hr_applications.find((x) => x.id === CASE.application)!.sensitivity = 'sealed';
        const r = await readRecruitment(ORG, worker, board, NOW);
        expect(r.rows.map((x) => [x.id, x.withheld])).toEqual([[CASE.restrictedApp, false]]);
        expect(r.meta).toBeNull();
    });

    it('the list filters in SQL and a search leaves withheld matches out, uncounted', async () => {
        const list = { ...board, view: 'list' as const };
        expect((await readRecruitment(ORG, worker, { ...list, source: 'discord' }, NOW)).rows.map((x) => x.id)).toEqual([CASE.restrictedApp]);
        W.db.tables.hr_applications.find((x) => x.id === CASE.application)!.sensitivity = 'sealed';
        const s = await readRecruitment(ORG, worker, { ...list, search: 'sixty' }, NOW);
        expect(s.rows.map((x) => x.id)).toEqual([CASE.restrictedApp]);
        expect(s.meta).toBeNull();
    });
});

describe('a member\'s casework', () => {
    it('the readable cases about them, newest first, keyset-paged; never a meta', async () => {
        const p = await readMemberCasework(ORG, worker, U.subject, mc, NOW);
        expect(p?.rows.map((r) => [r.id, r.withheld])).toEqual([
            [CASE.appeal, false], [CASE.restricted, false], [CASE.overdue, false], [CASE.closed, false],
        ]);
        expect(p?.meta).toBeNull();
        expect(p?.next).toBeNull();
        expect(JSON.stringify(p)).not.toContain(SECRET);
        const one = await readMemberCasework(ORG, worker, U.subject, { limit: 2, before: null }, NOW);
        expect(one?.rows.map((r) => r.id)).toEqual([CASE.appeal, CASE.restricted]);
        // The cursor leaves sealed for its viewer; the handler opens it as here.
        expect(one?.next).not.toContain(CASE.restricted);
        const opened = openCaseHandle({ organizationId: ORG, userId: U.worker }, 'member-casework-cursor', one?.next);
        const two = await readMemberCasework(ORG, worker, U.subject, { limit: 2, before: parseCreatedCursor(opened) as never }, NOW);
        expect(two?.rows.map((r) => r.id)).toEqual([CASE.overdue, CASE.closed]);
        expect(two?.next).toBeNull();
    });
    it('ONE null for an id not here; nothing for the viewer\'s own id', async () => {
        expect(await readMemberCasework(ORG, worker, U.foreign, mc, NOW)).toBeNull();
        expect(await readMemberCasework(ORG, worker, 4242, mc, NOW)).toBeNull();
        expect(await readMemberCasework(ORG, worker, U.worker, mc, NOW)).toEqual({ rows: [], meta: null, next: null });
    });
});

describe('my requests', () => {
    it('the viewer\'s own self-filed cases only; never the tier or the notes', async () => {
        const m = await readMyRequests(ORG, U.applicant, NOW);
        expect(m.open.map((r) => r.id)).toEqual([CASE.application]);
        expect(m.closed).toEqual([]);
        const wire = JSON.stringify(m);
        expect(wire).not.toContain(SECRET);
        expect(wire).not.toContain('sensitivity');
        // The subject of a staff-opened conduct case files nothing: it is not their request.
        const subject = await readMyRequests(ORG, U.subject, NOW);
        expect(subject.open.map((r) => r.id)).toEqual([CASE.appeal]);
    });

    // Each row says what was asked, and an open application its next interview; every name is this org's (a level id
    // that is another org's names nothing), and the vetting case's data never rides.
    it('each row says what was asked: the units, the level, the opening; an open application its next interview', async () => {
        const base = W.db.tables.hr_applications.find((r) => r.id === CASE.application)!;
        const app = base;
        app.vacancy_id = uuid(810);
        const TRANSFER = uuid(811);
        const VETTING = uuid(812);
        const FOREIGN_ASK = uuid(813);
        const created = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
        W.db.tables.hr_applications.push(
            { ...base, id: TRANSFER, kind: 'transfer', vacancy_id: null, subject_user_id: U.applicant, created_at: created(3) },
            { ...base, id: VETTING, kind: 'vetting', vacancy_id: null, subject_user_id: U.applicant, created_at: created(4), vetting_data: { requestedClearanceId: 4, panelNotes: SECRET } },
            { ...base, id: FOREIGN_ASK, kind: 'vetting', vacancy_id: null, subject_user_id: U.applicant, created_at: created(5), vetting_data: { requestedClearanceId: 5 } },
        );
        W.db.tables.hr_job_postings.push({ id: uuid(810), organization_id: ORG, title: 'Flight Instructor', department: 'Training Wing' });
        W.db.tables.hr_transfer_requests = [{ id: 1, organization_id: ORG, case_id: TRANSFER, current_unit_id: 100, target_unit_id: 101 }];
        for (const u of W.db.tables.units) u.name = u.id === 100 ? '2nd Flight' : '3rd Flight';
        W.db.tables.security_clearances = [
            { id: 4, organization_id: ORG, level: 4, name: 'Secret' },
            { id: 5, organization_id: 'org-elsewhere', level: 5, name: 'Elsewhere' },
        ];
        const soon = new Date(NOW + 3_600_000).toISOString();
        W.db.tables.hr_interviews.push(
            { id: uuid(820), application_id: CASE.application, scheduled_at: new Date(NOW - 86_400_000).toISOString(), completed_at: new Date(NOW - 86_000_000).toISOString() },
            { id: uuid(821), application_id: CASE.application, scheduled_at: soon, completed_at: null },
        );
        const m = await readMyRequests(ORG, U.applicant, NOW);
        const of = (id: string) => m.open.find((r) => r.id === id);
        expect(of(CASE.application)).toMatchObject({ title: 'Flight Instructor · Training Wing', interviewAt: soon });
        expect(of(TRANSFER)).toMatchObject({ title: '2nd Flight → 3rd Flight', interviewAt: null });
        expect(of(VETTING)).toMatchObject({ title: 'L4 Secret' });
        expect(of(FOREIGN_ASK)).toMatchObject({ title: null });
        const wire = JSON.stringify(m);
        expect(wire).not.toContain(SECRET);
        expect(wire).not.toContain('Elsewhere');
        expect(wire).not.toContain('requestedClearanceId');
    });
});

describe('onboarding and setup', () => {
    it('the open tracks with their ticks, oldest first; a decided track is not listed', async () => {
        W.db.tables.hr_onboarding_tracks = [
            { id: uuid(800), organization_id: ORG, user_id: U.applicant, case_id: CASE.application, accepted_at: '2026-10-02T00:00:00Z', started_at: null, verdict: null },
            { id: uuid(801), organization_id: ORG, user_id: U.other, case_id: null, accepted_at: '2026-10-01T00:00:00Z', started_at: '2026-10-01T00:00:00Z', ends_at: '2026-10-31T00:00:00Z', verdict: null },
            { id: uuid(802), organization_id: ORG, user_id: U.owner, case_id: null, accepted_at: '2026-09-01T00:00:00Z', verdict: 'confirm' },
        ];
        W.db.tables.hr_onboarding_checklist_items = [{ id: 'item-1', organization_id: ORG, label: 'Fly once', position: 1, archived_at: null }];
        W.db.tables.hr_onboarding_ticks = [{ id: 't1', organization_id: ORG, track_id: uuid(801), item_id: 'item-1' }];
        const o = await readOnboarding(ORG, worker, { limit: 25, after: null });
        expect(o.tracks.map((t) => [t.id, t.tickedItemIds, t.caseId])).toEqual([[uuid(801), ['item-1'], null], [uuid(800), [], CASE.application]]);
        expect(o.tracksMeta).toMatchObject({ returned: 2 });
        expect(o.tracksNext).toBeNull();
        const one = await readOnboarding(ORG, worker, { limit: 1, after: null });
        expect(one.tracks.map((t) => t.id)).toEqual([uuid(801)]);
        const two = await readOnboarding(ORG, worker, { limit: 1, after: parseCreatedCursor(one.tracksNext) as never });
        expect(two.tracks.map((t) => t.id)).toEqual([uuid(800)]);
        expect(two.tracksNext).toBeNull();
        expect(o.checklist).toEqual([{ id: 'item-1', label: 'Fly once', position: 1 }]);
    });

    it('setup answers the column defaults, marked not stored, for an org with no settings row', async () => {
        const s = await readPeopleOpsSetup(ORG);
        expect(s.settings).toMatchObject({ stored: false, version: 0, caseSlaDays: 7, defaultTiers: { vetting: 'restricted' } });
        W.db.tables.hr_settings = [{
            organization_id: ORG, sponsorship_mode: 'required', decline_cooldown_days: 30, openings_model: 'general', probation_days: 45,
            case_sla_days: 10, default_tier_application: 'routine', default_tier_vetting: 'routine', default_tier_transfer: 'routine',
            default_tier_conduct: 'sealed', default_tier_ban_appeal: 'restricted', version: 4, pipeline_version: 2, updated_at: '2026-10-01T00:00:00Z',
        }];
        expect((await readPeopleOpsSetup(ORG)).settings).toMatchObject({ stored: true, version: 4, sponsorshipMode: 'required', defaultTiers: { conduct: 'sealed' } });
    });
});
