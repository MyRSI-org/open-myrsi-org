// A withheld case answers nothing through a list's filters, its cursor or a join. Outside the unfaceted register,
// withheld rows leave uncounted: a kind or owner facet, a search, recruitment's own filter and its vacancy facet, and a
// member's casework each read the same whether or not a withheld case matches; the search's `next` appears only for a
// further READABLE match; onboarding never joins a withheld case's id to its member. Each test fails if its rule is
// undone (the review's probes, inverted).
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, NOW, W, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const { readCaseworkPage } = await import('../lib/db/peopleOpsReads/casework');
const { readMemberCasework } = await import('../lib/db/peopleOpsReads/memberCasework');
const { readRecruitment } = await import('../lib/db/peopleOpsReads/recruitment');
const { readOnboarding } = await import('../lib/db/peopleOpsReads/onboarding');
const { parseCaseworkCursor } = await import('../lib/peopleOpsReads');
const { openCaseHandle } = await import('../lib/caseHandle');

beforeEach(() => { resetWorld(); });

const base = { state: 'open' as const, kind: null, tier: null, owner: null, search: null, limit: 25, after: null };
const worker = actor(U.worker, ['hr:recruiter']);
const lead = actor(U.lead, ['hr:recruiter']);
/** A page's ids; a withheld row carries none (its handle stands in), so it reads as null. */
const ids = (p: { rows: Array<{ id?: string; withheld: boolean }> }) => p.rows.map((r) => (r.withheld ? null : r.id));
const caseOfHandle = (userId: number, r: { withheld: boolean; handle?: string }) =>
    (r.withheld ? openCaseHandle({ organizationId: ORG, userId }, 'case', r.handle) : null);
const noWithheld = (p: { rows: Array<{ withheld: boolean }> }) => p.rows.every((r) => !r.withheld);

describe('the register: a kind or owner facet never answers a withheld row\'s kind or owner', () => {
    it('kind: the sealed conduct case is under neither kind, and the page is uncounted', async () => {
        const conduct = await readCaseworkPage(ORG, worker, { ...base, kind: 'conduct' }, NOW);
        const application = await readCaseworkPage(ORG, worker, { ...base, kind: 'application' }, NOW);
        for (const p of [conduct, application]) {
            expect(ids(p)).not.toContain(CASE.sealed);
            expect(noWithheld(p)).toBe(true);
            expect(p.meta).toBeNull();
        }
        expect(ids(conduct)).toEqual([CASE.overdue, CASE.restricted]);
    });

    it('kind: a recused lead learns nothing of which withheld row is the ban appeal', async () => {
        expect(await readCaseworkPage(ORG, lead, { ...base, kind: 'ban_appeal' }, NOW)).toEqual({ rows: [], meta: null, next: null });
    });

    it('owner: the sealed row\'s owner and a stranger answer alike', async () => {
        const owner = await readCaseworkPage(ORG, worker, { ...base, owner: U.owner }, NOW);
        const other = await readCaseworkPage(ORG, worker, { ...base, owner: U.other }, NOW);
        expect(ids(owner)).toEqual([CASE.overdue]);
        expect(ids(other)).toEqual([]);
        expect([owner.meta, other.meta]).toEqual([null, null]);
        const none = await readCaseworkPage(ORG, worker, { ...base, owner: 'none' }, NOW);
        expect(noWithheld(none)).toBe(true);
    });

    it('the tier a withheld row already shows still keeps it in place, counted (the control)', async () => {
        const p = await readCaseworkPage(ORG, worker, { ...base, tier: 'sealed' }, NOW);
        expect(p.rows).toEqual([{ handle: expect.stringMatching(/^h1_/), withheld: true, sensitivity: 'sealed', createdAt: expect.any(String) }]);
        expect(caseOfHandle(U.worker, p.rows[0])).toBe(CASE.sealed);
        expect(p.meta?.returned).toBe(1);
    });
});

describe('recruitment: its own filter and its facets never answer a withheld application', () => {
    it('a sealed application under its vacancy reads as under any other: not there', async () => {
        const V1 = '11111111-0000-4000-8000-000000000001';
        const V2 = '11111111-0000-4000-8000-000000000002';
        const app = W.db.tables.hr_applications.find((r) => r.id === CASE.application)!;
        app.sensitivity = 'sealed'; app.vacancy_id = V1;
        const q = { view: 'list' as const, limit: 25, before: null, source: null, search: null };
        expect(await readRecruitment(ORG, worker, { ...q, vacancyId: V1 }, NOW)).toMatchObject({ rows: [], meta: null, next: null });
        expect(await readRecruitment(ORG, worker, { ...q, vacancyId: V2 }, NOW)).toMatchObject({ rows: [], meta: null, next: null });
        const boardView = await readRecruitment(ORG, worker, { ...q, view: 'board', vacancyId: null }, NOW);
        expect(ids(boardView)).toEqual([CASE.restrictedApp]);
    });
});

describe('a member\'s casework never names the subject of a withheld case', () => {
    it('the worker reads no sealed case about member 20; the recused lead reads nothing about their subordinate', async () => {
        const w = await readMemberCasework(ORG, worker, U.subject, { limit: 25, before: null }, NOW);
        expect(ids(w!)).not.toContain(CASE.sealed);
        expect(noWithheld(w!)).toBe(true);
        expect(await readMemberCasework(ORG, lead, U.subject, { limit: 25, before: null }, NOW)).toEqual({ rows: [], meta: null, next: null });
    });
});

describe('onboarding never joins a withheld case\'s id to its member', () => {
    it('a sealed accepted application: the track names its member, and its case as null', async () => {
        const app = W.db.tables.hr_applications.find((r) => r.id === CASE.application)!;
        app.sensitivity = 'sealed'; app.outcome = 'accepted'; app.decided_at = new Date(NOW).toISOString();
        W.db.tables.hr_onboarding_tracks = [{ id: '00000000-0000-4000-8000-000000000800', organization_id: ORG, user_id: U.applicant, case_id: CASE.application, accepted_at: new Date(NOW).toISOString(), started_at: null, verdict: null }];
        W.db.tables.hr_onboarding_checklist_items = [];
        W.db.tables.hr_onboarding_ticks = [];
        const reg = await readCaseworkPage(ORG, worker, { ...base, state: 'closed' }, NOW);
        expect(reg.rows.find((r) => caseOfHandle(U.worker, r) === CASE.application)).toMatchObject({ withheld: true });
        expect(JSON.stringify(reg)).not.toContain(CASE.application);
        const o = await readOnboarding(ORG, worker, { limit: 25, after: null });
        expect(o.tracks).toHaveLength(1);
        expect(o.tracks[0]).toMatchObject({ userId: U.applicant, caseId: null });
        expect(JSON.stringify(o)).not.toContain(CASE.application);
        // A reader the case is open to gets its id.
        app.sensitivity = 'routine';
        expect((await readOnboarding(ORG, worker, { limit: 25, after: null })).tracks[0].caseId).toBe(CASE.application);
    });
});

describe('a search\'s cursor appears only for a further readable match', () => {
    const name = (id: string, n: string) => { W.db.tables.hr_applications.find((r) => r.id === id)!.applicant_name = n; };
    beforeEach(() => {
        for (const r of W.db.tables.hr_applications) { r.applicant_name = 'Other'; r.rsi_handle = 'h'; }
    });

    it('limit 1: a sealed match after the last readable one leaves no cursor, exactly as no match does', async () => {
        name(CASE.overdue, 'Zed Quill');
        name(CASE.sealed, 'Zed Quill');
        const hit = await readCaseworkPage(ORG, worker, { ...base, search: 'Zed', limit: 1 }, NOW);
        name(CASE.sealed, 'Nobody');
        const miss = await readCaseworkPage(ORG, worker, { ...base, search: 'Zed', limit: 1 }, NOW);
        expect(hit).toEqual(miss);
        expect(hit).toMatchObject({ next: null, meta: null });
        expect(ids(hit)).toEqual([CASE.overdue]);
    });

    it('limit 25 (the handler\'s smallest page): 25 readable matches and a sealed one read as 25 and none', async () => {
        const rows = W.db.tables.hr_applications;
        const day = 86_400_000;
        for (let i = 0; i < 25; i++) {
            rows.push({ ...rows.find((r) => r.id === CASE.overdue)!, id: `22222222-0000-4000-8000-${String(i).padStart(12, '0')}`,
                applicant_name: `Zed ${i}`, assigned_recruiter_id: null, stage_due_at: null, created_at: new Date(NOW - (60 + i) * day).toISOString() });
        }
        name(CASE.sealed, 'Zed Quill');
        const hit = await readCaseworkPage(ORG, worker, { ...base, search: 'Zed', limit: 25 }, NOW);
        name(CASE.sealed, 'Nobody');
        const miss = await readCaseworkPage(ORG, worker, { ...base, search: 'Zed', limit: 25 }, NOW);
        expect(hit.rows).toHaveLength(25);
        expect(hit).toEqual(miss);
        expect(hit.next).toBeNull();
    });

    it('a further readable match does give a cursor, and it names a row the viewer was shown', async () => {
        name(CASE.overdue, 'Zed Quill');
        name(CASE.sealed, 'Zed Quill');
        name(CASE.restricted, 'Zed Two');
        const p = await readCaseworkPage(ORG, worker, { ...base, search: 'Zed', limit: 1 }, NOW);
        expect(ids(p)).toEqual([CASE.overdue]);
        // Sealed for its viewer like every `next`; opened, it names a row the viewer was shown.
        const opened = parseCaseworkCursor(openCaseHandle({ organizationId: ORG, userId: U.worker }, 'casework-cursor', p.next));
        expect(opened).toMatchObject({ id: CASE.overdue });
        const two = await readCaseworkPage(ORG, worker, { ...base, search: 'Zed', limit: 1, after: opened as never }, NOW);
        expect(ids(two)).toEqual([CASE.restricted]);
        expect(two.next).toBeNull();
    });

    it('recruitment\'s search reads the same way', async () => {
        const q = { view: 'list' as const, limit: 1, before: null, source: null, vacancyId: null };
        name(CASE.restrictedApp, 'Zed Quill');
        name(CASE.application, 'Zed Quill');
        W.db.tables.hr_applications.find((r) => r.id === CASE.application)!.sensitivity = 'sealed';
        const hit = await readRecruitment(ORG, worker, { ...q, search: 'Zed' }, NOW);
        name(CASE.application, 'Nobody');
        const miss = await readRecruitment(ORG, worker, { ...q, search: 'Zed' }, NOW);
        expect(hit).toEqual(miss);
        expect(hit.next).toBeNull();
    });
});
