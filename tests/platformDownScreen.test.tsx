import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, within } from '@testing-library/react';
import type { PlatformStatusAnswer, PublicMaintenanceWindow } from '../lib/maintenanceWindow';

// =============================================================================
// The window's countdown, Running long both ways, the operator's update, and a bare close that tells no time. It asks
// /api/status by itself and reloads once the close is over.
// =============================================================================

const h = vi.hoisted(() => ({ status: null as PlatformStatusAnswer | null, asks: 0 }));
vi.mock('../services/platformStatus', () => ({
    STATUS_POLL_MS: 30_000,
    fetchPlatformStatus: async () => { h.asks += 1; return h.status; },
}));

const { default: PlatformDownScreen, PLATFORM_DOWN_FALLBACK, CLOSED_FIXED_LINE, DISCORD_LINE } = await import('../components/ui/PlatformDownScreen');

const T0 = Date.parse('2026-11-17T02:00:00.000Z');
const MIN = 60_000;
const win = (over: Partial<PublicMaintenanceWindow> = {}): PublicMaintenanceWindow => ({
    phase: 'closed',
    pauseAt: '2026-11-17T01:30:00.000Z',
    closeAt: '2026-11-17T02:00:00.000Z',
    expectedEnd: '2026-11-17T04:00:00.000Z',
    firstExpectedEnd: '2026-11-17T04:00:00.000Z',
    title: 'MyRSI is offline while we move the database',
    stillWorks: 'Nothing you filed is lost.',
    update: null,
    reference: 'MNT-20261117',
    ...over,
});
const page = () => screen.getByTestId('platform-down');
const q = (sel: string) => page().querySelector(sel);

let reload: ReturnType<typeof vi.fn>;
beforeEach(() => {
    h.status = null;
    h.asks = 0;
    reload = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('a window: the countdown', () => {
    it('WINDOW in UTC, BACK IN to the expected end, ELAPSED since the close, the reference and a UTC clock', () => {
        render(<PlatformDownScreen window={win()} orgName="Jim’s Rescue" now={T0 + 30 * MIN} />);
        expect(within(page()).getByRole('heading', { level: 1 })).toHaveTextContent('MyRSI is offline while we move the database');
        expect(q('[data-window-span]')).toHaveTextContent('02:00 → 04:00 UTC');
        expect(q('[data-back-in]')).toHaveTextContent('1:30:00');
        expect(q('[data-elapsed]')).toHaveTextContent('30:00 elapsed');
        expect(q('[data-reference]')).toHaveTextContent('Incident MNT-20261117');
        expect(q('[data-utc-clock]')).toHaveTextContent('UTC 02:30:00');
        expect(page()).toHaveTextContent(CLOSED_FIXED_LINE);
        expect(page()).toHaveTextContent('Anything saved before 02:00 UTC is kept.');
        expect(page()).toHaveTextContent(DISCORD_LINE);
        expect(q('[data-org-line]')).toHaveTextContent('You were heading to Jim’s Rescue');
    });

    it('ticks each second on its own clock', () => {
        vi.useFakeTimers();
        vi.setSystemTime(T0 + 30 * MIN);
        render(<PlatformDownScreen window={win()} />);
        expect(q('[data-back-in]')).toHaveTextContent('1:30:00');
        act(() => { vi.advanceTimersByTime(5_000); });
        expect(q('[data-back-in]')).toHaveTextContent('1:29:55');
        expect(q('[data-utc-clock]')).toHaveTextContent('UTC 02:30:05');
    });

    it('without the org (the landing page, the portal): no "heading to" line', () => {
        render(<PlatformDownScreen window={win()} now={T0} />);
        expect(q('[data-org-line]')).toBeNull();
    });
});

describe('Running long, both ways', () => {
    it('the end moved later: "Running long" with the new estimate, still counting down to it', () => {
        render(<PlatformDownScreen window={win({ expectedEnd: '2026-11-17T04:45:00.000Z' })} now={T0 + 60 * MIN} />);
        expect(q('[data-running-long]')).toHaveTextContent('Running long. New estimate 04:45 UTC.');
        expect(q('[data-update]')).toHaveAttribute('data-late', 'later');
        expect(q('[data-back-in]')).toHaveTextContent('1:45:00');
    });

    it('the expected end passed: "Past the expected end. Still working." and the clock counts how far over', () => {
        render(<PlatformDownScreen window={win()} now={T0 + 2 * 60 * MIN + 10 * MIN} />);
        expect(q('[data-running-long]')).toHaveTextContent('Past the expected end. Still working.');
        expect(q('[data-update]')).toHaveAttribute('data-late', 'past');
        expect(page()).toHaveTextContent('Over by');
        expect(q('[data-back-in]')).toHaveTextContent('10:00');
    });

    it('on time with no update: no block at all (no cadence is promised)', () => {
        render(<PlatformDownScreen window={win()} now={T0 + 10 * MIN} />);
        expect(q('[data-update]')).toBeNull();
        expect(q('[data-running-long]')).toBeNull();
    });

    it('the operator\'s update: its words, the next update when given, and UPDATED', () => {
        const update = { words: 'Copy finished, checking the indexes.', at: '2026-11-17T02:40:00.000Z', nextAt: '2026-11-17T03:15:00.000Z' };
        render(<PlatformDownScreen window={win({ update })} now={T0 + 45 * MIN} />);
        expect(q('[data-update]')).toHaveTextContent('Copy finished, checking the indexes. Next update at 03:15 UTC.');
        expect(q('[data-updated]')).toHaveTextContent('Updated 02:40 UTC');
        expect(q('[data-update]')).not.toHaveAttribute('data-late');
    });
});

describe('a bare close (the switch, no window)', () => {
    it('the stored message, and nothing that tells the time: no window, no countdown, no clock, no reference', () => {
        render(<PlatformDownScreen message="Back after the database move." now={T0} />);
        expect(page()).toHaveAttribute('data-shape', 'bare');
        expect(within(page()).getByRole('heading', { level: 1 })).toHaveTextContent(PLATFORM_DOWN_FALLBACK);
        expect(q('[data-message]')).toHaveTextContent('Back after the database move.');
        for (const sel of ['[data-window]', '[data-back-in]', '[data-elapsed]', '[data-utc-clock]', '[data-reference]']) expect(q(sel), sel).toBeNull();
    });

    it('a window wins over the last bare close\'s stored words', () => {
        render(<PlatformDownScreen window={win()} message="Old words from an earlier close." now={T0} />);
        expect(page()).not.toHaveTextContent('Old words from an earlier close.');
    });

    it('blank words: the one true heading and no paragraph', () => {
        render(<PlatformDownScreen message="   " now={T0} />);
        expect(q('[data-message]')).toBeNull();
        expect(PLATFORM_DOWN_FALLBACK).toBe('This site is closed for maintenance.');
    });
});

describe('it checks again by itself (/api/status)', () => {
    it('still closed with a newer window: draws it (an update posted in the close)', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(T0 + 10 * MIN);
        h.status = { state: 'closed', window: win({ update: { words: 'Halfway there.', at: '2026-11-17T02:09:00.000Z', nextAt: null } }), outage: null };
        render(<PlatformDownScreen window={win()} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(q('[data-update]')).toHaveTextContent('Halfway there.');
        expect(reload).not.toHaveBeenCalled();
    });

    it('the close is over: the page reloads, which boots the app again', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(T0);
        h.status = { state: 'up', window: null, outage: null };
        render(<PlatformDownScreen window={win()} />);
        expect(h.asks).toBe(0);
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('a wall that booted with the settings alone asks at once for the window, and that first answer never reloads', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(T0);
        h.status = { state: 'closed', window: win(), outage: null };
        render(<PlatformDownScreen message="Old words." />);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(h.asks).toBe(1);
        expect(page()).toHaveAttribute('data-shape', 'window');
        h.status = { state: 'up', window: null, outage: null };
        cleanup();
        render(<PlatformDownScreen message="Old words." />);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(reload).not.toHaveBeenCalled();
    });

    it('MyRSI not answering changes nothing', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(T0);
        h.status = null;
        render(<PlatformDownScreen window={win()} />);
        await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
        expect(reload).not.toHaveBeenCalled();
        expect(page()).toHaveAttribute('data-shape', 'window');
    });

    it('still closed with no window (cancelled, then a bare close): the drawn window goes, and no countdown is left behind', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(T0 + 10 * MIN);
        h.status = { state: 'closed', window: null, outage: null };
        render(<PlatformDownScreen window={win()} />);
        expect(page()).toHaveAttribute('data-shape', 'window');
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(page()).toHaveAttribute('data-shape', 'bare');
        expect(q('[data-back-in]')).toBeNull();
        expect(page()).toHaveTextContent(PLATFORM_DOWN_FALLBACK);
        expect(reload).not.toHaveBeenCalled();
    });
});

describe('390 px (2d): it scrolls, never clips', () => {
    it('the page scrolls on its own, never sideways, and centres with my-auto (never items-center on a scroller)', () => {
        render(<PlatformDownScreen window={win({ title: 'x'.repeat(140), stillWorks: 'y '.repeat(200) })} now={T0} />);
        expect(page().className).toMatch(/(^|\s)overflow-y-auto(\s|$)/);
        expect(page().className).toMatch(/(^|\s)overflow-x-hidden(\s|$)/);
        expect(page().className).not.toMatch(/(^|\s)items-center(\s|$)/);
        expect(page().querySelector('.my-auto')).not.toBeNull();
        expect(within(page()).getByRole('heading', { level: 1 }).className).toMatch(/break-words/);
    });
});
