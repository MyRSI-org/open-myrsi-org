import { describe, it, expect } from 'vitest';
import { createRowReads, type RowReads } from '../lib/rowReads';

// One order for every read that lands rows, by id or a whole list (lib/rowReads.ts). The providers' side is
// tests/actsSettle.test.tsx; here the algorithm alone.

const row = (id: string | number, v = 'held') => ({ id, v });
/** What a list that lands under the rows read since it began writes instead. */
const lander = (stand: ReturnType<RowReads['landList']>) => {
    if (stand === null || stand === 'overtaken') throw new Error(`no lander: ${stand}`);
    return stand;
};
const ids = (rows: Array<{ id: string | number }>) => rows.map((r) => String(r.id));

describe('two by-id reads of one row', () => {
    it('the later-started stands, whichever lands last; another row, or another table, is another order', () => {
        const r = createRowReads();
        const a = r.begin();
        const b = r.begin();
        expect(r.landRow('operations', 'x', b)).toBe(true);
        expect(r.landRow('operations', 'x', a)).toBe(false);
        expect(r.landRow('operations', 'y', a)).toBe(true);
        expect(r.landRow('requests', 'x', a)).toBe(true);
        expect(r.landRow('operations', 'x', r.begin())).toBe(true);
    });

    it('a number and its text are one row', () => {
        const r = createRowReads();
        const a = r.begin();
        expect(r.landRow('users', 5, r.begin())).toBe(true);
        expect(r.landRow('users', '5', a)).toBe(false);
    });
});

describe('a whole list', () => {
    it('lands as it came when no row was read since it started', () => {
        const r = createRowReads();
        r.landRow('operations', 'x', r.begin());
        const list = r.begin();
        r.landRow('requests', 'x', r.begin());
        expect(r.landList('operations', ['x'], list)).toBeNull();
    });

    it('a row read since stands as held, in the list\'s place; every other row is the list\'s', () => {
        const r = createRowReads();
        const list = r.begin();
        r.landRow('operations', 'b', r.begin());
        const rows = [row('a', 'list'), row('b', 'list'), row('c', 'list')];
        const stand = lander(r.landList('operations', ids(rows), list));
        expect(stand([row('a'), row('b'), row('c'), row('gone')], rows)).toEqual([row('a', 'list'), row('b', 'held'), row('c', 'list')]);
    });

    it('a row read since and no longer held stays gone; one the list does not carry is kept', () => {
        const r = createRowReads();
        const list = r.begin();
        r.landRow('operations', 'left', r.begin());
        r.landRow('operations', 'new', r.begin());
        const rows = [row('left', 'list'), row('a', 'list')];
        expect(lander(r.landList('operations', ids(rows), list))([row('new'), row('a')], rows)).toEqual([row('new'), row('a', 'list')]);
    });

    it('a list that started after the row read is the newer one', () => {
        const r = createRowReads();
        r.landRow('operations', 'x', r.begin());
        expect(r.landList('operations', ['x'], r.begin())).toBeNull();
    });

    it('a row read older than a list that has landed is refused for a row the list carried, and only for that', () => {
        const r = createRowReads();
        const older = r.begin();
        r.landList('operations', ['x'], r.begin());
        expect(r.landRow('operations', 'x', older)).toBe(false);
        // Outside the list's window: the row read is the only one that covers it.
        expect(r.landRow('operations', 'y', older)).toBe(true);
        expect(r.landRow('operations', 'x', r.begin())).toBe(true);
    });

    it('one that started before a list which has landed is overtaken whole, in that table alone, and takes nothing over', () => {
        const r = createRowReads();
        const boot = r.begin();
        const between = r.begin();
        const list = r.begin();
        expect(r.landList('operations', ['x'], list)).toBeNull();
        expect(r.landList('operations', ['x', 'y'], boot)).toBe('overtaken');
        expect(r.landList('requests', ['x'], boot)).toBeNull();
        // The order is still the later list's: what it carried, and not what the overtaken one did.
        expect(r.landRow('operations', 'x', between)).toBe(false);
        expect(r.landRow('operations', 'y', between)).toBe(true);
        expect(r.landList('operations', ['x'], list)).not.toBe('overtaken');
        expect(r.landList('operations', ['x'], r.begin())).toBeNull();
    });
});

describe('an act answered on a row', () => {
    it('a list and a by-id read begun before the answer stand aside; one begun after lands', () => {
        const r = createRowReads();
        const list = r.begin();
        const one = r.begin();
        r.answered('service_requests', 'x');
        expect(r.landRow('service_requests', 'x', one)).toBe(false);
        const rows = [row('x', 'list'), row('y', 'list')];
        expect(lander(r.landList('service_requests', ids(rows), list))([row('x', 'painted'), row('y')], rows)).toEqual([row('x', 'painted'), row('y', 'list')]);
        expect(r.landRow('service_requests', 'x', r.begin())).toBe(true);
        r.answered('service_requests', 'x');
        expect(r.landList('service_requests', ['x'], r.begin())).toBeNull();
    });

    it('a by-id read an answer alone refused is owed; one a later read or list of the row overtook is not', () => {
        const r = createRowReads();
        const one = r.begin();
        expect(r.owed('service_requests', 'x', one)).toBe(false);
        r.answered('service_requests', 'x');
        expect(r.landRow('service_requests', 'x', one)).toBe(false);
        expect(r.owed('service_requests', 'x', one)).toBe(true);
        expect(r.owed('service_requests', 'y', one)).toBe(false);
        expect(r.owed('operations', 'x', one)).toBe(false);
        const next = r.begin();
        expect(r.owed('service_requests', 'x', next)).toBe(false);
        // A list that started after it and does not carry the row says nothing of it.
        r.landList('service_requests', ['y'], r.begin());
        expect(r.owed('service_requests', 'x', one)).toBe(true);
        r.landRow('service_requests', 'x', next);
        expect(r.owed('service_requests', 'x', one)).toBe(false);
        // Landed before the answer, by a read that started after this one: the row has been read since it.
        const two = r.begin();
        r.landRow('service_requests', 'z', r.begin());
        r.answered('service_requests', 'z');
        expect(r.owed('service_requests', 'z', two)).toBe(false);
        const three = r.begin();
        r.landList('service_requests', ['w'], r.begin());
        r.answered('service_requests', 'w');
        expect(r.landRow('service_requests', 'w', three)).toBe(false);
        expect(r.owed('service_requests', 'w', three)).toBe(false);
    });

    it('a list that stood the row for an answer covers nothing of it: a by-id read it began after is still owed, not overtaken', () => {
        const r = createRowReads();
        const byId = r.begin();
        const list = r.begin();
        r.answered('service_requests', 'x');
        expect(r.landList('service_requests', ['x', 'y'], list)).toBeTypeOf('function');
        expect(r.landRow('service_requests', 'x', byId)).toBe(false);
        expect(r.owed('service_requests', 'x', byId)).toBe(true);
        // The row the list did land is covered: a by-id read begun before the list is refused, and nothing is owed.
        expect(r.landRow('service_requests', 'y', byId)).toBe(false);
        expect(r.owed('service_requests', 'y', byId)).toBe(false);
    });

    it('is that row\'s alone, in that table alone', () => {
        const r = createRowReads();
        const one = r.begin();
        r.answered('service_requests', 'x');
        expect(r.landRow('service_requests', 'y', one)).toBe(true);
        expect(r.landRow('operations', 'x', one)).toBe(true);
    });
});

it('remembers a bounded number of rows a table', () => {
    const r = createRowReads();
    const list = r.begin();
    for (let i = 0; i < 2_000; i++) r.landRow('operations', i, r.begin());
    const stand = lander(r.landList('operations', [], list));
    expect(stand(Array.from({ length: 2_000 }, (_, i) => row(i)), []).length).toBeLessThanOrEqual(501);
});
