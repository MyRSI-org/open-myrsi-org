// people_ops_search?q= (Search Centre's People Ops results). Full access only: a case the viewer reads as a row,
// withheld, or not at all is never a result and never counted; the answer carries no count and no meta; a cut
// result says so without saying how many; a failed read throws, never an empty result.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, NOW, W, actor, resetWorld, uuid } = await import('./fixtures/peopleOpsReadsWorld');
const { readPeopleOpsSearch, PEOPLE_SEARCH_RESULTS } = await import('../lib/db/peopleOpsReads/search');

beforeEach(() => { resetWorld(); });

describe('full access only', () => {
    it('a caseworker finds the Routine matches (decided ones too); the Restricted, Sealed and appeal matches are not results', async () => {
        const r = await readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), 'twenty', NOW);
        expect(r.rows.map((x) => x.id)).toEqual([CASE.overdue, CASE.closed]);
        expect(r.rows.every((x) => x.level === 'full' && !x.withheld)).toBe(true);
        expect(r.cut).toBe(false);
    });

    it('a recused caseworker finds nothing about the member they command, and is told nothing of it', async () => {
        const r = await readPeopleOpsSearch(ORG, actor(U.lead, ['hr:recruiter']), 'twenty', NOW);
        expect(r).toEqual({ rows: [], cut: false });
    });

    it('never a case about the searcher, whatever they type', async () => {
        const r = await readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), 'eleven', NOW);
        expect(r.rows).toEqual([]);
    });

    it('the answer is rows and a cut flag: no count, no meta, no withheld key', async () => {
        const r = await readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), 'member', NOW);
        expect(Object.keys(r).sort()).toEqual(['cut', 'rows']);
        expect(JSON.stringify(r)).not.toMatch(/withheld":true|"meta"|"count"|"total"/);
    });

    it('the typed text cannot change the filter (a regex literal, quoted)', async () => {
        for (const q of ['.*', 'x),or(id.not.is.null', '"', '\\']) {
            const r = await readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), q, NOW);
            expect(r.rows, q).toEqual([]);
        }
    });
});

// v15's HR search found postings (title) and interviews (interviewer, protocol). The People Ops group is cases, so a
// search reaches the cases on an opening whose title matches and the case of an interview whose protocol or interviewer
// matches; each side match is this org's, and every case still passes caseAccess (full only).
describe('openings and interviews reach their cases', () => {
    const OTHER_ORG = 'org-other-c4-review';
    const seedSide = () => {
        W.db.tables.hr_job_postings.push({ id: uuid(800), organization_id: ORG, title: 'Flight Medic' });
        const app = W.db.tables.hr_applications.find((r) => r.id === CASE.application)!;
        app.vacancy_id = uuid(800);
        W.db.tables.hr_interview_templates = [
            { id: 4, organization_id: ORG, name: 'Instructor Board' },
            { id: 5, organization_id: OTHER_ORG, name: 'Instructor Board' },
        ];
        W.db.tables.hr_interviews.push(
            { id: uuid(900), application_id: CASE.application, template_id: 4, interviewer_id: U.panellist, scheduled_at: new Date(NOW).toISOString() },
            // Another org's protocol of the same name, on one of this org's cases: never a way in.
            { id: uuid(901), application_id: CASE.overdue, template_id: 5, interviewer_id: null, scheduled_at: new Date(NOW).toISOString() },
        );
    };

    it('an opening\'s title finds the cases on it', async () => {
        seedSide();
        const r = await readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), 'flight medic', NOW);
        expect(r.rows.map((x) => x.id)).toEqual([CASE.application]);
    });

    it('an interview\'s protocol finds its case; another org\'s protocol of that name finds nothing', async () => {
        seedSide();
        const r = await readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), 'instructor board', NOW);
        expect(r.rows.map((x) => x.id)).toEqual([CASE.application]);
    });

    it('an interviewer\'s name finds the cases they interviewed', async () => {
        seedSide();
        const r = await readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), 'member 61', NOW);
        expect(r.rows.map((x) => x.id)).toEqual([CASE.application]);
    });

    it('a side read that fails throws, never a narrower answer', async () => {
        seedSide();
        W.db.fail = (c) => (c.table === 'hr_interviews' ? { code: 'XX000', message: 'down' } : null);
        await expect(readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), 'instructor board', NOW)).rejects.toThrow();
    });
});

describe('a cut search says so, never how many', () => {
    it('more full matches than it sends', async () => {
        for (let i = 0; i < PEOPLE_SEARCH_RESULTS + 2; i++) {
            W.db.tables.hr_applications.push({
                ...W.db.tables.hr_applications.find((r) => r.id === CASE.application)!,
                id: uuid(1000 + i), applicant_name: `Searchable ${i}`, created_at: new Date(NOW - i * 1000).toISOString(),
            });
        }
        const r = await readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), 'searchable', NOW);
        expect(r.rows).toHaveLength(PEOPLE_SEARCH_RESULTS);
        expect(r.cut).toBe(true);
    });
});

describe('strict', () => {
    it('a failed read throws, never an empty result', async () => {
        W.db.fail = (c) => (c.table === 'hr_applications' ? { code: 'XX000', message: 'down' } : null);
        await expect(readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), 'twenty', NOW)).rejects.toThrow();
    });
    it('an empty search is refused, never "everything"', async () => {
        await expect(readPeopleOpsSearch(ORG, actor(U.worker, ['hr:recruiter']), '  ', NOW)).rejects.toThrow();
    });
});
