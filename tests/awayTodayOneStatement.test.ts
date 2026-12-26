// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Who is away today in one statement (lib/db/absences.ts readAwayUntil)
// =============================================================================
// The read paged on user_id until a page came back EMPTY, so every boot, main and unit page with anyone away sent two
// statements where one held the answer. The first page now asks its exact count beside its rows and stops there when it
// holds them all (firstPageWhole: one statement, one snapshot). A first page short of its count (a server max-rows below
// the page) reads on to an empty page, as before. Pinned: 1 statement, was 2; the answer equal either way.

const h = vi.hoisted(() => ({ fake: null as unknown as import('./helpers/fakePostgrest').FakePostgrest }));

vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: h.fake.supabase };
});

const { readAwayUntil } = await import('../lib/db/absences');

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-10-16T12:00:00.000Z');

const spell = (id: number, userId: number, startsOn: string, endsOn: string, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, user_id: userId, starts_on: startsOn, ends_on: endsOn, ended_at: null, ...extra,
});

const reads = () => h.fake.calls.filter((c) => c.table === 'member_absences');

beforeEach(() => {
    h.fake.reset();
    h.fake.maxRows = 1000;
    h.fake.tables.member_absences = [
        spell(1, 30, '2026-10-10', '2026-10-20'),
        spell(2, 12, '2026-10-16', '2026-10-16'),
        spell(3, 21, '2026-10-01', '2026-11-03'),
        spell(4, 40, '2026-10-17', '2026-10-30'), // not started
        spell(5, 41, '2026-10-01', '2026-10-15'), // past its last day
        spell(6, 42, '2026-10-01', '2026-10-30', { ended_at: '2026-10-05T00:00:00.000Z' }), // ended
        { ...spell(7, 50, '2026-10-01', '2026-10-30'), organization_id: OTHER },
    ];
});

const expected = [[12, '2026-10-16'], [21, '2026-11-03'], [30, '2026-10-20']];

describe('who is away today', () => {
    it('reads the whole set in one statement when the first page holds its count (1, was 2)', async () => {
        const away = await readAwayUntil(ORG, NOW);
        expect([...away.entries()]).toEqual(expected);
        expect(reads()).toHaveLength(1);
    });

    it('nobody away: one statement, as before', async () => {
        h.fake.tables.member_absences = [];
        expect((await readAwayUntil(ORG, NOW)).size).toBe(0);
        expect(reads()).toHaveLength(1);
    });

    it('a first page short of its count (a lower server max-rows) reads on to an empty page; the answer is the same', async () => {
        h.fake.maxRows = 2;
        const away = await readAwayUntil(ORG, NOW);
        expect([...away.entries()]).toEqual(expected);
        expect(reads()).toHaveLength(3); // 2 rows (count 3), 1 row, then the empty page
    });

    it('a failed read still throws (never "nobody is away")', async () => {
        h.fake.failOn('member_absences', 1);
        await expect(readAwayUntil(ORG, NOW)).rejects.toThrow('readAwayUntil');
    });
});
