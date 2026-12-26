import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { localSpan, publicWindow, utcSpan, type MaintenanceWindow } from '../lib/maintenanceWindow';
import { KIND_SPEC } from '../lib/platformNotices';
import type { MaintenanceBootAnswer, PlatformNotice as Notice } from '../types';

// =============================================================================
// How long to go, the window in UTC and in the reader's own zone, in the app (the window's maintenance notice, the kit's
// band) and on the door (the unauthenticated boot's window), dismissable as the kind is. Once the pause begins the door
// wears SAVING PAUSED instead, which is not.
// =============================================================================

vi.mock('../components/public/DoorShell', () => ({ default: () => <div data-testid="door-shell" /> }));
// The page off (and a refusal on the boot branding) draws the sign-in door, the same root here.
vi.mock('../components/public/SignInDoor', () => ({ default: () => <div data-testid="door-shell" /> }));

const { default: PlatformNotice } = await import('../components/shared/ui/surface/PlatformNotice');
const { default: OrgPublicPage } = await import('../components/public/OrgPublicPage');

const T_CLOSE = Date.parse('2026-11-17T02:00:00.000Z');
const H = 3_600_000;
const SYDNEY = { timezone: 'Australia/Sydney', dateFormat: 'iso_24h' } as const;

const notice = (): Notice => ({
    id: 'n-1', kind: 'maintenance', title: 'The database moves tonight', content: '', type: KIND_SPEC.maintenance.legacyType, audience: 'all',
    createdAt: null, expiresAt: '2026-11-17T04:00:00.000Z', component: 'platform', stillWorks: 'Requests you file before then are safe.',
    startsAt: '2026-11-17T02:00:00.000Z', endsAt: '2026-11-17T04:00:00.000Z', policyPath: null, updatedAt: null,
});
const stored = (over: Partial<MaintenanceWindow> = {}): MaintenanceWindow => ({
    v: 1, id: 'w-1', rev: 1, notice_id: 'n-1', scope: 'platform_wide',
    pause_at: '2026-11-17T01:30:00.000Z', close_at: '2026-11-17T02:00:00.000Z',
    expected_end: '2026-11-17T04:00:00.000Z', first_expected_end: '2026-11-17T04:00:00.000Z',
    paused_at: null, closed_at: null, title: 'The database moves tonight', still_works: 'Requests you file before then are safe.',
    update: null, created_at: null, created_by: 'operator-uid', ...over,
});
const boot = (nowMs: number): MaintenanceBootAnswer => {
    const w = publicWindow({ maintenance_window: stored() }, nowMs);
    return { on: false, bypass: false, phase: w?.phase ?? 'none', window: w };
};
const door = (nowMs: number) => render(
    <OrgPublicPage onLoginClick={() => {}} branding={{ name: 'Jim’s Rescue', iconUrl: '' }} refusal={{ kind: 'org_offline' }} maintenance={boot(nowMs)} now={nowMs} />,
);

afterEach(cleanup);

describe('in the app: the maintenance band before its window', () => {
    it('HEADS-UP with the time to go and the window in UTC; the kicker gives it in the reader\'s zone', () => {
        render(<PlatformNotice notice={notice()} now={T_CLOSE - 6 * H} prefs={SYDNEY} variant="strip" onDismiss={() => {}} />);
        expect(document.querySelector('[data-heads-up]')).toHaveTextContent('HEADS-UP · IN 6 H · 02:00–04:00 UTC');
        // Sydney is UTC+11 in November: 13:00 to 15:00 on the reader's clock.
        expect(document.querySelector('[data-meta]')).toHaveTextContent('13:00–15:00 YOUR TIME');
        expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    });

    it('the time to go counts down in round words', () => {
        render(<PlatformNotice notice={notice()} now={T_CLOSE - 25 * 60_000} variant="strip" />);
        expect(document.querySelector('[data-heads-up]')).toHaveTextContent('HEADS-UP · IN 25 MIN');
    });

    it('once the window has opened, no heads-up line (nothing to go)', () => {
        render(<PlatformNotice notice={notice()} now={T_CLOSE + 60_000} variant="strip" />);
        expect(document.querySelector('[data-heads-up]')).toBeNull();
    });

    it('another kind never carries it', () => {
        render(<PlatformNotice notice={{ ...notice(), kind: 'release' }} now={T_CLOSE - 6 * H} variant="strip" />);
        expect(document.querySelector('[data-heads-up]')).toBeNull();
    });
});

// Sweep (recorded item): a window more than a day away read dated in UTC beside an undated local span. Mutant: zoneEnd
// without its date goes red here.
describe('the two spans date alike', () => {
    const from = '2026-11-17T02:00:00.000Z';
    const to = '2026-11-17T04:00:00.000Z';
    it('more than a day away, both carry the date; within a day, neither does', () => {
        expect(utcSpan(from, to, T_CLOSE - 3 * 24 * H)).toBe('Nov 17, 02:00–Nov 17, 04:00 UTC');
        expect(localSpan(from, to, T_CLOSE - 3 * 24 * H, 'UTC')).toBe('Nov 17, 02:00–Nov 17, 04:00 your time');
        expect(localSpan(from, to, T_CLOSE - 3 * 24 * H, 'Australia/Sydney')).toBe('Nov 17, 13:00–Nov 17, 15:00 your time');
        expect(utcSpan(from, to, T_CLOSE - 6 * H)).toBe('02:00–04:00 UTC');
        expect(localSpan(from, to, T_CLOSE - 6 * H, 'UTC')).toBe('02:00–04:00 your time');
    });
});

describe('on the door (the unauthenticated boot\'s window)', () => {
    it('the heads-up: the time to go, the window in UTC and in this browser\'s zone, what still works, Dismiss puts it away', () => {
        door(T_CLOSE - 6 * H);
        const strip = document.querySelector('[data-maintenance-strip]');
        expect(strip).toHaveAttribute('data-maintenance-strip', 'heads-up');
        expect(strip?.querySelector('[data-time-to-go]')).toHaveTextContent('in 6 h');
        expect(strip?.querySelector('[data-window-times]')?.textContent).toMatch(/^02:00–04:00 UTC · \d\d:\d\d–\d\d:\d\d your time$/);
        expect(strip).toHaveTextContent('The database moves tonight');
        expect(strip).toHaveTextContent('Requests you file before then are safe.');
        expect(screen.getByTestId('door-shell')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
        expect(document.querySelector('[data-maintenance-strip]')).toBeNull();
        expect(screen.getByTestId('door-shell')).toBeInTheDocument();
    });

    it('in the pause: SAVING PAUSED, and it cannot be dismissed', () => {
        door(T_CLOSE - 20 * 60_000);
        expect(document.querySelector('[data-maintenance-strip]')).toHaveAttribute('data-maintenance-strip', 'paused');
        expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
    });

    it('no window: the door alone', () => {
        render(<OrgPublicPage onLoginClick={() => {}} branding={{ name: 'Jim’s Rescue', iconUrl: '' }} refusal={{ kind: 'org_offline' }} maintenance={null} />);
        expect(document.querySelector('[data-maintenance-strip]')).toBeNull();
        expect(screen.getByTestId('door-shell')).toBeInTheDocument();
    });
});
