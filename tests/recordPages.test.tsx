import React from 'react';
import { describe, it, expect } from 'vitest';
import { act, render, renderHook, screen } from '@testing-library/react';
import { useRecordPages } from '../components/shared/recordPages';
import CursorPager from '../components/shared/CursorPager';
import type { CursorPage, CursorPages } from '../components/shared/ui/surface/useCursorPages';

// =============================================================================
// A record's list on the kit Pager (useRecordPages + CursorPager)
// =============================================================================
// Page 1 is the record's own page, drawn as it stands; Older reads the page after the one on screen (the same read the
// old "Show older" made) and shows it alone; Newer steps back with no read; a new answer drops the older pages; a read
// still out for the old answer is dropped; a page that could not be read is said and asked for again; the pager is drawn
// past one page or where the server could not tell, never over a failed read.

type Page = CursorPage<string, number>;

function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

function harness(first: Page | null, anchor: unknown) {
    const asked: number[] = [];
    const answers: Array<ReturnType<typeof deferred<Page>>> = [];
    const read = (cursor: number) => { asked.push(cursor); const d = deferred<Page>(); answers.push(d); return d.promise; };
    const hook = renderHook(({ f, a }: { f: Page | null; a: unknown }) => useRecordPages<string, number>(f, read, a), { initialProps: { f: first, a: anchor } });
    return { hook, asked, answers };
}

describe('useRecordPages', () => {
    it('page 1 is the record\'s; Older reads the page after it and shows it alone; Newer steps back with no read', async () => {
        const first: Page = { rows: ['a', 'b'], next: 2 };
        const { hook, asked, answers } = harness(first, 'r1');
        expect(hook.result.current.rows).toEqual(['a', 'b']);
        expect(hook.result.current.hasOlder).toBe(true);
        act(() => { hook.result.current.older(); });
        expect(asked).toEqual([2]);
        expect(hook.result.current.status).toBe('loading');
        await act(async () => { answers[0].resolve({ rows: ['c'], next: null }); });
        expect(hook.result.current.page).toBe(2);
        expect(hook.result.current.rows).toEqual(['c']);
        expect(hook.result.current.hasOlder).toBe(false);
        expect(hook.result.current.readRows).toEqual(['a', 'b', 'c']);
        act(() => { hook.result.current.newer(); });
        expect(hook.result.current.rows).toEqual(['a', 'b']);
        // Older again is the page already held: no second read.
        act(() => { hook.result.current.older(); });
        expect(hook.result.current.rows).toEqual(['c']);
        expect(asked).toEqual([2]);
    });

    it('a new answer drops the older pages and goes back to page 1; a read still out for the old answer is dropped', async () => {
        const { hook, asked, answers } = harness({ rows: ['a'], next: 1 }, 'r1');
        act(() => { hook.result.current.older(); });
        await act(async () => { answers[0].resolve({ rows: ['b'], next: 9 }); });
        expect(hook.result.current.page).toBe(2);
        act(() => { hook.result.current.older(); });
        expect(asked).toEqual([1, 9]);
        hook.rerender({ f: { rows: ['new', 'a'], next: 1 }, a: 'r2' });
        expect(hook.result.current.page).toBe(1);
        expect(hook.result.current.rows).toEqual(['new', 'a']);
        await act(async () => { answers[1].resolve({ rows: ['stale'], next: null }); });
        expect(hook.result.current.page).toBe(1);
        expect(hook.result.current.readRows).toEqual(['new', 'a']);
        expect(hook.result.current.status).toBe('ready');
    });

    it('a page that could not be read is an error on the page it was on; retry asks for the same page', async () => {
        const { hook, asked, answers } = harness({ rows: ['a'], next: 5 }, 'r1');
        act(() => { hook.result.current.older(); });
        await act(async () => { answers[0].reject(new Error('down')); });
        expect(hook.result.current.status).toBe('error');
        expect(hook.result.current.page).toBe(1);
        expect(hook.result.current.rows).toEqual(['a']);
        act(() => { hook.result.current.retry(); });
        expect(asked).toEqual([5, 5]);
        await act(async () => { answers[1].resolve({ rows: ['b'], next: null }); });
        expect(hook.result.current.page).toBe(2);
        expect(hook.result.current.status).toBe('ready');
    });

    it('the record\'s own re-read refreshes page 1 in place under the same answer', () => {
        const { hook } = harness({ rows: ['a'], next: null }, 'r1');
        hook.rerender({ f: { rows: ['a', 'edited'], next: null }, a: 'r1' });
        expect(hook.result.current.rows).toEqual(['a', 'edited']);
    });
});

describe('CursorPager', () => {
    const pages = (p: Partial<CursorPages<string>>): CursorPages<string> => ({
        rows: [], readRows: [], readPages: 1, page: 1, hasOlder: false, hasNewer: false, unsure: false, status: 'ready', remembered: false, error: null,
        older: () => undefined, newer: () => undefined, reload: () => undefined, retry: () => undefined, refresh: () => undefined, ...p,
    });
    const nav = () => screen.queryByRole('navigation', { name: 'Things pages' });

    it('draws nothing under a whole list of one page', () => {
        render(<CursorPager pages={pages({})} noun="things" label="Things pages" />);
        expect(nav()).toBeNull();
    });

    it('draws Newer and Older past one page, a dead end hidden', () => {
        render(<CursorPager pages={pages({ hasOlder: true })} noun="things" label="Things pages" />);
        expect(nav()).toHaveTextContent('Page 1');
        expect(nav()!.querySelector('[data-move="fwd"]')).not.toHaveAttribute('aria-hidden');
        expect(nav()!.querySelector('[data-move="back"]')).toHaveAttribute('aria-hidden', 'true');
    });

    it('says when the server could not tell if more follow, never One page', () => {
        render(<CursorPager pages={pages({ unsure: true })} noun="things" label="Things pages" />);
        expect(nav()).toHaveTextContent('Could not tell if there are more');
        expect(nav()).not.toHaveTextContent('One page');
    });

    it('A failed Older leaves Newer in reach and Older stood down (the caller says so, with Try again)', () => {
        render(<CursorPager pages={pages({ hasOlder: true, hasNewer: true, page: 3, status: 'error' })} noun="things" label="Things pages" />);
        expect(nav()).toHaveTextContent('Page 3');
        expect(nav()!.querySelector('[data-move="back"]')).not.toHaveAttribute('aria-hidden');
        expect(nav()!.querySelector('[data-move="back"]')).not.toHaveAttribute('aria-disabled');
        expect(nav()!.querySelector('[data-move="fwd"]')).toHaveAttribute('aria-hidden', 'true');
    });

    it('a first page that could not be read draws no pager: there is nowhere to go back to', () => {
        render(<CursorPager pages={pages({ hasOlder: true, page: 1, status: 'error' })} noun="things" label="Things pages" />);
        expect(nav()).toBeNull();
    });
});
