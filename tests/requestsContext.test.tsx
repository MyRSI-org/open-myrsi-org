import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, screen } from '@testing-library/react';
import React from 'react';
import { ServiceRequestStatus, ThreatLevel, UrgencyLevel } from '../types';
import type { HydratedServiceRequest } from '../types';

// =============================================================================
// The requests slice on the client; RequestsContext + DataContext + the bell's
// computed rating item (hooks/useActionRequired.ts)
// =============================================================================
// The contract the queue, the detail rail and the modals code against.
//
//   useRequests() → { hydratedServiceRequests, requestCounts, requestsMeta,
//                     updateRequestStatus(id, status, notes?, report?, reason?),
//                     addRequestNote(id, note, toClient = false), addClientNote,
//                     attachOperation(id, operationId | null), dismissRatingAsk,
//                     cancelRequest(id, reason?), refuseRequest(id, reason) }
//
// Four things are proved by RUNNING the providers against a fake API, never by
// reading their source:
//
//   1. The `requests` subset lands { requests, counts, _meta }: the rows where they
//      always landed, the head counts + the window's provenance beside them — from
//      the boot bundle, from a refresh, and never from a payload that carries no
//      rows or a shape that is not the window's.
//   2. Each method calls ONE action with the right payload, then reads its own row
//      by id (the CRUD-then-refresh rule); the list follows once, unawaited.
//   3. A status is painted optimistically ONLY for a move the ladder allows
//      (lib/requestStates.ts); an illegal move paints nothing, the server refuses.
//   4. The bell's 'Rate completed request' item is gone the moment the ask
//      is dismissed, and stays gone.
//
// RequestsContext, DataContext and DataCoreContext are REAL. The thirteen other
// feature contexts DataContext composes are Proxy stubs (the shape
// tests/dutyContext uses), the realtime client is a fake channel and the API is a
// recorder.

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface FakeChannel {
    name: string;
    handlers: Map<string, (payload: unknown) => void>;
    statusCb?: (status: string) => void;
    on(kind: string, filter: { event?: string }, cb: (payload: unknown) => void): FakeChannel;
    subscribe(cb?: (status: string) => void): FakeChannel;
}

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));

const api = vi.hoisted(() => ({
    /** Every RPC, in order. */
    rpc: [] as Array<{ action: string; payload: unknown }>,
    /** Each RPC's per-call options (keepalive), in the same order. */
    rpcOpts: [] as unknown[],
    /** Every subset fetched, in order. */
    fetched: [] as string[],
    /** What getStateSubset returns, per subset. */
    subsets: {} as Record<string, unknown>,
    /** Actions that reject (the failure path). */
    failing: new Set<string>(),
    /** Actions held open until released — to look at the optimistic paint before the server answers. */
    held: new Map<string, Array<{ resolve: () => void; reject: (e: Error) => void }>>(),
    /** Every row read by its id, in order, and what each answers (absent: gone). */
    byId: [] as string[],
    rowsById: {} as Record<string, unknown>,
    /** 'fail' rejects the by-id reads, 'hold' never answers them; the same for the list. */
    byIdMode: 'answer' as 'answer' | 'fail' | 'hold',
    listMode: 'answer' as 'answer' | 'hold',
    boots: 0,
    /** The order things happened in: 'answered <action>', 'byId <id>', 'list'. */
    order: [] as string[],
}));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async (action: string, payload: unknown, opts?: unknown) => {
            api.rpc.push({ action, payload });
            api.rpcOpts.push(opts);
            if (api.failing.has(action)) throw new Error(`${action} refused`);
            const waiting = api.held.get(action);
            if (waiting) await new Promise<void>((resolve, reject) => { waiting.push({ resolve, reject }); });
            api.order.push('answered ' + action);
            // A create answers with its row (api/actions/requests.ts); everything else with nothing.
            return { data: action.startsWith('request:create') ? { id: 'SR-NEW' } : null };
        },
        getStateSubset: async (subset: string) => {
            api.fetched.push(subset);
            api.order.push('list');
            if (api.listMode === 'hold') await new Promise<void>(() => undefined);
            return api.subsets[subset] ?? {};
        },
        getInitialState: async () => { api.boots += 1; return {}; },
        getServiceRequest: async (id: string) => {
            api.byId.push(id);
            api.order.push('byId ' + id);
            if (api.byIdMode === 'fail') throw new Error('Failed to fetch request detail');
            if (api.byIdMode === 'hold') await new Promise<void>(() => undefined);
            return api.rowsById[id] ?? null;
        },
    },
}));

const toasts = vi.hoisted(() => ({ titles: [] as string[] }));

vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({
        addToast: (title: string) => { toasts.titles.push(title); },
        playSound: () => {},
    }),
}));

const auth = vi.hoisted(() => ({
    user: null as null | { id: number; role: string },
    perms: [] as string[],
}));

vi.mock('../contexts/AuthContext', () => ({
    useAuth: () => ({ currentUser: auth.user, hasPermission: (p: string) => auth.perms.includes(p) }),
}));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ setActiveView: () => {}, viewRequestDetails: () => {}, setSelectedBulletin: () => {} }),
}));
vi.mock('../contexts/PersistentNotificationsContext', () => ({
    usePersistentNotifications: () => ({
        notifications: [], unreadCount: 0, openActionCount: 0, loaded: true,
        markRead: async () => {}, deleteNotification: async () => {},
    }),
}));
vi.mock('../hooks/useOpenNotificationLink', () => ({ useOpenNotificationLink: () => () => {} }));

/**
 * A recording function for any property — DataContext only calls `set*` on these.
 * `fixed` pins the few values the hook under test reads as data, not as setters.
 */
const stub = (fixed: Record<string, unknown> = {}) => {
    const cache = new Map<string, ReturnType<typeof vi.fn>>();
    return new Proxy({}, {
        get(_t, prop: string) {
            if (prop === 'then' || typeof prop === 'symbol') return undefined;
            if (prop in fixed) return fixed[prop];
            if (!cache.has(prop)) cache.set(prop, vi.fn());
            return cache.get(prop);
        },
    });
};

const FIXED: Record<string, Record<string, unknown>> = {
    ConfigContext: { brandingConfig: {} },
    HRContext: { hrApplicants: [] },
    IntelContext: { activeBulletins: [] },
    GovernmentContext: { governmentElections: [], governmentsFeatureConfig: null },
};

for (const ctx of [
    'MembersContext', 'ConfigContext', 'OperationsContext', 'IntelContext', 'HRContext',
    'WarehouseContext', 'FleetContext',
    'GovernmentContext', 'AnnouncementsContext', 'FinancesContext', 'QuartermasterContext',
]) {
    const hook = 'use' + ctx.replace('Context', '');
    const value = stub(FIXED[ctx]);
    vi.doMock(`../contexts/${ctx}`, () => ({ [hook]: () => value }));
}

const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { RequestsProvider, useRequests, LIST_FOLLOW_MS, COUNTS_AGAIN_MS } = await import('../contexts/RequestsContext');
const { lastLive } = await import('./helpers/fakeLiveClient');
const { DataProvider, useData } = await import('../contexts/DataContext');
const { useActionRequired } = await import('../hooks/useActionRequired');
const { ActionRequiredProvider } = await import('../contexts/ActionRequiredProvider');

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const S = ServiceRequestStatus;
const NOW = Date.parse('2026-09-20T20:00:00.000Z');
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const req = (id: string, over: Partial<HydratedServiceRequest> = {}): HydratedServiceRequest => ({
    id, serviceType: 'Rescue', location: 'Orison', description: 'Stranded', status: S.Submitted,
    urgency: UrgencyLevel.Medium, threatLevel: ThreatLevel.Low, createdAt: iso(-60_000), updatedAt: iso(-60_000),
    rated: false, assignedMembers: [], assignedMemberIds: [], statusHistory: [],
    ...over,
});

// Seven keys and both cursor halves: a counts object missing `all`, or a meta missing
// `oldestIncludedId`, is not believed — it lands as null (see the malformed cases).
const COUNTS = { open: 3, needs_triage: 1, accepted: 1, en_route: 1, queued: 0, closed_today: 2, all: 5 };
const META = { cap: 200, returned: 5, saturated: false, oldestIncludedAt: iso(-3_600_000), oldestIncludedId: 'SR-000005' };

type Handle = {
    requests: ReturnType<typeof useRequests>;
    data: ReturnType<typeof useData>;
    core: ReturnType<typeof useDataCore>;
    owed: ReturnType<typeof useActionRequired>;
};
let h: Handle;

/** Captured in an effect, not during render (react-hooks/globals). */
const Probe: React.FC = () => {
    const requests = useRequests();
    const data = useData();
    const core = useDataCore();
    const owed = useActionRequired();
    React.useEffect(() => { h = { requests, data, core, owed }; }, [requests, data, core, owed]);
    return (
        <div>
            <span data-testid="rows">{requests.hydratedServiceRequests.map(r => `${r.id}:${r.status}`).join(',')}</span>
            <span data-testid="counts">{requests.requestCounts ? JSON.stringify(requests.requestCounts) : 'null'}</span>
            <span data-testid="meta">{requests.requestsMeta ? JSON.stringify(requests.requestsMeta) : 'null'}</span>
            <span data-testid="needs">{owed.needsYou.map(i => i.title).join('|')}</span>
        </div>
    );
};

const rows = () => screen.getByTestId('rows').textContent;
const counts = () => screen.getByTestId('counts').textContent;
const meta = () => screen.getByTestId('meta').textContent;
const needs = () => screen.getByTestId('needs').textContent;

/** Mount the real providers and land `bundle` the way SessionContext lands the boot payload. */
async function boot(bundle: Record<string, unknown>) {
    render(
        <DataCoreProvider>
            <RequestsProvider>
                <DataProvider><ActionRequiredProvider><Probe /></ActionRequiredProvider></DataProvider>
            </RequestsProvider>
        </DataCoreProvider>,
    );
    await act(async () => { h.data.setStateFromData(bundle); });
    // Assertions below are about what happens AFTER boot.
    api.rpc = []; api.rpcOpts = []; api.fetched = []; toasts.titles = [];
}

/** A refusal observed without an unhandled rejection: the handler is attached the moment the call is made. */
const settle = (p: Promise<void>): Promise<'ok' | Error> => p.then(() => 'ok' as const, (e: Error) => e);

/** Hold every call to `action` open until `release(action)` — answered, or refused with `{ refuse: true }`. */
const hold = (action: string) => { api.held.set(action, []); };
/** Past the window the list read follows in. */
const follow = () => act(async () => { await vi.advanceTimersByTimeAsync(LIST_FOLLOW_MS + 50); });
const release = async (action: string, opts: { refuse?: boolean; error?: Error } = {}) => {
    const waiting = api.held.get(action) ?? [];
    api.held.delete(action);
    await act(async () => {
        for (const w of waiting) opts.refuse ? w.reject(opts.error ?? new Error(`${action} refused`)) : w.resolve();
    });
};

beforeEach(() => {
    rt.channels = [];
    api.rpc = []; api.rpcOpts = []; api.fetched = []; api.subsets = {}; api.failing = new Set(); api.held = new Map();
    api.byId = []; api.rowsById = {}; api.byIdMode = 'answer'; api.listMode = 'answer'; api.boots = 0; api.order = [];
    toasts.titles = [];
    auth.user = { id: 5, role: 'Member' }; auth.perms = [];
    window.history.replaceState({}, '', '/');
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

// ---------------------------------------------------------------------------
// 0. A count over a cut window
// ---------------------------------------------------------------------------

describe('a request signal over a cut window: the counts are behind until a read begun since it has landed', () => {
    const CUT = { ...META, cap: 5, saturated: true };
    const signal = (name: string, payload: unknown) => act(async () => {
        lastLive(rt).handlers.get(name)?.({ payload });
        await vi.advanceTimersByTimeAsync(5);
    });
    const open = async (requestsMeta: typeof META) => {
        await boot({ requests: [req('SR-1')], requestCounts: COUNTS, requestsMeta });
        await act(async () => { await h.core.notifyDbConnected('org-1'); });
        api.fetched = [];
        api.rowsById = { 'SR-1': req('SR-1'), 'SR-2': req('SR-2') };
        api.subsets.requests = { requests: [req('SR-2'), req('SR-1')], counts: { ...COUNTS, open: 4 }, _meta: requestsMeta };
    };
    const lists = () => api.fetched.filter((s) => s === 'requests').length;

    it('watched (Home is open): the list is read once and the count is no longer behind', async () => {
        await open(CUT);
        const stop = h.requests.watchRequestCounts();
        expect([h.requests.requestCountsBehind, lists()]).toEqual([false, 0]);
        await signal('new_request', { id: 'SR-2' });
        await act(async () => { await vi.advanceTimersByTimeAsync(50); });
        expect(lists()).toBe(1);
        expect(h.requests.requestCounts?.open).toBe(4);
        expect(h.requests.requestCountsBehind).toBe(false);
        stop();
    });

    it.each([
        ['new_request', { id: 'SR-2' }], ['request_update', { requestId: 'SR-1' }], ['request_delete', { requestId: 'SR-1' }], ['responder_change', { requestId: 'SR-1' }],
    ])('%s, with nothing on screen that counts: behind, and the list is not read until something is', async (name, payload) => {
        await open(CUT);
        await signal(name, payload);
        expect(h.requests.requestCountsBehind).toBe(true);
        expect(lists()).toBe(0);
        let stop!: () => void;
        await act(async () => { stop = h.requests.watchRequestCounts(); await vi.advanceTimersByTimeAsync(50); });
        expect(lists()).toBe(1);
        expect(h.requests.requestCountsBehind).toBe(false);
        stop();
    });

    it('twenty signals in ten seconds read the list twice: the one that leads and the one that trails', async () => {
        await open(CUT);
        const stop = h.requests.watchRequestCounts();
        for (let i = 0; i < 20; i++) {
            await signal('request_update', { requestId: 'SR-1' });
            await act(async () => { await vi.advanceTimersByTimeAsync(400); });
        }
        await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
        expect(lists()).toBe(2);
        expect(h.requests.requestCountsBehind).toBe(false);
        stop();
    });

    it('a read begun before the signal does not catch it up; the next one does', async () => {
        await open(CUT);
        const before = Date.now() - 1;
        await signal('request_update', { requestId: 'SR-1' });
        await act(async () => { h.requests.landRequestsCounts({ counts: COUNTS, _meta: CUT }, before); });
        expect(h.requests.requestCountsBehind).toBe(true);
        await act(async () => { await h.data.refreshRequests(); });
        expect(h.requests.requestCountsBehind).toBe(false);
    });

    // A signal's read carries where it was heard, so the 2 s dedupe never takes it for a read begun before it.
    it('a signal just after a read began is read again at once: a read begun before it never answers it', async () => {
        await open(CUT);
        const stop = h.requests.watchRequestCounts();
        await act(async () => { await h.data.refreshRequests(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(500); });
        await signal('request_update', { requestId: 'SR-1' });
        expect([h.requests.requestCountsBehind, lists()]).toEqual([false, 2]);
        await act(async () => { await vi.advanceTimersByTimeAsync(COUNTS_AGAIN_MS + 1_000); });
        expect([h.requests.requestCountsBehind, lists()]).toEqual([false, 2]);
        stop();
    });

    it('a count whose read never lands is asked for again', async () => {
        await open(CUT);
        const stop = h.requests.watchRequestCounts();
        api.listMode = 'hold';
        await signal('request_update', { requestId: 'SR-1' });
        expect([h.requests.requestCountsBehind, lists()]).toEqual([true, 1]);
        api.listMode = 'answer';
        await act(async () => { await vi.advanceTimersByTimeAsync(COUNTS_AGAIN_MS + 1_000); });
        expect([h.requests.requestCountsBehind, lists()]).toEqual([false, 2]);
        stop();
    });

    it('a whole window is never behind and reads no list: the row that landed is the count', async () => {
        await open(META);
        const stop = h.requests.watchRequestCounts();
        await signal('new_request', { id: 'SR-2' });
        await act(async () => { await vi.advanceTimersByTimeAsync(COUNTS_AGAIN_MS); });
        expect(rows()).toContain('SR-2:Submitted');
        expect([h.requests.requestCountsBehind, lists()]).toEqual([false, 0]);
        stop();
    });

    it('nobody watching any more: a signal reads no list', async () => {
        await open(CUT);
        h.requests.watchRequestCounts()();
        await signal('request_update', { requestId: 'SR-1' });
        await act(async () => { await vi.advanceTimersByTimeAsync(COUNTS_AGAIN_MS + 1_000); });
        expect(lists()).toBe(0);
    });
});

// ---------------------------------------------------------------------------
// 0b. Taken off a crew: a request's own news reaches its readers alone, its crew read after the write, so the member taken
// off hears no request_update for it. The `unassigned` naming them re-reads the row by its id.
// ---------------------------------------------------------------------------

describe('a member taken off a crew: the responder_change naming them re-reads that row, and the gated read drops it', () => {
    const signal = (name: string, payload: unknown) => act(async () => {
        lastLive(rt).handlers.get(name)?.({ payload });
        await vi.advanceTimersByTimeAsync(5);
    });
    const open = async () => {
        await boot({ requests: [req('SR-1'), req('SR-2')], requestCounts: COUNTS, requestsMeta: META });
        await act(async () => { await h.core.notifyDbConnected('org-1'); });
        await act(async () => { h.core.registerViewPermissions([], false, 5); });
        api.fetched = []; api.byId = [];
        // SR-1 is no longer theirs to read: the by-id read answers it as gone.
        api.rowsById = { 'SR-2': req('SR-2') };
    };

    it('unassigned, naming this member: one by-id read of that request, and its row leaves the list', async () => {
        await open();
        await signal('responder_change', { requestId: 'SR-1', userId: 5, action: 'unassigned' });
        expect(api.byId).toEqual(['SR-1']);
        expect(rows()).toBe('SR-2:Submitted');
    });

    it('another member unassigned, or this member assigned (the request_update reaches them): no by-id read', async () => {
        await open();
        await signal('responder_change', { requestId: 'SR-1', userId: 6, action: 'unassigned' });
        await signal('responder_change', { requestId: 'SR-1', userId: 5, action: 'assigned' });
        await signal('responder_change', { requestId: 'SR-1', userId: '5', action: 'unassigned' });
        expect(api.byId).toEqual([]);
        expect(rows()).toBe('SR-1:Submitted,SR-2:Submitted');
    });
});

// ---------------------------------------------------------------------------
// 1. The subset lands { requests, counts, _meta }
// ---------------------------------------------------------------------------

describe('the requests subset lands rows, counts and provenance', () => {
    it('counts and _meta are null until the first fetch', async () => {
        await boot({ requests: [req('SR-1')] });
        expect(rows()).toBe('SR-1:Submitted');
        expect(counts()).toBe('null');
        expect(meta()).toBe('null');
    });

    it('a refresh lands all three through DataContext\'s requests branch', async () => {
        await boot({ requests: [req('SR-1')] });
        api.subsets.requests = { requests: [req('SR-1'), req('SR-2', { status: S.Accepted })], counts: COUNTS, _meta: META };

        await act(async () => { await h.data.refreshRequests(); });

        expect(api.fetched).toEqual(['requests']);
        expect(rows()).toBe('SR-1:Submitted,SR-2:Accepted');
        expect(counts()).toBe(JSON.stringify(COUNTS));
        expect(meta()).toBe(JSON.stringify(META));
        expect(h.requests.requestCounts).toEqual(COUNTS);
        expect(h.requests.requestsMeta).toEqual(META);
    });

    // getState (lib/db.ts) spreads the window into the bundle as `requestCounts` /
    // `requestsMeta` — NOT the subset's `counts` / `_meta` — so this boots with the shape the
    // bundle actually emits; a test in the subset's shape stayed green with the bundle
    // branch deleted while production landed null counts on every boot.
    it('the boot bundle carries them beside `requests` as requestCounts / requestsMeta, and they land the same way', async () => {
        await boot({ requests: [req('SR-1')], requestCounts: COUNTS, requestsMeta: { ...META, saturated: true } });
        expect(counts()).toBe(JSON.stringify(COUNTS));
        expect(h.requests.requestsMeta?.saturated).toBe(true);
    });

    it('a boot in the subset\'s own shape (counts / _meta) lands too — one lander, two spellings', async () => {
        await boot({ requests: [req('SR-1')], counts: COUNTS, _meta: { ...META, saturated: true } });
        expect(counts()).toBe(JSON.stringify(COUNTS));
        expect(h.requests.requestsMeta?.saturated).toBe(true);
    });

    // The named key wins. A generic `_meta` / `counts` riding the same flat payload is some other
    // slice's (the federation feed's `_meta`, a stored settings row) — never this window's.
    it('when a payload carries BOTH spellings, the named requestsMeta / requestCounts win over a stray _meta / counts', async () => {
        const stray = { cap: 50, returned: 50, saturated: true, oldestIncludedAt: null, oldestIncludedId: null };
        const strayCounts = { ...COUNTS, open: 99, all: 99 };
        await boot({ requests: [req('SR-1')], requestCounts: COUNTS, requestsMeta: META, counts: strayCounts, _meta: stray });
        expect(h.requests.requestsMeta).toEqual(META);
        expect(h.requests.requestCounts).toEqual(COUNTS);
    });

    it('a payload with rows but no counts lands null — new rows never pair with old counts', async () => {
        await boot({ requests: [req('SR-1')], counts: COUNTS, _meta: META });
        expect(counts()).toBe(JSON.stringify(COUNTS));

        api.subsets.requests = { requests: [req('SR-1')] };
        await act(async () => { await h.data.refreshRequests(); });

        expect(counts()).toBe('null');
        expect(meta()).toBe('null');
    });

    it('a shape that is not the window\'s is not believed', async () => {
        // The boot bundle spreads every subset into one object; a foreign `_meta`
        // (the federation feed's) or a half-formed `counts` must land as null, not
        // as a number the queue then trusts over its own rows.
        await boot({ requests: [req('SR-1')], counts: COUNTS, _meta: META });

        api.subsets.requests = {
            requests: [req('SR-1')],
            counts: { open: 3, needs_triage: 'many' },
            _meta: { cap: 200, returned: 1, saturated: 'no', oldestIncludedAt: null },
        };
        await act(async () => { await h.data.refreshRequests(); });

        expect(counts()).toBe('null');
        expect(meta()).toBe('null');
    });

    // The seventh key and the second cursor half are part of the shape. A pre-D server (six
    // keys, no id) is not believed — the queue then counts its own rows and offers no page,
    // rather than trusting counts that do not carry ALL, or paging from a half cursor.
    it('a six-key counts object, or a meta without oldestIncludedId, is not the window shape either', async () => {
        await boot({ requests: [req('SR-1')], counts: COUNTS, _meta: META });

        const { all: _all, ...sixKeys } = COUNTS;
        void _all;
        api.subsets.requests = { requests: [req('SR-1')], counts: sixKeys, _meta: META };
        await act(async () => { await h.data.refreshRequests(); });
        expect(counts()).toBe('null');
        expect(meta()).toBe(JSON.stringify(META));

        const { oldestIncludedId: _id, ...noId } = META;
        void _id;
        api.subsets.requests = { requests: [req('SR-1')], counts: COUNTS, _meta: noId };
        await act(async () => { await h.data.refreshRequests(); });
        expect(counts()).toBe(JSON.stringify(COUNTS));
        expect(meta()).toBe('null');
    });

    it('a payload passing through applyStateData with no `requests` leaves the window alone', async () => {
        await boot({ requests: [req('SR-1')], counts: COUNTS, _meta: META });
        await act(async () => {
            h.core.applyStateData({ counts: { ...COUNTS, open: 99 }, _meta: { ...META, saturated: true }, syncedDiscordRoles: [] });
        });
        expect(counts()).toBe(JSON.stringify(COUNTS));
        expect(meta()).toBe(JSON.stringify(META));
        expect(rows()).toBe('SR-1:Submitted');
    });
});

// ---------------------------------------------------------------------------
// 2. Each method: one action, the right payload, its row by id, then the list once
// ---------------------------------------------------------------------------

describe('the methods: one action each with the right payload, then the subset', () => {
    const CASES: Array<[string, (r: Handle['requests']) => Promise<void>, string, Record<string, unknown>]> = [
        ['updateRequestStatus with notes', r => r.updateRequestStatus('SR-1', S.Triaged, 'Looks routine'), 'request:update_status', { requestId: 'SR-1', status: 'Triaged', notes: 'Looks routine' }],
        ['updateRequestStatus with a report', r => r.updateRequestStatus('SR-1', S.Accepted, undefined, { uecEarned: 10 }), 'request:update_status', { requestId: 'SR-1', status: 'Accepted', report: { uecEarned: 10 } }],
        // The stand-down's reason rides the same action.
        ['updateRequestStatus with a stand-down reason', r => r.updateRequestStatus('SR-1', S.Cancelled, undefined, undefined, 'Weather closed the lane'), 'request:update_status', { requestId: 'SR-1', status: 'Cancelled', reason: 'Weather closed the lane' }],
        // A link; null detaches.
        ['attachOperation', r => r.attachOperation('SR-1', 'op-7'), 'request:attach_operation', { requestId: 'SR-1', operationId: 'op-7' }],
        ['attachOperation detaching', r => r.attachOperation('SR-1', null), 'request:attach_operation', { requestId: 'SR-1', operationId: null }],
        // Self-only on the server — the payload names only the request.
        ['dismissRatingAsk', r => r.dismissRatingAsk('SR-1'), 'request:dismiss_rating', { requestId: 'SR-1' }],
        ['cancelRequest with a dispatch reason', r => r.cancelRequest('SR-1', 'Client no longer answering'), 'request:cancel', { requestId: 'SR-1', reason: 'Client no longer answering' }],
        ['refuseRequest', r => r.refuseRequest('SR-1', 'Low reputation'), 'request:refuse', { requestId: 'SR-1', reason: 'Low reputation' }],
        // The console's tasking of an element (a solo and a crew the same write), its only home.
        ['taskElement', r => r.taskElement('SR-1', 'e-crew'), 'request:task_element', { requestId: 'SR-1', elementId: 'e-crew' }],
    ];

    it.each(CASES)('%s', async (_name, run, action, payload) => {
        await boot({ requests: [req('SR-1')] });
        api.rowsById['SR-1'] = req('SR-1', { status: S.Accepted });
        api.subsets.requests = { requests: [req('SR-1', { status: S.Accepted })], counts: COUNTS, _meta: META };

        await act(async () => { await run(h.requests); });

        expect(api.rpc).toEqual([{ action, payload }]);
        expect(api.byId).toEqual(['SR-1']);             // the CRUD-then-refresh rule, by the row
        expect(rows()).toBe('SR-1:Accepted');
        expect(api.fetched).toEqual([]);                // and never the list before the act resolves
        await follow();
        expect(api.fetched).toEqual(['requests']);      // which follows once
        expect(counts()).toBe(JSON.stringify(COUNTS));  // and lands the counts too
    });

    // The act's own signal reaches this tab before its answer does: what the act waits for is a read that STARTED after the
    // answer, and nothing else.
    it('an act resolves after the by-id read that started after its answer, with the list still unread', async () => {
        await boot({ requests: [req('SR-1', { status: S.Accepted })] });
        api.rowsById['SR-1'] = req('SR-1', { status: S.InProgress });
        api.listMode = 'hold';
        api.order = [];
        await act(async () => { await h.requests.startMission('SR-1'); api.order.push('resolved'); });
        expect(api.order).toEqual(['answered request:start', 'byId SR-1', 'resolved']);
        expect(rows()).toBe('SR-1:In-Progress');
        await follow();
        expect(api.order).toEqual(['answered request:start', 'byId SR-1', 'resolved', 'list']);
    });

    it('a row this viewer no longer reads leaves the list with the act', async () => {
        await boot({ requests: [req('SR-1'), req('SR-2')] });
        await act(async () => { await h.requests.declineAsk('SR-1'); });
        expect(rows()).toBe('SR-2:Submitted');
    });

    it('acts inside the window share ONE list read, and it waits for an act still in flight', async () => {
        await boot({ requests: [req('SR-1', { status: S.Accepted }), req('SR-2')] });
        for (const id of ['SR-1', 'SR-2']) api.rowsById[id] = req(id, { status: S.Triaged });
        api.subsets.requests = { requests: [req('SR-1'), req('SR-2')], counts: COUNTS, _meta: META };
        await act(async () => { await h.requests.startMission('SR-1'); });
        await act(async () => { await vi.advanceTimersByTimeAsync(LIST_FOLLOW_MS / 2); });
        await act(async () => { await h.requests.triageRequest('SR-2', 'n', 'High'); });
        hold('request:refuse');
        let done: Promise<'ok' | Error> | undefined;
        await act(async () => { done = settle(h.requests.refuseRequest('SR-2', 'Out of range')); });
        await follow();
        expect(api.fetched).toEqual([]);                // due, and held for the act still out
        await release('request:refuse');
        await done;
        await follow();
        expect(api.fetched).toEqual(['requests']);
        await follow();
        expect(api.fetched).toEqual(['requests']);
    });

    it('a by-id read that failed is the list read the act waits for, and nothing follows it', async () => {
        await boot({ requests: [req('SR-1')] });
        api.byIdMode = 'fail';
        api.subsets.requests = { requests: [req('SR-1', { status: S.Triaged })], counts: COUNTS, _meta: META };
        await act(async () => { await h.requests.triageRequest('SR-1', 'n', 'High'); });
        expect(api.fetched).toEqual(['requests']);
        expect(rows()).toBe('SR-1:Triaged');
        await follow();
        expect(api.fetched).toEqual(['requests']);
    });

    // The two notes read nothing themselves: the screen's paint reconciles with settleRequest (usePendingAct, settlesOn 'read'),
    // so a list begun before the note was written never takes the words off (tests/actsSettle.test.tsx, clientThread, requestDetail).
    it.each<[string, (r: Handle['requests']) => Promise<void>, string, Record<string, unknown>]>([
        // Internal by default — the flag is sent as false, not left absent.
        ['addRequestNote (internal by default)', r => r.addRequestNote('SR-1', 'Crew briefed'), 'request:add_note', { requestId: 'SR-1', note: 'Crew briefed', toClient: false }],
        ['addRequestNote to the client', r => r.addRequestNote('SR-1', 'On our way', true), 'request:add_note', { requestId: 'SR-1', note: 'On our way', toClient: true }],
        ['addCrewNote (internal by default)', r => r.addCrewNote('SR-1', 'Landed'), 'request:crew_note', { requestId: 'SR-1', note: 'Landed', toClient: false }],
        ['addCrewNote to the client', r => r.addCrewNote('SR-1', 'Ten minutes', true), 'request:crew_note', { requestId: 'SR-1', note: 'Ten minutes', toClient: true }],
        ['addClientNote', r => r.addClientNote('SR-1', 'I moved to the hangar'), 'request:client_note', { requestId: 'SR-1', note: 'I moved to the hangar' }],
    ])('%s: one action, resolved at its answer, and no read of its own', async (_name, run, action, payload) => {
        await boot({ requests: [req('SR-1')] });
        await act(async () => { await run(h.requests); });
        expect(api.rpc).toEqual([{ action, payload }]);
        await follow();
        expect([api.byId, api.fetched]).toEqual([[], []]);
        // What the screen's paint settles on: the row by its id, then the list once.
        api.rowsById['SR-1'] = req('SR-1', { status: S.Accepted });
        await act(async () => { await h.requests.settleRequest('SR-1'); });
        expect([api.byId, rows()]).toEqual([['SR-1'], 'SR-1:Accepted']);
        await follow();
        expect(api.fetched).toEqual(['requests']);
    });

    it.each<[string, (r: Handle['requests']) => Promise<unknown>]>([
        ['createRequest', r => r.createRequest({ serviceType: 'Medical' })],
        ['createAdHocRequest', r => r.createAdHocRequest({ serviceType: 'Medical' })],
    ])('%s resolves to the new id without waiting for the list, which is read beside it', async (_name, run) => {
        await boot({ requests: [] });
        api.listMode = 'hold';
        let id: unknown;
        await act(async () => { id = await run(h.requests); });
        expect(id).toBe('SR-NEW');
        expect(api.fetched).toEqual(['requests']);
    });

    it('deleteRequest reads the list and never the boot', async () => {
        await boot({ requests: [req('SR-1'), req('SR-2')] });
        api.subsets.requests = { requests: [req('SR-2')], counts: COUNTS, _meta: META };
        await act(async () => { await h.requests.deleteRequest('SR-1'); });
        expect(api.fetched).toEqual(['requests']);
        expect(api.boots).toBe(0);
        expect(rows()).toBe('SR-2:Submitted');
    });

    // The status chip, the crew line or the opened record is the answer, so these acts say nothing on success; only a
    // result that lands off screen still toasts (a delete leaves the record, a rating may be sent from the bell), in
    // sentence case on the kit's variant.
    it.each<[string, (r: Handle['requests']) => Promise<unknown>]>([
        ['createRequest', r => r.createRequest({ serviceType: 'Medical' })],
        ['createAdHocRequest', r => r.createAdHocRequest({ serviceType: 'Medical' })],
        ['updateRequestStatus', r => r.updateRequestStatus('SR-1', S.Triaged)],
        ['acceptRequest', r => r.acceptRequest('SR-1', 5)],
        ['refuseRequest', r => r.refuseRequest('SR-1', 'Low reputation')],
        ['triageRequest', r => r.triageRequest('SR-1', 'Routine', 'High')],
        ['adminAcceptAndAssignRequest', r => r.adminAcceptAndAssignRequest('SR-1', 5, 'Go')],
        ['dispatchMembers', r => r.dispatchMembers('SR-1', [5])],
        ['startMission', r => r.startMission('SR-1')],
        ['completeRequest', r => r.completeRequest('SR-1', { outcome: S.Success }, 5)],
        ['cancelRequest', r => r.cancelRequest('SR-1')],
        ['attachOperation', r => r.attachOperation('SR-1', 'op-7')],
    ])('%s says no success toast: the result shows where the act was made', async (_name, run) => {
        await boot({ requests: [req('SR-1')] });
        await act(async () => { await run(h.requests); });
        expect(api.rpc).toHaveLength(1);
        expect(toasts.titles).toEqual([]);
    });

    it.each<[string, (r: Handle['requests']) => Promise<unknown>, string]>([
        ['deleteRequest', r => r.deleteRequest('SR-1'), 'Request deleted'],
        ['rateRequest', r => r.rateRequest('SR-1', 5, 'Fast'), 'Rating sent'],
    ])('%s still says it, in sentence case: the result lands off the screen', async (_name, run, title) => {
        await boot({ requests: [req('SR-1')] });
        await act(async () => { await run(h.requests); });
        expect(toasts.titles).toEqual([title]);
    });

    // The console's hidden-tab and page-hide flush passes keepalive so the tasking outlives the page; taskElement must
    // hand it to the wire, and a plain tasking must not ask for it.
    it('taskElement hands keepalive to the wire when asked, and only then', async () => {
        await boot({ requests: [req('SR-1')] });
        api.subsets.requests = { requests: [req('SR-1')], counts: COUNTS, _meta: META };
        await act(async () => { await h.requests.taskElement('SR-1', 'e-crew', { keepalive: true }); });
        await act(async () => { await h.requests.taskElement('SR-1', 'e-solo'); });
        expect(api.rpc.map((c) => c.action)).toEqual(['request:task_element', 'request:task_element']);
        expect(api.rpcOpts).toEqual([{ keepalive: true }, undefined]);
    });

    it('the client\'s own cancel carries NO reason — the server writes the fixed words for them', async () => {
        await boot({ requests: [req('SR-1')] });
        await act(async () => { await h.requests.cancelRequest('SR-1'); });
        expect(api.rpc).toEqual([{ action: 'request:cancel', payload: { requestId: 'SR-1' } }]);
        expect(api.rpc[0]?.payload).not.toHaveProperty('reason');
    });

    it('the actor is never named — the dispatcher forces identity, so no payload carries userId', async () => {
        await boot({ requests: [req('SR-1')] });
        await act(async () => {
            await h.requests.addRequestNote('SR-1', 'x');
            await h.requests.addClientNote('SR-1', 'y');
            await h.requests.dismissRatingAsk('SR-1');
            await h.requests.attachOperation('SR-1', null);
        });
        for (const call of api.rpc) {
            expect(call.payload).not.toHaveProperty('userId');
            expect(call.payload).not.toHaveProperty('clientId');
            expect(call.payload).not.toHaveProperty('organizationId');
        }
    });
});

// ---------------------------------------------------------------------------
// 3. Optimistic only for a legal move
// ---------------------------------------------------------------------------

describe('updateRequestStatus paints the move only when the ladder allows it', () => {
    it('a legal move is painted before the server answers', async () => {
        await boot({ requests: [req('SR-1', { status: S.Submitted })] });
        hold('request:update_status');
        api.rowsById['SR-1'] = req('SR-1', { status: S.Triaged });

        let done: Promise<void> | undefined;
        await act(async () => { done = h.requests.updateRequestStatus('SR-1', S.Triaged); });
        expect(rows()).toBe('SR-1:Triaged');              // painted, the RPC still open
        expect(api.byId).toEqual([]);

        await release('request:update_status');
        await act(async () => { await done; });
        expect(api.byId).toEqual(['SR-1']);
        expect(rows()).toBe('SR-1:Triaged');
    });

    it('an illegal move paints NOTHING — the server refuses and the row stays as it was', async () => {
        // Closed is closed: nothing leaves a terminal status. A painted Triaged
        // over a Success row would show a move that never happened.
        await boot({ requests: [req('SR-1', { status: S.Success })] });
        hold('request:update_status');
        api.subsets.requests = { requests: [req('SR-1', { status: S.Success })] };

        let outcome: Promise<'ok' | Error> | undefined;
        await act(async () => { outcome = settle(h.requests.updateRequestStatus('SR-1', S.Triaged)); });
        expect(rows()).toBe('SR-1:Success');               // nothing painted while the server decides
        expect(api.rpc).toHaveLength(1);                   // it was still asked — the server is the judge
        expect(api.fetched).toEqual([]);

        await release('request:update_status', { refuse: true });
        await expect(outcome).resolves.toMatchObject({ message: /refused/ });
        expect(rows()).toBe('SR-1:Success');
        // A refusal rolls back by refreshing from the server (see below) — even here, where
        // nothing was painted: the slice may be stale for a reason the paint guard cannot see.
        expect(api.fetched).toEqual(['requests']);
    });

    // The server's guard refuses an illegal move and writes NOTHING, so no request_update arrives to correct a paint the LOCAL
    // ladder allowed: dispatcher B's slice still says Accepted while A already launched it; B stands it down → painted "Stood
    // down" → the server says "Cannot move a request from In-Progress to Cancelled". Without a rollback the row keeps saying
    // Stood down until some unrelated event refreshes the slice. SAVING PAUSED rolls the paint back as ORG_LOCKED does, and
    // the caller's toast has the server's words.
    it('the platform pause: a painted move is taken back by a refresh, and the caller gets the pause in the server words', async () => {
        await boot({ requests: [req('SR-1', { status: S.Submitted })] });
        hold('request:accept');
        api.subsets.requests = { requests: [req('SR-1', { status: S.Submitted })] };
        const words = 'Saving is paused for maintenance until 02:00 UTC. Nothing was saved.';
        const paused = Object.assign(new Error(words), { status: 403, code: 'PLATFORM_PAUSED' });

        let outcome: Promise<'ok' | Error> | undefined;
        await act(async () => { outcome = settle(h.requests.acceptRequest('SR-1', 5)); });
        expect(rows()).toBe('SR-1:Accepted');

        await release('request:accept', { refuse: true, error: paused });
        await expect(outcome).resolves.toMatchObject({ message: words, code: 'PLATFORM_PAUSED' });
        expect(api.fetched).toEqual(['requests']);
        expect(rows()).toBe('SR-1:Submitted');
    });

    it('a move the stale slice allowed but the server refused is taken back by a refresh, and the error still reaches the caller', async () => {
        await boot({ requests: [req('SR-1', { status: S.Accepted })] });
        hold('request:update_status');
        api.subsets.requests = { requests: [req('SR-1', { status: S.InProgress })] };   // the server's truth

        let outcome: Promise<'ok' | Error> | undefined;
        await act(async () => { outcome = settle(h.requests.updateRequestStatus('SR-1', S.Cancelled, undefined, undefined, 'No longer needed')); });
        expect(rows()).toBe('SR-1:Cancelled');             // painted: Accepted → Cancelled is on the local ladder

        await release('request:update_status', { refuse: true });
        await expect(outcome).resolves.toMatchObject({ message: /refused/ });
        expect(api.fetched).toEqual(['requests']);
        expect(rows()).toBe('SR-1:In-Progress');           // the server's row, not the painted one
    });

    it.each([
        ['acceptRequest', (r: ReturnType<typeof useRequests>) => r.acceptRequest('SR-1', 5), 'request:accept', S.Submitted, S.Accepted],
        ['triageRequest', (r: ReturnType<typeof useRequests>) => r.triageRequest('SR-1', 'n', 'High'), 'request:triage', S.Submitted, S.Triaged],
        ['refuseRequest', (r: ReturnType<typeof useRequests>) => r.refuseRequest('SR-1', 'Out of range'), 'request:refuse', S.Triaged, S.Refused],
        ['startMission', (r: ReturnType<typeof useRequests>) => r.startMission('SR-1'), 'request:start', S.Accepted, S.InProgress],
        ['dispatchMembers', (r: ReturnType<typeof useRequests>) => r.dispatchMembers('SR-1', [5]), 'request:dispatch_members', S.Triaged, S.Accepted],
        ['adminAcceptAndAssignRequest', (r: ReturnType<typeof useRequests>) => r.adminAcceptAndAssignRequest('SR-1', 5, 'go'), 'request:admin_accept', S.Submitted, S.Accepted],
        ['completeRequest', (r: ReturnType<typeof useRequests>) => r.completeRequest('SR-1', { outcome: S.Success }, 5), 'request:complete', S.InProgress, S.Success],
    ] as Array<[string, (r: ReturnType<typeof useRequests>) => Promise<void>, string, ServiceRequestStatus, ServiceRequestStatus]>)(
        '%s paints the move it will make and rolls it back through a refresh when the server refuses',
        async (_name, call, action, from, painted) => {
            await boot({ requests: [req('SR-1', { status: from })] });
            hold(action);
            api.subsets.requests = { requests: [req('SR-1', { status: from })] };

            let outcome: Promise<'ok' | Error> | undefined;
            await act(async () => { outcome = settle(call(h.requests)); });
            expect(rows()).toBe(`SR-1:${painted}`);

            await release(action, { refuse: true });
            await expect(outcome).resolves.toMatchObject({ message: /refused/ });
            expect(api.fetched).toEqual(['requests']);
            expect(rows()).toBe(`SR-1:${from}`);
        },
    );

    it('dispatchMembers paints nothing for a pure clear, nor on a row a crew already holds', async () => {
        await boot({ requests: [req('SR-1', { status: S.Triaged }), req('SR-2', { status: S.InProgress })] });
        hold('request:dispatch_members');
        await act(async () => { void settle(h.requests.dispatchMembers('SR-1', [])); });
        await act(async () => { void settle(h.requests.dispatchMembers('SR-2', [5])); });
        expect(rows()).toBe('SR-1:Triaged,SR-2:In-Progress');
        await release('request:dispatch_members', { refuse: true });
    });

    it('an illegal move stays unpainted even while the server is still deciding', async () => {
        await boot({ requests: [req('SR-1', { status: S.Accepted })] });
        hold('request:update_status');

        let done: Promise<void> | undefined;
        await act(async () => { done = h.requests.updateRequestStatus('SR-1', S.Triaged); }); // Accepted → Triaged is not on the ladder
        expect(rows()).toBe('SR-1:Accepted');

        await release('request:update_status');
        await act(async () => { await done; });
    });

    it('only the named row moves — a sibling in the same status is untouched', async () => {
        await boot({ requests: [req('SR-1'), req('SR-2')] });
        hold('request:update_status');

        let done: Promise<void> | undefined;
        await act(async () => { done = h.requests.updateRequestStatus('SR-2', S.Refused, undefined, undefined, 'Out of area'); });
        expect(rows()).toBe('SR-1:Submitted,SR-2:Refused');

        await release('request:update_status');
        await act(async () => { await done; });
    });

    it('completeRequest paints the report\'s outcome, and only from a stop that can close', async () => {
        await boot({ requests: [req('SR-1', { status: S.InProgress }), req('SR-2', { status: S.Submitted })] });
        hold('request:complete');

        let a: Promise<void> | undefined;
        let b: Promise<void> | undefined;
        await act(async () => { a = h.requests.completeRequest('SR-1', { outcome: 'Failed' }, 5); });
        expect(rows()).toBe('SR-1:Failed,SR-2:Submitted');   // the outcome, not a blanket Success
        await act(async () => { b = h.requests.completeRequest('SR-2', { outcome: 'Success' }, 5); });
        expect(rows()).toBe('SR-1:Failed,SR-2:Submitted');   // Submitted cannot close — nothing painted

        await release('request:complete');
        await act(async () => { await Promise.all([a, b]); });
    });
});

// ---------------------------------------------------------------------------
// 4. The rating ask, dismissed for good
// ---------------------------------------------------------------------------

describe('the bell\'s "Rate completed request" item honours the dismissal flag', () => {
    const mine = (over: Partial<HydratedServiceRequest> = {}) => req('SR-1', { clientId: 9, status: S.Success, rated: false, ...over });

    beforeEach(() => { auth.user = { id: 9, role: 'Client' }; auth.perms = ['request:rate']; });

    it('a completed, unrated, undismissed request of mine is owed work', async () => {
        await boot({ requests: [mine()] });
        expect(needs()).toBe('Rate completed request');
        expect(h.owed.openActionCount).toBe(1);
    });

    it('disappears the moment the ask is dismissed, and stays gone after the refresh', async () => {
        await boot({ requests: [mine()] });
        expect(needs()).toBe('Rate completed request');
        hold('request:dismiss_rating');
        api.rowsById['SR-1'] = mine({ ratingDismissedAt: iso(0) });

        let done: Promise<void> | undefined;
        await act(async () => { done = h.requests.dismissRatingAsk('SR-1'); });
        expect(needs()).toBe('');                          // painted first — the click empties the bell
        expect(h.requests.hydratedServiceRequests[0]?.ratingDismissedAt).toBeTypeOf('string');

        await release('request:dismiss_rating');
        await act(async () => { await done; });
        expect(api.rpc).toEqual([{ action: 'request:dismiss_rating', payload: { requestId: 'SR-1' } }]);
        expect(api.byId).toEqual(['SR-1']);
        expect(needs()).toBe('');
        expect(h.owed.openActionCount).toBe(0);
    });

    it('a request the server already marks dismissed never asks', async () => {
        await boot({ requests: [mine({ ratingDismissedAt: iso(-86_400_000) })] });
        expect(needs()).toBe('');
    });

    it('a rated request never asks either', async () => {
        await boot({ requests: [mine({ rated: true, clientRating: 4 })] });
        expect(needs()).toBe('');
    });

    it('somebody else\'s completed request is not my ask', async () => {
        await boot({ requests: [mine({ clientId: 4 })] });
        expect(needs()).toBe('');
    });

    it('a refused dismissal rolls the paint back — the ask returns and the caller hears why', async () => {
        await boot({ requests: [mine()] });
        hold('request:dismiss_rating');
        api.subsets.requests = { requests: [mine()] };

        let outcome: Promise<'ok' | Error> | undefined;
        await act(async () => { outcome = settle(h.requests.dismissRatingAsk('SR-1')); });
        expect(needs()).toBe('');                          // painted while the server decides

        await release('request:dismiss_rating', { refuse: true });
        await expect(outcome).resolves.toMatchObject({ message: /refused/ });

        expect(api.fetched).toEqual(['requests']);         // the rollback is a refresh
        expect(needs()).toBe('Rate completed request');
        expect(h.requests.hydratedServiceRequests[0]?.ratingDismissedAt).toBeUndefined();
    });
});
