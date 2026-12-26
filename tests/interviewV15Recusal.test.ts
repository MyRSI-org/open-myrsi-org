// @vitest-environment node
// The hr bundle's case list reads a case only at caseAccess `full`, decided with the case's computed recusal
// (readCaseAccessMany), so a recused member gets nothing of the case. The bundle's staff interview list,
// hr_interview_detail and the self-service interviewer leg are retired (the case file reads people_interviews?case=, a seat
// people_interviews?scope=mine, Reschedule the sheet: tests/interviewCaseReads.test.ts); the only interviews the bundle
// carries are the reader's own applications' (My applications). The case world (tests/fixtures/peopleOpsCaseWorld.ts)
// answers every read but the interview's own rows and its panel.
import { describe, it, expect, beforeEach, vi } from 'vitest';

type Answer = { question_id: number; scorer_id: number | null; response_body: string; score: number };
const answer = (scorer: number | null): Answer => ({ question_id: 1, scorer_id: scorer, response_body: `answer by ${scorer}`, score: 3 });

const ivRow = (id: string, applicationId: string, application: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
    id, application_id: applicationId, template_id: 1, interviewer_id: 5, scheduled_at: null, completed_at: null,
    overall_notes: null, final_score: null, status: 'Scheduled', is_recommended: null, updated_at: '2026-10-10T00:00:00Z',
    template: null, interviewer: null, responses: [] as Answer[],
    application: { applicant_name: 'A', organization_id: 'org-1', linked_user_id: null, subject_user_id: null, complainant_user_id: null, ...application },
    ...over,
});

function chain(result: (preds: Record<string, unknown>) => { data: unknown; error: unknown }) {
    const preds: Record<string, unknown> = {};
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'order', 'limit', 'is']) b[m] = () => b;
    b.eq = (k: string, v: unknown) => { preds[k] = v; return b; };
    b.in = (k: string, v: unknown) => { preds[`in:${k}`] = v; return b; };
    b.maybeSingle = () => Promise.resolve(result(preds));
    b.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) => Promise.resolve(result(preds)).then(ok, ko);
    return b;
}
const iv = vi.hoisted(() => ({
    rows: [] as Array<Record<string, unknown>>,
    byId: null as string | null,
    panel: [] as Array<{ interview_id: string; user_id: number }>,
    panelFails: false,
}));
vi.mock('../lib/db/common', async (o) => {
    const base = (await import('./fixtures/peopleOpsCaseWorld')).mockCommon(await o());
    return {
        ...base,
        supabase: {
            ...base.supabase,
            from: (t: string) => (t === 'hr_interviews'
                // The self-service legs filter by their lead and their own applications; the staff list by neither.
                ? chain((p) => ({
                    data: iv.byId ? iv.rows.find((r) => r.id === iv.byId) ?? null : iv.rows.filter((r) =>
                        (p.interviewer_id === undefined || r.interviewer_id === p.interviewer_id)
                        && (p['in:application_id'] === undefined || (p['in:application_id'] as unknown[]).includes(r.application_id))),
                    error: null,
                }))
                : t === 'hr_interview_panel'
                    ? chain((p) => {
                        if (iv.panelFails) return { data: null, error: { code: '57014', message: 'timeout' } };
                        // The seat read asks for one member; the panel hydration (no user_id) gets no users, as before.
                        if (p.user_id === undefined) return { data: [], error: null };
                        const ids = (p['in:interview_id'] as string[] | undefined) ?? [];
                        return { data: iv.panel.filter((s) => s.user_id === p.user_id && ids.includes(s.interview_id)).map((s) => ({ interview_id: s.interview_id })), error: null };
                    })
                    : base.supabase.from(t)),
        },
    };
});

const { U, CASE, HELD, resetWorld } = await import('./fixtures/peopleOpsCaseWorld');
const { getHRApplications, getHRState } = await import('../lib/db/hr');
const { readCaseAccess } = await import('../lib/db/caseAccess');

const ORG = 'org-1';
const reader = (id: number) => ({ id, permissions: HELD[id] ?? [] });
// CASE.routine: a Routine conduct case on U.subject's squad, which U.lead heads: U.lead holds hr:recruiter and is recused.
const ROUTINE_CASE = { kind: 'conduct', sensitivity: 'routine', subject_user_id: U.subject, complainant_user_id: U.complainant };
const PLAIN = { kind: 'application', sensitivity: 'routine' };
const interviewsOf = async (id: number, permissions?: string[]) =>
    ((await getHRState(ORG, { id, permissions: permissions ?? HELD[id] ?? [] })).hr.interviews ?? []).map((i) => i.id).sort();

beforeEach(() => {
    resetWorld();
    iv.rows = [
        ivRow('plain', CASE.external, PLAIN),
        ivRow('hearing-routine', CASE.routine, ROUTINE_CASE, { overall_notes: 'the hearing notes', responses: [answer(U.worker)] }),
    ];
    iv.byId = null;
    iv.panel = [];
    iv.panelFails = false;
});

describe('The bundle carries no interview but the reader\'s own applications\'', () => {
    it('a caseworker reads no staff interview list: neither the plain interview nor the hearing', async () => {
        expect(await interviewsOf(U.worker)).toEqual([]);
        expect(await interviewsOf(U.owner)).toEqual([]);
    });

    it('a member leading an interview reads it on no hr answer (the interviewer leg is gone), whatever they hold', async () => {
        iv.rows = [
            ivRow('plain', CASE.external, PLAIN, { interviewer_id: U.lead }),
            ivRow('hearing-routine', CASE.routine, ROUTINE_CASE, { interviewer_id: U.lead, overall_notes: 'the hearing notes' }),
        ];
        for (const perms of [['hr:view'], HELD[U.lead]]) {
            const { hr } = await getHRState(ORG, { id: U.lead, permissions: perms });
            expect(hr.interviews).toEqual([]);
            expect(JSON.stringify(hr)).not.toContain('the hearing notes');
        }
    });
});

describe('the hr bundle\'s case list reads a case at caseAccess full', () => {
    const applicants = async (id: number) =>
        ((await getHRState(ORG, reader(id))) as { hr: { applicants: Array<{ id: string }> } }).hr.applicants;

    it('the recused squad lead and the subject (both hr:recruiter) get nothing of the case; a caseworker gets it', async () => {
        expect((await applicants(U.worker)).map((a) => a.id)).toContain(CASE.routine);
        for (const id of [U.lead, U.subject]) {
            expect((await applicants(id)).map((a) => a.id)).not.toContain(CASE.routine);
        }
    });

    it('for every case-file reader, a case is listed exactly when caseAccess reads it at full', async () => {
        const all = (await getHRApplications(ORG)).map((a) => a.id);
        expect(all.length).toBeGreaterThan(1);
        for (const id of [U.worker, U.owner, U.lead, U.subject, U.complainant]) {
            const listed = new Set((await applicants(id)).map((a) => a.id));
            for (const caseId of all) {
                const read = await readCaseAccess(ORG, caseId, { userId: id, permissions: HELD[id] });
                expect(listed.has(caseId), `reader ${id}, case ${caseId}`).toBe(read?.access.level === 'full');
            }
        }
    });
});

describe('a case-file holder\'s own applications, and a case no one can place', () => {
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const OWN = uuid(70);
    const LEGACY = uuid(71);
    const appRow = (id: string, over: Record<string, unknown>) => ({
        id, organization_id: ORG, kind: 'application', sensitivity: 'routine', assigned_recruiter_id: U.owner, subject_user_id: null,
        linked_user_id: null, complainant_user_id: null, complainant_withheld: false, outcome: null, ladder_stage: null,
        court_from_stage: null, ban_id: null, stage_due_at: null, notes: 'the recruiter notes', status: 'Applied', referral_source: 'NEW_USER',
        applicant_name: 'Applicant', applicant_discord_id: '', rsi_handle: 'h', created_at: '2026-11-01T00:00:00.000Z',
        updated_at: '2026-11-01T00:00:00.000Z', ...over,
    });
    type Listed = { id: string; linkedUserId?: number | null; notes?: string | null };
    const applicants = async (id: number, perms?: string[]) =>
        ((await getHRState(ORG, { id, permissions: perms ?? HELD[id] ?? [] })) as { hr: { applicants: Listed[] } }).hr.applicants;
    const push = async (row: Record<string, unknown>) => { (await import('./fixtures/peopleOpsCaseWorld')).W.db.tables.hr_applications.push(row); };

    it('a recruiter who applied sees their own application, as an hr:view member does, and never its case-list notes', async () => {
        await push(appRow(OWN, { linked_user_id: U.worker }));
        expect((await getHRApplications(ORG)).map((a) => a.id)).toContain(OWN);
        const mine = (await applicants(U.worker)).filter((a) => a.linkedUserId === U.worker);
        expect(mine.map((a) => a.id)).toEqual([OWN]);
        expect(JSON.stringify(mine)).not.toContain('the recruiter notes');
        // The rest of the caseworker's list is unchanged.
        expect((await applicants(U.worker)).map((a) => a.id)).toContain(CASE.routine);
        const member = (await applicants(U.worker, ['hr:view'])).filter((a) => a.linkedUserId === U.worker);
        expect(member.map((a) => a.id)).toEqual([OWN]);
    });

    it('a case whose linked user is not a member of the org is listed to no one, and the rest of the page still answers', async () => {
        await push(appRow(LEGACY, { linked_user_id: U.foreign }));
        expect((await getHRApplications(ORG)).map((a) => a.id)).toContain(LEGACY);
        const ids = (await applicants(U.worker)).map((a) => a.id);
        expect(ids).not.toContain(LEGACY);
        expect(ids).toContain(CASE.routine);
        expect(ids).toContain(CASE.external);
    });

    it('Their own application\'s interview rides, as a member\'s does; nobody else\'s', async () => {
        await push(appRow(OWN, { linked_user_id: U.worker }));
        iv.rows.push(ivRow('mine', OWN, { kind: 'application', sensitivity: 'routine', linked_user_id: U.worker }));
        expect(await interviewsOf(U.worker)).toEqual(['mine']);
        expect(await interviewsOf(U.worker, ['hr:view'])).toEqual(['mine']);
        expect(await interviewsOf(U.owner)).toEqual([]);
    });
});

// The sweep: a case read that fails leaves the case list off the hr answer, never the whole.
describe('a failed case read leaves the case slices off the hr answer, never the configuration', () => {
    it('a recusal input that cannot be read: no applicants; the reader\'s own interviews, templates, jobs and positions still answer', async () => {
        const { W } = await import('./fixtures/peopleOpsCaseWorld');
        const from = W.db.client.from.bind(W.db.client);
        W.db.client.from = ((t: string) => (t === 'hr_application_logs' ? chain(() => ({ data: null, error: { code: '57014', message: 'x' } })) : from(t))) as typeof W.db.client.from;
        const { hr } = await getHRState(ORG, reader(U.worker));
        expect('applicants' in hr).toBe(false);
        expect(hr.interviews).toEqual([]);
        expect(Array.isArray(hr.templates) && Array.isArray(hr.jobs) && Array.isArray(hr.positions) && Array.isArray(hr.transfers)).toBe(true);
    });

});
