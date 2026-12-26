import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act, within } from '@testing-library/react';
import type { PlatformStatusAnswer } from '../lib/maintenanceWindow';

// =============================================================================
// MyRSI down with no time to give. The incident from /api/status, the unreachable reading when /api/status itself does not
// answer, no form (email dropped from v16.0), and a reload once MyRSI answers again, never a loop.
// =============================================================================

const h = vi.hoisted(() => ({ answers: [] as Array<PlatformStatusAnswer | null>, asks: 0 }));
vi.mock('../services/platformStatus', () => ({
    STATUS_POLL_MS: 30_000,
    fetchPlatformStatus: async () => {
        h.asks += 1;
        return h.answers.length > 1 ? h.answers.shift() ?? null : h.answers[0] ?? null;
    },
}));

const { default: PlatformOutageScreen, OUTAGE_HEADLINE, UNREACHABLE_HEADLINE } = await import('../components/ui/PlatformOutageScreen');

const T0 = Date.parse('2026-11-17T03:41:00.000Z');
const DOWN: PlatformStatusAnswer = {
    state: 'down',
    window: null,
    outage: { ref: 'INC-20261117-0341', since: '2026-11-17T03:41:00.000Z', checkedAt: '2026-11-17T03:52:00.000Z', words: 'The database is not answering. We are on it.' },
};
const UP: PlatformStatusAnswer = { state: 'up', window: null, outage: null };
const page = () => screen.getByTestId('platform-outage');
const q = (sel: string) => page().querySelector(sel);

let reload: ReturnType<typeof vi.fn>;
beforeEach(() => {
    h.answers = [];
    h.asks = 0;
    reload = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, reload } });
    vi.useFakeTimers();
    vi.setSystemTime(T0 + 12 * 60_000);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

const mount = async (orgName?: string) => {
    render(<PlatformOutageScreen orgName={orgName} />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
};

describe('down: our server answers, its database does not', () => {
    it('the rose page: the headline, not the org, INCIDENT, STARTED with how long ago, LAST UPDATE, WHAT WE KNOW', async () => {
        h.answers = [DOWN];
        await mount('Jim’s Rescue');
        expect(page()).toHaveAttribute('data-reading', 'down');
        expect(page().querySelector('.sf-tape')).toHaveClass('sf-tape-risk');
        expect(within(page()).getByRole('heading', { level: 1 })).toHaveTextContent(OUTAGE_HEADLINE);
        expect(q('[data-not-the-org]')).toHaveTextContent('This is the server, not Jim’s Rescue.');
        expect(q('[data-ref]')).toHaveTextContent('INC-20261117-0341');
        expect(q('[data-started]')).toHaveTextContent('03:41 UTC · 12 min ago');
        expect(q('[data-last-update]')).toHaveTextContent('03:52 UTC');
        expect(q('[data-words]')).toHaveTextContent('The database is not answering. We are on it.');
        expect(page()).toHaveTextContent('This page checks again by itself.');
    });

    it('no org known: "not your org"', async () => {
        h.answers = [DOWN];
        await mount();
        expect(q('[data-not-the-org]')).toHaveTextContent('This is the server, not your org.');
    });
});

describe('unreachable: /api/status itself does not answer', () => {
    it('"We can\'t reach MyRSI right now.", and no incident block (nothing was said)', async () => {
        h.answers = [null];
        await mount('Jim’s Rescue');
        expect(page()).toHaveAttribute('data-reading', 'unreachable');
        expect(within(page()).getByRole('heading', { level: 1 })).toHaveTextContent(UNREACHABLE_HEADLINE);
        expect(q('[data-incident]')).toBeNull();
    });
});

describe('no form (email dropped from v16.0, 2026-11-04)', () => {
    it.each([['down', DOWN], ['unreachable', null]] as const)('%s: no field, no button, no word of email', async (_name, answer) => {
        h.answers = [answer];
        await mount('Jim’s Rescue');
        expect(page().querySelector('input, textarea, form, button')).toBeNull();
        expect(page().textContent ?? '').not.toMatch(/email|tell me when/i);
    });
});

describe('it reloads once MyRSI answers, never in a loop', () => {
    it('down, then up on the next ask: one reload', async () => {
        h.answers = [DOWN, UP];
        await mount();
        expect(reload).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('up on the very first ask (the boot failed for another reason): no reload until a whole poll has passed', async () => {
        h.answers = [UP];
        await mount();
        expect(reload).not.toHaveBeenCalled();
        await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
        expect(reload).toHaveBeenCalledTimes(1);
    });

    // Sweep (recorded item): a boot that only got no answer read "down" before and after a first ask that said up.
    // Mutants: the initial state back to `asking`, or the up branch back to `down`, go red here.
    it('A boot that got no answer reads unreachable from the first frame, and while the status says up', async () => {
        h.answers = [UP];
        render(<PlatformOutageScreen reading="unreachable" />);
        expect(page()).toHaveAttribute('data-reading', 'unreachable');
        expect(page()).toHaveTextContent(UNREACHABLE_HEADLINE);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(page()).toHaveAttribute('data-reading', 'unreachable');
        expect(page()).not.toHaveTextContent(OUTAGE_HEADLINE);
        cleanup();
        h.answers = [DOWN];
        render(<PlatformOutageScreen reading="unreachable" />);
        await act(async () => { await vi.advanceTimersByTimeAsync(0); });
        expect(page()).toHaveAttribute('data-reading', 'down');
        expect(q('[data-incident]')).not.toBeNull();
    });
});
