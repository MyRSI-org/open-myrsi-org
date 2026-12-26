import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';
import type { CommsNetsEditorData } from '../types';

// =============================================================================
// The comms half of contexts/DataContext.tsx (the `comms_nets` subset and the comms writers),
// asserted by RUNNING the provider's registered fetcher and its context, with every feature
// context stubbed (the tests/placesFetch.test.tsx harness).
//   - the list is refreshed by a realtime (non-forced) signal ONLY while a nets editor holds
//     a watch — loaded-once is not enough; a release stops it.
//   - the answer lands through landCommsNets; a failure before any list is the error state, and
//     after one the list stays and says it may be stale (a garbage answer counts as a failure);
//   - An order is ALWAYS the list form `comms:move { targetUserIds, roomName }` with the caller's RPC
//     options (the page-hide keepalive); its answer is landed (parseMoveResults) and handed back, and
//     nothing is re-read. An answer it cannot land is an error, never "nobody moved". The all-stations
//     reach and call land the same way.
//   - every writer names its action and re-reads what it changed: an overlay-only edit the nets,
//     anything that touches radio_channels (create, rename, reorder, delete) the nets AND `main`;
//     the start net goes through admin:update_radio_config's writer, then the nets.

const allStubs = new Map<string, Record<string, ReturnType<typeof vi.fn>>>();

const stub = () => {
    const cache: Record<string, ReturnType<typeof vi.fn>> = {};
    return new Proxy(cache, {
        get(target, prop: string) {
            if (prop === 'then' || typeof prop === 'symbol') return undefined;
            if (!(prop in target)) target[prop] = vi.fn();
            return target[prop];
        },
    });
};

for (const ctx of [
    'MembersContext', 'ConfigContext', 'OperationsContext', 'IntelContext', 'HRContext',
    'WarehouseContext', 'FleetContext',
    'GovernmentContext', 'RequestsContext', 'AnnouncementsContext', 'FinancesContext',
    'QuartermasterContext',
]) {
    const hook = 'use' + ctx.replace('Context', '');
    const s = stub();
    allStubs.set(ctx, s);
    vi.doMock(`../contexts/${ctx}`, () => ({ [hook]: () => s }));
}

const core = vi.hoisted(() => ({
    fetchDataSubset: null as null | ((subset: string, options?: { force?: boolean }) => Promise<void>),
    rpcAction: vi.fn(async (_action: string, _payload?: unknown, _opts?: unknown): Promise<unknown> => ({})),
}));

vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        rpcAction: core.rpcAction,
        simpleAction: vi.fn(async () => ({})),
        notifyDbConnected: vi.fn(async () => {}),
        registerFetchDataSubset: (fn: typeof core.fetchDataSubset) => { core.fetchDataSubset = fn; },
        registerEntityPatcher: vi.fn(),
        registerFeatureFlags: vi.fn(),
        registerViewPermissions: vi.fn(),
        registerSubsetFetcher: () => () => {},
        registerSliceSetter: () => () => {},
        applyStateData: vi.fn(),
        realtimeRefetch: vi.fn(),
        retryRead: vi.fn(() => false),
        readLanded: vi.fn(),
        registerSessionCheck: () => {},
    }),
}));

const api = vi.hoisted(() => ({
    reads: [] as Array<{ subset: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }>,
}));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async () => ({ data: null }),
        getStateSubset: (subset: string) => new Promise((resolve, reject) => { api.reads.push({ subset, resolve, reject }); }),
        getInitialState: () => new Promise(() => {}),
        getPlaces: () => new Promise(() => {}),
    },
}));

const { DataProvider, useCommsNets } = await import('../contexts/DataContext');

let comms: ReturnType<typeof useCommsNets>;
const Probe: React.FC = () => {
    const value = useCommsNets();
    React.useEffect(() => { comms = value; }, [value]);
    return null;
};

const LIST: CommsNetsEditorData = {
    nets: [{
        key: 'channel:dispatch', scope: 'standing', carrier: 'livekit', name: 'Dispatch', legacyName: null, purpose: null,
        frequency: null, callsign: null, address: null, port: null, url: null, discordChannelId: null, sortOrder: 10,
        isStartNet: true, channelSlug: 'dispatch', access: { hear: [], speak: [] },
    }],
    meta: { cap: 1000, returned: 1, saturated: false, oldestIncludedAt: null },
    permissionChoices: ['operations:view', 'radio:manage'],
};

const readsOf = (subset: string) => api.reads.filter(r => r.subset === subset);
const lastRead = (subset: string) => {
    const r = readsOf(subset).at(-1);
    if (!r) throw new Error(`no read of ${subset}`);
    return r;
};
const later = () => vi.setSystemTime(Date.now() + 5_000);

function boot() {
    render(<DataProvider><Probe /></DataProvider>);
    const fetchDataSubset = core.fetchDataSubset;
    expect(fetchDataSubset, 'DataContext must register its fetcher').toBeTypeOf('function');
    return fetchDataSubset as NonNullable<typeof core.fetchDataSubset>;
}

beforeEach(() => {
    core.fetchDataSubset = null;
    api.reads = [];
    vi.clearAllMocks();
    core.rpcAction.mockImplementation(async () => ({}));
    allStubs.get('ConfigContext')?.updateRadioConfig.mockImplementation(async () => {});
    vi.useFakeTimers({ shouldAdvanceTime: true });
});
afterEach(() => { vi.useRealTimers(); cleanup(); });

describe('fetchDataSubset("comms_nets") — only while an editor is on screen', () => {
    it('a realtime signal reads nothing until a watch is held, reads while it is, and nothing once it is released', async () => {
        const fetchDataSubset = boot();
        await act(async () => { void fetchDataSubset('comms_nets'); });
        expect(readsOf('comms_nets')).toHaveLength(0);

        let release: () => void = () => undefined;
        await act(async () => { release = comms.watchCommsNets(); });
        expect(readsOf('comms_nets')).toHaveLength(1);
        await act(async () => { lastRead('comms_nets').resolve({ commsNets: LIST }); });
        expect(comms.commsNetsStatus).toBe('ready');
        expect(comms.commsNets?.nets.map(n => n.key)).toEqual(['channel:dispatch']);
        // The "A permission" preset's names ride the same read (never the roles slice).
        expect(comms.commsNets?.permissionChoices).toEqual(['operations:view', 'radio:manage']);

        later();
        await act(async () => { void fetchDataSubset('comms_nets'); });
        expect(readsOf('comms_nets')).toHaveLength(2);
        await act(async () => { lastRead('comms_nets').resolve({ commsNets: LIST }); });

        // The editor left. The list was loaded, but nobody is looking: no read.
        act(() => { release(); });
        later();
        await act(async () => { void fetchDataSubset('comms_nets'); });
        expect(readsOf('comms_nets')).toHaveLength(2);

        // A forced read (a write's refresh) still goes.
        await act(async () => { void fetchDataSubset('comms_nets', { force: true }); });
        expect(readsOf('comms_nets')).toHaveLength(3);
    });

    it('two editors: the reads stop only when the last one leaves', async () => {
        const fetchDataSubset = boot();
        let a: () => void = () => undefined;
        let b: () => void = () => undefined;
        await act(async () => { a = comms.watchCommsNets(); b = comms.watchCommsNets(); });
        await act(async () => { for (const r of readsOf('comms_nets')) r.resolve({ commsNets: LIST }); });
        const before = readsOf('comms_nets').length;
        act(() => { a(); a(); }); // a release is idempotent: a second call does not free the other watch
        later();
        await act(async () => { void fetchDataSubset('comms_nets'); });
        expect(readsOf('comms_nets')).toHaveLength(before + 1);
        await act(async () => { lastRead('comms_nets').resolve({ commsNets: LIST }); });
        act(() => { b(); });
        later();
        await act(async () => { void fetchDataSubset('comms_nets'); });
        expect(readsOf('comms_nets')).toHaveLength(before + 1);
    });
});

describe('landing the list', () => {
    it('error before the first list; after one, the list stays and says it may be stale', async () => {
        boot();
        await act(async () => { comms.watchCommsNets(); });
        expect(comms.commsNetsStatus).toBe('loading');
        await act(async () => { lastRead('comms_nets').reject(new Error('down')); });
        expect(comms.commsNetsStatus).toBe('error');
        expect(comms.commsNets).toBeNull();

        await act(async () => { void comms.refreshCommsNets(); });
        await act(async () => { lastRead('comms_nets').resolve({ commsNets: LIST }); });
        expect(comms.commsNetsStatus).toBe('ready');
        expect(comms.commsNetsRefreshFailed).toBe(false);

        await act(async () => { void comms.refreshCommsNets(); });
        await act(async () => { lastRead('comms_nets').reject(new Error('down')); });
        expect(comms.commsNetsStatus).toBe('ready');
        expect(comms.commsNets?.nets).toHaveLength(1);
        expect(comms.commsNetsRefreshFailed).toBe(true);

        await act(async () => { void comms.refreshCommsNets(); });
        await act(async () => { lastRead('comms_nets').resolve({ commsNets: LIST }); });
        expect(comms.commsNetsRefreshFailed).toBe(false);

        // An answer that is not a nets list is a failure, never an empty list.
        await act(async () => { void comms.refreshCommsNets(); });
        await act(async () => { lastRead('comms_nets').resolve({ something: 'else' }); });
        expect(comms.commsNets?.nets).toHaveLength(1);
        expect(comms.commsNetsRefreshFailed).toBe(true);
    });
});

describe('the writers', () => {
    const settle = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };

    const MOVE_ID = '0f0f0f0f-0000-4000-8000-0000000000aa';
    const MOVE_ID_2 = '0f0f0f0f-0000-4000-8000-0000000000bb';
    const EXPIRES = '2026-10-03T12:02:00.000Z';

    it('moveManyToNet is ONE order, the list form, with the caller\'s options; its answer lands and nothing is re-read', async () => {
        boot();
        core.rpcAction.mockResolvedValueOnce([
            { targetUserId: 7, outcome: 'moved', moveId: MOVE_ID, expiresAt: EXPIRES, extra: 'dropped' },
            { targetUserId: 8, outcome: 'refused' },
        ]);
        let results: unknown = null;
        await act(async () => { results = await comms.moveManyToNet([7, 8], 'radio-ch2', { keepalive: true }); });
        await settle();
        expect(core.rpcAction).toHaveBeenCalledTimes(1);
        expect(core.rpcAction).toHaveBeenCalledWith('comms:move', { targetUserIds: [7, 8], roomName: 'radio-ch2' }, { keepalive: true });
        expect(results).toEqual([
            { targetUserId: 7, outcome: 'moved', moveId: MOVE_ID, expiresAt: EXPIRES },
            { targetUserId: 8, outcome: 'refused' },
        ]);
        expect(api.reads).toEqual([]);
    });

    it('moveToNet is the same order for one member, and answers with their result', async () => {
        boot();
        core.rpcAction.mockResolvedValueOnce([{ targetUserId: 7, outcome: 'asked', moveId: MOVE_ID_2, expiresAt: EXPIRES }]);
        let result: unknown = null;
        await act(async () => { result = await comms.moveToNet(7, 'radio-ch2'); });
        expect(core.rpcAction).toHaveBeenCalledWith('comms:move', { targetUserIds: [7], roomName: 'radio-ch2' }, undefined);
        expect(result).toEqual({ targetUserId: 7, outcome: 'asked', moveId: MOVE_ID_2, expiresAt: EXPIRES });
    });

    it.each([
        ['the pre-step-3 answer (nothing)', undefined],
        ['a result with no outcome', [{ targetUserId: 7 }]],
        ['two results for one member', [{ targetUserId: 7, outcome: 'refused' }, { targetUserId: 7, outcome: 'refused' }]],
    ])('%s is an error, never read as nobody moved', async (_label, answer) => {
        boot();
        core.rpcAction.mockResolvedValueOnce(answer);
        let caught: unknown = null;
        await act(async () => { await comms.moveManyToNet([7], 'radio-ch2').catch((e: unknown) => { caught = e; }); });
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toBe('MyRSI sent an answer this page could not read. Reload the page.');
        // The order went and was answered: the error says so by its code, so no screen reads it as "not moved".
        expect((caught as { code?: unknown }).code).toBe('ANSWER_UNREADABLE');
    });

    it('a refused order rejects to the caller with the server\'s error, and re-reads nothing', async () => {
        boot();
        const refusal = Object.assign(new Error("Members join an operation's net from the operation, so they were not moved."), { code: 'MOVE_REFUSED' });
        core.rpcAction.mockRejectedValueOnce(refusal);
        let caught: unknown = null;
        await act(async () => { await comms.moveManyToNet([7], 'radio-ch2').catch((e: unknown) => { caught = e; }); });
        expect(caught).toBe(refusal);
        expect(api.reads).toEqual([]);
    });

    it('callReach is comms:call_reach { roomName } and answers the count; callNet is comms:call { roomName, body } and answers what it reached', async () => {
        boot();
        core.rpcAction.mockResolvedValueOnce({ onNet: 4 });
        let onNet: unknown = null;
        await act(async () => { onNet = await comms.callReach('radio-unit-7'); });
        expect(core.rpcAction).toHaveBeenLastCalledWith('comms:call_reach', { roomName: 'radio-unit-7' });
        expect(onNet).toBe(4);
        core.rpcAction.mockResolvedValueOnce({ callId: MOVE_ID, reached: 3 });
        let call: unknown = null;
        await act(async () => { call = await comms.callNet('radio-unit-7', 'Regroup at Lorville'); });
        expect(core.rpcAction).toHaveBeenLastCalledWith('comms:call', { roomName: 'radio-unit-7', body: 'Regroup at Lorville' });
        // Bot C: the answer always carries the Discord post keys, null when nothing was posted in a channel.
        expect(call).toEqual({ callId: MOVE_ID, reached: 3, discordChannelId: null, discordChannelName: null });
        expect(api.reads).toEqual([]);
        // An answer that is not a count is an error, never zero.
        core.rpcAction.mockResolvedValueOnce({ onNet: -1 });
        let caught: unknown = null;
        await act(async () => { await comms.callReach('radio-unit-7').catch((e: unknown) => { caught = e; }); });
        expect(caught).toBeInstanceOf(Error);
        expect((caught as { code?: unknown }).code).toBe('ANSWER_UNREADABLE');
        // A call MyRSI answered unreadably went: the same coded error, never "not sent".
        core.rpcAction.mockResolvedValueOnce({ callId: 'not-a-uuid', reached: 3 });
        caught = null;
        await act(async () => { await comms.callNet('radio-unit-7', 'Regroup').catch((e: unknown) => { caught = e; }); });
        expect((caught as { code?: unknown; message?: unknown }).code).toBe('ANSWER_UNREADABLE');
        expect((caught as Error).message).toBe('MyRSI sent an answer this page could not read. Reload the page.');
    });

    it.each([
        ['createCommsNet', 'comms:create_net', { name: 'Rescue 1', carrier: 'livekit' }, ['comms_nets', 'main']],
        ['updateCommsNet', 'comms:update_net', { key: 'channel:tac-1', patch: { purpose: 'Pickup' } }, ['comms_nets']],
        ['updateCommsNet', 'comms:update_net', { key: 'channel:tac-1', patch: { name: 'Tac One' } }, ['comms_nets', 'main']],
        ['reorderCommsNets', 'comms:reorder_nets', { keys: ['channel:tac-1', 'channel:dispatch'] }, ['comms_nets', 'main']],
        ['deleteCommsNet', 'comms:delete_net', { key: 'channel:tac-1' }, ['comms_nets', 'main']],
        ['setCommsNetAccess', 'comms:set_net_access', { key: 'unit:7', mode: 'hear', rules: [{ preset: 'on_duty' }], baseRuleKeys: ['everyone|||'] }, ['comms_nets']],
    ] as const)('%s sends %s and re-reads %j', async (writer, action, payload, subsets) => {
        boot();
        const fn = comms[writer] as (p: unknown) => Promise<void>;
        await act(async () => { void fn(payload); });
        await settle();
        expect(core.rpcAction).toHaveBeenCalledTimes(1);
        expect(core.rpcAction).toHaveBeenCalledWith(action, payload);
        expect([...new Set(api.reads.map(r => r.subset))].sort()).toEqual([...subsets].sort());
    });

    it('a list refused STALE_LIST re-reads the nets BEFORE the refusal reaches the caller, and still rejects with it', async () => {
        boot();
        const words = 'Someone changed this list while you had it open. Reload it and try again.';
        const stale = Object.assign(new Error(`${words} (ref: r-1)`), { code: 'STALE_LIST', body: { message: words } });
        core.rpcAction.mockRejectedValueOnce(stale);
        let caught: unknown = null;
        let settled = false;
        await act(async () => {
            void comms.setCommsNetAccess({ key: 'unit:7', mode: 'hear', rules: [], baseRuleKeys: ['everyone|||'] })
                .catch((e: unknown) => { caught = e; })
                .finally(() => { settled = true; });
        });
        await settle();
        expect(readsOf('comms_nets')).toHaveLength(1);
        expect(settled).toBe(false);
        await act(async () => { lastRead('comms_nets').resolve({ commsNets: LIST }); });
        await settle();
        expect(settled).toBe(true);
        expect(caught).toBe(stale);
        expect(comms.commsNets?.nets.map(n => n.key)).toEqual(['channel:dispatch']);
    });

    it('a failed re-read never replaces the STALE_LIST refusal', async () => {
        boot();
        const stale = Object.assign(new Error('stale'), { code: 'STALE_LIST', body: { message: 'stale' } });
        core.rpcAction.mockRejectedValueOnce(stale);
        let caught: unknown = null;
        await act(async () => { void comms.setCommsNetAccess({ key: 'unit:7', mode: 'hear', rules: [], baseRuleKeys: [] }).catch((e: unknown) => { caught = e; }); });
        await settle();
        await act(async () => { lastRead('comms_nets').reject(new Error('down')); });
        await settle();
        expect(caught).toBe(stale);
    });

    it('any other refusal of a list re-reads nothing', async () => {
        boot();
        core.rpcAction.mockRejectedValueOnce(Object.assign(new Error('No.'), { code: 'SOMETHING_ELSE' }));
        let caught: unknown = null;
        await act(async () => { await comms.setCommsNetAccess({ key: 'unit:7', mode: 'hear', rules: [], baseRuleKeys: [] }).catch((e: unknown) => { caught = e; }); });
        expect(caught).toBeInstanceOf(Error);
        expect(readsOf('comms_nets')).toHaveLength(0);
    });

    it('createCommsNet answers whether the net\'s details were saved: only an explicit false says not', async () => {
        boot();
        const create = async (answer: unknown) => {
            core.rpcAction.mockResolvedValueOnce(answer);
            let result: { detailsSaved: boolean } | null = null;
            await act(async () => { void comms.createCommsNet({ name: 'Rescue 1', carrier: 'livekit' }).then((r) => { result = r; }); });
            await settle();
            for (const r of api.reads.splice(0)) r.resolve(r.subset === 'comms_nets' ? { commsNets: LIST } : {});
            await settle();
            return result;
        };
        expect(await create({ key: 'channel:rescue-1', channelSlug: 'rescue-1', detailsSaved: false })).toEqual({ detailsSaved: false });
        expect(await create({ key: 'channel:rescue-2', channelSlug: 'rescue-2', detailsSaved: true })).toEqual({ detailsSaved: true });
        expect(await create({ key: 'channel:rescue-3', channelSlug: 'rescue-3' })).toEqual({ detailsSaved: true });
        expect(await create(undefined)).toEqual({ detailsSaved: true });
    });

    it('setStartNet writes radioConfig.channelName through the config writer, then re-reads the nets', async () => {
        boot();
        await act(async () => { void comms.setStartNet('tac-1'); });
        await settle();
        expect(allStubs.get('ConfigContext')?.updateRadioConfig).toHaveBeenCalledWith({ channelName: 'tac-1' });
        expect(readsOf('comms_nets')).toHaveLength(1);
        expect(core.rpcAction).not.toHaveBeenCalled();
    });
});
