// @vitest-environment node
import { describe, it, expect } from 'vitest';

// =============================================================================
// lib/db/exactReads.ts, the server's door to the exact reader the Government clock counts with.
// ONE implementation (lib/db/uplift/reads.ts exactReader) behind two error classes: the uplift
// keeps UpliftStepError and its words (the report prints them; its own tests pin them), the server
// gets ExactReadError. What both must do: read every row past a server row cap that trims pages
// WITHOUT an error, refuse above the caller's cap, and refuse a read whose rows moved.
// =============================================================================

import { readExactly, countExactly, chunksOf, IN_LIST_CHUNK, READ_PAGE_SIZE, ExactReadError } from '../lib/db/exactReads';
import { readExactly as upliftReadExactly } from '../lib/db/uplift/reads';
import { UpliftStepError } from '../lib/db/uplift/types';

/** A table of `n` rows behind a server that returns at most `maxRows` per request. */
function table(n: number, maxRows = 1000) {
    const rows = Array.from({ length: n }, (_, i) => ({ id: i + 1 }));
    let pages = 0;
    return {
        rows,
        get pages() { return pages; },
        count: () => Promise.resolve({ count: rows.length, error: null }),
        page: (from: number, to: number) => {
            pages += 1;
            return Promise.resolve({ data: rows.slice(from, to + 1).slice(0, maxRows), error: null });
        },
    };
}

describe('readExactly (server)', () => {
    it('reads 1,500 rows exactly through a server that caps every response at 1,000 — and at 200', async () => {
        for (const cap of [1000, 200]) {
            const t = table(1500, cap);
            const got = await readExactly<{ id: number }>('the election\'s ballots', 10_000, t.count, t.page);
            expect(got.map((r) => r.id)).toEqual(t.rows.map((r) => r.id));
        }
    });

    it('refuses above the caller\'s cap before reading a single page', async () => {
        const t = table(12);
        await expect(readExactly('the motion\'s votes', 10, t.count, t.page)).rejects.toThrow(new ExactReadError('the motion\'s votes: 12 rows, more than the 10 this read allows', 'over_cap'));
        expect(t.pages).toBe(0);
    });

    it('refuses a read whose rows changed mid-read (a recount after more than one page)', async () => {
        const t = table(700);
        let counted = 0;
        const count = () => Promise.resolve({ count: counted++ === 0 ? 700 : 701, error: null });
        const err = await readExactly('the ballots', 10_000, count, t.page).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(ExactReadError);
        expect((err as ExactReadError).problem).toBe('changed');
        expect((err as Error).message).toBe('read 700 of 700 rows of the ballots; the rows changed while they were read');
    });

    it('a failed count or page is an ExactReadError carrying the cause — never an empty list', async () => {
        const cause = { code: 'PGRST000', message: 'down' };
        const failedCount = await readExactly('the ballots', 10, () => Promise.resolve({ count: null, error: cause }), table(1).page).catch((e: unknown) => e);
        expect(failedCount).toBeInstanceOf(ExactReadError);
        expect((failedCount as Error).message).toBe('could not count the ballots');
        expect((failedCount as Error).cause).toBe(cause);
        const t = table(3);
        const failedPage = await readExactly('the ballots', 10, t.count, () => Promise.resolve({ data: null, error: cause })).catch((e: unknown) => e);
        expect((failedPage as Error).message).toBe('could not read the ballots');
    });

    it('countExactly refuses a count that is not a whole number', async () => {
        await expect(countExactly('the voters', () => Promise.resolve({ count: null, error: null }))).rejects.toBeInstanceOf(ExactReadError);
        await expect(countExactly('the voters', () => Promise.resolve({ count: 4, error: null }))).resolves.toBe(4);
    });
});

describe('the uplift keeps its own error and words', () => {
    it('UpliftStepError, not ExactReadError, from the old path', async () => {
        const t = table(12);
        const err = await upliftReadExactly('the org\'s roles', 10, t.count, t.page).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(UpliftStepError);
        expect(err).not.toBeInstanceOf(ExactReadError);
        expect((err as Error).message).toBe('the org\'s roles: 12 rows, more than the 10 this step reads — nothing was counted; raise the cap deliberately');
    });
});

describe('chunksOf / the shared constants', () => {
    it('splits an .in() list at 100 ids, and nothing for an empty list', () => {
        expect(IN_LIST_CHUNK).toBe(100);
        expect(READ_PAGE_SIZE).toBeLessThan(1000);
        const ids = Array.from({ length: 250 }, (_, i) => i);
        expect(chunksOf(ids).map((c) => c.length)).toEqual([100, 100, 50]);
        expect(chunksOf([])).toEqual([]);
    });
});
