// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderHook, act, cleanup } from '@testing-library/react';

// =============================================================================
// The client slice: useConfig().releaseBriefing / refreshReleaseBriefing / ackRelease
// =============================================================================
// The boot bundle carries `releaseBriefing` only while there is something to show, so the slice
// is SET when the key is present and never cleared by a payload without it (the platformNotices
// rule). The lazy read (Help's path) is the `release_notices` subset. The ack is the
// `user:ack_release` RPC naming the line the tab shows; on `acked` the slice flips to seen in
// place — NO boot refetch (every member re-downloading the whole bundle on release day for one
// flag is waste); on a refusal the briefing is re-read. The payloads are replayed through the
// same registered slice setters the real DataCore fan-out calls.

const h = vi.hoisted(() => ({
    setters: new Map<string, (data: any) => void>(),
    rpcCalls: [] as Array<{ action: string; payload: unknown }>,
    rpcAnswer: null as unknown,
    subsetCalls: [] as string[],
    subsetAnswer: null as unknown,
    /** When set, the subset read waits on this promise and answers what it resolves to. */
    subsetDeferred: null as null | Promise<unknown>,
    bootCalls: 0,
}));

vi.mock('../contexts/DataCoreContext', () => ({
    useDataCore: () => ({
        rpcAction: async (action: string, payload: unknown) => { h.rpcCalls.push({ action, payload }); return h.rpcAnswer; },
        registerSliceSetter: (key: string, setter: (data: any) => void) => {
            h.setters.set(key, setter);
            return () => { h.setters.delete(key); };
        },
    }),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.subsetCalls.push(subset);
            return h.subsetDeferred ? h.subsetDeferred : h.subsetAnswer;
        },
        getInitialState: async () => { h.bootCalls++; return {}; },
    },
}));

const { ConfigProvider, useConfig } = await import('../contexts/ConfigContext');

const apply = (data: unknown) => { for (const s of h.setters.values()) s(data); };
const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(ConfigProvider, null, children);

const N1 = { id: 'n-1', module: 'duty', title: 'T', body: 'B', link: null, linkLabel: null, owed: false, subject: null, writtenAt: '2026-09-23T10:00:00Z' };
const BRIEFING = { version: '16.0', seen: false, notices: [N1] };

beforeEach(() => {
    h.setters.clear();
    h.rpcCalls = [];
    h.rpcAnswer = null;
    h.subsetCalls = [];
    h.subsetAnswer = null;
    h.subsetDeferred = null;
    h.bootCalls = 0;
});
afterEach(cleanup);

describe('the slice from the boot payload', () => {
    it('starts null, is set when the key is present, and is never cleared by a payload without it', () => {
        const { result } = renderHook(() => useConfig().releaseBriefing, { wrapper });
        expect(result.current).toBeNull();

        act(() => apply({ config: { buildVersion: '16.0.0-dev' }, currentUser: { id: 8 }, releaseBriefing: BRIEFING }));
        expect(result.current).toEqual(BRIEFING);

        // A `main` refetch (no key) leaves it alone.
        act(() => apply({ users: [], buildVersion: '16.0.0-dev' }));
        expect(result.current).toEqual(BRIEFING);
    });

    it('a payload whose key is not a briefing does not overwrite it', () => {
        const { result } = renderHook(() => useConfig().releaseBriefing, { wrapper });
        act(() => apply({ releaseBriefing: BRIEFING }));
        act(() => apply({ releaseBriefing: 'junk' }));
        act(() => apply({ releaseBriefing: { version: '16.0' } }));
        act(() => apply({ releaseBriefing: null }));
        expect(result.current).toEqual(BRIEFING);
    });
});

describe('refreshReleaseBriefing — the lazy read', () => {
    it('reads the release_notices subset and sets the slice', async () => {
        h.subsetAnswer = { version: '16.0', seen: true, notices: [N1] };
        const { result } = renderHook(() => useConfig(), { wrapper });
        await act(async () => { await result.current.refreshReleaseBriefing(); });
        expect(h.subsetCalls).toEqual(['release_notices']);
        expect(result.current.releaseBriefing).toEqual({ version: '16.0', seen: true, notices: [N1] });
    });
});

describe('ackRelease', () => {
    it('sends the line the tab shows, and on `acked` flips seen in place — no boot refetch, no subset read', async () => {
        h.rpcAnswer = { acked: true, version: '16.0' };
        const { result } = renderHook(() => useConfig(), { wrapper });
        act(() => apply({ releaseBriefing: BRIEFING }));
        await act(async () => { await result.current.ackRelease(); });
        expect(h.rpcCalls).toEqual([{ action: 'user:ack_release', payload: { version: '16.0' } }]);
        expect(result.current.releaseBriefing).toEqual({ ...BRIEFING, seen: true });
        expect(h.bootCalls).toBe(0);
        expect(h.subsetCalls).toEqual([]);
    });

    it('on a refusal (a tab from another line) re-reads the briefing instead of marking it seen', async () => {
        h.rpcAnswer = { acked: false, version: '16.1' };
        h.subsetAnswer = { version: '16.1', seen: false, notices: [] };
        const { result } = renderHook(() => useConfig(), { wrapper });
        act(() => apply({ releaseBriefing: BRIEFING }));
        await act(async () => { await result.current.ackRelease(); });
        expect(h.subsetCalls).toEqual(['release_notices']);
        expect(result.current.releaseBriefing).toEqual({ version: '16.1', seen: false, notices: [] });
        expect(h.bootCalls).toBe(0);
    });

    it('a refresh already in flight when the ack succeeds cannot flip `seen` back (monotonic within a line)', async () => {
        h.rpcAnswer = { acked: true, version: '16.0' };
        let answerRefresh: (v: unknown) => void = () => undefined;
        h.subsetDeferred = new Promise((resolve) => { answerRefresh = resolve; });
        const { result } = renderHook(() => useConfig(), { wrapper });
        act(() => apply({ releaseBriefing: BRIEFING }));

        // Help mounts and asks; the server read the row BEFORE the ack, so it will say unseen.
        let refreshing: Promise<void> = Promise.resolve();
        act(() => { refreshing = result.current.refreshReleaseBriefing(); });
        // The member dismisses the briefing; the ack lands first.
        await act(async () => { await result.current.ackRelease(); });
        expect(result.current.releaseBriefing?.seen).toBe(true);

        // The stale refresh lands now.
        const N2 = { ...N1, id: 'n-2' };
        await act(async () => { answerRefresh({ version: '16.0', seen: false, notices: [N1, N2] }); await refreshing; });
        expect(result.current.releaseBriefing).toEqual({ version: '16.0', seen: true, notices: [N1, N2] });
    });

    it('a boot payload for the same line that lands after the ack cannot flip `seen` back either', async () => {
        h.rpcAnswer = { acked: true, version: '16.0' };
        const { result } = renderHook(() => useConfig(), { wrapper });
        act(() => apply({ releaseBriefing: BRIEFING }));
        await act(async () => { await result.current.ackRelease(); });
        act(() => apply({ releaseBriefing: { ...BRIEFING } }));
        expect(result.current.releaseBriefing).toEqual({ ...BRIEFING, seen: true });
    });

    it('a payload for ANOTHER line is taken as it comes — seen is per line', async () => {
        h.rpcAnswer = { acked: true, version: '16.0' };
        h.subsetAnswer = { version: '16.1', seen: false, notices: [N1] };
        const { result } = renderHook(() => useConfig(), { wrapper });
        act(() => apply({ releaseBriefing: BRIEFING }));
        await act(async () => { await result.current.ackRelease(); });
        await act(async () => { await result.current.refreshReleaseBriefing(); });
        expect(result.current.releaseBriefing).toEqual({ version: '16.1', seen: false, notices: [N1] });
    });

    it('before any ack, an unseen refresh replaces an unseen slice as it comes', async () => {
        h.subsetAnswer = { version: '16.0', seen: false, notices: [] };
        const { result } = renderHook(() => useConfig(), { wrapper });
        act(() => apply({ releaseBriefing: BRIEFING }));
        await act(async () => { await result.current.refreshReleaseBriefing(); });
        expect(result.current.releaseBriefing).toEqual({ version: '16.0', seen: false, notices: [] });
    });

    it('with nothing loaded, asks the server to ack its own line and leaves the slice null', async () => {
        h.rpcAnswer = { acked: true, version: '16.0' };
        const { result } = renderHook(() => useConfig(), { wrapper });
        await act(async () => { await result.current.ackRelease(); });
        expect(h.rpcCalls).toEqual([{ action: 'user:ack_release', payload: { version: undefined } }]);
        expect(result.current.releaseBriefing).toBeNull();
    });
});
