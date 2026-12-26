import { describe, it, expect } from 'vitest';
import { normalizeCursor, clampChunkSize, sliceCategoryChunk, ITEM_SYNC_CATEGORY_CHUNK } from '../lib/db/quartermaster';

/**
 * The SERVER half of the chunked-sync cursor contract. The client driver's own
 * guards only prove the loop terminates — they cannot see whether the server
 * hands out every category exactly once.
 *
 * The invariant that matters: driving the protocol the way the real client does
 * must visit every category exactly once, with no gap at a chunk boundary and no
 * category processed twice.
 */

const cats = (...ids: number[]) => ids.map(id => ({ id, name: `cat-${id}`, type: 'item' }));

/** Drive the server slicer exactly as runChunkedCategorySync drives the RPC. */
function walk(categories: ReturnType<typeof cats>, chunkSize: number) {
    const visited: number[] = [];
    const chunks: number[][] = [];
    let cursor: number | null = null;
    for (let i = 0; i < 500; i++) {
        const { chunk, progress } = sliceCategoryChunk(categories, cursor, chunkSize);
        chunks.push(chunk.map(c => c.id));
        visited.push(...chunk.map(c => c.id));
        if (progress.done || progress.nextCursorCategoryId === null) return { visited, chunks, progress };
        cursor = progress.nextCursorCategoryId;
    }
    throw new Error('walk did not terminate');
}

describe('normalizeCursor', () => {
    it('treats absent/junk cursors as "start from the beginning"', () => {
        for (const junk of [null, undefined, 'abc', '', NaN, Infinity, -1, 1.5, {}, [], true]) {
            expect(normalizeCursor(junk)).toBeNull();
        }
    });

    it('accepts non-negative integers, including a numeric string and 0', () => {
        expect(normalizeCursor(0)).toBe(0);
        expect(normalizeCursor(42)).toBe(42);
        expect(normalizeCursor('42')).toBe(42);
    });
});

describe('clampChunkSize', () => {
    it('falls back to the default for junk or non-positive input', () => {
        for (const junk of [undefined, null, 'abc', 0, -5, 2.5, NaN]) {
            expect(clampChunkSize(junk)).toBe(ITEM_SYNC_CATEGORY_CHUNK);
        }
    });

    it('caps the ceiling so no single request can be made arbitrarily large', () => {
        expect(clampChunkSize(1)).toBe(1);
        expect(clampChunkSize(20)).toBe(20);
        expect(clampChunkSize(1000)).toBe(20);
        expect(clampChunkSize(Number.MAX_SAFE_INTEGER)).toBe(20);
    });
});

describe('sliceCategoryChunk — full-', () => {
    it('visits every category exactly once when the count divides evenly', () => {
        const list = cats(1, 2, 3, 4, 5, 6);
        const { visited, chunks } = walk(list, 3);
        expect(visited).toEqual([1, 2, 3, 4, 5, 6]);
        expect(chunks).toEqual([[1, 2, 3], [4, 5, 6]]);
    });

    it('visits every category exactly once when the last chunk is partial', () => {
        const list = cats(1, 2, 3, 4, 5, 6, 7);
        const { visited, chunks } = walk(list, 3);
        expect(visited).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(chunks).toEqual([[1, 2, 3], [4, 5, 6], [7]]);
    });

    it('handles sparse, non-contiguous UEX ids (the real shape) with no gaps', () => {
        const list = cats(3, 9, 14, 15, 27, 88, 91, 400, 1201);
        const { visited } = walk(list, 2);
        expect(visited).toEqual([3, 9, 14, 15, 27, 88, 91, 400, 1201]);
    });

    it('covers every category for every chunk size from 1 to beyond the list length', () => {
        const ids = [2, 5, 6, 11, 19, 20, 33, 34, 50, 51, 52];
        for (let size = 1; size <= ids.length + 3; size++) {
            const { visited } = walk(cats(...ids), size);
            expect(visited, `chunk size ${size}`).toEqual(ids);
            expect(new Set(visited).size, `chunk size ${size} had duplicates`).toBe(ids.length);
        }
    });

    it('reports the FULL category count as the progress denominator on every chunk', () => {
        const list = cats(1, 2, 3, 4, 5);
        expect(sliceCategoryChunk(list, null, 2).progress.totalCategories).toBe(5);
        expect(sliceCategoryChunk(list, 2, 2).progress.totalCategories).toBe(5);
        expect(sliceCategoryChunk(list, 4, 2).progress.totalCategories).toBe(5);
    });

    it('finishes in one chunk when the chunk size covers everything', () => {
        const { chunk, progress } = sliceCategoryChunk(cats(1, 2, 3), null, 10);
        expect(chunk).toHaveLength(3);
        expect(progress.done).toBe(true);
        expect(progress.nextCursorCategoryId).toBeNull();
    });

    it('a category id of 0 is still visited — cursor null is not the same as cursor 0', () => {
        const { visited } = walk(cats(0, 1, 2), 1);
        expect(visited).toEqual([0, 1, 2]);
    });
});

describe('sliceCategoryChunk — termination edges', () => {
    it('an empty category list is immediately done', () => {
        const { chunk, progress } = sliceCategoryChunk([], null, 6);
        expect(chunk).toEqual([]);
        expect(progress.done).toBe(true);
        expect(progress.nextCursorCategoryId).toBeNull();
        expect(progress.totalCategories).toBe(0);
    });

    // A stale cursor past the end must END the sweep, not hand back a cursor the
    // client would keep chasing.
    it('an over-run cursor is done with an empty chunk, never a spin', () => {
        const { chunk, progress } = sliceCategoryChunk(cats(1, 2, 3), 99, 6);
        expect(chunk).toEqual([]);
        expect(progress.done).toBe(true);
        expect(progress.nextCursorCategoryId).toBeNull();
        expect(progress.chunkCategories).toBe(0);
    });

    it('resumes past a cursor whose category has since disappeared', () => {
        const { chunk, progress } = sliceCategoryChunk(cats(1, 2, 8, 9), 5, 2);
        expect(chunk.map(c => c.id)).toEqual([8, 9]);
        expect(progress.done).toBe(true);
    });

    it('the cursor strictly increases on every non-final chunk (the client rejects otherwise)', () => {
        const list = cats(4, 8, 15, 16, 23, 42);
        let cursor: number | null = null;
        for (;;) {
            const { progress } = sliceCategoryChunk(list, cursor, 2);
            if (progress.done) break;
            expect(progress.nextCursorCategoryId).not.toBeNull();
            if (cursor !== null) expect(progress.nextCursorCategoryId!).toBeGreaterThan(cursor);
            cursor = progress.nextCursorCategoryId;
        }
    });
});
