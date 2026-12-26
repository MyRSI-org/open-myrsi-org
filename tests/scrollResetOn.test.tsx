import React, { useRef } from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, fireEvent } from '@testing-library/react';
import { useScrollResetOn, forgetScrollPlaces, HOLD_PLACE_MS } from '../components/shared/ui/surface/useScrollResetOn';
import { beginHistoryReplay, endHistoryReplay } from '../lib/historyReplay';

// A module shell's scroller outlives the page body it holds, so the kit hook takes it back to its top when the page key
// changes, and only then: the first page, a filter, a search or a refresh (the same key) leave the reader where they are. A
// return (history replayed, lib/historyReplay.ts) lands where the reader left that page, across a record opened in between
// that unmounted the scroller, and follows a page still drawing down to that place until the reader takes over.

function Shell({ page, filter = '', record = null }: { page: string | null; filter?: string; record?: string | null }) {
    const ref = useRef<HTMLDivElement>(null);
    useScrollResetOn(ref, page);
    // A record is another element in the scroller's place, so a return mounts a new scroller (as Fleet's hull record does).
    if (record !== null) return <article data-testid="record">{record}</article>;
    return <div ref={ref} data-testid="scroller" data-filter={filter}><div key={page ?? ''}>{page}</div></div>;
}

const scroller = () => document.querySelector('[data-testid="scroller"]') as HTMLElement;
/** The reader scrolls (jsdom draws nothing, so the scroll event is the reader's). */
const scrollTo = (top: number) => { scroller().scrollTop = top; fireEvent.scroll(scroller()); };
/** A Back or Forward: the address layer marks the replay until the entry is settled after the commit. */
const replay = (draw: () => void) => { beginHistoryReplay(); draw(); endHistoryReplay(); };

/** A ResizeObserver the test drives: each entry calls its observer while it is connected, as the browser would. */
function observeGrowth(): Array<() => void> {
    const observers: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
        private on = true;
        constructor(cb: () => void) { observers.push(() => { if (this.on) cb(); }); }
        observe() {}
        disconnect() { this.on = false; }
    });
    return observers;
}

afterEach(() => {
    cleanup();
    forgetScrollPlaces();
    endHistoryReplay();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('useScrollResetOn', () => {
    it('a new page key takes the scroller to its top', () => {
        const r = render(<Shell page="openings" />);
        scroller().scrollTop = 600;
        r.rerender(<Shell page="pipeline" />);
        expect(scroller().scrollTop).toBe(0);
    });

    it('the same key (a filter, a search, a refresh) keeps the reader where they were', () => {
        const r = render(<Shell page="openings" />);
        scroller().scrollTop = 600;
        r.rerender(<Shell page="openings" filter="open" />);
        r.rerender(<Shell page="openings" filter="closed" />);
        expect(scroller().scrollTop).toBe(600);
    });

    it('a re-render on the first page keeps its place, and a key back to null resets too', () => {
        const r = render(<Shell page="openings" />);
        scroller().scrollTop = 120;
        r.rerender(<Shell page="openings" />);
        expect(scroller().scrollTop).toBe(120);
        r.rerender(<Shell page={null} />);
        expect(scroller().scrollTop).toBe(0);
    });
});

describe('a return lands where the reader was', () => {
    it('Back to a page lands at its place; Forward to the next lands at its own', () => {
        const r = render(<Shell page="fleet/hulls" />);
        scrollTo(840);
        r.rerender(<Shell page="fleet/bookings" />);
        expect(scroller().scrollTop).toBe(0);
        scrollTo(130);
        replay(() => r.rerender(<Shell page="fleet/hulls" />));
        expect(scroller().scrollTop).toBe(840);
        replay(() => r.rerender(<Shell page="fleet/bookings" />));
        expect(scroller().scrollTop).toBe(130);
    });

    it('Back from a record that unmounted the scroller lands at the list\'s place, on the same key', () => {
        const r = render(<Shell page="fleet/hulls" />);
        scrollTo(512);
        r.rerender(<Shell page="fleet/hulls" record="hull 7" />);
        expect(scroller()).toBeNull();
        replay(() => r.rerender(<Shell page="fleet/hulls" />));
        expect(scroller().scrollTop).toBe(512);
    });

    it('a new move to a page visited before opens it at its top (a section, a crumb, the sidebar)', () => {
        const r = render(<Shell page="fleet/hulls" />);
        scrollTo(840);
        r.rerender(<Shell page="fleet/bookings" />);
        r.rerender(<Shell page="fleet/hulls" />);
        expect(scroller().scrollTop).toBe(0);
        r.rerender(<Shell page="fleet/hulls" record="hull 7" />);
        r.rerender(<Shell page="fleet/hulls" />);
        expect(scroller().scrollTop).toBe(0);
    });

    it('a visit that never scrolled replaces the place an older visit left: Hulls scrolled, away, Hulls again (top), a hull opened, Back lands at the top', () => {
        const r = render(<Shell page="fleet/hulls" />);
        scrollTo(840);
        r.rerender(<Shell page="fleet/bookings" />);
        // The reset from 840 to 0 moved the scroller: a browser fires its scroll event, recorded against Bookings.
        fireEvent.scroll(scroller());
        r.rerender(<Shell page="fleet/hulls" />);
        expect(scroller().scrollTop).toBe(0);
        // The reader opens the first hull from the top of the list, without a scroll.
        r.rerender(<Shell page="fleet/hulls" record="hull 1" />);
        replay(() => r.rerender(<Shell page="fleet/hulls" />));
        expect(scroller().scrollTop).toBe(0);
    });

    it('a page reached again from another module (a fresh scroller at its top, no scroll event) forgets the older place', () => {
        const first = render(<Shell page="academy/catalogue/" />);
        scrollTo(800);
        first.unmount();
        // Later the sidebar opens the Academy again: a new move, a fresh scroller already at 0.
        const r = render(<Shell page="academy/catalogue/" />);
        expect(scroller().scrollTop).toBe(0);
        r.rerender(<Shell page="academy/catalogue/" record="course 3" />);
        replay(() => r.rerender(<Shell page="academy/catalogue/" />));
        expect(scroller().scrollTop).toBe(0);
    });

    it('a return to a page never visited opens it at its top; a page of another module keeps its own place', () => {
        const r = render(<Shell page="fleet/overview" />);
        scrollTo(300);
        replay(() => r.rerender(<Shell page="marketplace/overview" />));
        expect(scroller().scrollTop).toBe(0);
    });

    it('a page still drawing shorter is followed down as it grows, and the reader taking over stops it', () => {
        const observers = observeGrowth();
        const r = render(<Shell page="intel/bulletins" />);
        scrollTo(900);
        r.rerender(<Shell page="intel/queue" />);
        // The page on its way back draws 200px of room to scroll: the browser clamps there.
        let room = 200;
        const el = scroller();
        let top = 0;
        Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.min(v, room); } });
        replay(() => r.rerender(<Shell page="intel/bulletins" />));
        expect(el.scrollTop).toBe(200);
        expect(observers).toHaveLength(1);
        room = 600;
        observers[0]();
        expect(el.scrollTop).toBe(600);
        fireEvent.wheel(el);
        room = 2000;
        observers[0]();
        expect(el.scrollTop).toBe(600);
    });

    it('the follow ends after a moment, and never outlives a move away', () => {
        vi.useFakeTimers();
        const observers = observeGrowth();
        const r = render(<Shell page="academy/courses/" />);
        scrollTo(900);
        r.rerender(<Shell page="academy/runs/" />);
        let room = 100;
        const el = scroller();
        let top = 0;
        Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = Math.min(v, room); } });
        replay(() => r.rerender(<Shell page="academy/courses/" />));
        vi.advanceTimersByTime(HOLD_PLACE_MS + 1);
        room = 2000;
        observers[0]();
        expect(el.scrollTop).toBe(100);
        // A second return, then a move away before the page grows: the new page is never pulled down.
        r.rerender(<Shell page="academy/runs/" />);
        room = 100;
        replay(() => r.rerender(<Shell page="academy/courses/" />));
        r.rerender(<Shell page="academy/runs/" />);
        room = 2000;
        observers[observers.length - 1]();
        expect(el.scrollTop).toBe(0);
    });
});
