// Recruitment's held filter, read IN SQL (the board's ON HOLD outcome opens it). `state: 'held'` narrows the applications
// to the held ones in the read itself, beside every other facet, through the same caseAccess projection: a withheld held
// application is left out and nothing counts it, and its cursor walks the same keyset.
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../lib/db/common', async (o) => (await import('./fixtures/peopleOpsReadsWorld')).mockCommon(await o()));

const { ORG, U, CASE, NOW, W, actor, resetWorld } = await import('./fixtures/peopleOpsReadsWorld');
const { readRecruitment } = await import('../lib/db/peopleOpsReads/recruitment');

const worker = actor(U.worker, ['hr:recruiter']);
const list = { view: 'list' as const, limit: 25, before: null, vacancyId: null, source: null, search: null };
const appOf = (id: string) => W.db.tables.hr_applications.find((x) => x.id === id)!;
const applicationReads = () => W.db.calls.filter((c) => c.verb === 'select' && c.table === 'hr_applications' && c.filters.includes('eq:kind=application'));

beforeEach(() => { resetWorld(); });

describe("Recruitment's held filter", () => {
    it('held: only the held applications, filtered in the read (SQL), never a meta', async () => {
        appOf(CASE.restrictedApp).outcome = 'on_hold';
        const all = await readRecruitment(ORG, worker, list, NOW);
        expect(all.rows.map((x) => x.id).sort()).toEqual([CASE.application, CASE.restrictedApp].sort());
        W.db.calls.length = 0;
        const held = await readRecruitment(ORG, worker, { ...list, state: 'held' as const }, NOW);
        expect(held.rows.map((x) => x.id)).toEqual([CASE.restrictedApp]);
        expect(held.meta).toBeNull();
        const reads = applicationReads();
        expect(reads.length).toBeGreaterThan(0);
        for (const c of reads) {
            expect(c.filters).toContain('eq:outcome=on_hold');
            expect(c.filters.some((f) => f.startsWith('or:outcome.is.null'))).toBe(false);
        }
    });

    it('no held application: an empty page, uncounted, with no next', async () => {
        expect(await readRecruitment(ORG, worker, { ...list, state: 'held' as const }, NOW)).toMatchObject({ rows: [], meta: null, next: null });
    });

    it('a withheld held application is left out and counts for nothing', async () => {
        Object.assign(appOf(CASE.restrictedApp), { outcome: 'on_hold' });
        Object.assign(appOf(CASE.application), { outcome: 'on_hold', sensitivity: 'sealed' });
        const held = await readRecruitment(ORG, worker, { ...list, state: 'held' as const }, NOW);
        expect(held.rows.map((x) => x.id)).toEqual([CASE.restrictedApp]);
        expect(held.meta).toBeNull();
        expect(held.next).toBeNull();
    });

    it('a decided application never reads as held', async () => {
        appOf(CASE.restrictedApp).outcome = 'declined';
        appOf(CASE.application).outcome = 'withdrawn';
        expect((await readRecruitment(ORG, worker, { ...list, state: 'held' as const }, NOW)).rows).toEqual([]);
    });

    it('the held list walks past a page by its sealed next', async () => {
        Object.assign(appOf(CASE.restrictedApp), { outcome: 'on_hold' });
        Object.assign(appOf(CASE.application), { outcome: 'on_hold' });
        const first = await readRecruitment(ORG, worker, { ...list, limit: 1, state: 'held' as const }, NOW);
        expect(first.rows).toHaveLength(1);
        expect(first.next).toEqual(expect.any(String));
    });
});
