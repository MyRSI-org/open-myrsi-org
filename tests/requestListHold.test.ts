// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { holdList, heldView } from '../components/views/operations/requests/requestListModel';

// The request list's page hold: page 1 is live, a later page holds still. Pure rules, pinned here; the
// view's own behaviour is in requestQueue.

type R = { id: string; createdAt: string; v?: number };
const at = (min: number) => new Date(Date.UTC(2026, 9, 6, 12) - min * 60_000).toISOString();
/** The server's order: created_at desc, id desc. */
const order = (a: R, b: R) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);
const r = (id: string, min: number, v = 0): R => ({ id, createdAt: at(min), v });
const byId = (rows: R[]) => new Map(rows.map((x) => [x.id, x]));

const A = r('a', 1);
const B = r('b', 2);
const C = r('c', 3);
const D = r('d', 4);

describe('holdList', () => {
    it('keeps the order, a copy of each row and the first and last rows, under the filters and size it was held at', () => {
        const held = holdList([A, B, C], 'open', 25);
        expect(held.ids).toEqual(['a', 'b', 'c']);
        expect(held.copies.get('b')).toBe(B);
        expect(held.head).toBe(A);
        expect(held.tail).toBe(C);
        expect(held.key).toBe('open');
        expect(held.size).toBe(25);
        expect(holdList([], 'open', 25).tail).toBeNull();
        expect(holdList([], 'open', 25).head).toBeNull();
    });
});

describe('heldView', () => {
    it('nothing moved: the same rows, nothing arrived, nothing changed', () => {
        const held = holdList([A, B, C], 'k', 25);
        expect(heldView(held, [A, B, C], byId([A, B, C]), order)).toEqual({ rows: [A, B, C], arrived: 0, changed: false });
    });

    it('a request filed above the reader is not slotted in: it is counted as arrived and the list says it changed', () => {
        const held = holdList([B, C, D], 'k', 25);
        const view = heldView(held, [A, B, C, D], byId([A, B, C, D]), order);
        expect(view.rows).toEqual([B, C, D]);
        expect(view.arrived).toBe(1);
        expect(view.changed).toBe(true);
    });

    it('a row that moved INTO the state inside the held list is no arrival: the list has changed, nothing was filed', () => {
        // B was filed before the held head (A) and after the tail (D): it reached this state since.
        const held = holdList([A, C, D], 'k', 25);
        const view = heldView(held, [A, B, C, D], byId([A, B, C, D]), order);
        expect(view.rows).toEqual([A, C, D]);
        expect(view.arrived).toBe(0);
        expect(view.changed).toBe(true);
    });

    it('a held row is drawn from its live copy, in its held place, even once it no longer matches the filters', () => {
        const held = holdList([A, B, C], 'k', 25);
        const moved = { ...B, v: 9 };
        const view = heldView(held, [A, C], byId([A, moved, C]), order);
        expect(view.rows).toEqual([A, moved, C]);
        expect(view.arrived).toBe(0);
        expect(view.changed).toBe(true);
    });

    it('a held row gone from the live list (deleted, or its page dropped) keeps the copy the reader saw', () => {
        const held = holdList([A, B, C], 'k', 25);
        const view = heldView(held, [A, C], byId([A, C]), order);
        expect(view.rows).toEqual([A, B, C]);
        expect(view.rows[1]).toBe(B);
        expect(view.changed).toBe(true);
    });

    it('rows older than the held list\'s last row are pages read since: they join at the end, in order, and are not arrivals', () => {
        const held = holdList([A, B], 'k', 25);
        const view = heldView(held, [A, B, D, C], byId([A, B, C, D]), order);
        expect(view.rows).toEqual([A, B, C, D]);
        expect(view.arrived).toBe(0);
        expect(view.changed).toBe(false);
    });
});
