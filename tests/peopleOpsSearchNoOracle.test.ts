// People Ops' two case searches (people_ops_search, readPeopleOpsSearch; Search's `case` kind, searchCases) answer the
// same, rows and `cut`, with and without cases the viewer cannot read in full holding the term; Sealed and Restricted
// cases (left out in SQL, readCaseSearchScope's `full`), and cases recusal lowers to withheld (left out uncounted,
// readReadableOnly), each NEWER than every readable match. The scenarios sit on the old thresholds (100 rows scanned,
// 1,000 rows read), where the cut used to be told by rows the viewer could not read.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { timeBudget } from './helpers/timeBudget';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, NOW, W, actor, resetWorld, uuid } = await import('./fixtures/peopleOpsReadsWorld');
const { readPeopleOpsSearch, searchCases, PEOPLE_SEARCH_SCAN, CASE_SEARCH_READ } = await import('../lib/db/peopleOpsReads/search');

const TERM = 'kestrel';
const MIN = 60_000;
const atMin = (m: number) => new Date(NOW - m * MIN).toISOString();

/** A Routine conduct case named for the term, `ageMin` minutes old (smaller is newer). */
function kestrel(n: number, ageMin: number, over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id: uuid(10_000 + n), organization_id: ORG, kind: 'conduct', sensitivity: 'routine', assigned_recruiter_id: null,
        subject_user_id: U.other, linked_user_id: null, complainant_user_id: null, complainant_withheld: false, outcome: null,
        ladder_stage: 'reported', court_from_stage: null, ban_id: null, stage_due_at: null, stage_id: null, notes: null,
        vetting_data: null, applicant_name: `Kestrel Pilot ${n}`, rsi_handle: `kp${n}`, applicant_discord_id: null, origin: 'staff',
        internal: false, created_at: atMin(ageMin), decided_at: null, vacancy_id: null, ...over,
    };
}

/**
 * `readable` cases U.lead reads in full, older than every hidden one; with `hidden`, that many each of recused (unless
 * `recused` is false), Sealed and Restricted.
 */
function seed(readable: number, hidden: number, withHidden: boolean, recused = true): void {
    resetWorld();
    const cases = W.db.tables.hr_applications;
    for (let i = 0; i < readable; i++) cases.push(kestrel(i, 10_000 + i));
    if (!withHidden) return;
    for (let i = 0; i < hidden; i++) {
        // About the member U.lead commands (their squad): recused, withheld to them whatever the tier.
        if (recused) cases.push(kestrel(3000 + i, i, { subject_user_id: U.subject }));
        // Sealed and Restricted: withheld or its row only to a caseworker, never a search result.
        cases.push(kestrel(6000 + i, i, { sensitivity: 'sealed' }));
        cases.push(kestrel(9000 + i, i, { sensitivity: 'restricted' }));
    }
}

const lead = actor(U.lead, ['hr:recruiter']);

beforeEach(() => { resetWorld(); });

describe('people_ops_search: nothing the viewer cannot read moves the answer', () => {
    it.each([
        ['the finding\'s case: 20 readable, 80 hidden of each kind', 20, PEOPLE_SEARCH_SCAN - 20],
        ['readable rows past the page, the scan ceiling filled by hidden rows', 30, PEOPLE_SEARCH_SCAN],
        ['no readable row, the scan ceiling filled by hidden rows', 0, PEOPLE_SEARCH_SCAN],
    ])('%s', async (_what, readable, hidden) => {
        seed(readable, hidden, false);
        const without = await readPeopleOpsSearch(ORG, lead, TERM, NOW);
        seed(readable, hidden, true);
        const withHidden = await readPeopleOpsSearch(ORG, lead, TERM, NOW);
        expect(JSON.stringify(withHidden)).toBe(JSON.stringify(without));
        expect(without.rows).toHaveLength(Math.min(readable, 25));
        expect(without.cut).toBe(readable > 25);
    }, timeBudget(30_000));
});

describe('the Search page\'s case kind: nothing the viewer cannot read moves the answer', () => {
    it('5 readable matches and a full read of 1,000 hidden ones newer than them', async () => {
        seed(5, CASE_SEARCH_READ, false);
        const without = await searchCases(ORG, lead, { words: [TERM] }, NOW);
        seed(5, CASE_SEARCH_READ, true);
        const withHidden = await searchCases(ORG, lead, { words: [TERM] }, NOW);
        expect(JSON.stringify(withHidden)).toBe(JSON.stringify(without));
        expect(without.rows).toHaveLength(5);
        expect(without.cut).toBe(false);
    }, timeBudget(60_000));

    it('the recents\' re-check by id answers the same', async () => {
        seed(5, 50, true);
        const ids = W.db.tables.hr_applications.map((r) => String(r.id)).filter((id) => id >= uuid(10_000));
        const found = await searchCases(ORG, lead, { ids }, NOW);
        expect(found.rows.map((f) => f.row.id).sort()).toEqual(Array.from({ length: 5 }, (_, i) => uuid(10_000 + i)).sort());
        expect(found.cut).toBe(false);
    }, timeBudget(30_000));
});

describe('Sealed and Restricted cases never enter the search read (readCaseSearchScope\'s full-access narrowing, in SQL)', () => {
    // More Sealed and Restricted matches than every window readReadableOnly reads could hold, newer than every readable
    // one and none recused: were they read and dropped after, the windows would run out before the readable rows and
    // `cut` would turn on. Left out in SQL, the answer is the one without them.
    it('people_ops_search: 450 of each, past four windows of 100', async () => {
        const hidden = 450;
        seed(5, hidden, false, false);
        const without = await readPeopleOpsSearch(ORG, lead, TERM, NOW);
        seed(5, hidden, true, false);
        const withHidden = await readPeopleOpsSearch(ORG, lead, TERM, NOW);
        expect(JSON.stringify(withHidden)).toBe(JSON.stringify(without));
        expect(without.rows).toHaveLength(5);
        expect(without.cut).toBe(false);
    }, timeBudget(60_000));

    it('the Search page\'s case kind: 2,100 of each, past four windows of 1,000', async () => {
        const hidden = 2100;
        seed(5, hidden, false, false);
        const without = await searchCases(ORG, lead, { words: [TERM] }, NOW);
        seed(5, hidden, true, false);
        const withHidden = await searchCases(ORG, lead, { words: [TERM] }, NOW);
        expect(JSON.stringify(withHidden)).toBe(JSON.stringify(without));
        expect(without.rows).toHaveLength(5);
        expect(without.cut).toBe(false);
    }, timeBudget(120_000));
});

describe('the full-access narrowing never loses a case a reader path opens in full', () => {
    it('a caseworker on a Sealed case\'s access list finds it; a Sealed case they are not on stays out', async () => {
        resetWorld();
        W.db.tables.hr_applications.push(kestrel(1, 5, { sensitivity: 'sealed' }), kestrel(2, 6, { sensitivity: 'sealed' }));
        W.db.tables.hr_case_access.push({ id: 1, organization_id: ORG, case_id: uuid(10_001), user_id: U.worker, can_write: false, removed_at: null });
        const worker = actor(U.worker, ['hr:recruiter']);
        expect((await readPeopleOpsSearch(ORG, worker, TERM, NOW)).rows.map((r) => r.id)).toEqual([uuid(10_001)]);
        expect((await searchCases(ORG, worker, { words: [TERM] }, NOW)).rows.map((f) => f.row.id)).toEqual([uuid(10_001)]);
    });

    it('a caseworker finds a Restricted case they own', async () => {
        resetWorld();
        W.db.tables.hr_applications.push(kestrel(1, 5, { sensitivity: 'restricted', assigned_recruiter_id: U.worker }), kestrel(2, 6, { sensitivity: 'restricted' }));
        const worker = actor(U.worker, ['hr:recruiter']);
        expect((await readPeopleOpsSearch(ORG, worker, TERM, NOW)).rows.map((r) => r.id)).toEqual([uuid(10_001)]);
    });

    it('a ban reader finds a Restricted appeal, never a Sealed one', async () => {
        resetWorld();
        W.db.tables.hr_applications.push(
            kestrel(1, 5, { kind: 'ban_appeal', sensitivity: 'restricted', ban_id: 7, subject_user_id: U.subject }),
            kestrel(2, 6, { kind: 'ban_appeal', sensitivity: 'sealed', ban_id: 7, subject_user_id: U.subject }),
        );
        // U.other placed no ban and commands nobody, so nothing recuses them.
        const reader = actor(U.other, ['admin:user:ban']);
        expect((await searchCases(ORG, reader, { words: [TERM] }, NOW)).rows.map((f) => f.row.id)).toEqual([uuid(10_001)]);
    });
});
