import { describe, it, expect } from 'vitest';
import { readKeyset, ascending, idKey } from '../lib/db/keysetRead';

// A row inserted between two pages of a keyset read. On a uuid key the new row lands anywhere in the order, so a read
// that stopped at the first page's count dropped a row that WAS counted (reconcileDutyFlags then cleared a live shift's
// member's on-duty flag). The count now ends only a one-page read; a paged read goes on to an empty page, and its
// saturation is probed rather than taken from the stale count.

type Row = { id: string };

/** A table read a page at a time, with `insert` run once after the first page is served. */
function tableWithLateInsert(ids: string[], insert: string) {
    const table = [...ids];
    let served = 0;
    const page = async (after: string | null, size: number, withCount: boolean) => {
        const sorted = [...table].sort();
        const data = sorted.filter((id) => after === null || id > after).slice(0, size).map((id) => ({ id }));
        const answer = { data, error: null, count: withCount ? table.length : null };
        served += 1;
        if (served === 1) table.push(insert);
        return answer;
    };
    return page;
}

const read = (cap: number, page: ReturnType<typeof tableWithLateInsert>) =>
    readKeyset<Row, string>({ what: 't', cap, keyOf: (r) => idKey<string>(r), compare: ascending, page, pageSize: 2 });

describe('readKeyset across an insert between pages', () => {
    it('every counted row is read: a row inserted before the last page does not push one off the end', async () => {
        const r = await read(100, tableWithLateInsert(['a', 'b', 'c', 'd'], 'bb'));
        expect(r.rows.map((x) => x.id)).toEqual(['a', 'b', 'bb', 'c', 'd']);
        expect(r.saturated).toBe(false);
    });

    it('a paged read that meets the cap probes past it rather than trust the first page\'s count', async () => {
        const r = await read(4, tableWithLateInsert(['a', 'b', 'c', 'd'], 'bb'));
        expect(r.rows.map((x) => x.id)).toEqual(['a', 'b', 'bb', 'c']);
        expect(r.saturated).toBe(true);
    });

    it('a set the first page holds whole is still one round trip', async () => {
        let calls = 0;
        const page = tableWithLateInsert(['a', 'b'], 'z');
        const r = await read(100, (after, size, withCount) => { calls += 1; return page(after, size, withCount); });
        expect(r.rows.map((x) => x.id)).toEqual(['a', 'b']);
        expect(calls).toBe(1);
    });
});
