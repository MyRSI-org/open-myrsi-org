import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { pausedRefusal, closedRefusal, publicWindow, type MaintenanceWindow, type PlatformStatusAnswer } from '../lib/maintenanceWindow';
import { KIND_SPEC } from '../lib/platformNotices';
import type { MaintenanceBootAnswer, PlatformNotice as Notice } from '../types';

// =============================================================================
// One strip in the slot, in place of the heads-up, not dismissable while true, in its words. A save refused in the pause
// reaches the caller in the server's words (the existing toast), and the refusal swaps the strip in from its own window.
// The heartbeat's stamp re-reads the window.
// =============================================================================

const h = vi.hoisted(() => ({
    notices: [] as unknown[],
    maintenance: null as MaintenanceBootAnswer | null,
    setters: new Map<string, (data: unknown) => void>(),
    status: null as PlatformStatusAnswer | null,
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));

vi.mock('../services/platformStatus', () => ({ STATUS_POLL_MS: 30_000, fetchPlatformStatus: async () => h.status }));
vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        rpcAction: vi.fn(),
        registerSliceSetter: (key: string, fn: (data: unknown) => void) => {
            h.setters.set(key, fn);
            return () => { h.setters.delete(key); };
        },
    }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useFormatDate: () => h.fmt,
    useAuth: () => ({ currentUser: { id: 7, roleId: 2 } }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1 } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: vi.fn() }) }));
vi.mock('../hooks/useReleaseBriefing', () => ({ hasBriefingRows: () => false, useReleaseBriefingAccess: () => ({ briefing: null }) }));

const real = await vi.importActual<typeof import('../contexts/ConfigContext')>('../contexts/ConfigContext');
let configOverride = true;
vi.doMock('../contexts/ConfigContext', () => ({
    ...real,
    useConfig: () => (configOverride ? { platformNotices: h.notices, maintenance: h.maintenance, releaseBriefing: null } : real.useConfig()),
}));

const { default: PlatformNoticeSlot } = await import('../components/ui/PlatformNoticeSlot');
const { default: apiService } = await import('../services/apiService');
const { default: MaintenanceStrip, PAUSED_WORDS } = await import('../components/ui/MaintenanceStrip');

const T_CLOSE = Date.parse('2026-11-17T02:00:00.000Z');
const MIN = 60_000;
const stored = (over: Partial<MaintenanceWindow> = {}): MaintenanceWindow => ({
    v: 1, id: 'w-1', rev: 3, notice_id: 'n-1', scope: 'platform_wide',
    pause_at: '2026-11-17T01:30:00.000Z', close_at: '2026-11-17T02:00:00.000Z',
    expected_end: '2026-11-17T04:00:00.000Z', first_expected_end: '2026-11-17T04:00:00.000Z',
    paused_at: null, closed_at: null, title: 'The database moves tonight', still_works: 'Requests you file before then are safe.',
    update: null, created_at: null, created_by: 'operator-uid', ...over,
});
const facts = (over: Partial<MaintenanceWindow> = {}) => ({ maintenance_window: stored(over) });
const answer = (nowMs: number, over: Partial<MaintenanceWindow> = {}): MaintenanceBootAnswer => {
    const w = publicWindow(facts(over), nowMs);
    return { on: false, bypass: false, phase: w?.phase ?? 'none', window: w };
};
const maintenanceNotice = (): Notice => ({
    id: 'n-1', kind: 'maintenance', title: 'The database moves tonight', content: '', type: KIND_SPEC.maintenance.legacyType, audience: 'all',
    createdAt: null, expiresAt: '2026-11-17T04:00:00.000Z', component: 'platform', stillWorks: 'Requests you file before then are safe.',
    startsAt: '2026-11-17T02:00:00.000Z', endsAt: '2026-11-17T04:00:00.000Z', policyPath: null, updatedAt: null,
});
const strip = () => document.querySelector<HTMLElement>('[data-maintenance-strip]');

beforeEach(() => {
    h.notices = [];
    h.maintenance = null;
    h.setters.clear();
    h.status = null;
    configOverride = true;
    localStorage.clear();
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('the strip in the slot', () => {
    it('paused: ONE strip, first, in its words with the time left, no Dismiss, and the heads-up band gives way to it', () => {
        const now = T_CLOSE - 20 * MIN;
        h.maintenance = answer(now);
        h.notices = [maintenanceNotice()];
        render(<PlatformNoticeSlot now={now} />);
        expect(document.querySelectorAll('[data-maintenance-strip]')).toHaveLength(1);
        expect(strip()).toHaveAttribute('data-maintenance-strip', 'paused');
        expect(strip()).toHaveTextContent('Saving paused');
        expect(strip()).toHaveTextContent('Saving is paused until the window opens at 02:00 UTC.');
        expect(strip()).toHaveTextContent(PAUSED_WORDS);
        expect(strip()?.querySelector('[data-time-left]')).toHaveTextContent('20:00 left');
        expect(screen.queryByRole('button', { name: /dismiss/i })).toBeNull();
        expect(document.querySelector('[data-platform-notice="maintenance"]')).toBeNull();
    });

    it('announced, and this tab\'s clock passes the pause: the strip swaps in without asking the server', () => {
        const before = T_CLOSE - 40 * MIN;
        h.maintenance = answer(before);
        expect(h.maintenance.phase).toBe('announced');
        h.notices = [maintenanceNotice()];
        const { rerender } = render(<PlatformNoticeSlot now={before} />);
        expect(strip()).toBeNull();
        expect(document.querySelector('[data-platform-notice="maintenance"]')).not.toBeNull();
        rerender(<PlatformNoticeSlot now={T_CLOSE - 29 * MIN} />);
        expect(strip()).toHaveAttribute('data-maintenance-strip', 'paused');
    });

    it('the strip itself never offers Dismiss while paused, even when a caller hands it one', () => {
        const now = T_CLOSE - 20 * MIN;
        const w = answer(now).window;
        if (!w) throw new Error('no window');
        render(<MaintenanceStrip kind="paused" window={w} now={now} onDismiss={() => {}} />);
        expect(strip()).toHaveAttribute('data-maintenance-strip', 'paused');
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('no window: no strip, and an empty slot draws nothing', () => {
        render(<PlatformNoticeSlot now={T_CLOSE} />);
        expect(strip()).toBeNull();
        expect(screen.queryByRole('region', { name: 'Notices from MyRSI' })).toBeNull();
    });
});

const reply = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

describe('a save refused in the pause', () => {
    it('reaches the caller in the server\'s words (the toast says them), and the shell hears the pause with its window', async () => {
        const now = T_CLOSE - 20 * MIN;
        vi.stubGlobal('fetch', reply(403, pausedRefusal(facts(), now)));
        const heard: unknown[] = [];
        const off = apiService.onPlatformSignal((s) => heard.push(s));
        const err = await apiService.rpc('request:create', {}).catch((e: Error & { code?: string }) => e);
        off();
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toBe('Saving is paused for maintenance until 02:00 UTC. Nothing was saved.');
        expect((err as Error & { code?: string }).code).toBe('PLATFORM_PAUSED');
        expect(heard).toEqual([{ kind: 'paused', window: publicWindow(facts(), now) }]);
    });

    it('a 503 PLATFORM_CLOSED is heard as the close; another refusal (ORG_LOCKED) is neither', async () => {
        const heard: unknown[] = [];
        const off = apiService.onPlatformSignal((s) => heard.push(s));
        vi.stubGlobal('fetch', reply(503, closedRefusal(facts({ closed_at: '2026-11-17T02:00:00.000Z' }), T_CLOSE)));
        await apiService.rpc('request:create', {}).catch(() => null);
        vi.stubGlobal('fetch', reply(403, { success: false, code: 'ORG_LOCKED', message: 'This organization is over its plan member limit.' }));
        await apiService.rpc('request:create', {}).catch(() => null);
        off();
        expect(heard.map((s) => (s as { kind: string }).kind)).toEqual(['closed']);
    });

    // Sweep (recorded item): an open tab's reads refused 503 PLATFORM_CLOSED said nothing, so a tab that only read kept the
    // dashboard until its next save or heartbeat. Mutant: drop signalCloseFromRead's emit, red here.
    it('a read refused 503 PLATFORM_CLOSED is heard as the close with its window; a plain 503 or another code is not', async () => {
        const heard: unknown[] = [];
        const off = apiService.onPlatformSignal((s) => heard.push(s));
        vi.stubGlobal('fetch', reply(503, closedRefusal(facts({ closed_at: '2026-11-17T02:00:00.000Z' }), T_CLOSE)));
        await apiService.getStateSubset('main').catch(() => null);
        await apiService.getState().catch(() => null);
        vi.stubGlobal('fetch', reply(503, { message: 'Service unavailable' }));
        await apiService.getStateSubset('main').catch(() => null);
        vi.stubGlobal('fetch', reply(500, { success: false, code: 'PLATFORM_CLOSED' }));
        await apiService.getStateSubset('main').catch(() => null);
        off();
        expect(heard.map((s) => (s as { kind: string }).kind)).toEqual(['closed', 'closed']);
        expect((heard[0] as { window: { reference: string } | null }).window?.reference).toBe('MNT-20261117');
    });
});

let config: ReturnType<typeof real.useConfig> | null = null;
function Probe() {
    const c = real.useConfig();
    useEffect(() => { config = c; });
    return <output data-testid="m">{JSON.stringify(c.maintenance)}</output>;
}
const shown = () => JSON.parse(screen.getByTestId('m').textContent ?? 'null') as MaintenanceBootAnswer | null;

describe('the shell swaps the strip in from the refusal\'s window (ConfigContext)', () => {
    it('announced, then a refused save: the answer is the pause with the refusal\'s window, and this caller does not pass', async () => {
        configOverride = false;
        render(<real.ConfigProvider><Probe /></real.ConfigProvider>);
        const now = T_CLOSE - 20 * MIN;
        act(() => { for (const fn of h.setters.values()) fn({ platformSettings: {}, maintenance: answer(T_CLOSE - 40 * MIN) }); });
        expect(shown()?.phase).toBe('announced');
        vi.stubGlobal('fetch', reply(403, pausedRefusal(facts({ paused_at: '2026-11-17T01:40:00.000Z' }), now)));
        await act(async () => { await apiService.rpc('request:create', {}).catch(() => null); });
        expect(shown()).toEqual({ on: false, bypass: false, phase: 'paused', window: publicWindow(facts({ paused_at: '2026-11-17T01:40:00.000Z' }), now) });
    });

    it('a close refused in an open tab: the closed page\'s answer (on, not passing)', async () => {
        configOverride = false;
        render(<real.ConfigProvider><Probe /></real.ConfigProvider>);
        vi.stubGlobal('fetch', reply(503, closedRefusal(facts({ closed_at: '2026-11-17T02:00:00.000Z' }), T_CLOSE)));
        await act(async () => { await apiService.rpc('request:create', {}).catch(() => null); });
        expect(shown()).toMatchObject({ on: true, bypass: false, phase: 'closed' });
        expect(shown()?.window?.reference).toBe('MNT-20261117');
        // Sweep (recorded item): a pause refused after the close (a stale answer) set on:false and gave the tab back.
        // Mutant: drop the `prev?.on` guard and this goes red.
        vi.stubGlobal('fetch', reply(403, pausedRefusal(facts({ paused_at: '2026-11-17T01:40:00.000Z' }), T_CLOSE - 20 * MIN)));
        await act(async () => { await apiService.rpc('request:create', {}).catch(() => null); });
        expect(shown()).toMatchObject({ on: true, bypass: false, phase: 'closed' });
    });

    // Sweep (recorded item): a pause refused with no window drew the window this tab held from before.
    // Mutant: `signal.window ?? prev?.window ?? null` back, red here.
    it('a pause refused with no window is the pause with none, never the window this tab held before', async () => {
        configOverride = false;
        render(<real.ConfigProvider><Probe /></real.ConfigProvider>);
        act(() => { for (const fn of h.setters.values()) fn({ platformSettings: {}, maintenance: answer(T_CLOSE - 40 * MIN) }); });
        expect(shown()?.window).not.toBeNull();
        vi.stubGlobal('fetch', reply(403, { success: false, code: 'PLATFORM_PAUSED', message: 'Saving is paused for maintenance. Nothing was saved.', window: null }));
        await act(async () => { await apiService.rpc('request:create', {}).catch(() => null); });
        expect(shown()).toEqual({ on: false, bypass: false, phase: 'paused', window: null });
    });

    it('the heartbeat\'s stamp changes: the window is read again from /api/status (Pause now, an update, Cancel)', async () => {
        configOverride = false;
        render(<real.ConfigProvider><Probe /></real.ConfigProvider>);
        const now = T_CLOSE - 20 * MIN;
        h.status = { state: 'paused', window: publicWindow(facts({ paused_at: '2026-11-17T01:40:00.000Z' }), now), outage: null };
        await act(async () => { config?.noteMaintenanceStamp('3:paused'); await Promise.resolve(); });
        expect(shown()).toMatchObject({ on: false, bypass: false, phase: 'paused' });
        // The same stamp again asks nothing; a cancelled window (null) clears it.
        h.status = { state: 'up', window: null, outage: null };
        await act(async () => { config?.noteMaintenanceStamp('3:paused'); await Promise.resolve(); });
        expect(shown()?.phase).toBe('paused');
        await act(async () => { config?.noteMaintenanceStamp(null); await Promise.resolve(); });
        expect(shown()).toEqual({ on: false, bypass: false, phase: 'none', window: null });
    });

    it('the operator booted in a bare close, then Open up: the answer says not on (never null), and they still pass', async () => {
        configOverride = false;
        render(<real.ConfigProvider><Probe /></real.ConfigProvider>);
        act(() => { for (const fn of h.setters.values()) fn({ platformSettings: { maintenance_mode: true, maintenance_message: 'Release day' }, maintenance: { on: true, bypass: true, phase: 'closed', window: null } }); });
        h.status = { state: 'closed', window: null, outage: null };
        await act(async () => { config?.noteMaintenanceStamp('0:closed'); await Promise.resolve(); await Promise.resolve(); });
        expect(shown()).toMatchObject({ on: true, bypass: true });
        h.status = { state: 'up', window: null, outage: null };
        await act(async () => { config?.noteMaintenanceStamp(null); await Promise.resolve(); await Promise.resolve(); });
        expect(shown()).toEqual({ on: false, bypass: true, phase: 'none', window: null });
    });

    it('a bare close refused in an open tab: the refusal\'s own words, and no window the tab held from before', async () => {
        configOverride = false;
        render(<real.ConfigProvider><Probe /></real.ConfigProvider>);
        // The tab saw a window announced (later cancelled), then a bare close refuses its save.
        act(() => { for (const fn of h.setters.values()) fn({ platformSettings: {}, maintenance: answer(T_CLOSE - 40 * MIN) }); });
        expect(shown()?.window).not.toBeNull();
        vi.stubGlobal('fetch', reply(503, closedRefusal({ maintenance_mode: true, maintenance_message: 'Back after the patch.' } as never, T_CLOSE)));
        await act(async () => { await apiService.rpc('request:create', {}).catch(() => null); });
        expect(shown()).toEqual({ on: true, bypass: false, phase: 'closed', window: null, message: 'Back after the patch.' });
    });

    it('a bare close with no stored words: the refusal\'s stock line is not words (null), never the boot\'s', async () => {
        const heard: unknown[] = [];
        const off = apiService.onPlatformSignal((s) => heard.push(s));
        vi.stubGlobal('fetch', reply(503, closedRefusal({ maintenance_mode: true, maintenance_message: '' } as never, T_CLOSE)));
        await apiService.rpc('request:create', {}).catch(() => null);
        vi.stubGlobal('fetch', reply(503, closedRefusal({ ...facts({ closed_at: '2026-11-17T02:00:00.000Z' }), maintenance_message: 'Stale words.' }, T_CLOSE)));
        await apiService.rpc('request:create', {}).catch(() => null);
        off();
        expect(heard[0]).toEqual({ kind: 'closed', window: null, message: null });
        expect(heard[1]).toMatchObject({ kind: 'closed', message: null });
        expect((heard[1] as { window: unknown }).window).not.toBeNull();
    });
});
