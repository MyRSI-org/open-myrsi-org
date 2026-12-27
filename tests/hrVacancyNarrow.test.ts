import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// A viewer without hr:manager reads only the Open vacancies' id, title, status and updated time, on every path that hands
// them out: the hr answer from the boot's combined lists read and read alone (subset=hr), and the by-id detail behind the
// hr_update live patch (null for a vacancy that is not Open, which the browser takes as removal). A manager (hr:manager
// by role, hr:admin through the ladder, or hr:manager in the resolved set an office grant adds to) reads them as before.
// A Client reads none (the hr slice and both subsets are refused it, by the Client ROLE ID). Measured (statements, the
// fake PostgREST; one vacancy names a position, so a whole read adds the position bars): a member's hr answer read alone:
// 5, was 8 (no position-bar read for the narrow rows) a member's detail of the positioned Open: 1, was 4 (the vacancy,
// then the position bar's reads) a member's detail of a Draft: 1, was 1 (it answers null, was the Draft with its brief) a
// manager's: unchanged (12 and 4) Mutation-proved: readsWholeVacancies answering true (the member reads Drafts and
// briefs); the detail's status filter dropped (a Draft answers); the combined read's embed filter dropped (Drafts on the
// boot's lists).

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));
vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: h.fake.supabase };
});
const hr = await import('../lib/db/hr');
const { readOrgLists } = await import('../lib/db/orgLists');
const { bootListsFor } = await import('../lib/db');
const { MEMBER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { SUBSET_DENIED_TO_CLIENTS, bundleSlicesDeniedTo } = await import('../api/query');
const { openingsReadKey } = await import('../components/views/peopleOps/openings/openingsModel');

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BRIEF = 'Internal brief: who we really want';
const STATUSES = ['Draft', 'Open', 'Closed', 'Filled', 'Open'] as const;
const POSITIONED = id(2);
const DRAFT = id(1);

const member = { id: 5, permissions: [...MEMBER_DEFAULT_PERMS] };
const recruiter = { id: 6, permissions: [...MEMBER_DEFAULT_PERMS, 'hr:recruiter'] };
const managers = {
    'hr:manager by role': { id: 7, permissions: [...MEMBER_DEFAULT_PERMS, 'hr:manager'] },
    'hr:admin through the ladder': { id: 7, permissions: [...MEMBER_DEFAULT_PERMS, 'hr:admin'] },
    // An office grant reaches the reads as the resolved set the context builds: hr:manager is in it.
    'an office grant': { id: 7, permissions: [...MEMBER_DEFAULT_PERMS, 'hr:recruiter', 'hr:manager'] },
};

function seed() {
    h.fake.reset();
    h.fake.project = true;
    h.fake.projectEmbeds = true;
    h.fake.children = { organizations: 'organization_id' };
    h.fake.tables = {
        organizations: [{ id: ORG, pricing_tier: 'pro', subscription_status: 'active', features: {} }],
        hr_job_postings: [
            ...STATUSES.map((status, i) => ({
                id: id(i + 1), organization_id: ORG, title: `Vacancy ${i + 1}`, department: 'Ops', description: BRIEF, requirements: ['r'],
                status, created_at: `2026-12-0${i + 1}T00:00:00Z`, updated_at: `2026-12-1${i}T00:00:00Z`,
                position_id: id(i + 1) === POSITIONED ? 3 : null, mode: 'open', seats: 2, closes_at: null, commitment: 'weekly', reader_label: null,
                position: id(i + 1) === POSITIONED ? { id: 3, name: 'Pilot', description: 'p', icon: null, department: 'Ops' } : null,
            })),
            { id: id(9), organization_id: OTHER, title: 'Theirs', status: 'Open', created_at: '2026-12-09T00:00:00Z', updated_at: null },
        ],
        personnel_positions: [{ id: 3, organization_id: ORG, name: 'Pilot', description: 'p', icon: null, department: 'Ops' }],
        position_requirements: [],
    };
}
beforeEach(seed);

const statements = async <T>(run: () => Promise<T>): Promise<{ answer: T; n: number }> => {
    const from = h.fake.calls.length;
    const answer = await run();
    return { answer, n: h.fake.calls.length - from };
};
const OPEN_KEYS = ['id', 'status', 'title', 'updatedAt'];

describe('A viewer without hr:manager reads the Open vacancies narrow, on every path', () => {
    it.each([['a member', member], ['a recruiter (casework below manager)', recruiter]])('%s: the hr answer read alone', async (_who, who) => {
        const { answer, n } = await statements(() => hr.getHRState(ORG, who));
        const jobs = answer.hr.jobs as Array<Record<string, unknown>>;
        expect(jobs.map((j) => j.id).sort()).toEqual([id(2), id(5)]);
        for (const j of jobs) expect(Object.keys(j).sort()).toEqual(OPEN_KEYS);
        expect(JSON.stringify(answer)).not.toContain(BRIEF);
        expect(h.fake.calls.some((c) => c.table === 'personnel_positions' && c.select !== 'id, organization_id, name, description, icon, department, created_at, updated_at')).toBe(false);
        expect(h.fake.calls.some((c) => c.table === 'position_requirements')).toBe(false);
        if (who === member) expect(n).toBe(5); // was 8
    });

    it('a member: the same rows from the boot\'s combined lists read, no vacancy statement of its own', async () => {
        const lists = readOrgLists(ORG, bootListsFor({}, false));
        await lists;
        const before = h.fake.calls.length;
        const { hr: slice } = await hr.getHRState(ORG, member, lists);
        expect(h.fake.calls.slice(before).some((c) => c.table === 'hr_job_postings')).toBe(false);
        seed();
        const { hr: alone } = await hr.getHRState(ORG, member);
        expect(slice.jobs).toEqual(alone.jobs);
    });

    it('a member: the detail answers an Open vacancy narrow and anything else null, in one statement', async () => {
        const open = await statements(() => hr.getJobPostingDetail(ORG, POSITIONED, member));
        expect(Object.keys(open.answer ?? {}).sort()).toEqual(OPEN_KEYS);
        expect(open.n).toBe(1); // was 4
        for (const other of [DRAFT, id(3), id(4), id(9)]) {
            const d = await statements(() => hr.getJobPostingDetail(ORG, other, member));
            expect(d.answer, other).toBeNull();
            expect(d.n).toBe(1); // was 1, the Draft with its brief
        }
        // Read-parity: the detail's row is the list's row.
        const { hr: slice } = await hr.getHRState(ORG, member);
        expect((slice.jobs as unknown[]).find((j) => (j as { id: string }).id === POSITIONED)).toEqual(open.answer);
    });

    it('People Ops draws the same for a member: the open list and the Openings read key', async () => {
        const { hr: narrow } = await hr.getHRState(ORG, member);
        seed();
        const { hr: whole } = await hr.getHRState(ORG, managers['hr:manager by role']);
        const openOf = (jobs: ReadonlyArray<{ id: string; title: string; status: unknown }>) => jobs.filter((j) => j.status === 'Open').map((j) => ({ id: j.id, title: j.title }));
        expect(openOf(narrow.jobs)).toEqual(openOf(whole.jobs));
        // The key moves on the same Open rows' changes; a Draft's edit no longer moves a member's Openings page.
        expect(openingsReadKey(narrow.jobs)).toBe(openingsReadKey(whole.jobs.filter((j) => j.status === 'Open')));
    });
});

describe('a manager reads them whole, by role, ladder or office grant alike', () => {
    it.each(Object.entries(managers))('%s: every status with its brief and its bar; the detail whole', async (_how, who) => {
        const { answer, n } = await statements(() => hr.getHRState(ORG, who));
        const jobs = answer.hr.jobs as Array<Record<string, unknown>>;
        expect(jobs.map((j) => j.status)).toEqual(['Open', 'Filled', 'Closed', 'Open', 'Draft']);
        expect(jobs.every((j) => j.description === BRIEF)).toBe(true);
        expect(jobs.find((j) => j.id === POSITIONED)?.inheritedRequirements).toEqual(expect.objectContaining({ state: 'ok' }));
        expect(n).toBe(11); // the positions' requirements are one statement: their count rides the page
        const draft = await statements(() => hr.getJobPostingDetail(ORG, DRAFT, who));
        expect(draft.answer).toEqual(jobs.find((j) => j.id === DRAFT));
        const positioned = await statements(() => hr.getJobPostingDetail(ORG, POSITIONED, who));
        expect(positioned.n).toBe(3); // the same one statement
    });

    it('the three answer the same vacancies, byte for byte', async () => {
        const out: string[] = [];
        for (const who of Object.values(managers)) { seed(); out.push(JSON.stringify((await hr.getHRState(ORG, who)).hr.jobs)); }
        expect(new Set(out).size).toBe(1);
    });
});

describe('a Client reads none', () => {
    it('the hr slice is off the boot and both subsets are refused, by the Client ROLE ID', () => {
        expect(bundleSlicesDeniedTo({ permissions: [...MEMBER_DEFAULT_PERMS, 'hr:manager'] }, true).hr).toBe(true);
        expect(SUBSET_DENIED_TO_CLIENTS).toEqual(expect.arrayContaining(['hr', 'hr_job_detail']));
    });
});
