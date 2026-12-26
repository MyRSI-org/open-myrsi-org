import React, { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, cleanup, fireEvent } from '@testing-library/react';
import type { EamTonePlayState } from '../lib/eamTone';
import type { LiveEam, EamLine } from '../types';

// =============================================================================
// The EAM provider (contexts/EamContext.tsx). Rendered for real against fakes of everything it
// talks to: the slice registry (the boot seed), the api service (the reads and the two RPCs), the
// tone, and — stubbed HERE, never in tests/setup.ts — the three browser APIs jsdom lacks (a
// same-realm BroadcastChannel hub, a Web Locks mutex, the service worker's message target).
// Pinned.
//   - a CLIENT mounts nothing: no listener, no read, no channel, nothing seeded shown;
//   - the four re-read paths: the boot seed (and its "unavailable" flag), the realtime relay, a
//     refocus 15 s or more after the last read, a reconnect, the service worker's message;
//   - "delivered" once per EAM per tab; "seen" only while the takeover is drawn in a visible,
//     FOCUSED tab;
//   - an acknowledgement is optimistic, retried, said when it did not land, and retried again;
//   - tabs: an acknowledgement reaches the member's other tabs; one tone per browser, played once;
//   - ONE tone per browser (Web Locks), every tab when the API is missing; the ring rules;
//   - opening a link to one EAM (useOpenEam): takeover, Broadcasts, the card, or the words.
// =============================================================================

const A = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const B = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const CLIENT_ROLE = 9;

const h = vi.hoisted(() => ({
    user: null as null | { id: number; roleId: number; role: string; timezone?: string; permissions: string[] },
    slices: new Map<string, (data: unknown) => void>(),
    list: [] as unknown[],
    listFails: false,
    getStateSubset: (() => undefined) as unknown as (subset: string) => Promise<unknown>,
    /** The typed by-id read (`eam_live&id=`): `{ eam }`, null for the server's one 404, or a throw. */
    getEamMessage: (() => undefined) as unknown as (id: string) => Promise<unknown>,
    rpc: (() => undefined) as unknown as (action: string, payload: Record<string, unknown>) => Promise<unknown>,
    tones: [] as Array<{ state: () => EamTonePlayState; stop: () => void; set: (s: EamTonePlayState) => void; source: unknown }>,
    /** The org's branding as the provider reads it: the tone is the org's choice (none by default). */
    branding: { name: 'Lyra Rescue' } as Record<string, unknown>,
    addToast: (() => undefined) as unknown as (...args: unknown[]) => void,
    perms: new Set<string>(),
}));

vi.mock('../contexts/DataCoreContext', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../contexts/DataCoreContext')>()),
    useDataCore: () => ({
        registerSliceSetter: (key: string, setter: (data: unknown) => void) => {
            h.slices.set(key, setter);
            return () => { if (h.slices.get(key) === setter) h.slices.delete(key); };
        },
    }),
}));
vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: h.user, hasPermission: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({
    useData: () => ({ orgMeta: { clientRoleId: CLIENT_ROLE, features: {} }, brandingConfig: h.branding }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: (...args: unknown[]) => h.addToast(...args) }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: (p: string) => h.perms.has(p), isClient: h.user?.roleId === CLIENT_ROLE, features: {}, governmentsEnabled: false }),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: (subset: string) => h.getStateSubset(subset),
        getEamMessage: (id: string) => h.getEamMessage(id),
        rpc: (action: string, payload: Record<string, unknown>) => h.rpc(action, payload),
    },
}));
vi.mock('../lib/eamTone', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/eamTone')>()),
    startEamTone: (opts: { source: unknown }) => {
        let state: EamTonePlayState = 'starting';
        const subs = new Set<(s: EamTonePlayState) => void>();
        const FINAL = ['blocked', 'failed', 'ended', 'stopped'];
        const set = (s: EamTonePlayState) => {
            if (FINAL.includes(state) || s === state) return;
            state = s;
            for (const cb of [...subs]) cb(s);
        };
        const tone = { state: () => state, stop: vi.fn(() => set('stopped')), set, source: opts.source };
        h.tones.push(tone);
        return { state: tone.state, source: () => 'synth', stop: tone.stop, onChange: (cb: (s: EamTonePlayState) => void) => { subs.add(cb); return () => subs.delete(cb); } };
    },
}));

const { EamProvider, useEam, useOpenEam, useViewEam, EAM_GONE_WORDS, EAM_OPEN_FAILED_WORDS, EAM_REFUSED_WORDS } = await import('../contexts/EamContext');
const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
const EamTakeover = (await import('../components/eam/EamTakeover')).default;
const EamBandStack = (await import('../components/eam/EamBandStack')).default;
type Ctx = ReturnType<typeof useEam>;

// ── fixtures ──
const T0 = Date.parse('2026-10-02T20:14:02.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
let n = 0;
const lineId = () => `aaaaaaaa-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const line = (over: Partial<EamLine> = {}): EamLine => ({
    id: lineId(), kind: 'send', rev: 1, body: 'Break off and RTB. All wings to Port Olisar.', templateKey: 'rtb',
    sender: { id: 2, name: 'Kael Drexler' }, at: iso(T0), ...over,
});
const thread = (over: Partial<LiveEam> = {}, lines?: EamLine[]): LiveEam => ({
    id: A, rev: 1, sentAt: iso(T0), updatedAt: iso(T0), live: true, lines: lines ?? [line()], stoodDown: null,
    you: { ackedRev: null, sender: false }, acks: { count: 23, of: 41 }, ...over,
});

// ── the browser APIs jsdom lacks ──
class FakeChannel {
    static hub = new Map<string, Set<FakeChannel>>();
    static made = 0;
    onmessage: ((e: { data: unknown }) => void) | null = null;
    constructor(public name: string) {
        FakeChannel.made += 1;
        if (!FakeChannel.hub.has(name)) FakeChannel.hub.set(name, new Set());
        FakeChannel.hub.get(name)?.add(this);
    }
    postMessage(data: unknown) {
        const copy = structuredClone(data);
        for (const other of FakeChannel.hub.get(this.name) ?? []) {
            if (other !== this) queueMicrotask(() => other.onmessage?.({ data: copy }));
        }
    }
    close() { FakeChannel.hub.get(this.name)?.delete(this); }
}

/** One browser's lock manager: a queued mutex per name, abortable while waiting; `ifAvailable` answers null when taken. */
function installLocks() {
    const queues = new Map<string, Array<{ cb: (lock: unknown) => unknown; resolve: (v: unknown) => void; reject: (e: unknown) => void }>>();
    const held = new Set<string>();
    const pump = (name: string) => {
        if (held.has(name)) return;
        const next = queues.get(name)?.shift();
        if (!next) return;
        held.add(name);
        void Promise.resolve().then(() => next.cb({ name })).then(
            (v) => { held.delete(name); next.resolve(v); pump(name); },
            (e) => { held.delete(name); next.reject(e); pump(name); },
        );
    };
    const locks = {
        request: (name: string, opts: { signal?: AbortSignal; ifAvailable?: boolean }, cb: (lock: unknown) => unknown) => new Promise((resolve, reject) => {
            if (opts.ifAvailable && (held.has(name) || (queues.get(name)?.length ?? 0) > 0)) {
                void Promise.resolve().then(() => cb(null)).then(resolve, reject);
                return;
            }
            const entry = { cb, resolve, reject };
            if (!queues.has(name)) queues.set(name, []);
            queues.get(name)?.push(entry);
            opts.signal?.addEventListener('abort', () => {
                const q = queues.get(name) ?? [];
                const i = q.indexOf(entry);
                if (i >= 0) { q.splice(i, 1); reject(new DOMException('aborted', 'AbortError')); }
            });
            pump(name);
        }),
    };
    Object.defineProperty(navigator, 'locks', { value: locks, configurable: true });
}

function installServiceWorker(): EventTarget {
    const sw = new EventTarget();
    Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
    return sw;
}

// ── harness ──
function Probe({ onValue }: { onValue: (v: Ctx) => void }) {
    const v = useEam();
    useEffect(() => { onValue(v); });
    return null;
}

function renderTab(children?: React.ReactNode) {
    const ref = { current: null as Ctx | null };
    const utils = render(
        <NavigationProvider>
            <EamProvider>
                <Probe onValue={(v) => { ref.current = v; }} />
                {children}
            </EamProvider>
        </NavigationProvider>,
    );
    const ctx = (): Ctx => {
        if (!ref.current) throw new Error('provider not rendered');
        return ref.current;
    };
    return { ...utils, ctx };
}

const seed = async (data: unknown) => {
    const setter = h.slices.get('liveEams');
    if (!setter) throw new Error('no liveEams slice registered');
    await act(async () => { setter(data); });
};
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const listReads = () => (h.getStateSubset as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([s]) => s === 'eam_live').length;
const rpcCalls = (action: string) => (h.rpc as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([a]) => a === action);

const member = (over: Partial<NonNullable<typeof h.user>> = {}) => ({ id: 7, roleId: 3, role: 'Member', timezone: 'UTC', permissions: ['user:receive:eam'], ...over });

beforeEach(() => {
    vi.useFakeTimers({ now: T0 + 5_000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    h.user = member();
    h.slices.clear();
    h.list = [];
    h.listFails = false;
    h.tones.length = 0;
    h.branding = { name: 'Lyra Rescue', eamTone: 'builtin' };
    h.perms = new Set(['user:receive:eam']);
    h.getStateSubset = vi.fn(async (subset: string) => {
        if (h.listFails) throw new Error('Failed to fetch state subset');
        if (subset === 'eam_live') return { liveEams: h.list };
        return {};
    });
    h.getEamMessage = vi.fn(async () => null);
    h.rpc = vi.fn(async () => ({ data: {} }));
    h.addToast = vi.fn();
    FakeChannel.hub.clear();
    FakeChannel.made = 0;
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    window.history.replaceState({}, '', '/');
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete (navigator as unknown as Record<string, unknown>).locks;
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

describe('a Client mounts nothing', () => {
    it('no listener, no read, no channel, no receipt — and a seeded message is not shown', async () => {
        h.user = member({ roleId: CLIENT_ROLE, role: 'Client', permissions: [] });
        const sw = installServiceWorker();
        const swAdd = vi.spyOn(sw, 'addEventListener');
        const winAdd = vi.spyOn(window, 'addEventListener');
        const docAdd = vi.spyOn(document, 'addEventListener');
        const { ctx } = renderTab();
        await seed({ liveEams: [thread()] });
        const types = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c: unknown[]) => String(c[0]));
        expect(types(winAdd)).not.toContain('app:realtime:eam-update');
        expect(types(winAdd)).not.toContain('app:realtime:reconnected');
        expect(types(winAdd)).not.toContain('focus');
        expect(types(docAdd)).not.toContain('visibilitychange');
        expect(swAdd).not.toHaveBeenCalled();
        expect(FakeChannel.made).toBe(0);

        await act(async () => {
            window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 1 } }));
            window.dispatchEvent(new CustomEvent('app:realtime:reconnected'));
            sw.dispatchEvent(new MessageEvent('message', { data: { type: 'myrsi:eam', eamId: A } }));
        });
        expect(h.getStateSubset).not.toHaveBeenCalled();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(ctx().active).toBe(false);
        expect(ctx().live).toEqual([]);
        expect(ctx().takeover).toBeNull();
        expect(h.tones).toHaveLength(0);
    });
});

describe('the four re-read paths', () => {
    it('the boot seed shows the message with no read at all', async () => {
        const { ctx } = renderTab();
        await seed({ liveEams: [thread()] });
        expect(ctx().takeover?.id).toBe(A);
        expect(listReads()).toBe(0);
    });

    it('a boot read that failed is said and read again at once — never shown as calm', async () => {
        h.list = [thread()];
        const { ctx } = renderTab();
        h.listFails = true;
        await seed({ liveEamsUnavailable: true });
        expect(ctx().unavailable).toBe(true);
        expect(listReads()).toBe(1);
        h.listFails = false;
        await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
        expect(listReads()).toBe(2);
        expect(ctx().unavailable).toBe(false);
        expect(ctx().takeover?.id).toBe(A);
    });

    it('the realtime relay reads once per signal (the signal is a hint; the read is the truth)', async () => {
        h.list = [thread()];
        const { ctx } = renderTab();
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 1 } })); });
        expect(listReads()).toBe(1);
        expect(ctx().takeover?.id).toBe(A);
    });

    it('a refocus reads again only when the last read is 15 s old or more', async () => {
        const { ctx } = renderTab();
        await seed({ liveEams: [] });
        await act(async () => { await vi.advanceTimersByTimeAsync(14_000); });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
        expect(listReads()).toBe(0);
        h.list = [thread()];
        await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
        await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        expect(listReads()).toBe(1);
        expect(ctx().takeover?.id).toBe(A);
    });

    it('a realtime reconnect reads again', async () => {
        h.list = [thread()];
        renderTab();
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:reconnected')); });
        expect(listReads()).toBe(1);
    });

    it("the service worker's message reads again; anything else on that line does not", async () => {
        const sw = installServiceWorker();
        h.list = [thread()];
        const { ctx } = renderTab();
        await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'myrsi:other', eamId: A } })); });
        await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'myrsi:eam', eamId: 'nope' } })); });
        expect(listReads()).toBe(0);
        await act(async () => { sw.dispatchEvent(new MessageEvent('message', { data: { type: 'myrsi:eam', eamId: A } })); });
        expect(listReads()).toBe(1);
        expect(ctx().takeover?.id).toBe(A);
    });

    it('reads coalesce: one in flight, one queued behind it, the newest answer wins', async () => {
        let release!: () => void;
        h.getStateSubset = vi.fn(() => new Promise<unknown>((resolve) => { release = () => resolve({ liveEams: h.list }); }));
        const { ctx } = renderTab();
        await act(async () => {
            for (let i = 0; i < 5; i++) window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 1 } }));
        });
        expect(h.getStateSubset).toHaveBeenCalledTimes(1);
        h.list = [thread()];
        await act(async () => { release(); });
        await act(async () => { release(); });
        expect(h.getStateSubset).toHaveBeenCalledTimes(2);
        expect(ctx().takeover?.id).toBe(A);
    });
});

describe('receipts', () => {
    it('"delivered" once per EAM per tab — never for the sender\'s own', async () => {
        h.list = [thread(), thread({ id: B, you: { ackedRev: 1, sender: true } })];
        renderTab();
        await seed({ liveEams: h.list });
        await flush();
        expect(rpcCalls('broadcast:eam_receipt')).toEqual([['broadcast:eam_receipt', { eamId: A, state: 'delivered' }]]);
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 1 } })); });
        await flush();
        expect(rpcCalls('broadcast:eam_receipt')).toHaveLength(1);
    });

    it('"seen" only while the takeover is drawn in a visible, focused tab — once', async () => {
        vi.mocked(document.hasFocus).mockReturnValue(false);
        renderTab(<EamTakeover />);
        await seed({ liveEams: [thread()] });
        await flush();
        const seen = () => rpcCalls('broadcast:eam_receipt').filter(([, p]) => (p as { state: string }).state === 'seen');
        expect(screen.getByTestId('eam-takeover')).toHaveAttribute('open');
        expect(seen()).toHaveLength(0);
        vi.mocked(document.hasFocus).mockReturnValue(true);
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await flush();
        expect(seen()).toEqual([['broadcast:eam_receipt', { eamId: A, state: 'seen' }]]);
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await flush();
        expect(seen()).toHaveLength(1);
    });

    it('no "seen" for a message that is only on the band', async () => {
        renderTab(<EamTakeover />);
        await seed({ liveEams: [thread({ you: { ackedRev: 1, sender: false } })] });
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await flush();
        expect(rpcCalls('broadcast:eam_receipt').filter(([, p]) => (p as { state: string }).state === 'seen')).toHaveLength(0);
    });

    it('no "seen" on the word of a component alone: the thread must BE the takeover (a late note after an acknowledgement says nothing)', async () => {
        const { ctx } = renderTab();
        await seed({ liveEams: [thread({ you: { ackedRev: 1, sender: false } })] });
        await act(async () => { ctx().noteTakeover(A); });
        await act(async () => { window.dispatchEvent(new Event('focus')); });
        await flush();
        expect(rpcCalls('broadcast:eam_receipt').filter(([, p]) => (p as { state: string }).state === 'seen')).toHaveLength(0);
    });
});

describe('acknowledging', () => {
    it('is optimistic: the takeover closes at once; the answer brings the new count', async () => {
        let answer!: (v: unknown) => void;
        h.rpc = vi.fn((action: string) => (action === 'broadcast:eam_ack'
            ? new Promise((resolve) => { answer = resolve; })
            : Promise.resolve({ data: {} })));
        const { ctx } = renderTab();
        await seed({ liveEams: [thread()] });
        let done!: Promise<void>;
        act(() => { done = ctx().ack(A, 1); });
        expect(ctx().takeover).toBeNull();
        expect(ctx().live[0].you.ackedRev).toBe(1);
        expect(rpcCalls('broadcast:eam_ack')).toEqual([['broadcast:eam_ack', { eamId: A, rev: 1 }]]);
        await act(async () => { answer({ data: { ackedRev: 1, acks: { count: 24, of: 41 } } }); await done; });
        expect(ctx().live[0].acks).toEqual({ count: 24, of: 41 });
        expect(ctx().ackState[A]).toBeUndefined();
    });

    it('is retried, then SAID when it did not land — and "Try again" sends it again', async () => {
        h.perms = new Set(['user:receive:eam']);
        let failing = true;
        h.rpc = vi.fn(async (action: string) => {
            if (action === 'broadcast:eam_ack' && failing) throw new Error('Failed to fetch');
            return { data: { ackedRev: 1, acks: { count: 24, of: 41 } } };
        });
        const { ctx } = renderTab(<EamBandStack />);
        await seed({ liveEams: [thread()] });
        await act(async () => { await ctx().ack(A, 1); });
        expect(rpcCalls('broadcast:eam_ack')).toHaveLength(1);
        expect(ctx().ackState[A]).toBe('sending');
        expect(ctx().takeover).toBeNull();
        await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
        expect(rpcCalls('broadcast:eam_ack')).toHaveLength(2);
        await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
        expect(rpcCalls('broadcast:eam_ack')).toHaveLength(3);
        expect(ctx().ackState[A]).toBe('failed');
        expect(screen.getByTestId('eam-band-ack-failed')).toHaveTextContent('Your acknowledgement didn’t reach the server.');
        // Still optimistic: the takeover did not come back.
        expect(ctx().takeover).toBeNull();

        failing = false;
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })); });
        await flush();
        expect(rpcCalls('broadcast:eam_ack')).toHaveLength(4);
        expect(ctx().ackState[A]).toBeUndefined();
        expect(screen.queryByTestId('eam-band-ack-failed')).toBeNull();
    });

    it('a failed acknowledgement goes again after the next good read', async () => {
        let failing = true;
        h.rpc = vi.fn(async (action: string) => {
            if (action === 'broadcast:eam_ack' && failing) throw new Error('Failed to fetch');
            return { data: {} };
        });
        h.list = [thread()];
        const { ctx } = renderTab();
        await seed({ liveEams: h.list });
        await act(async () => { await ctx().ack(A, 1); });
        await act(async () => { await vi.advanceTimersByTimeAsync(7_000); });
        expect(ctx().ackState[A]).toBe('failed');
        failing = false;
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 1 } })); });
        await flush();
        expect(rpcCalls('broadcast:eam_ack')).toHaveLength(4);
        expect(ctx().ackState[A]).toBeUndefined();
    });

    it('a refusal (the one 404) drops the overlay and reads the list again, rather than retrying', async () => {
        h.rpc = vi.fn(async (action: string) => {
            if (action === 'broadcast:eam_ack') throw Object.assign(new Error('Not found'), { status: 404 });
            return { data: {} };
        });
        h.list = [];
        const { ctx } = renderTab();
        await seed({ liveEams: [thread()] });
        await act(async () => { await ctx().ack(A, 1); });
        await flush();
        expect(ctx().ackState[A]).toBeUndefined();
        expect(listReads()).toBe(1);
        await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
        expect(rpcCalls('broadcast:eam_ack')).toHaveLength(1);
        expect(ctx().live).toEqual([]);
    });
});

describe('tabs, and one tone per browser', () => {
    it("an acknowledgement in one tab closes the takeover in the member's other tab", async () => {
        h.list = [thread()];
        const one = renderTab();
        const two = renderTab();
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 1 } })); });
        await flush();
        expect(one.ctx().takeover?.id).toBe(A);
        expect(two.ctx().takeover?.id).toBe(A);
        await act(async () => { await one.ctx().ack(A, 1); });
        await flush();
        expect(two.ctx().takeover).toBeNull();
    });

    it('ONE tone with Web Locks: the other tab never plays it, says what it is doing, and neither plays it again once it ended', async () => {
        installLocks();
        h.list = [thread()];
        const one = renderTab(<EamTakeover />);
        const two = renderTab(<EamTakeover />);
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 1 } })); });
        await flush();
        await flush();
        expect(h.tones).toHaveLength(1);
        await act(async () => { h.tones[0].set('playing'); });
        await flush();
        expect([one.ctx().toneState, two.ctx().toneState].sort()).toEqual(['playing', 'playing']);

        // It plays once and ends: both tabs say nothing more, and nothing plays it a second time.
        await act(async () => { h.tones[0].set('ended'); });
        await flush();
        await flush();
        expect(one.ctx().toneState).toBe('off');
        expect(two.ctx().toneState).toBe('off');
        await act(async () => { one.ctx().noteTakeover(null); two.ctx().noteTakeover(null); });
        await act(async () => { one.ctx().noteTakeover(A); two.ctx().noteTakeover(A); });
        await flush();
        await flush();
        expect(h.tones).toHaveLength(1);
        // The takeover is still owed: playing the tone acknowledges nothing.
        expect(one.ctx().takeover?.id).toBe(A);
        expect(two.ctx().takeover?.id).toBe(A);
    });

    it('without Web Locks every tab rings (the fallback)', async () => {
        h.list = [thread()];
        renderTab(<EamTakeover />);
        renderTab(<EamTakeover />);
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 1 } })); });
        await flush();
        expect(h.tones).toHaveLength(2);
    });
});

describe('when the takeover rings', () => {
    it('no takeover on screen (the setup wizard, the handle change, maintenance), no tone — it rings once one is drawn', async () => {
        const { ctx } = renderTab();
        await seed({ liveEams: [thread()] });
        expect(ctx().takeover?.id).toBe(A);
        expect(h.tones).toHaveLength(0);
        expect(ctx().toneState).toBe('off');
        await act(async () => { ctx().noteTakeover(A); });
        expect(h.tones).toHaveLength(1);
        expect(ctx().toneState).toBe('starting');
    });

    it('"first seen" is when it was DRAWN: shown more than ten minutes after it rang, it is shown and not rung', async () => {
        const { ctx } = renderTab();
        await seed({ liveEams: [thread()] });
        vi.setSystemTime(T0 + 11 * 60_000);
        await act(async () => { ctx().noteTakeover(A); });
        expect(ctx().takeover?.id).toBe(A);
        expect(h.tones).toHaveLength(0);
    });

    it('a fresh message rings; acknowledging stops it', async () => {
        const { ctx } = renderTab(<EamTakeover />);
        await seed({ liveEams: [thread()] });
        expect(h.tones).toHaveLength(1);
        await act(async () => { h.tones[0].set('playing'); });
        expect(ctx().toneState).toBe('playing');
        await act(async () => { await ctx().ack(A, 1); });
        expect(h.tones[0].stop).toHaveBeenCalled();
        expect(ctx().toneState).toBe('off');
    });

    it('a message first seen more than ten minutes after it rang is shown, not rung', async () => {
        vi.setSystemTime(T0 + 11 * 60_000);
        const { ctx } = renderTab(<EamTakeover />);
        await seed({ liveEams: [thread()] });
        expect(ctx().takeover?.id).toBe(A);
        expect(h.tones).toHaveLength(0);
        expect(ctx().toneState).toBe('off');
    });

    it('a merge never rings again; a stand-down rings for whoever had acknowledged', async () => {
        h.list = [thread({ you: { ackedRev: 1, sender: false } })];
        const { ctx } = renderTab(<EamTakeover />);
        await seed({ liveEams: h.list });
        expect(h.tones).toHaveLength(0);
        h.list = [thread({ rev: 2, updatedAt: iso(T0 + 60_000), you: { ackedRev: 1, sender: false } }, [line({ kind: 'update', rev: 2, at: iso(T0 + 60_000) }), line()])];
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 2 } })); });
        expect(ctx().takeover).toBeNull();
        expect(h.tones).toHaveLength(0);
        h.list = [thread(
            { rev: 3, updatedAt: iso(T0 + 120_000), stoodDown: { at: iso(T0 + 120_000), by: { id: 9, name: 'Tess Aldren' }, rev: 3 }, you: { ackedRev: 1, sender: false } },
            [line({ kind: 'stand_down', rev: 3, body: 'Stand down.', at: iso(T0 + 120_000) }), line()],
        )];
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 3 } })); });
        expect(ctx().takeover?.id).toBe(A);
        expect(h.tones).toHaveLength(1);
    });

    it('someone still on the original when it is stood down sees it switch, and the tone stops', async () => {
        h.list = [thread()];
        const { ctx } = renderTab(<EamTakeover />);
        await seed({ liveEams: h.list });
        await act(async () => { h.tones[0].set('playing'); });
        h.list = [thread(
            { rev: 2, updatedAt: iso(T0 + 120_000), stoodDown: { at: iso(T0 + 120_000), by: { id: 9, name: 'Tess Aldren' }, rev: 2 } },
            [line({ kind: 'stand_down', rev: 2, body: 'Stand down.', at: iso(T0 + 120_000) }), line()],
        )];
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 2 } })); });
        expect(ctx().takeover?.stoodDown?.rev).toBe(2);
        expect(h.tones[0].stop).toHaveBeenCalled();
        expect(h.tones).toHaveLength(1);
        expect(ctx().toneState).toBe('off');
    });

    it('it plays ONCE: the same ring never starts again, not on a re-read, not when the takeover is drawn again', async () => {
        h.list = [thread()];
        const { ctx } = renderTab();
        await seed({ liveEams: h.list });
        await act(async () => { ctx().noteTakeover(A); });
        await act(async () => { h.tones[0].set('playing'); h.tones[0].set('ended'); });
        expect(ctx().toneState).toBe('off');
        await act(async () => { window.dispatchEvent(new CustomEvent('app:realtime:eam-update', { detail: { eamId: A, rev: 1 } })); });
        // The screen moves away (a wizard step) and back: still the same ring, still over.
        await act(async () => { ctx().noteTakeover(null); });
        await act(async () => { ctx().noteTakeover(A); });
        expect(ctx().takeover?.id).toBe(A);
        expect(h.tones).toHaveLength(1);
        expect(ctx().toneState).toBe('off');
    });

    it('a blocked tone is said and never tried again for that ring', async () => {
        const { ctx } = renderTab();
        await seed({ liveEams: [thread()] });
        await act(async () => { ctx().noteTakeover(A); });
        await act(async () => { h.tones[0].set('blocked'); });
        expect(ctx().toneState).toBe('blocked');
        await act(async () => { ctx().noteTakeover(null); });
        await act(async () => { ctx().noteTakeover(A); });
        expect(h.tones).toHaveLength(1);
    });

    it('the org chose no tone (the default): the takeover shows and nothing rings, now or later', async () => {
        h.branding = { name: 'Lyra Rescue' };
        const { ctx } = renderTab(<EamTakeover />);
        await seed({ liveEams: [thread()] });
        expect(ctx().takeover?.id).toBe(A);
        expect(h.tones).toHaveLength(0);
        expect(ctx().toneState).toBe('off');
        expect(screen.queryByTestId('eam-tone')).toBeNull();
    });

    it('an org still holding the seeded third-party URL has no tone either', async () => {
        h.branding = { name: 'Lyra Rescue', eamSoundUrl: 'https://www.myinstants.com/media/sounds/google-pixel-emergency-sos-sound.mp3' };
        const { ctx } = renderTab(<EamTakeover />);
        await seed({ liveEams: [thread()] });
        expect(ctx().takeover?.id).toBe(A);
        expect(h.tones).toHaveLength(0);
    });

    it("plays what the org chose, through the tone module: the built-in tone, or its own file", async () => {
        const first = renderTab(<EamTakeover />);
        await seed({ liveEams: [thread()] });
        expect(h.tones[0].source).toEqual({ kind: 'synth' });
        first.unmount();
        h.tones.length = 0;
        h.branding = { name: 'Lyra Rescue', eamTone: 'file', eamSoundUrl: 'https://cdn.example.org/eam.mp3' };
        renderTab(<EamTakeover />);
        await seed({ liveEams: [thread()] });
        expect(h.tones[0].source).toEqual({ kind: 'url', url: 'https://cdn.example.org/eam.mp3' });
    });
});

describe('opening a link to one EAM (useOpenEam)', () => {
    type Opened = ReturnType<typeof useOpenEam>;
    type Nav = ReturnType<typeof useNavigation>;
    function Opener({ onValue }: { onValue: (open: Opened, nav: Nav) => void }) {
        const open = useOpenEam();
        const nav = useNavigation();
        useEffect(() => { onValue(open, nav); });
        return null;
    }
    const gate = (over: Partial<{ isClient: boolean }> = {}) => ({
        hasPermission: (p: string) => h.perms.has(p), isClient: false, features: {}, governmentsEnabled: false, ...over,
    });
    function setup() {
        const out = { open: null as Opened | null, nav: null as Nav | null };
        const tab = renderTab(<Opener onValue={(open, nav) => { out.open = open; out.nav = nav; }} />);
        const open = (id: string, g = gate()) => {
            if (!out.open) throw new Error('no opener');
            return out.open(id, g);
        };
        return { ...tab, out, open };
    }

    it('a live message the member has not acknowledged: the takeover (already up), nothing else', async () => {
        h.list = [thread()];
        const { open, out } = setup();
        let result = '';
        await act(async () => { result = await open(A); });
        expect(result).toBe('takeover');
        expect(out.nav?.activeView).toBe('dashboard');
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a holder lands on Broadcasts on that message, and the address is left to the address bar, its one writer', async () => {
        h.perms = new Set(['user:receive:eam', 'admin:broadcast:eam']);
        h.list = [thread({ you: { ackedRev: 1, sender: false } })];
        const { open, out } = setup();
        const length = window.history.length;
        let result = '';
        await act(async () => { result = await open(A.toUpperCase()); });
        expect(result).toBe('broadcasts');
        expect(out.nav?.activeView).toBe('broadcasts');
        expect(out.nav?.viewingEamId).toBe(A);
        // BroadcastsView reads viewingEamId, so nothing here writes the address (AddressableRecords does).
        expect(window.location.search).toBe('');
        expect(window.history.length).toBe(length);
    });

    it('useViewEam opens Broadcasts only on a message id, and writes no address of its own', async () => {
        type ViewIt = ReturnType<typeof useViewEam>;
        function Viewer({ onValue }: { onValue: (view: ViewIt, nav: Nav) => void }) {
            const view = useViewEam();
            const nav = useNavigation();
            useEffect(() => { onValue(view, nav); });
            return null;
        }
        const out = { view: null as ViewIt | null, nav: null as Nav | null };
        renderTab(<Viewer onValue={(view, nav) => { out.view = view; out.nav = nav; }} />);
        const length = window.history.length;
        await act(async () => { out.view?.('not-a-message-id'); });
        expect(out.nav?.activeView).toBe('dashboard');
        expect(out.nav?.viewingEamId).toBeNull();
        await act(async () => { out.view?.(A.toUpperCase()); });
        expect(out.nav?.activeView).toBe('broadcasts');
        expect(out.nav?.viewingEamId).toBe(A);
        expect(window.location.search).toBe('');
        expect(window.history.length).toBe(length);
    });

    it('anyone else gets the message card — live, or a record within 90 days read by id', async () => {
        h.list = [thread({ you: { ackedRev: 1, sender: false } })];
        const { open, ctx } = setup();
        let result = '';
        await act(async () => { result = await open(A); });
        expect(result).toBe('card');
        expect(ctx().card?.id).toBe(A);

        await act(async () => { ctx().closeCard(); });
        h.list = [];
        h.getEamMessage = vi.fn(async () => ({ eam: thread({ id: B, live: false, you: { ackedRev: 1, sender: false } }) }));
        await act(async () => { result = await open(B); });
        expect(result).toBe('card');
        expect(ctx().card?.id).toBe(B);
        expect(h.getEamMessage).toHaveBeenCalledWith(B);
    });

    it('a by-id read that FAILED right after a good list says it could not be opened — never "no longer available"', async () => {
        h.getEamMessage = vi.fn(async () => { throw new Error('Failed to fetch the emergency message'); });
        const { open } = setup();
        let result = '';
        await act(async () => { result = await open(B); });
        expect(result).toBe('failed');
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(vi.mocked(h.addToast).mock.calls[0][0]).toBe(EAM_OPEN_FAILED_WORDS);
    });

    it('an answer about another message is not taken as "gone": it could not be opened', async () => {
        h.getEamMessage = vi.fn(async () => ({ eam: thread({ id: A, live: false, you: { ackedRev: 1, sender: false } }) }));
        const { open, ctx } = setup();
        let result = '';
        await act(async () => { result = await open(B); });
        expect(result).toBe('failed');
        expect(ctx().card).toBeNull();
        expect(vi.mocked(h.addToast).mock.calls[0][0]).toBe(EAM_OPEN_FAILED_WORDS);
    });

    it("the server's one 404 reads \"That message is no longer available.\"", async () => {
        h.getEamMessage = vi.fn(async () => null);
        const { open } = setup();
        let result = '';
        await act(async () => { result = await open(B); });
        expect(result).toBe('gone');
        expect(h.getEamMessage).toHaveBeenCalledWith(B);
        expect(h.addToast).toHaveBeenCalledTimes(1);
        expect(vi.mocked(h.addToast).mock.calls[0][0]).toBe(EAM_GONE_WORDS);
    });

    it('a read that failed says so — never "no longer available"', async () => {
        h.listFails = true;
        const { open } = setup();
        let result = '';
        await act(async () => { result = await open(A); });
        expect(result).toBe('failed');
        expect(vi.mocked(h.addToast).mock.calls[0][0]).toBe(EAM_OPEN_FAILED_WORDS);
    });

    it('a link followed before the member is attached says it could not be opened — never "no longer available"', async () => {
        h.user = null;
        const { open } = setup();
        let result = '';
        await act(async () => { result = await open(A); });
        expect(result).toBe('failed');
        expect(h.getStateSubset).not.toHaveBeenCalled();
        expect(vi.mocked(h.addToast).mock.calls[0][0]).toBe(EAM_OPEN_FAILED_WORDS);
    });

    it('a Client is refused before anything is read', async () => {
        const { open } = setup();
        let result = '';
        await act(async () => { result = await open(A, gate({ isClient: true })); });
        expect(result).toBe('refused');
        expect(h.getStateSubset).not.toHaveBeenCalled();
        expect(vi.mocked(h.addToast).mock.calls[0][0]).toBe(EAM_REFUSED_WORDS);
    });
});
