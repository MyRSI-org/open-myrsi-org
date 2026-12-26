import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, fireEvent } from '@testing-library/react';
import React from 'react';

// =============================================================================
// A duty act answered late, with the real DataCore, Members, Data and Session contexts and the real Header. An officer changes the
// member's shift after the server wrote it and before its answer arrives; the signal's board lands in between and says the newer
// thing. Nothing of the older answer is ever drawn over it, whether the read behind it lands or fails.
// =============================================================================

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig() as Record<string, unknown>, rt as never));

interface Wire { id: string; userId: number; capability: null; startedAt: string; endsAt: string; toppedUpAt: null; endedAt: null; endedReason: null; clearedBy: null; state: string }
const S = vi.hoisted(() => ({
    rpc: (async () => null) as (action: string) => Promise<unknown>,
    read: (async () => null) as (subset: string) => Promise<unknown>,
    boot: {} as Record<string, unknown>,
    toggling: false,
    subs: new Set<() => void>(),
}));
vi.mock('../services/apiService', () => ({
    default: { rpc: (action: string) => S.rpc(action), getStateSubset: (s: string) => S.read(s), getInitialState: async () => S.boot },
}));
vi.mock('../contexts/UIContext', () => ({
    useUI: () => ({ setIsTogglingDuty: (v: boolean) => { S.toggling = v; S.subs.forEach((f) => f()); }, addToast: () => {}, playSound: () => {}, setOperationAlert: () => {} }),
}));
const stub = (over: Record<string, unknown> = {}) => {
    const cache = new Map<string, unknown>();
    return new Proxy({}, { get(_t, prop: string | symbol) {
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        if (prop in over) return over[prop];
        if (!cache.has(prop)) cache.set(prop, vi.fn());
        return cache.get(prop);
    } });
};
for (const ctx of ['ConfigContext', 'OperationsContext', 'IntelContext', 'HRContext', 'WarehouseContext', 'FleetContext', 'GovernmentContext', 'RequestsContext', 'AnnouncementsContext', 'FinancesContext', 'QuartermasterContext']) {
    const value = ctx === 'ConfigContext'
        ? stub({ brandingConfig: { name: 'Lyra', iconUrl: '/i.png', dutyTimeoutMinutes: 30 }, radioConfig: { channelName: '', configured: false }, starCommsConfig: null, serviceTypes: [] })
        : stub();
    vi.doMock(`../contexts/${ctx}`, () => ({ [`use${ctx.replace('Context', '')}`]: () => value }));
}
vi.mock('../contexts/AuthContext', async () => {
    const { useSession } = await import('../contexts/SessionContext');
    const fmt = Object.assign(() => '', { prefs: {} });
    return { useAuth: () => ({ ...useSession(), idleTime: 0 }), useFormatDate: () => fmt };
});
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ volume: 50, setVolume: () => {}, addToast: () => {}, playSound: () => {} }) }));
vi.mock('../contexts/NavigationContext', async () => {
    const R = await import('react');
    return { useNavigation: () => ({ isRadioOpen: false, setIsRadioOpen: () => {}, isTogglingDuty: R.useSyncExternalStore((f: () => void) => { S.subs.add(f); return () => { S.subs.delete(f); }; }, () => S.toggling) }) };
});
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ openIssueEamModal: vi.fn() }) }));
vi.mock('../contexts/RadioContext', () => ({ useRadio: () => ({ isConnected: false, isTransmitting: false, activeSpeakers: [] }) }));
vi.mock('../components/layout/HeaderNotificationsBell', () => ({ default: () => <div data-testid="bell" /> }));

const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { MembersProvider } = await import('../contexts/MembersContext');
const { DataProvider } = await import('../contexts/DataContext');
const { SessionProvider, useSession } = await import('../contexts/SessionContext');
const Header = (await import('../components/layout/Header')).default;

const T0 = Date.parse('2026-09-20T20:00:00.000Z');
const HOUR = 3_600_000;
let core: { notifyDbConnected: (orgId: string) => Promise<void> } | null = null;
const Init = () => {
    const s = useSession();
    const c = useDataCore();
    React.useLayoutEffect(() => { core = c as unknown as typeof core; }, [c]);
    return <span data-testid="init">{String(s.isInitialized)}</span>;
};
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const wire = (id: string): Wire => ({
    id, userId: 5, capability: null, startedAt: new Date().toISOString(), endsAt: new Date(Date.now() + 3 * HOUR).toISOString(),
    toppedUpAt: null, endedAt: null, endedReason: null, clearedBy: null, state: 'available',
});
const board = (row: Wire | null) => ({ mode: 'availability', onDutyCount: row ? 1 : 0, shifts: row ? [row] : [] });

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    vi.setSystemTime(T0);
    window.history.replaceState({}, '', '/');
    S.toggling = false;
    rt.channels = [];
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

/**
 * The press; the server writes `wrote` at 50 ms and answers at 1,250; at 400 an officer's change makes it `then`, with its signal.
 * Every board read takes 250 ms. Returns every word the pill said, in order, over three seconds, and the board's own at the end.
 */
async function drive(o: { begins: Wire | null; button: RegExp; wrote: () => Wire | null; then: () => Wire | null; answer: (wrote: Wire | null) => unknown; ownReadFails: boolean }) {
    let row = o.begins;
    let answeredAt = Infinity;
    S.boot = {
        currentUser: { id: 5, discordId: '', name: 'M5', avatarUrl: '/a.png', rsiHandle: 'm5', role: 'Member', roleId: 3, reputation: 0, isDuty: false, permissions: ['user:toggle_duty'], createdAt: '', timezone: 'UTC' },
        users: [], onDutyCount: row ? 1 : 0, dutyMode: 'availability', duty: board(row),
    };
    const signal = () => {
        const live = (rt.channels as Array<{ name: string; handlers: Map<string, (m: unknown) => void> }>).filter((c) => c.name === 'live').at(-1);
        live?.handlers.get('duty_update')?.({ payload: { part: 'board' } });
    };
    S.rpc = (action) => new Promise((res) => {
        if (!action.startsWith('duty:')) { res({ data: null }); return; }
        setTimeout(() => {
            row = o.wrote();
            const out = o.answer(row);
            setTimeout(() => { answeredAt = Date.now(); res({ data: out }); }, 1200);
        }, 50);
        setTimeout(() => { row = o.then(); signal(); }, 400);
    });
    S.read = (subset) => new Promise((res, rej) => {
        const own = Date.now() >= answeredAt;
        setTimeout(() => {
            if (subset !== 'duty') res({});
            else if (own && o.ownReadFails) rej(Object.assign(new Error('HTTP 502'), { status: 502 }));
            else res(board(row));
        }, 250);
    });
    const view = render(
        <DataCoreProvider><MembersProvider><DataProvider><SessionProvider>
            <Init />
            <Header activeView="dashboard" setActiveView={() => {}} toggleMobileSidebar={() => {}} isMobileSidebarOpen={false} />
        </SessionProvider></DataProvider></MembersProvider></DataCoreProvider>,
    );
    for (let i = 0; i < 60 && view.getByTestId('init').textContent !== 'true'; i++) await tick(50);
    await act(async () => { await core!.notifyDbConnected('org-1'); });
    await tick(5000);
    const pill = () => view.getByTestId('duty-toggle').textContent ?? '';
    await act(async () => { fireEvent.click(view.getByTestId('duty-toggle')); });
    const press = [...document.querySelectorAll('button')].find((b) => o.button.test((b.textContent ?? '').trim()));
    await act(async () => { fireEvent.click(press!); });
    const seen: string[] = [pill()];
    for (let ms = 0; ms < 3000; ms += 25) {
        await tick(25);
        if (pill() !== seen.at(-1)) seen.push(pill());
    }
    return seen;
}

const ownRow = (w: Wire | null) => (w ? { id: w.id, user_id: w.userId, capability: null, started_at: w.startedAt, ends_at: w.endsAt, topped_up_at: null, ended_at: null, ended_reason: null, cleared_by: null } : null);

describe('a duty act answered after a newer board', () => {
    const start = (ownReadFails: boolean) => drive({
        begins: null, button: /^On for 3 hours$/, wrote: () => wire('s1'), then: () => null, answer: ownRow, ownReadFails,
    });
    const end = (ownReadFails: boolean) => drive({
        begins: wire('s0'), button: /^Go off$/, wrote: () => null, then: () => wire('s2'), answer: () => true, ownReadFails,
    });

    it('on duty, cleared by an officer before the answer: never On duty', async () => {
        expect(await start(false)).toEqual(['Going on duty', 'Go on duty']);
    });

    it('…and with the read behind the answer failing, the press\'s word and nothing more', async () => {
        expect(await start(true)).toEqual(['Going on duty']);
    });

    it('off, brought on by an officer before the answer: never off', async () => {
        const seen = await end(false);
        expect(seen.some((w) => /Go on duty/.test(w))).toBe(false);
        expect(seen.at(-1)).toMatch(/^On duty.*left$/);
    });

    it('…and with the read behind the answer failing, never off either', async () => {
        const seen = await end(true);
        expect(seen).toEqual(['On dutyGoing off']);
    });
});
