// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// The rpc keepalive plumbing — a page-hide flush keeps its promise
// =============================================================================
// The Fetch spec terminates a document's in-flight fetches when it unloads unless the
// request asked to outlive it (`keepalive`). The dispatch console's pagehide / hidden-tab
// flush is exactly that case: the assignment its strip already called "assigned" must
// reach the server after the tab is gone. So the option threads, per call and opt-in:
//
//   apiService.rpc(action, payload, { keepalive: true })   → fetch(…, { keepalive: true })
//   DataCore.rpcAction(action, payload, opts)              → apiService.rpc(action, payload, opts)
//   RequestsContext.addResponder(requestId, userId, opts)  → rpcAction('request:add_responder', …, opts)
//   MembersContext.updateUserRecord(id, data, opts)        → rpcAction('admin:update_user', …, opts)
//
// and NEVER by default: keepalive bodies are capped in flight, so making every RPC keepalive
// would refuse the large ones. Only an explicit `true` turns it on.
//
// Two things are proved by RUNNING the real code, never by reading it:
//   1. apiService.rpc against a stubbed fetch: the init carries `keepalive: true` only when
//      asked, `false` otherwise, with the body, method and headers untouched.
//   2. The real DataCoreProvider + RequestsProvider + MembersProvider against a
//      recording apiService: each wrapper hands the option through untouched (and
//      `undefined` when the caller passed nothing), still chains its refresh, and
//      askResponder resolves to the server's `{ asked }`.

// ---------------------------------------------------------------------------
// 1. apiService.rpc → fetch
// ---------------------------------------------------------------------------

describe('apiService.rpc threads keepalive into fetch, opt-in only', () => {
    let apiService: typeof import('../services/apiService').default;
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(async () => {
        vi.resetModules();
        fetchMock = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { ok: 1 } }), {
            status: 200, headers: { 'content-type': 'application/json' },
        }));
        vi.stubGlobal('fetch', fetchMock);
        // The REAL service (part 2 below mocks the module for the providers): a fresh instance per case.
        apiService = (await vi.importActual<typeof import('../services/apiService')>('../services/apiService')).default;
    });
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const lastInit = (): RequestInit => fetchMock.mock.calls[0][1] as RequestInit;

    it('{ keepalive: true } ⇒ the fetch init carries keepalive: true, the request otherwise unchanged', async () => {
        const res = await apiService.rpc('request:add_responder', { requestId: 'SR-1', memberId: 3 }, { keepalive: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0][0]).toBe('/api/services');
        const init = lastInit();
        expect(init.keepalive).toBe(true);
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({ action: 'request:add_responder', payload: { requestId: 'SR-1', memberId: 3 } });
        expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
        // The envelope still comes back whole.
        expect(res).toEqual({ success: true, data: { ok: 1 } });
    });

    it('no option ⇒ keepalive: false (never the default)', async () => {
        await apiService.rpc('user:heartbeat', {});
        expect(lastInit().keepalive).toBe(false);
    });

    it('an empty option object, or keepalive: false, ⇒ false', async () => {
        await apiService.rpc('user:heartbeat', {}, {});
        expect(lastInit().keepalive).toBe(false);
        await apiService.rpc('user:heartbeat', {}, { keepalive: false });
        expect((fetchMock.mock.calls[1][1] as RequestInit).keepalive).toBe(false);
    });

    it('only an explicit boolean true turns it on — a truthy non-boolean does not', async () => {
        await apiService.rpc('user:heartbeat', {}, { keepalive: 'yes' as unknown as boolean });
        expect(lastInit().keepalive).toBe(false);
    });

    it('a refusal still throws with the server\'s message when sent with keepalive', async () => {
        fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ message: 'Already on the crew.' }), {
            status: 400, headers: { 'content-type': 'application/json' },
        }));
        await expect(apiService.rpc('request:add_responder', { requestId: 'SR-1', memberId: 3 }, { keepalive: true }))
            .rejects.toMatchObject({ message: 'Already on the crew.', status: 400 });
        expect(lastInit().keepalive).toBe(true);
    });
});

// ---------------------------------------------------------------------------
// 2. The wrappers hand it through untouched
// ---------------------------------------------------------------------------

const api = vi.hoisted(() => ({
    /** Every RPC, in order, WITH the third argument as the wrapper passed it. */
    calls: [] as Array<{ action: string; payload: unknown; opts: unknown }>,
    /** What each action answers with (the envelope's `data`). */
    answers: {} as Record<string, unknown>,
}));

vi.mock('../services/apiService', () => ({
    default: {
        rpc: async (action: string, payload: unknown, opts?: unknown) => {
            api.calls.push({ action, payload, opts });
            return { data: action in api.answers ? api.answers[action] : null };
        },
        getStateSubset: async () => ({}),
        getInitialState: async () => ({}),
    },
}));

vi.mock('../contexts/NotificationContext', () => ({
    useNotification: () => ({ addToast: () => {}, playSound: () => {} }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({ brandingConfig: {} }),
}));

const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');
const { RequestsProvider, useRequests } = await import('../contexts/RequestsContext');
const { MembersProvider, useMembers } = await import('../contexts/MembersContext');

type Handle = {
    core: ReturnType<typeof useDataCore>;
    requests: ReturnType<typeof useRequests>;
    members: ReturnType<typeof useMembers>;
};
let h: Handle;

/** Captured in an effect, not during render (react-hooks/globals). */
const Probe: React.FC = () => {
    const core = useDataCore();
    const requests = useRequests();
    const members = useMembers();
    React.useEffect(() => { h = { core, requests, members }; }, [core, requests, members]);
    return null;
};

const mount = () => {
    render(
        React.createElement(DataCoreProvider, null,
            React.createElement(RequestsProvider, null,
                React.createElement(MembersProvider, null, React.createElement(Probe)))),
    );
};

describe('the wrappers hand the option through untouched', () => {
    beforeEach(() => {
        api.calls = [];
        api.answers = {};
        mount();
    });
    afterEach(() => { cleanup(); });

    it('DataCore.rpcAction(action, payload, opts) → apiService.rpc(action, payload, opts); nothing ⇒ undefined', async () => {
        await act(async () => { await h.core.rpcAction('a:one', { p: 1 }, { keepalive: true }); });
        await act(async () => { await h.core.rpcAction('a:two', { p: 2 }); });
        expect(api.calls).toEqual([
            { action: 'a:one', payload: { p: 1 }, opts: { keepalive: true } },
            { action: 'a:two', payload: { p: 2 }, opts: undefined },
        ]);
    });

    it('RequestsContext.addResponder forwards the option and still chains the requests refresh', async () => {
        const refreshes: number[] = [];
        h.requests.registerRefreshRequests(() => { refreshes.push(1); });
        await act(async () => { await h.requests.addResponder('SR-1', 3, { keepalive: true }); });
        await act(async () => { await h.requests.addResponder('SR-1', 4); });
        expect(api.calls).toEqual([
            { action: 'request:add_responder', payload: { requestId: 'SR-1', memberId: 3 }, opts: { keepalive: true } },
            { action: 'request:add_responder', payload: { requestId: 'SR-1', memberId: 4 }, opts: undefined },
        ]);
        expect(refreshes).toHaveLength(2);
    });

    it('MembersContext.updateUserRecord forwards the option and still chains the main refresh', async () => {
        const refreshes: number[] = [];
        h.members.registerRefreshMainState(() => { refreshes.push(1); });
        await act(async () => { await h.members.updateUserRecord(4, { voiceChannelName: 'radio-ch1' }, { keepalive: true }); });
        await act(async () => { await h.members.updateUserRecord(5, { voiceChannelName: 'radio-ch2' }); });
        expect(api.calls).toEqual([
            { action: 'admin:update_user', payload: { targetUserId: 4, voiceChannelName: 'radio-ch1' }, opts: { keepalive: true } },
            { action: 'admin:update_user', payload: { targetUserId: 5, voiceChannelName: 'radio-ch2' }, opts: undefined },
        ]);
        expect(refreshes).toHaveLength(2);
    });

    it('askResponder resolves to the server\'s { asked } — false only when the server said so', async () => {
        const refreshes: number[] = [];
        h.requests.registerRefreshRequests(() => { refreshes.push(1); });

        api.answers['request:ask_responder'] = { asked: false };
        let res: { asked: boolean } | undefined;
        await act(async () => { res = await h.requests.askResponder('SR-1', 3); });
        expect(res).toEqual({ asked: false });

        api.answers['request:ask_responder'] = { asked: true };
        await act(async () => { res = await h.requests.askResponder('SR-1', 3); });
        expect(res).toEqual({ asked: true });

        // An answer with no flag (an older server) reads as asked: the write was not refused.
        delete api.answers['request:ask_responder'];
        await act(async () => { res = await h.requests.askResponder('SR-1', 3); });
        expect(res).toEqual({ asked: true });

        expect(api.calls.map(c => c.action)).toEqual(['request:ask_responder', 'request:ask_responder', 'request:ask_responder']);
        expect(api.calls[0].payload).toEqual({ requestId: 'SR-1', memberId: 3 });
        expect(refreshes).toHaveLength(3);
    });
});
