import React, { useEffect } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act, cleanup } from '@testing-library/react';

// =============================================================================
// A refused Discord-role mapping reaches the page that asked. MembersContext.updateRankMapping writes the
// mapping locally first, then asks the server. A refusal (the escalation guard on a set mapping, lib/db/users.ts
// assertCanAssignRole) used to be swallowed into the console, so the Discord page's card stayed silent while the
// mapping snapped back. It now runs the discord refresh that puts the saved mappings back AND re-throws, so the
// card says it in words; a saved mapping resolves only once that refresh has run.
// =============================================================================

type MembersApi = {
    updateRankMapping: (discordRoleId: string, rankId: string, roleId?: string) => Promise<void>;
    registerRefreshDiscord: (fn: () => Promise<void> | void) => () => void;
};

const h = vi.hoisted(() => ({
    core: {
        rpcAction: null as unknown as (action: string, payload?: unknown) => Promise<unknown>,
        registerSliceSetter: (_key: string, _fn: unknown) => () => undefined,
        touchMember: () => undefined,
    },
    rpc: [] as Array<{ action: string; payload: unknown }>,
    answer: null as null | (() => Promise<unknown>),
    api: null as MembersApi | null,
}));
h.core.rpcAction = async (action: string, payload?: unknown) => {
    h.rpc.push({ action, payload });
    return h.answer ? h.answer() : {};
};

vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => h.core }));

const { MembersProvider, useMembers } = await import('../contexts/MembersContext');

function Probe({ onApi }: { onApi: (api: MembersApi) => void }) {
    const api = useMembers() as unknown as MembersApi;
    useEffect(() => { onApi(api); }, [api, onApi]);
    return null;
}

function mount(refresh: () => Promise<void>) {
    render(<MembersProvider><Probe onApi={(api) => { h.api = api; }} /></MembersProvider>);
    act(() => { h.api!.registerRefreshDiscord(refresh); });
}

afterEach(() => {
    cleanup();
    h.rpc = [];
    h.answer = null;
    h.api = null;
});

describe('updateRankMapping — a refusal reaches the page that asked', () => {
    it('re-throws the server\'s refusal, after the refresh that puts the saved mapping back', async () => {
        const order: string[] = [];
        mount(async () => { order.push('refresh'); });
        h.answer = async () => { throw new Error('Forbidden: cannot assign a role with higher privileges than your own'); };
        let caught: unknown = null;
        await act(async () => {
            await h.api!.updateRankMapping('201000000000000001', '31', '6').catch((e: unknown) => { caught = e; });
        });
        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toMatch(/higher privileges than your own/);
        expect(order).toEqual(['refresh']);
        expect(h.rpc).toEqual([{ action: 'admin:update_rank_mapping', payload: { discordRoleId: '201000000000000001', rankId: '31', roleId: '6' } }]);
    });

    it('a saved mapping resolves only once the refresh has run', async () => {
        const order: string[] = [];
        // A refresh that takes a turn of the event loop, as a real read does: the save waits for it.
        mount(async () => { await new Promise<void>((r) => { setTimeout(r, 0); }); order.push('refresh'); });
        await act(async () => {
            await h.api!.updateRankMapping('201000000000000002', '33');
            order.push('resolved');
        });
        expect(order).toEqual(['refresh', 'resolved']);
    });
});
