import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { FakeLiveStream } from './helpers/fakeLiveClient';

// =============================================================================
// =============================================================================
// The real providers (DataCore's relay, SessionContext's fetch-back, NavigationContext's queue) and the real alert window,
// over the fake live stream and a scripted apiService. Each alert is read back through operation:get_alert, shown in its
// own window, and one that arrives while another is unread waits for it rather than replacing it. Each is drawn with the
// time it was sent, and those waiting are in that order, whatever order their reads answer in.
// =============================================================================

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));
vi.mock('../lib/audioCache', () => ({ playCachedSound: vi.fn(), prefetchSounds: vi.fn() }));
const api = vi.hoisted(() => ({
    boot: {} as Record<string, unknown>, rpcs: [] as Array<{ action: string; payload: unknown }>, hidden: new Set<string>(),
    /** When each alert was sent (its row's created_at), what its read takes, and which reads fail or never answer. */
    sent: new Map<string, string>(), takes: {} as Record<string, number>, fails: new Set<string>(), hangs: new Set<string>(),
}));
vi.mock('../services/apiService', () => {
    const base: Record<string, unknown> = {
        rpc: async (action: string, payload: { alertId?: string }) => {
            api.rpcs.push({ action, payload });
            if (action !== 'operation:get_alert') return { data: {} };
            const id = payload.alertId ?? '';
            if (api.hangs.has(id)) await new Promise(() => undefined);
            if (api.takes[id]) await new Promise((done) => setTimeout(done, api.takes[id]));
            if (api.fails.has(id)) throw Object.assign(new Error('The server did not answer.'), { status: 503 });
            return { data: api.hidden.has(id) ? null : { message: `Message ${id}`, senderName: 'Rhea', operationId: 'op-1', timestamp: api.sent.get(id) } };
        },
        getStateSubset: async () => ({}),
        getInitialState: async () => api.boot,
        getUserDetail: async () => (api.boot as { currentUser?: unknown }).currentUser,
        liveHeaders: () => ({}),
    };
    return { default: new Proxy(base, {
        get(t, p: string) {
            if (p === 'then' || typeof p === 'symbol') return undefined;
            if (!(p in t)) t[p] = /^get/.test(p) ? async () => null : () => () => undefined;
            return t[p];
        },
    }) };
});
window.matchMedia = window.matchMedia ?? ((() => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as never);

const { UIProvider, useUI } = await import('../contexts/UIContext');
const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { MembersProvider } = await import('../contexts/MembersContext');
const { ConfigProvider } = await import('../contexts/ConfigContext');
const { OperationsProvider } = await import('../contexts/OperationsContext');
const { IntelProvider } = await import('../contexts/IntelContext');
const { HRProvider } = await import('../contexts/HRContext');
const { WarehouseProvider } = await import('../contexts/WarehouseContext');
const { FleetProvider } = await import('../contexts/FleetContext');
const { GovernmentProvider } = await import('../contexts/GovernmentContext');
const { RequestsProvider } = await import('../contexts/RequestsContext');
const { AnnouncementsProvider } = await import('../contexts/AnnouncementsContext');
const { FinancesProvider } = await import('../contexts/FinancesContext');
const { QuartermasterProvider } = await import('../contexts/QuartermasterContext');
const { DataProvider } = await import('../contexts/DataContext');
const { AuthProvider, useAuth } = await import('../contexts/AuthContext');
const { PersistentNotificationsProvider } = await import('../contexts/PersistentNotificationsContext');
const { default: OperationAlertModal } = await import('../components/modals/OperationAlertModal');

const ORG = '11111111-1111-4111-8111-111111111111';
const ME = { id: 5, discordId: '', name: 'M5', avatarUrl: '', rsiHandle: 'm5', role: 'Member', roleId: 4, reputation: 0, isDuty: false, permissions: ['operations:view'], createdAt: '', timezone: 'UTC' };

let core: ReturnType<typeof useDataCore>;
let ready = false;
/** The alert window as DashboardApp mounts it (its key and its time are pinned in tests/dashboardGates.test.tsx). */
const Shell: React.FC = () => {
    const c = useDataCore();
    const { currentUser } = useAuth();
    const { operationAlert, setOperationAlert } = useUI();
    React.useLayoutEffect(() => { core = c; ready = currentUser?.id === 5; });
    return operationAlert
        ? <OperationAlertModal key={operationAlert.key} message={operationAlert.message} senderName={operationAlert.senderName} sentAt={operationAlert.sentAt} onClose={() => setOperationAlert(null)} />
        : <span data-testid="clear" />;
};
/** The window with no time from the server, in the providers its date format needs. */
const Alone: React.FC = () => PROVIDERS.reduceRight<React.ReactNode>((kids, P) => <P>{kids}</P>, <OperationAlertModal message="Message alone" onClose={() => undefined} />);
const PROVIDERS = [
    UIProvider, DataCoreProvider, MembersProvider, ConfigProvider, OperationsProvider, IntelProvider, HRProvider, WarehouseProvider,
    FleetProvider, GovernmentProvider, RequestsProvider, AnnouncementsProvider, FinancesProvider, QuartermasterProvider, DataProvider,
    AuthProvider, PersistentNotificationsProvider,
] as Array<React.ComponentType<{ children: React.ReactNode }>>;

const settle = async (ms: number) => { for (let i = 0; i < ms; i += 100) await act(async () => { await vi.advanceTimersByTimeAsync(100); }); };
/** Sends one: its row is written now (a time as Postgres answers it), and its signal is heard. */
const fire = async (alertId: string) => {
    api.sent.set(alertId, new Date().toISOString().replace('Z', '+00:00'));
    const live = (rt.channels as FakeLiveStream[]).filter((c) => c.name === 'live').at(-1)!;
    await act(async () => { live.handlers.get('operation_alert')?.({ payload: { alertId, operationId: 'op-1' } }); });
};
/** Reads the window on screen (it takes no press in its first half second), acknowledges it, and waits out its fade. */
const acknowledge = async (presses = 1) => {
    await settle(500);
    for (let i = 0; i < presses; i++) fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }));
    await settle(300);
};
/** Time in small steps, so the next window opens when the one before it closes and not at the end of the wait. */
const step = async (ms: number) => { for (let i = 0; i < ms; i += 20) await act(async () => { await vi.advanceTimersByTimeAsync(20); }); };
const onScreen = () => screen.queryByText(/^Message /)?.textContent?.replace('Message ', '') ?? null;
const drawnTime = () => screen.getByText(/UTC$/).textContent;
/** Every alert, in the order it is shown, each acknowledged once. */
const readAll = async (n: number) => {
    const shown: Array<string | null> = [];
    for (let i = 0; i < n; i++) { shown.push(onScreen()); await acknowledge(); }
    expect(screen.getByTestId('clear')).toBeInTheDocument();
    return shown;
};

async function boot() {
    api.boot = { currentUser: ME, organizationId: ORG, orgMeta: { features: {}, clientRoleId: 1 }, users: [ME], requests: [], operations: [], duty: { mode: 'availability', onDutyCount: 0, shifts: [] } };
    render(PROVIDERS.reduceRight<React.ReactNode>((kids, P) => <P>{kids}</P>, <Shell />));
    await settle(2_000);
    if (!(rt.channels as FakeLiveStream[]).some((c) => c.name === 'live')) await act(async () => { await core.notifyDbConnected(ORG); });
    await settle(1_000);
    expect(ready).toBe(true);
    api.rpcs = [];
}

beforeEach(() => {
    rt.channels = [];
    api.hidden = new Set();
    api.sent = new Map();
    api.takes = {};
    api.fails = new Set();
    api.hangs = new Set();
    vi.useFakeTimers({ shouldAdvanceTime: false });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('five operation alerts', () => {
    it('in one second: each is read back once and shown in its turn, none replaced and none lost', async () => {
        await boot();
        for (const id of ['x1', 'x2', 'x3', 'x4', 'x5']) await fire(id);
        await settle(200);
        expect(onScreen()).toBe('x1');
        const shown: Array<string | null> = [];
        for (let i = 0; i < 3; i++) { shown.push(onScreen()); await acknowledge(); }
        await settle(10_000);
        for (let i = 0; i < 2; i++) { shown.push(onScreen()); await acknowledge(); }
        expect(shown).toEqual(['x1', 'x2', 'x3', 'x4', 'x5']);
        expect(screen.getByTestId('clear')).toBeInTheDocument();
        expect(api.rpcs.filter((r) => r.action === 'operation:get_alert').map((r) => (r.payload as { alertId: string }).alertId)).toEqual(['x1', 'x2', 'x3', 'x4', 'x5']);
    });

    it('unread ones wait: the fourth and fifth, arriving behind three nobody has acknowledged, take their place behind them', async () => {
        await boot();
        for (const id of ['x1', 'x2', 'x3', 'x4', 'x5']) await fire(id);
        await settle(12_000);
        const shown: Array<string | null> = [];
        for (let i = 0; i < 5; i++) { shown.push(onScreen()); await acknowledge(); }
        expect(shown).toEqual(['x1', 'x2', 'x3', 'x4', 'x5']);
    });

    it('a second press while one fades acknowledges that one, never the next unread', async () => {
        await boot();
        await fire('x1');
        await fire('x2');
        await settle(200);
        await acknowledge(2);
        expect(onScreen()).toBe('x2');
        // The next has a window of its own: it opened, and its Acknowledge takes the focus.
        expect(screen.getByRole('button', { name: 'Acknowledge' })).toHaveFocus();
    });

    // The ways to acknowledge with a pointer, each pressed twice: a double click is 100 to 500 ms.
    const WAYS: Record<string, () => void> = {
        Acknowledge: () => fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' })),
        'the cross': () => fireEvent.click(screen.getByRole('button', { name: 'Close' })),
        'the backdrop': () => fireEvent.click(screen.getByRole('alertdialog')),
    };
    for (const [way, press] of Object.entries(WAYS)) {
        for (const gap of [100, 220, 400, 680]) {
            it(`two presses on ${way} ${gap} ms apart acknowledge the first alone; the next takes a press once it can be read`, async () => {
                await boot();
                for (const id of ['x1', 'x2', 'x3']) await fire(id);
                await settle(700);
                expect(onScreen()).toBe('x1');
                press();
                await step(gap);
                // From 200 ms on it is the next one that lies under the second press.
                expect(onScreen()).toBe(gap < 200 ? 'x1' : 'x2');
                press();
                await step(1_000);
                expect(onScreen()).toBe('x2');
                press();
                await step(300);
                expect(onScreen()).toBe('x3');
            });
        }
    }

    /** A key as the browser gives it: the first keydown, then repeats; an Enter nobody prevented clicks the focused button. */
    const keydown = (key: string, repeat: boolean) => {
        const at = document.activeElement as HTMLElement;
        if (fireEvent.keyDown(at, { key, repeat }) && key === 'Enter' && at.tagName === 'BUTTON') fireEvent.click(at);
    };
    for (const key of ['Escape', 'Enter']) {
        it(`${key} held over three acknowledges the one it was pressed on; pressed again, the next`, async () => {
            await boot();
            const beneath = vi.fn();
            window.addEventListener('keydown', beneath);
            try {
                for (const id of ['x1', 'x2', 'x3']) await fire(id);
                await settle(700);
                keydown(key, false);
                await step(500);
                for (let t = 0; t < 3_000; t += 40) { keydown(key, true); await step(40); }
                expect(onScreen()).toBe('x2');
                keydown(key, false);
                await step(300);
                expect(onScreen()).toBe('x3');
                // The page beneath hears no Escape meant for a window over it, held or not.
                if (key === 'Escape') expect(beneath).not.toHaveBeenCalled();
            } finally { window.removeEventListener('keydown', beneath); }
        });
    }

    it('a held Space presses nothing either', async () => {
        await boot();
        await fire('x1');
        await settle(700);
        const ack = screen.getByRole('button', { name: 'Acknowledge' });
        expect(fireEvent.keyDown(ack, { key: ' ', repeat: true })).toBe(false);
        expect(fireEvent.keyDown(ack, { key: ' ' })).toBe(true);
    });

    it('two taps of Escape 300 ms apart acknowledge one', async () => {
        await boot();
        await fire('x1');
        await fire('x2');
        await settle(700);
        keydown('Escape', false);
        await step(300);
        keydown('Escape', false);
        await step(1_000);
        expect(onScreen()).toBe('x2');
    });

    it('a clock set back an hour does not hold a window shut', async () => {
        await boot();
        await fire('x1');
        await settle(700);
        vi.setSystemTime(new Date(Date.now() - 3_600_000));
        await acknowledge();
        expect(screen.getByTestId('clear')).toBeInTheDocument();
    });

    it('one the viewer may not read (the gate answers nothing) shows nothing and holds no place', async () => {
        await boot();
        api.hidden = new Set(['x1']);
        await fire('x1');
        await fire('x2');
        await settle(200);
        expect(onScreen()).toBe('x2');
        await acknowledge();
        expect(screen.getByTestId('clear')).toBeInTheDocument();
    });

    it('20 wait behind the one on screen at most; that one is never taken away', async () => {
        await boot();
        for (let i = 0; i < 60; i++) { await fire(`x${i}`); await settle(4_000); }
        expect(onScreen()).toBe('x0');
        let n = 0;
        while (onScreen() !== null && n < 100) { n += 1; await acknowledge(); }
        expect(n).toBe(21);
    });

    it('past that the oldest waiting leaves, the newest told', async () => {
        await boot();
        for (let i = 0; i < 30; i++) { await fire(`x${i}`); await settle(4_000); }
        expect(await readAll(21)).toEqual(['x0', ...Array.from({ length: 20 }, (_, i) => `x${i + 10}`)]);
    });
});

describe('an alert that waited keeps the time it was sent', () => {
    it('two sent at 10:00, the first acknowledged at 10:40: the second says 10:00', async () => {
        vi.setSystemTime(new Date('2026-11-24T10:00:00Z'));
        await boot();
        await fire('x1');
        await fire('x2');
        await settle(200);
        expect(onScreen()).toBe('x1');
        expect(drawnTime()).toMatch(/10:00/);
        vi.setSystemTime(new Date('2026-11-24T10:40:00Z'));
        await acknowledge();
        expect(onScreen()).toBe('x2');
        expect(drawnTime()).toMatch(/10:00/);
    });

    it('one held for its window and read slowly says when it was sent', async () => {
        await boot();
        vi.setSystemTime(new Date('2026-11-24T10:00:50Z'));
        api.takes = { x5: 8_000 };
        for (const id of ['x1', 'x2', 'x3', 'x4', 'x5']) await fire(id);
        await settle(20_000);
        for (let i = 0; i < 4; i++) await acknowledge();
        expect(onScreen()).toBe('x5');
        expect(drawnTime()).toMatch(/10:00/);
    });

    it('with no time from the server it says when its window opened', async () => {
        vi.setSystemTime(new Date('2026-11-24T10:40:00Z'));
        render(<Alone />);
        expect(drawnTime()).toMatch(/10:40/);
    });
});

describe('alerts are shown in the order they were sent', () => {
    it('two in one moment, the first read back last: the first sent is the first shown', async () => {
        await boot();
        api.takes = { x1: 400, x2: 50 };
        await fire('x1');
        await fire('x2');
        await settle(800);
        expect(await readAll(2)).toEqual(['x1', 'x2']);
    });

    it('two held for one window and released together, read back in reverse', async () => {
        await boot();
        api.takes = { x4: 300, x5: 50 };
        for (const id of ['x1', 'x2', 'x3', 'x4']) await fire(id);
        await settle(4_000);
        await fire('x5');
        await settle(12_000);
        expect(await readAll(5)).toEqual(['x1', 'x2', 'x3', 'x4', 'x5']);
    });

    it('however late a read answers, its alert goes ahead of those waiting that were sent after it', async () => {
        await boot();
        api.takes = { x2: 6_000 };
        await fire('x1');
        await settle(300);
        await fire('x2');
        await settle(300);
        await fire('x3');
        await settle(8_000);
        expect(await readAll(3)).toEqual(['x1', 'x2', 'x3']);
    });

    it('a read that never answers holds those beside it a second, and nothing after', async () => {
        await boot();
        api.hangs = new Set(['x1']);
        for (const id of ['x1', 'x2', 'x3']) await fire(id);
        await settle(700);
        expect(onScreen()).toBeNull();
        await settle(400);
        expect(await readAll(2)).toEqual(['x2', 'x3']);
        await settle(10_000);
        await fire('x4');
        await settle(100);
        expect(onScreen()).toBe('x4');
    });

    it('two behind one that never answers keep their order, the later read back first', async () => {
        await boot();
        api.hangs = new Set(['x1']);
        api.takes = { x2: 700 };
        for (const id of ['x1', 'x2', 'x3']) await fire(id);
        await settle(1_200);
        expect(await readAll(2)).toEqual(['x2', 'x3']);
    });

    it('never ahead of the one on screen: one read back after a later one opened waits behind it', async () => {
        await boot();
        api.takes = { x1: 5_000 };
        for (const id of ['x1', 'x2', 'x3']) { await fire(id); await settle(100); }
        await settle(2_000);
        expect(onScreen()).toBe('x2');
        await settle(4_000);
        expect(await readAll(3)).toEqual(['x2', 'x1', 'x3']);
    });

    it('one that shows nothing, or whose read failed, is waited for no longer than its own answer', async () => {
        await boot();
        api.hidden = new Set(['x1']);
        api.fails = new Set(['x2']);
        api.takes = { x1: 200, x2: 300 };
        for (const id of ['x1', 'x2', 'x3']) await fire(id);
        await settle(200);
        expect(onScreen()).toBeNull();
        await settle(200);
        expect(onScreen()).toBe('x3');
    });
});
