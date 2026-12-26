import React, { useEffect, useRef, useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, act, renderHook, waitFor, within } from '@testing-library/react';

import Pager from '../components/shared/ui/surface/Pager';
import { usePagedRows, usePageSize } from '../components/shared/ui/surface/usePagedRows';
import { useCursorPages, type CursorPage } from '../components/shared/ui/surface/useCursorPages';
import { pageWords } from '../components/shared/ui/surface/filterKit';
import { timeBudget } from './helpers/timeBudget';

// WHY THIS FILE EXISTS
// --------------------
// "Views become massive scrolls for users with large fleets. Pagination might be a smarter choice." One pager replaces
// "Load older", "Show older" and "Show all N": "Page 2 of 3 · 61 hulls", Previous / Next (Newer / Older on time
// lists), 25 per page by default with 25 / 50 / 100 remembered on the device. Client-held lists page with
// usePagedRows; server lists keep their cursor and walk it with useCursorPages. This file pins the words, the ends
// (hidden, never greyed), the focus moving to the list's heading, a filter change going back to page 1, and the cursor
// stack: Newer returns the page already held, without a fetch.

afterEach(() => {
    vi.restoreAllMocks();
    try { window.localStorage.clear(); } catch { /* none */ }
});

describe('Pager: one list footer, Service requests\' bar', () => {
    it('the Pager is a bar of its own: rounded, ruled all round, never a square strip', () => {
        render(<Pager page={1} pages={2} total={38} noun="members" onPage={() => undefined} size={25} onSize={() => undefined} />);
        const nav = screen.getByRole('navigation', { name: 'Pages' });
        expect(nav).toHaveAttribute('data-pager', 'bar');
        const cls = nav.className.split(/\s+/);
        for (const c of ['rounded-xl', 'border', 'border-line', 'bg-panel-2/50', 'px-4', 'md:px-5', 'py-3']) expect(cls, c).toContain(c);
        expect(cls).not.toContain('border-t');
        // The per-page choice is the round menu, the words and the moves as before.
        expect(screen.getByRole('button', { name: /25 per page/ }).className).toMatch(/rounded-full/);
        expect(nav).toHaveTextContent('Page 1 of 2 · 38 members');
    });

    it('a caller places the bar (a margin) and keeps its look', () => {
        render(<Pager page={1} pages={2} total={38} noun="members" onPage={() => undefined} className="mt-3" />);
        const cls = screen.getByRole('navigation', { name: 'Pages' }).className.split(/\s+/);
        expect(cls).toEqual(expect.arrayContaining(['mt-3', 'rounded-xl', 'border', 'border-line']));
    });

    it('`docked` is the frozen foot strip for a list still inside its card: a top rule, square', () => {
        render(<Pager docked page={1} pages={2} total={38} noun="members" onPage={() => undefined} />);
        const nav = screen.getByRole('navigation', { name: 'Pages' });
        expect(nav).toHaveAttribute('data-pager', 'docked');
        const cls = nav.className.split(/\s+/);
        expect(cls).toEqual(expect.arrayContaining(['border-t', 'border-line']));
        expect(cls).not.toContain('rounded-xl');
        expect(cls).not.toContain('border');
    });
});

describe('Pager: in a narrow column the words stay whole', () => {
    it('the size and the moves are one group at the right (it wraps under the words as one), the words take the line first', () => {
        render(<Pager page={1} pages={2} total={38} noun="members" onPage={() => undefined} size={25} onSize={() => undefined} />);
        const nav = screen.getByRole('navigation', { name: 'Pages' });
        const words = nav.querySelector('p') as HTMLElement;
        const size = screen.getByRole('button', { name: /per page/ });
        const next = screen.getByRole('button', { name: 'Next' });
        const group = next.closest('nav > div') as HTMLElement;
        expect(group.contains(size)).toBe(true);
        expect(group).toHaveClass('md:ml-auto');
        expect(group).toHaveClass('max-md:contents');
        expect(words).toHaveClass('md:flex-auto');
        expect(words.textContent).toBe('Page 1 of 2 · 38 members');
    });
});

describe('Pager: the words', () => {
    it('"Page X of Y · N noun · order", Previous and Next', () => {
        render(<Pager page={2} pages={3} total={61} noun="hulls" order="worst first" onPage={() => undefined} />);
        const nav = screen.getByRole('navigation', { name: 'Pages' });
        expect(nav.querySelector('p')?.textContent).toBe('Page 2 of 3 · 61 hulls · worst first');
        expect(nav.querySelector('p')).toHaveAttribute('aria-live', 'polite');
        expect(screen.getByRole('button', { name: 'Previous' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();
    });

    it('time lists say Newer and Older; a cursor list with no known end says "Page 2"', () => {
        render(<Pager page={2} pages={null} hasNext noun="entries" words="time" onPage={() => undefined} />);
        expect(screen.getByRole('navigation').querySelector('p')?.textContent).toBe('Page 2');
        expect(screen.getByRole('button', { name: 'Newer' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Older' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    });

    it('one page says so and draws no moves', () => {
        render(<Pager page={1} pages={1} total={6} noun="members" onPage={() => undefined} />);
        expect(screen.getByRole('navigation').querySelector('p')?.textContent).toBe('6 members · One page');
        expect(screen.queryByRole('button')).toBeNull();
        expect(pageWords(1, 1, 1, 'members', 'member')).toEqual({ where: '1 member', what: 'One page' });
        expect(pageWords(3, 12, 1204, 'hulls')).toEqual({ where: 'Page 3 of 12', what: '1,204 hulls' });
    });

    it('the page-size choice is drawn only when the list can run past 25, as a round menu of the sizes', () => {
        const { rerender } = render(<Pager page={1} pages={1} total={20} noun="members" size={25} onSize={() => undefined} onPage={() => undefined} />);
        expect(screen.queryByRole('button', { name: /per page/ })).toBeNull();
        const onSize = vi.fn();
        rerender(<Pager page={1} pages={1} total={61} noun="members" size={100} onSize={onSize} onPage={() => undefined} />);
        expect(screen.queryByRole('combobox')).toBeNull();
        const choice = screen.getByRole('button', { name: 'Rows: 100 per page' });
        expect(choice.className).toMatch(/rounded-full/);
        fireEvent.click(choice);
        const menu = screen.getByRole('menu', { name: 'Rows per page' });
        expect(Array.from(menu.querySelectorAll('[role="menuitemradio"]')).map((o) => o.textContent)).toEqual(['25 per page', '50 per page', '100 per page']);
        expect(screen.getByRole('menuitemradio', { name: '100 per page' })).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(screen.getByRole('menuitemradio', { name: '25 per page' }));
        expect(onSize).toHaveBeenCalledWith(25);
    });
});

describe('Pager: the ends', () => {
    const deadMove = (dir: 'back' | 'fwd') => document.querySelector<HTMLButtonElement>(`button[data-move="${dir}"]`) as HTMLButtonElement;

    it('Previous on page 1 and Next on the last page are hidden, never greyed: slot kept, out of the tab order, inert', () => {
        const onPage = vi.fn();
        const { rerender } = render(<Pager page={1} pages={3} total={61} noun="hulls" onPage={onPage} />);
        expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
        const prev = deadMove('back');
        expect(prev).toHaveAttribute('aria-hidden', 'true');
        expect(prev).toHaveAttribute('tabindex', '-1');
        expect(prev.className).toMatch(/\binvisible\b/);
        expect(prev.className).not.toMatch(/cursor-not-allowed|text-faint/);
        fireEvent.click(prev);
        expect(onPage).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Next' })).not.toHaveAttribute('aria-disabled');

        rerender(<Pager page={3} pages={3} total={61} noun="hulls" onPage={onPage} />);
        expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
        fireEvent.click(deadMove('fwd'));
        expect(onPage).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
        expect(onPage).toHaveBeenCalledWith(2);
    });

    it('with no heading, a move that reaches an end hands the focus to the move still standing', () => {
        function Two() {
            const [p, setP] = useState(1);
            return <Pager page={p} pages={2} total={30} noun="hulls" onPage={setP} />;
        }
        render(<Two />);
        const next = screen.getByRole('button', { name: 'Next' });
        next.focus();
        fireEvent.click(next);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Previous' }));
    });

    it('a cursor list: Older only while there is a next page; while a page is read both wait, the line says Loading', () => {
        const { rerender } = render(<Pager page={2} pages={null} hasNext={false} noun="entries" words="time" onPage={() => undefined} />);
        expect(screen.queryByRole('button', { name: 'Older' })).toBeNull();
        rerender(<Pager page={2} pages={null} hasNext busy noun="entries" words="time" onPage={() => undefined} />);
        expect(screen.getByRole('button', { name: 'Older' })).toHaveAttribute('aria-disabled', 'true');
        expect(screen.getByRole('button', { name: 'Newer' })).toHaveAttribute('aria-disabled', 'true');
        // Waiting, not greyed: the moves keep their look.
        expect(screen.getByRole('button', { name: 'Older' }).className).not.toMatch(/text-faint|cursor-not-allowed/);
        expect(screen.getByRole('navigation')).toHaveAttribute('aria-busy', 'true');
        expect(screen.getByRole('navigation').querySelector('p')?.textContent).toBe('Page 2 · Loading');
    });

    it('a cursor list reading its first page makes no "One page" claim', () => {
        const { rerender } = render(<Pager page={1} pages={null} busy noun="entries" words="time" onPage={() => undefined} />);
        expect(screen.getByRole('navigation').querySelector('p')?.textContent).toBe('Page 1 · Loading');
        expect(screen.getByRole('navigation').textContent).not.toMatch(/One page/);
        rerender(<Pager page={1} pages={null} hasNext={false} noun="entries" words="time" onPage={() => undefined} />);
        expect(screen.getByRole('navigation').querySelector('p')?.textContent).toBe('One page');
    });
});

function PagedList({ rows, filter }: { rows: readonly number[]; filter: string }) {
    const headingRef = useRef<HTMLHeadingElement>(null);
    const paged = usePagedRows(rows, 25, filter);
    return (
        <>
            <h2 ref={headingRef}>Members</h2>
            <ul>{paged.rows.map((r) => <li key={r}>{r}</li>)}</ul>
            <Pager page={paged.page} pages={paged.pages} total={paged.total} noun="members" onPage={paged.setPage} focusRef={headingRef} />
        </>
    );
}
const ROWS = Array.from({ length: 61 }, (_, i) => i + 1);

describe('Pager with usePagedRows', () => {
    it('25 a page; a move shows the next slice and puts the focus on the list heading', () => {
        render(<PagedList rows={ROWS} filter="" />);
        expect(screen.getAllByRole('listitem')).toHaveLength(25);
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(screen.getAllByRole('listitem')[0].textContent).toBe('26');
        expect(screen.getByRole('navigation').querySelector('p')?.textContent).toBe('Page 2 of 3 · 61 members');
        const heading = screen.getByRole('heading', { name: 'Members' });
        expect(document.activeElement).toBe(heading);
        expect(heading).toHaveAttribute('tabindex', '-1');
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(screen.getAllByRole('listitem')).toHaveLength(11);
    });

    it('a filter change goes back to page 1', () => {
        const { rerender } = render(<PagedList rows={ROWS} filter="" />);
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        fireEvent.click(screen.getByRole('button', { name: 'Next' }));
        expect(screen.getByRole('navigation').querySelector('p')?.textContent).toMatch(/^Page 3 of 3/);
        rerender(<PagedList rows={ROWS.filter((n) => n % 2 === 0)} filter="even" />);
        expect(screen.getByRole('navigation').querySelector('p')?.textContent).toBe('Page 1 of 2 · 30 members');
        expect(screen.getAllByRole('listitem')[0].textContent).toBe('2');
    });

    it('rows that shrink under the page clamp to the last page; a size change goes back to page 1', () => {
        const { result, rerender } = renderHook(({ rows, size }) => usePagedRows(rows, size, 'k'), { initialProps: { rows: ROWS as readonly number[], size: 25 } });
        act(() => result.current.setPage(3));
        expect(result.current.page).toBe(3);
        rerender({ rows: ROWS.slice(0, 30), size: 25 });
        expect(result.current.page).toBe(2);
        expect(result.current.rows).toEqual(ROWS.slice(25, 30));
        expect([result.current.from, result.current.to]).toEqual([26, 30]);
        rerender({ rows: ROWS, size: 50 });
        expect(result.current.page).toBe(1);
        expect(result.current.pages).toBe(2);
        rerender({ rows: [], size: 50 });
        expect([result.current.page, result.current.pages, result.current.from, result.current.to]).toEqual([1, 1, 0, 0]);
    });

    it('a clamp sticks: rows that shrink then grow back leave the reader on the page they were shown', () => {
        const { result, rerender } = renderHook(({ rows }) => usePagedRows(rows, 25, 'k'), { initialProps: { rows: ROWS as readonly number[] } });
        act(() => result.current.setPage(3));
        rerender({ rows: ROWS.slice(0, 30) });
        expect(result.current.page).toBe(2);
        rerender({ rows: ROWS });
        expect(result.current.page).toBe(2);
    });
});

describe('usePageSize: remembered on the device, never trusted', () => {
    it('defaults to 25, remembers a choice per list, refuses a size it does not offer', () => {
        const { result, unmount } = renderHook(() => usePageSize('fleet'));
        expect(result.current[0]).toBe(25);
        act(() => result.current[1](100));
        expect(result.current[0]).toBe(100);
        act(() => result.current[1](7));
        expect(result.current[0]).toBe(100);
        unmount();
        expect(renderHook(() => usePageSize('fleet')).result.current[0]).toBe(100);
        expect(renderHook(() => usePageSize('roster')).result.current[0]).toBe(25);
        window.localStorage.setItem('myrsi.pageSize.v1:roster', '9999');
        expect(renderHook(() => usePageSize('roster')).result.current[0]).toBe(25);
    });

    it('storage that throws leaves the default and the choice still holds for the visit', () => {
        vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
        vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
        const { result } = renderHook(() => usePageSize('fleet'));
        expect(result.current[0]).toBe(25);
        act(() => result.current[1](50));
        expect(result.current[0]).toBe(50);
    });
});

// ---------------------------------------------------------------- the cursor stack
type Row = { id: number };
const SERVER: Row[] = Array.from({ length: 60 }, (_, i) => ({ id: 60 - i }));
const pageAfter = (cursor: number | null): CursorPage<Row, number> => {
    const start = cursor ?? 0;
    return { rows: SERVER.slice(start, start + 25), next: start + 25 < SERVER.length ? start + 25 : null };
};

describe('useCursorPages: the cursor stack', () => {
    it('Older fetches the next cursor; Newer returns the held page with no fetch; Older again reuses the held one', async () => {
        const load = vi.fn(async (c: number | null) => pageAfter(c));
        const { result } = renderHook(() => useCursorPages(load, 'all'));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        expect(load).toHaveBeenCalledTimes(1);
        expect(load).toHaveBeenLastCalledWith(null);
        const first = result.current.rows;
        expect([result.current.page, result.current.hasNewer, result.current.hasOlder]).toEqual([1, false, true]);

        act(() => result.current.older());
        await waitFor(() => expect(result.current.page).toBe(2));
        expect(load).toHaveBeenLastCalledWith(25);
        const second = result.current.rows;
        expect(second[0]).toEqual({ id: 35 });

        act(() => result.current.newer());
        expect(result.current.page).toBe(1);
        // The very page held, not a re-read.
        expect(result.current.rows).toBe(first);
        expect(load).toHaveBeenCalledTimes(2);

        act(() => result.current.older());
        expect(result.current.page).toBe(2);
        expect(result.current.rows).toBe(second);
        expect(load).toHaveBeenCalledTimes(2);

        act(() => result.current.older());
        await waitFor(() => expect(result.current.page).toBe(3));
        expect(result.current.rows).toHaveLength(10);
        expect(result.current.hasOlder).toBe(false);
    });

    it('a filter change drops the stack and reads page 1; a slow answer for the old filter is never shown', async () => {
        let release: ((p: CursorPage<Row, number>) => void) | null = null;
        const load = vi.fn((c: number | null, f?: string) => (f === 'slow' && c === 25 ? new Promise<CursorPage<Row, number>>((r) => { release = r; }) : Promise.resolve(pageAfter(c))));
        const { result, rerender } = renderHook(({ f }) => useCursorPages((c: number | null) => load(c, f), f), { initialProps: { f: 'slow' } });
        await waitFor(() => expect(result.current.status).toBe('ready'));
        act(() => result.current.older());
        expect(result.current.status).toBe('loading');
        rerender({ f: 'fast' });
        await waitFor(() => expect(result.current.status).toBe('ready'));
        expect(result.current.page).toBe(1);
        await act(async () => { release?.({ rows: [{ id: -1 }], next: null }); });
        expect(result.current.page).toBe(1);
        expect(result.current.rows[0]).toEqual({ id: 60 });
    });

    it('a failed read says so and retry repeats it; reload reads page 1 again', async () => {
        let fail = true;
        const load = vi.fn(async (c: number | null) => {
            if (c !== null && fail) throw new Error('down');
            return pageAfter(c);
        });
        const { result } = renderHook(() => useCursorPages(load, 'k'));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        act(() => result.current.older());
        await waitFor(() => expect(result.current.status).toBe('error'));
        // The page on screen stays.
        expect(result.current.page).toBe(1);
        expect(result.current.rows).toHaveLength(25);
        fail = false;
        act(() => result.current.retry());
        await waitFor(() => expect(result.current.page).toBe(2));
        act(() => result.current.reload());
        await waitFor(() => expect(result.current.status).toBe('ready'));
        expect(result.current.page).toBe(1);
        expect(load).toHaveBeenLastCalledWith(null);
    });
});

describe('useCursorPages: races', () => {
    const held = () => {
        const waits: Array<{ c: number | null; done: (p: CursorPage<Row, number>) => void; fail: (e: unknown) => void }> = [];
        const load = vi.fn((c: number | null) => new Promise<CursorPage<Row, number>>((done, fail) => { waits.push({ c, done, fail }); }));
        return { waits, load };
    };

    it('Newer while an Older is in flight: the late Older is dropped, the held page stays', async () => {
        const { waits, load } = held();
        const { result } = renderHook(() => useCursorPages(load, 'k'));
        await act(async () => { waits[0].done(pageAfter(null)); });
        act(() => result.current.older());
        await act(async () => { waits[1].done(pageAfter(25)); });
        expect(result.current.page).toBe(2);
        act(() => result.current.older());
        expect(result.current.status).toBe('loading');
        act(() => result.current.newer());
        expect([result.current.page, result.current.status]).toEqual([1, 'ready']);
        await act(async () => { waits[2].done(pageAfter(50)); });
        expect(result.current.page).toBe(1);
        expect(result.current.rows[0]).toEqual({ id: 60 });
    });

    it('reload racing an Older: only page 1 lands', async () => {
        const { waits, load } = held();
        const { result } = renderHook(() => useCursorPages(load, 'k'));
        await act(async () => { waits[0].done(pageAfter(null)); });
        act(() => result.current.older());
        act(() => result.current.reload());
        await act(async () => { waits[1].done(pageAfter(25)); });
        expect(result.current.status).toBe('loading');
        await act(async () => { waits[2].done(pageAfter(null)); });
        expect([result.current.page, result.current.status, result.current.rows[0]]).toEqual([1, 'ready', { id: 60 }]);
    });

    it('an Older that fails, then Newer: the stack is back to ready on the newer page', async () => {
        const { waits, load } = held();
        const { result } = renderHook(() => useCursorPages(load, 'k'));
        await act(async () => { waits[0].done(pageAfter(null)); });
        act(() => result.current.older());
        await act(async () => { waits[1].done(pageAfter(25)); });
        act(() => result.current.older());
        await act(async () => { waits[2].fail(new Error('down')); });
        expect([result.current.page, result.current.status]).toEqual([2, 'error']);
        act(() => result.current.newer());
        expect([result.current.page, result.current.status, result.current.error]).toEqual([1, 'ready', null]);
    });
});

function FailingHarness() {
    const [q, setQ] = useState('');
    const headingRef = useRef<HTMLHeadingElement>(null);
    const pages = useCursorPages(async (c: number | null) => { if (c !== null) throw new Error('down'); return pageAfter(c); }, q);
    return (
        <>
            <h2 ref={headingRef}>Entries</h2>
            <input aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
            <Pager page={pages.page} pages={null} hasNext={pages.hasOlder} busy={pages.status === 'loading'} words="time" noun="entries" focusRef={headingRef} onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} />
        </>
    );
}

/** A cursor list waiting on a read whose answer lands in a promise's continuation, outside act. */
function LateHarness({ read }: { read: Promise<void> }) {
    const [page, setPage] = useState(1);
    const [busy, setBusy] = useState(true);
    const headingRef = useRef<HTMLHeadingElement>(null);
    useEffect(() => { void read.then(() => setBusy(false)); }, [read]);
    return (
        <>
            <h3 ref={headingRef} tabIndex={-1}>{`Entries, page ${page}`}</h3>
            <Pager page={page} pages={null} hasNext busy={busy} words="time" noun="entries" focusRef={headingRef} onPage={setPage} />
        </>
    );
}

describe('Pager: a press that comes before the last render\'s effect', () => {
    it('still moves the focus to the new page\'s heading, never read as a move that failed', async () => {
        let land: () => void = () => undefined;
        render(<LateHarness read={new Promise<void>((resolve) => { land = resolve; })} />);
        const nav = screen.getByRole('navigation');
        const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
        const wasAct = env.IS_REACT_ACT_ENVIRONMENT;
        env.IS_REACT_ACT_ENVIRONMENT = false;
        try {
            // The read lands outside act: React commits it, and runs that render's effects in a later task. The reader presses
            // Older in the gap, straight after the commit (a MutationObserver's callback runs before any task), so React runs
            // the Pager's effect for the render from before the press only once the press is in.
            const pressed = new Promise<void>((resolve) => {
                const commit = new MutationObserver(() => {
                    if (nav.hasAttribute('aria-busy')) return;
                    commit.disconnect();
                    within(nav).getByRole('button', { name: 'Older' }).click();
                    resolve();
                });
                commit.observe(nav, { attributes: true, attributeFilter: ['aria-busy'] });
            });
            land();
            await pressed;
            await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Entries, page 2' })), { timeout: timeBudget(1_000) });
        } finally {
            env.IS_REACT_ACT_ENVIRONMENT = wasAct;
        }
    });
});

describe('Pager: a move that fails moves nothing', () => {
    it('after a failed Older, typing in the search keeps the focus in the search', async () => {
        render(<FailingHarness />);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Older' })).not.toHaveAttribute('aria-disabled'));
        fireEvent.click(screen.getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(screen.getByRole('navigation')).not.toHaveAttribute('aria-busy'));
        const search = screen.getByRole('textbox', { name: 'Search' });
        search.focus();
        fireEvent.change(search, { target: { value: 'a' } });
        await waitFor(() => expect(screen.getByRole('button', { name: 'Older' })).not.toHaveAttribute('aria-disabled'));
        expect(document.activeElement).toBe(search);
    });
});

function CursorHarness() {
    const [f] = useState('all');
    const pages = useCursorPages(async (c: number | null) => pageAfter(c), f);
    return <Pager page={pages.page} pages={null} hasNext={pages.hasOlder} busy={pages.status === 'loading'} words="time" noun="entries" onPage={(p) => (p > pages.page ? pages.older() : pages.newer())} />;
}

describe('Pager on a list drawing its last answer (refreshing)', () => {
    it('says Refreshing in the place of Loading, makes no claim of one page, and its moves wait', () => {
        const onPage = vi.fn();
        const view = render(<Pager page={1} pages={null} hasNext refreshing noun="entries" words="time" onPage={onPage} />);
        const nav = screen.getByRole('navigation', { name: 'Pages' });
        expect(nav).toHaveAttribute('aria-busy', 'true');
        expect(nav.querySelector('p')?.textContent).toContain(' · Refreshing');
        expect(nav.querySelector('p')?.textContent).not.toContain('Loading');
        const older = screen.getByRole('button', { name: 'Older' });
        expect(older).toHaveAttribute('aria-disabled', 'true');
        fireEvent.click(older);
        expect(onPage).not.toHaveBeenCalled();
        view.rerender(<Pager page={1} pages={null} hasNext={false} refreshing noun="entries" words="time" onPage={onPage} />);
        expect(nav.querySelector('p')?.textContent).not.toContain('One page');
        view.rerender(<Pager page={1} pages={null} hasNext={false} noun="entries" words="time" onPage={onPage} />);
        expect(nav.querySelector('p')?.textContent).toContain('One page');
        expect(nav).not.toHaveAttribute('aria-busy');
    });

    it('a read that is out (busy) says Loading, whatever else', () => {
        render(<Pager page={1} pages={null} hasNext busy refreshing noun="entries" onPage={() => undefined} />);
        expect(screen.getByRole('navigation', { name: 'Pages' }).querySelector('p')?.textContent).toContain(' · Loading');
    });
});

describe('Pager on a cursor list', () => {
    it('Older then Newer walk the stack', async () => {
        render(<CursorHarness />);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Older' })).not.toHaveAttribute('aria-disabled'));
        expect(screen.queryByRole('button', { name: 'Newer' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Older' }));
        await waitFor(() => expect(screen.getByRole('navigation').querySelector('p')?.textContent).toBe('Page 2'));
        fireEvent.click(screen.getByRole('button', { name: 'Newer' }));
        expect(screen.getByRole('navigation').querySelector('p')?.textContent).toBe('Page 1');
    });
});

describe('useCursorPages: refresh keeps a live list live', () => {
    it('on page 1 it re-reads in place: the old rows stay until the new page lands, never a loading state', async () => {
        let gen = 0;
        const load = vi.fn(async (c: number | null) => ({ rows: [{ id: c ?? 0, gen }], next: 25 as number | null }));
        const { result } = renderHook(() => useCursorPages(load, 'k'));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        const held = result.current.rows;
        gen = 1;
        act(() => result.current.refresh());
        expect(result.current.status).toBe('ready');
        expect(result.current.rows).toBe(held);
        await waitFor(() => expect(result.current.rows[0]).toEqual({ id: 0, gen: 1 }));
        expect(load).toHaveBeenLastCalledWith(null);
    });

    it('on a later page it does nothing: the reader is not moved and nothing is read', async () => {
        const load = vi.fn(async (c: number | null) => ({ rows: [{ id: c ?? 0 }], next: (c ?? 0) + 25 }));
        const { result } = renderHook(() => useCursorPages(load, 'k'));
        await waitFor(() => expect(result.current.status).toBe('ready'));
        act(() => result.current.older());
        await waitFor(() => expect(result.current.page).toBe(2));
        const calls = load.mock.calls.length;
        act(() => result.current.refresh());
        expect(result.current.page).toBe(2);
        expect(load.mock.calls.length).toBe(calls);
    });

    it('an Older pressed on page 1 and still out is never dropped by a refresh: the reader lands on page 2', async () => {
        const waits: Array<{ done: (p: CursorPage<Row, number>) => void }> = [];
        const load = vi.fn(() => new Promise<CursorPage<Row, number>>((done) => { waits.push({ done }); }));
        const { result } = renderHook(() => useCursorPages(load, 'k'));
        await act(async () => { waits[0].done(pageAfter(null)); });
        act(() => result.current.older());
        expect(result.current.status).toBe('loading');
        act(() => result.current.refresh());
        expect(waits).toHaveLength(2);
        await act(async () => { waits[1].done(pageAfter(25)); });
        expect([result.current.page, result.current.status]).toEqual([2, 'ready']);
    });
});
