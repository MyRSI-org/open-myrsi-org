// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// While offices grant, the live relay's re-judging reads a chunk of members' live seats in ONE read (lib/db/officeGrants.ts
// readLiveOfficeSeatsFor, through batchedSeatSource) instead of one readLiveOfficeSeats per member. Office seats confer
// permissions, so the batched read must answer exactly what the one-member read answers, member by member: the same select
// (SEAT_GRANT_COLS), the same live filter (liveSeatFilter), the same seat rule (liveSeatOf). This file proves the two cannot
// drift, on a fake PostgREST that applies the filters and the server's 1,000-row ceiling.
//   - every edge the one-member read decides (an open seat, a term still running, a term past, a seat ended, an abolished
//     office, an office of another org, a holder row of another org, duplicated grant names, no grants, no seats, more than
//     HELD_SEATS_LIMIT seats) answers alike, a refusal included (the source throws where the one-member read throws);
//   - a chunk whose seats pass the 1,000-row ceiling is read whole (keyset pages), never cut;
//   - a failed read throws for every member (never "no seats");
//   - the requests: one per chunk where the one-member read made one per member.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = '2026-12-15T12:00:00.000Z';

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest }));
vi.mock('../lib/db/common.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    const { makeFakePostgrest: make } = await import('./helpers/fakePostgrest');
    h.fake = make();
    return { ...actual, supabase: { from: (t: string) => h.fake.supabase.from(t) } };
});

const { readLiveOfficeSeats, readLiveOfficeSeatsFor, batchedSeatSource } = await import('../lib/db/officeGrants');

type Seat = Record<string, unknown>;
let nextId = 1;
const office = (over: Record<string, unknown> = {}) => ({ organization_id: ORG, archived_at: null, permissions_granted: ['operations:manage'], ...over });
const seat = (userId: number, over: Record<string, unknown> = {}): Seat => ({
    id: nextId++, user_id: userId, organization_id: ORG, position_id: 1, ended_at: null, term_ends_at: null, position: office(), ...over,
});

/** Every edge the one-member read decides, one member each (ids 1 to 12). */
function edges(): Seat[] {
    return [
        seat(1),
        seat(2, { term_ends_at: '2027-01-01T00:00:00.000Z', position: office({ permissions_granted: ['hr:view'] }) }),
        seat(3, { term_ends_at: '2026-12-01T00:00:00.000Z' }),
        seat(4, { ended_at: '2026-12-10T00:00:00.000Z' }),
        seat(5, { position: office({ archived_at: '2026-11-01T00:00:00.000Z' }) }),
        seat(6, { position: office({ organization_id: OTHER }) }),
        seat(7, { organization_id: OTHER }),
        ...Array.from({ length: 101 }, () => seat(8)),
        // 9 holds nothing.
        seat(10, { position: office({ permissions_granted: ['hr:view', 'hr:view', '', 'wiki:view'] }) }),
        seat(10, { position_id: 2, position: office({ permissions_granted: ['wiki:view'] }) }),
        seat(11, { position: office({ permissions_granted: null }) }),
        seat(12, { term_ends_at: '2027-01-01T00:00:00.000Z' }),
        seat(12, { term_ends_at: '2026-01-01T00:00:00.000Z' }),
        seat(12, { position: office({ organization_id: OTHER }) }),
    ];
}

/** What a read answers for a member: the seats, or that it refused. */
async function answer(read: () => Promise<unknown>): Promise<unknown> {
    try {
        return await read();
    } catch {
        return 'refused';
    }
}

beforeEach(() => {
    h.fake.reset();
    h.fake.logic = true;
    h.fake.project = true;
    nextId = 1;
});

describe('the batched seat read answers what the one-member read answers', () => {
    it('member by member, across every edge (a refusal included)', async () => {
        h.fake.tables.government_position_holders = edges();
        const ids = Array.from({ length: 12 }, (_, i) => i + 1);
        const single = new Map<number, unknown>();
        for (const id of ids) single.set(id, await answer(() => readLiveOfficeSeats(ORG, id, NOW)));
        const batched = await readLiveOfficeSeatsFor(ORG, ids, NOW);
        const viaSource = new Map<number, unknown>();
        const source = batchedSeatSource(ORG, ids, 200);
        // The source reads with the clock of its read; every edge above is days from NOW, so the clocks agree.
        for (const id of ids) viaSource.set(id, await answer(() => source(ORG, id)));
        for (const id of ids) {
            expect([id, viaSource.get(id)]).toEqual([id, single.get(id)]);
            expect([id, batched.get(id) ?? 'refused']).toEqual([id, single.get(id)]);
        }
        // The edges do say different things (the fixture is not all empty).
        expect(single.get(1)).toEqual([{ names: ['operations:manage'], termEndsAt: null }]);
        expect(single.get(3)).toEqual([]);
        expect(single.get(8)).toBe('refused');
        expect(single.get(10)).toEqual([{ names: ['hr:view', 'wiki:view'], termEndsAt: null }, { names: ['wiki:view'], termEndsAt: null }]);
    });

    it('a chunk whose seats pass the 1,000-row ceiling is read whole, page by page', async () => {
        const ids = Array.from({ length: 30 }, (_, i) => 100 + i);
        h.fake.tables.government_position_holders = ids.flatMap((id) => Array.from({ length: 40 }, (_, k) => seat(id, { position_id: k + 1 })));
        const batched = await readLiveOfficeSeatsFor(ORG, ids, NOW);
        const calls = h.fake.calls.length;
        expect(calls).toBe(2);
        for (const id of ids) {
            expect(batched.get(id)).toHaveLength(40);
            expect(batched.get(id)).toEqual(await readLiveOfficeSeats(ORG, id, NOW));
        }
    });

    it('a failed read refuses every member of the chunk, never "no seats"', async () => {
        h.fake.tables.government_position_holders = edges();
        h.fake.failOn('government_position_holders', 1);
        const source = batchedSeatSource(ORG, [1, 2, 9], 200);
        for (const id of [1, 2, 9]) expect(await answer(() => source(ORG, id))).toBe('refused');
        // One read for the chunk, failed once: the members are refused together, never read one by one as empty.
        expect(h.fake.calls).toHaveLength(1);
        h.fake.failOn('government_position_holders', 2);
        await expect(readLiveOfficeSeatsFor(ORG, [1], NOW)).rejects.toThrow(/offices/);
    });

    it('a member outside the walk, or another org, reads alone; an empty walk reads nothing', async () => {
        h.fake.tables.government_position_holders = edges();
        const source = batchedSeatSource(ORG, [1, 2], 200);
        expect(await source(ORG, 10)).toEqual(await readLiveOfficeSeats(ORG, 10, NOW));
        h.fake.calls = [];
        await source(OTHER, 1);
        expect(h.fake.calls).toHaveLength(1);
        expect(h.fake.calls[0].filters).toContainEqual(['eq', 'user_id', 1]);
        expect(h.fake.calls[0].filters).toContainEqual(['eq', 'organization_id', OTHER]);
        h.fake.calls = [];
        expect((await readLiveOfficeSeatsFor(ORG, [], NOW)).size).toBe(0);
        expect(h.fake.calls).toEqual([]);
    });

    it('the requests: one per chunk of members, where the one-member read made one per member', async () => {
        h.fake.tables.government_position_holders = edges();
        const ids = Array.from({ length: 250 }, (_, i) => i + 1);
        for (const id of ids) await answer(() => readLiveOfficeSeats(ORG, id, NOW));
        const before = h.fake.calls.length;
        h.fake.calls = [];
        const source = batchedSeatSource(ORG, ids, 200);
        await Promise.all(ids.map((id) => answer(() => source(ORG, id))));
        const after = h.fake.calls.length;
        expect(before).toBe(250);
        expect(after).toBe(2);
    });
});
