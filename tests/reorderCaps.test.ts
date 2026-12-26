import { describe, it, expect } from 'vitest';
import { normalizeOrder, normalizeSortOrderPairs, runChunked, MAX_REORDER, MAX_SORT_ORDER, REORDER_CONCURRENCY } from '../lib/db/reorder';

/**
 * All four reorder handlers took a client array straight off the wire — no shape
 * check, no length cap, no duplicate check — then issued one PostgREST UPDATE per
 * element inside a single unbounded Promise.all, so ONE request could put N
 * concurrent requests into the 50-connection undici pool every tenant shares.
 *
 * Two separate hazards, and they need separate bounds: normalizeOrder caps the WORK,
 * runChunked caps the CONCURRENCY.
 */
describe('normalizeOrder rejects rather than repairs', () => {
    it('accepts a clean ordered list', () => {
        expect(normalizeOrder([3, 1, 2], 'x')).toEqual([3, 1, 2]);
    });

    it('refuses a list longer than the cap instead of slicing it', () => {
        // Truncating a REORDER corrupts the very order it was asked to write.
        const tooMany = Array.from({ length: MAX_REORDER + 1 }, (_, i) => i + 1);
        expect(() => normalizeOrder(tooMany, 'x')).toThrow(/more than 200/);
    });

    it('accepts exactly the cap — an off-by-one here refuses a legal reorder', () => {
        const exact = Array.from({ length: MAX_REORDER }, (_, i) => i + 1);
        expect(normalizeOrder(exact, 'x')).toHaveLength(MAX_REORDER);
    });

    it('honours a caller-supplied larger cap', () => {
        // fleet_group_ships needs one: the client sends the group's whole assignment
        // list on every drag, and the read side tolerates far more than 200.
        const big = Array.from({ length: 500 }, (_, i) => i + 1);
        expect(() => normalizeOrder(big, 'x')).toThrow(/more than 200/);
        expect(normalizeOrder(big, 'x', 1000)).toHaveLength(500);
    });

    it('refuses duplicates instead of deduping', () => {
        // A deduped list is not the order the caller asked for.
        expect(() => normalizeOrder([1, 2, 2], 'x')).toThrow(/duplicates/);
    });

    it('refuses anything that is not an id — including the numeric STRING PostgREST would cast', () => {
        for (const bad of [['1'], [1, '2'], [0], [-1], [1.5], [null], [undefined], [{}]]) {
            expect(() => normalizeOrder(bad, 'x'), `${JSON.stringify(bad)} must be refused`).toThrow(/not an id/);
        }
    });

    it('refuses a non-array and an empty array', () => {
        for (const bad of [undefined, null, 'abc', 42, {}, []]) {
            expect(() => normalizeOrder(bad, 'x')).toThrow(/ordered list of ids is required/);
        }
    });
});

// It took the client array verbatim, ran two sequential round-trips per element with
// N unbounded, and discarded the UPDATE result so a rejected sort_order was a silent
// no-op reported as success.
describe('normalizeSortOrderPairs applies the same doctrine to id/sortOrder pairs', () => {
    const uuid = (n: number) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
    const pair = (n: number) => ({ id: uuid(n), sortOrder: n });

    it('accepts a clean list and preserves the CALLER’s sort orders', () => {
        // Not derived from the index, unlike every flat-list reorder: wiki pages are a
        // tree and the client sends only the siblings whose position changed, so the
        // slice index is not the position.
        expect(normalizeSortOrderPairs([{ id: uuid(1), sortOrder: 7 }], 'x'))
            .toEqual([{ id: uuid(1), sortOrder: 7 }]);
    });

    it('refuses a list longer than the cap instead of slicing it', () => {
        const tooMany = Array.from({ length: MAX_REORDER + 1 }, (_, i) => pair(i));
        expect(() => normalizeSortOrderPairs(tooMany, 'x')).toThrow(/more than 200/);
    });

    it('accepts exactly the cap', () => {
        const exact = Array.from({ length: MAX_REORDER }, (_, i) => pair(i));
        expect(normalizeSortOrderPairs(exact, 'x')).toHaveLength(MAX_REORDER);
    });

    it('refuses duplicate ids instead of deduping', () => {
        expect(() => normalizeSortOrderPairs([pair(1), { id: uuid(1), sortOrder: 2 }], 'x')).toThrow(/duplicates/);
    });

    it('refuses anything that is not a page id — the column is a uuid', () => {
        for (const bad of [
            [{ id: 'page-1', sortOrder: 0 }],
            [{ id: 1, sortOrder: 0 }],
            [{ id: '', sortOrder: 0 }],
            [{ sortOrder: 0 }],
            [null],
            ['not-an-object'],
        ]) {
            expect(() => normalizeSortOrderPairs(bad, 'x'), `${JSON.stringify(bad)} must be refused`)
                .toThrow(/not a page id/);
        }
    });

    it('refuses a sort order that is not a bounded whole number', () => {
        for (const bad of [-1, 1.5, NaN, MAX_SORT_ORDER + 1, '3', null, undefined]) {
            expect(() => normalizeSortOrderPairs([{ id: uuid(1), sortOrder: bad }], 'x'))
                .toThrow(/whole sort order/);
        }
        expect(normalizeSortOrderPairs([{ id: uuid(1), sortOrder: 0 }], 'x')).toHaveLength(1);
        expect(normalizeSortOrderPairs([{ id: uuid(1), sortOrder: MAX_SORT_ORDER }], 'x')).toHaveLength(1);
    });

    it('refuses a non-array and an empty array', () => {
        for (const bad of [undefined, null, 'abc', 42, {}, []]) {
            expect(() => normalizeSortOrderPairs(bad, 'x')).toThrow(/ordered list of pages is required/);
        }
    });
});

describe('runChunked bounds the fan-out', () => {
    it('never exceeds the concurrency limit', async () => {
        let inFlight = 0, peak = 0;
        await runChunked(Array.from({ length: 50 }, (_, i) => i), 8, async () => {
            inFlight++; peak = Math.max(peak, inFlight);
            await new Promise(r => setTimeout(r, 1));
            inFlight--;
        });
        expect(peak).toBeLessThanOrEqual(8);
    });

    it('passes the ABSOLUTE index, not the within-chunk one', async () => {
        // Every caller derives sort_order from this. A within-chunk index would
        // restart the ordering at each chunk boundary — silently scrambling the
        // reorder past item 8, which is precisely what it was asked to get right.
        const seen: number[] = [];
        await runChunked(['a', 'b', 'c', 'd', 'e'], 2, async (_item, i) => { seen.push(i); });
        expect(seen.sort((x, y) => x - y)).toEqual([0, 1, 2, 3, 4]);
    });

    it('returns results index-aligned with the input', async () => {
        const out = await runChunked([10, 20, 30, 40, 50], 2, async (n, i) => n + i);
        expect(out).toEqual([10, 21, 32, 43, 54]);
    });

    it('handles an empty list and a list shorter than the limit', async () => {
        expect(await runChunked([], 8, async () => 1)).toEqual([]);
        expect(await runChunked([1, 2], 8, async n => n)).toEqual([1, 2]);
    });

    it('the shipped concurrency is a real bound, not a placeholder', () => {
        expect(REORDER_CONCURRENCY).toBeGreaterThan(0);
        expect(REORDER_CONCURRENCY).toBeLessThan(50); // the shared undici pool size
    });
});
