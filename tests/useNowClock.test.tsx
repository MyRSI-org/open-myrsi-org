import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { useNow } from '../components/shared/ui/surface/useNow';
import { useNow as useNowDate } from '../hooks/useNow';

// One visibility-aware clock. Each case fails if its rule is undone: one interval per period, a hidden tab ticks
// nothing, a shown tab reads at once, the last reader leaving stops the clock, a held clock joins nothing.

const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);
let hidden = false;

function setHidden(next: boolean) {
    hidden = next;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}

function Reader({ id, every, running, seen }: { id: string; every: number; running?: boolean; seen: Record<string, number[]> }) {
    const now = useNow(every, running);
    (seen[id] ??= []).push(now);
    return null;
}

/** A reader of the Date clock (hooks/useNow.ts): the overdue flags, the today marks, the countdowns. */
function DateReader({ every, seen }: { every: number; seen: Date[] }) {
    seen.push(useNowDate(every));
    return null;
}

const intervalsOf = (spy: ReturnType<typeof vi.spyOn>, ms: number) => spy.mock.calls.filter((c: unknown[]) => c[1] === ms).length;

describe('useNow', () => {
    let setIntervalSpy: ReturnType<typeof vi.spyOn>;
    let clearIntervalSpy: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
        vi.useFakeTimers({ now: T0 });
        hidden = false;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
        setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
        clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');
    });
    afterEach(() => {
        setIntervalSpy.mockRestore();
        clearIntervalSpy.mockRestore();
        vi.useRealTimers();
        Reflect.deleteProperty(document, 'hidden');
    });

    it('runs one interval per period for all its readers, and they tick at the same instant', () => {
        const seen: Record<string, number[]> = {};
        const view = render(<>
            <Reader id="a" every={30_000} seen={seen} />
            <Reader id="b" every={30_000} seen={seen} />
            <Reader id="c" every={30_000} seen={seen} />
            <Reader id="m" every={60_000} seen={seen} />
        </>);
        expect(intervalsOf(setIntervalSpy, 30_000)).toBe(1);
        expect(intervalsOf(setIntervalSpy, 60_000)).toBe(1);
        act(() => { vi.advanceTimersByTime(30_000); });
        expect(seen.a.at(-1)).toBe(T0 + 30_000);
        expect(seen.b.at(-1)).toBe(T0 + 30_000);
        expect(seen.c.at(-1)).toBe(T0 + 30_000);
        expect(seen.m.at(-1)).toBe(T0);
        act(() => { vi.advanceTimersByTime(30_000); });
        expect(seen.m.at(-1)).toBe(T0 + 60_000);
        // The last reader leaving stops its period's clock.
        const cleared = clearIntervalSpy.mock.calls.length;
        view.unmount();
        expect(clearIntervalSpy.mock.calls.length - cleared).toBe(2);
    });

    it('ticks nothing while the tab is hidden and reads at once when it shows', () => {
        const seen: Record<string, number[]> = {};
        render(<Reader id="a" every={30_000} seen={seen} />);
        const renders = seen.a.length;
        setHidden(true);
        act(() => { vi.advanceTimersByTime(10 * 60_000); });
        expect(seen.a).toHaveLength(renders);
        // Shown again: the reading is taken at once, with no timer advanced.
        setHidden(false);
        expect(seen.a.at(-1)).toBe(T0 + 10 * 60_000);
        // And the clock ticks again from there.
        act(() => { vi.advanceTimersByTime(30_000); });
        expect(seen.a.at(-1)).toBe(T0 + 10 * 60_000 + 30_000);
    });

    it('the Date clock rests while the tab is hidden, reads at once when it shows, and shares its period\'s one interval', () => {
        const seen: Date[] = [];
        const ms: Record<string, number[]> = {};
        render(<><DateReader every={60_000} seen={seen} /><Reader id="m" every={60_000} seen={ms} /></>);
        expect(intervalsOf(setIntervalSpy, 60_000)).toBe(1);
        const renders = seen.length;
        setHidden(true);
        act(() => { vi.advanceTimersByTime(10 * 60_000); });
        expect(seen).toHaveLength(renders);
        setHidden(false);
        expect(seen.at(-1)?.getTime()).toBe(T0 + 10 * 60_000);
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(seen.at(-1)?.getTime()).toBe(T0 + 11 * 60_000);
        expect(ms.m.at(-1)).toBe(T0 + 11 * 60_000);
    });

    it('a clock held (running: false) joins no interval and keeps its reading until it runs', () => {
        const seen: Record<string, number[]> = {};
        const view = render(<Reader id="a" every={5_000} running={false} seen={seen} />);
        expect(intervalsOf(setIntervalSpy, 5_000)).toBe(0);
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(seen.a.at(-1)).toBe(T0);
        view.rerender(<Reader id="a" every={5_000} running seen={seen} />);
        expect(intervalsOf(setIntervalSpy, 5_000)).toBe(1);
        act(() => { vi.advanceTimersByTime(5_000); });
        expect(seen.a.at(-1)).toBe(T0 + 65_000);
    });
});
