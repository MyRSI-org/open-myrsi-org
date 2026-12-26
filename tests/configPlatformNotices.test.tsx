import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup } from '@testing-library/react';

// =============================================================================
// ConfigContext's notices and maintenance slices, on the REAL ConfigProvider against a mocked DataCore whose
// `registerSliceSetter` is captured (exactly as DataContext's applyStateData calls it) and a mocked apiService.
//   - `maintenance` is the BOOT's answer: assigned on every payload that carries `platformSettings` (every boot does;
//     `main` and the subsets never do), and null when that boot carried none — so a later boot, or a visitor's, can never
//     leave a stale `bypass: true` standing (the gate in DashboardApp reads it);
//   - `platformNotices` / `platformIncidents` land when their key is present and are left alone when it is absent;
//   - `refreshPlatformNotices()` reads the `platform_notices` subset and lands BOTH lists, or rejects and lands nothing;
//   - `platformNoticeLandings()` counts the landings that CHANGED which notices (id and version) the tab shows — the
//     boot, `main`, `settings` and the re-read alike — and nothing else (verify pass: the heartbeat's held stamp is
//     unknown once a landing without a stamp has changed what is shown);
//   - `usePlatformNoticesFeed()` is the heartbeat's view: null outside a provider, never a throw.
// =============================================================================

const h = vi.hoisted(() => ({
    setters: new Map<string, (data: unknown) => void>(),
    getStateSubset: vi.fn<(subset: string) => Promise<unknown>>(),
}));

vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        rpcAction: vi.fn(),
        registerSliceSetter: (key: string, fn: (data: unknown) => void) => {
            h.setters.set(key, fn);
            return () => { h.setters.delete(key); };
        },
    }),
}));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (s: string) => h.getStateSubset(s) } }));

const { ConfigProvider, useConfig, usePlatformNoticesFeed } = await import('../contexts/ConfigContext');

let api: ReturnType<typeof useConfig> | null = null;
function Probe() {
    const c = useConfig();
    useEffect(() => { api = c; });
    return (
        <>
            <output data-testid="maintenance">{JSON.stringify(c.maintenance)}</output>
            <output data-testid="notices">{c.platformNotices.map((n) => n.id).join(',')}</output>
            <output data-testid="incidents">{c.platformIncidents === null ? 'null' : c.platformIncidents.map((l) => l.id).join(',')}</output>
        </>
    );
}
let feedSeen: ReturnType<typeof usePlatformNoticesFeed> | 'unset' = 'unset';
function FeedProbe() {
    const feed = usePlatformNoticesFeed();
    useEffect(() => { feedSeen = feed; });
    return null;
}

const apply = (data: unknown) => { act(() => { for (const fn of h.setters.values()) fn(data); }); };
const read = (id: string) => screen.getByTestId(id).textContent;
const mount = () => render(<ConfigProvider><Probe /><FeedProbe /></ConfigProvider>);

const N = (id: string) => ({ id, kind: 'incident', title: id, content: '', type: 'alert', audience: 'members', createdAt: null, expiresAt: null, component: 'voice', stillWorks: 'x', startsAt: null, endsAt: null, policyPath: null, updatedAt: null });
const L = (id: string) => ({ id, title: id, stillWorks: 'x', startsAt: '2026-09-19T17:26:00Z', endsAt: '2026-09-19T19:40:00Z', component: 'voice' });

beforeEach(() => {
    h.setters.clear();
    h.getStateSubset.mockReset();
    api = null;
    feedSeen = 'unset';
});
afterEach(cleanup);

describe('maintenance — the boot\'s answer', () => {
    it('null until a boot carries it; a boot that carries it sets it', () => {
        mount();
        expect(read('maintenance')).toBe('null');
        expect(h.setters.has('maintenance')).toBe(true);
        apply({ platformSettings: { maintenance_mode: true }, maintenance: { on: true, bypass: true } });
        expect(JSON.parse(read('maintenance') ?? 'null')).toEqual({ on: true, bypass: true, phase: 'closed', window: null });
    });

    it('the window rides it as its public projection only: rebuilt key by key, anything else on the wire never lands', () => {
        mount();
        const window = {
            phase: 'announced', pauseAt: null, closeAt: '2026-11-17T02:00:00.000Z', expectedEnd: '2026-11-17T04:00:00.000Z',
            firstExpectedEnd: '2026-11-17T04:00:00.000Z', title: 'The database moves', stillWorks: 'Nothing is lost.', update: null,
            reference: 'MNT-20261117', id: 'w-1', rev: 4, created_by: 'operator-uid', scope: 'platform_wide',
        };
        apply({ platformSettings: {}, maintenance: { on: false, bypass: false, phase: 'announced', window } });
        const got = JSON.parse(read('maintenance') ?? 'null');
        expect(got.phase).toBe('announced');
        expect(Object.keys(got.window).sort()).toEqual(['closeAt', 'expectedEnd', 'firstExpectedEnd', 'pauseAt', 'phase', 'reference', 'stillWorks', 'title', 'update']);
        // A window that is not one is no window; the booleans still stand.
        apply({ platformSettings: {}, maintenance: { on: false, bypass: false, phase: 'announced', window: { ...window, closeAt: 'soon' } } });
        expect(JSON.parse(read('maintenance') ?? 'null')).toEqual({ on: false, bypass: false, phase: 'announced', window: null });
    });

    it('a later boot WITHOUT the key clears it — a stale bypass never outlives the boot that gave it', () => {
        mount();
        apply({ platformSettings: { maintenance_mode: true }, maintenance: { on: true, bypass: true } });
        apply({ platformSettings: { maintenance_mode: true } });
        expect(read('maintenance')).toBe('null');
    });

    it('a payload that is not a boot (`main`, a subset — no platformSettings) leaves it alone', () => {
        mount();
        apply({ platformSettings: { maintenance_mode: true }, maintenance: { on: true, bypass: false } });
        apply({ platformNotices: [], duty: {} });
        apply({ hrConfig: {}, maintenance: { on: false, bypass: true } });
        expect(JSON.parse(read('maintenance') ?? 'null')).toEqual({ on: true, bypass: false, phase: 'closed', window: null });
    });

    it('anything but two booleans is not the server\'s answer: null', () => {
        mount();
        for (const bad of [{ on: 'true', bypass: 'true' }, { on: true }, 'bypass', null, { on: 1, bypass: 1 }]) {
            apply({ platformSettings: {}, maintenance: { on: true, bypass: true } });
            apply({ platformSettings: {}, maintenance: bad });
            expect(read('maintenance'), JSON.stringify(bad)).toBe('null');
        }
    });
});

describe('the notices and incidents slices', () => {
    it('land when their key is present; a payload without the key leaves them alone', () => {
        mount();
        expect(read('incidents')).toBe('null');
        apply({ platformNotices: [N('a')], platformIncidents: [L('r1')] });
        expect(read('notices')).toBe('a');
        expect(read('incidents')).toBe('r1');
        apply({ hrConfig: {} });
        expect(read('notices')).toBe('a');
        expect(read('incidents')).toBe('r1');
        // An empty array is an answer (the last one ended).
        apply({ platformNotices: [] });
        expect(read('notices')).toBe('');
        expect(read('incidents')).toBe('r1');
    });
});

describe('refreshPlatformNotices — the subset, whole or not at all', () => {
    it('reads `platform_notices` and lands both lists', async () => {
        h.getStateSubset.mockResolvedValue({ platformNotices: [N('a'), N('b')], platformIncidents: [L('r1')] });
        mount();
        await act(async () => { await api?.refreshPlatformNotices(); });
        expect(h.getStateSubset).toHaveBeenCalledWith('platform_notices');
        expect(read('notices')).toBe('a,b');
        expect(read('incidents')).toBe('r1');
    });

    it('answers the stamp of the set the lists were projected from; none (or not a string) is null', async () => {
        mount();
        let stamp: string | null | undefined;
        h.getStateSubset.mockResolvedValue({ platformNotices: [N('a')], platformIncidents: [], platformNoticesStamp: '0123456789abcdef' });
        await act(async () => { stamp = await api?.refreshPlatformNotices(); });
        expect(stamp).toBe('0123456789abcdef');
        for (const bad of [undefined, 42, '', null]) {
            h.getStateSubset.mockResolvedValue({ platformNotices: [N('b')], platformIncidents: [], platformNoticesStamp: bad });
            await act(async () => { stamp = await api?.refreshPlatformNotices(); });
            expect(stamp, String(bad)).toBeNull();
        }
        expect(read('notices')).toBe('b');
    });

    it('an answer that is not the subset (a list missing) rejects and lands nothing', async () => {
        mount();
        apply({ platformNotices: [N('kept')] });
        h.getStateSubset.mockResolvedValue({ platformNotices: [N('new')] });
        await act(async () => { await expect(api?.refreshPlatformNotices()).rejects.toThrow(); });
        expect(read('notices')).toBe('kept');
        expect(read('incidents')).toBe('null');
    });

    it('a failed read rejects and the slices keep their last values', async () => {
        mount();
        apply({ platformNotices: [N('kept')], platformIncidents: [L('r9')] });
        h.getStateSubset.mockRejectedValue(new Error('Failed to fetch state subset: platform_notices'));
        await act(async () => { await expect(api?.refreshPlatformNotices()).rejects.toThrow(); });
        expect(read('notices')).toBe('kept');
        expect(read('incidents')).toBe('r9');
    });
});

describe('platformNoticeLandings — the landings that changed what the tab shows', () => {
    const V = (id: string, updatedAt: string) => ({ ...N(id), updatedAt });
    const count = () => api?.platformNoticeLandings() ?? -1;

    it('a payload that changes the list counts one; the same set again — in any order — counts nothing', () => {
        mount();
        expect(count()).toBe(0);
        apply({ platformNotices: [] }); // nothing shown, nothing changed
        expect(count()).toBe(0);
        apply({ platformNotices: [V('a', 't1'), V('b', 't1')] });
        expect(count()).toBe(1);
        apply({ platformNotices: [V('b', 't1'), V('a', 't1')] });
        apply({ hrConfig: {} });
        expect(count()).toBe(1);
        // An edited notice is a new version; one taken away is a new set.
        apply({ platformNotices: [V('a', 't2'), V('b', 't1')] });
        expect(count()).toBe(2);
        apply({ platformNotices: [V('a', 't2')] });
        expect(count()).toBe(3);
        expect(read('notices')).toBe('a');
    });

    it('the re-read counts the same way, and a failed one counts nothing', async () => {
        mount();
        apply({ platformNotices: [V('a', 't1')] });
        h.getStateSubset.mockResolvedValue({ platformNotices: [V('a', 't1')], platformIncidents: [], platformNoticesStamp: 'S1' });
        await act(async () => { await api?.refreshPlatformNotices(); });
        expect(count()).toBe(1);
        h.getStateSubset.mockResolvedValue({ platformNotices: [], platformIncidents: [], platformNoticesStamp: 'S2' });
        await act(async () => { await api?.refreshPlatformNotices(); });
        expect(count()).toBe(2);
        h.getStateSubset.mockRejectedValue(new Error('down'));
        await act(async () => { await expect(api?.refreshPlatformNotices()).rejects.toThrow(); });
        expect(count()).toBe(2);
    });
});

describe('usePlatformNoticesFeed — the heartbeat\'s view', () => {
    it('inside the provider: whether this tab shows any notice, the re-read, and the landings count', () => {
        mount();
        expect(feedSeen).not.toBe('unset');
        expect(feedSeen && feedSeen !== 'unset' ? feedSeen.showing : 'none').toBe(false);
        apply({ platformNotices: [N('a')] });
        expect(feedSeen && feedSeen !== 'unset' ? feedSeen.showing : 'none').toBe(true);
        expect(feedSeen && feedSeen !== 'unset' ? feedSeen.refreshPlatformNotices : null).toBe(api?.refreshPlatformNotices);
        expect(feedSeen && feedSeen !== 'unset' ? feedSeen.landings : null).toBe(api?.platformNoticeLandings);
        expect(feedSeen && feedSeen !== 'unset' ? feedSeen.landings() : -1).toBe(1);
    });

    it('outside a provider: null, never a throw', () => {
        render(<FeedProbe />);
        expect(feedSeen).toBeNull();
    });
});
