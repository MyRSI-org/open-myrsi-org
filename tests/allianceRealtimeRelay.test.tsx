import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';

// =============================================================================
// The Alliances relay: the real DataCoreProvider against a fake realtime client (the harness of
// tests/memberRecordRealtime.test.tsx), its real `alliance_update` and `diplomacy_update` handlers fired. Each becomes
// `app:realtime:alliances-update` for the v16 screens' strict reads, carrying the signal's kind word (a string of 16
// characters or fewer) and nothing else of the payload: never an id, a name or a body. Anything else is `{}`, which every
// read hears; a flood is coalesced to one trailing `{}`.
// =============================================================================

interface FakeChannel {
    name: string;
    handlers: Map<string, (payload: unknown) => void>;
    on(kind: string, filter: { event?: string }, cb: (payload: unknown) => void): FakeChannel;
    subscribe(cb?: (status: string) => void): FakeChannel;
}

const rt = vi.hoisted(() => ({ channels: [] as unknown[] }));

vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), rt));
vi.mock('../services/apiService', () => ({
    default: { rpc: async () => ({ data: null }), getStateSubset: async () => ({}), getInitialState: async () => ({}) },
}));

const { DataCoreProvider, useDataCore, STAFF_JOIN_PERMS } = await import('../contexts/DataCoreContext');
const { ALLIANCES_UPDATE_EVENT } = await import('../components/views/alliances/shared/useAllianceRead');

let core: ReturnType<typeof useDataCore>;
const Probe: React.FC = () => {
    const value = useDataCore();
    React.useEffect(() => { core = value; }, [value]);
    return null;
};

const heard: unknown[] = [];
const listen = (e: Event) => { heard.push((e as CustomEvent).detail); };

/** The handler for an event, on whichever of the org's channels carries it (alliance and diplomacy are staff events). */
const handlerOf = (event: string) => {
    const ch = (rt.channels as FakeChannel[]).filter((c) => c.handlers.has(event)).at(-1);
    const h = ch?.handlers.get(event);
    expect(h, `no ${event} handler`).toBeTypeOf('function');
    return h!;
};
async function fire(event: 'alliance_update' | 'diplomacy_update', payload: unknown) {
    await act(async () => { await handlerOf(event)({ payload }); });
}
/** Past the relay's cooldown window, so the next signal is a first one again (and any trailing one has run). */
const cool = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(11_000); }); };

async function boot() {
    render(<DataCoreProvider><Probe /></DataCoreProvider>);
    await act(async () => {
        core.registerFetchDataSubset(async () => undefined);
        core.registerViewPermissions([...STAFF_JOIN_PERMS], true, 1);
        core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
        await core.notifyDbConnected('org-1');
    });
}

beforeEach(() => {
    rt.channels = [];
    heard.length = 0;
    _resetRealtimeHealth();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    window.addEventListener(ALLIANCES_UPDATE_EVENT, listen);
});
afterEach(() => {
    window.removeEventListener(ALLIANCES_UPDATE_EVENT, listen);
    vi.useRealTimers();
    cleanup();
});

describe('the relay carries the kind word and nothing else', () => {
    it('alliance_update: the kind alone, never the alliance id or anything riding with it', async () => {
        await boot();
        await fire('alliance_update', { allianceId: 'a1b2', kind: 'request', orgName: 'Crimson Vanguard', organizationId: 'org-2' });
        expect(heard).toEqual([{ kind: 'request' }]);
    });

    it('diplomacy_update: the kind alone, never the conversation, the note or a body', async () => {
        await boot();
        await fire('diplomacy_update', { conversationId: 'c1', noteId: 'n1', kind: 'message', body: 'Send coordinates.' });
        expect(heard).toEqual([{ kind: 'message' }]);
    });

    it('a kind that is not a short word (too long, not a string, absent) relays as {}', async () => {
        await boot();
        await fire('alliance_update', { allianceId: 'a1', kind: 'x'.repeat(17) });
        await cool();
        await fire('alliance_update', { allianceId: 'a1', kind: 42 });
        await cool();
        await fire('diplomacy_update', { targetOrgId: 'org-2' });
        await cool();
        await fire('diplomacy_update', null);
        expect(heard).toEqual([{}, {}, {}, {}]);
        for (const d of heard) expect(Object.keys(d as object)).toEqual([]);
        // At the boundary: sixteen characters is a word.
        await cool();
        await fire('alliance_update', { kind: 'y'.repeat(16) });
        expect(heard.at(-1)).toEqual({ kind: 'y'.repeat(16) });
    });

    it('a flood is coalesced: a burst, then ONE trailing {}, never one per message', async () => {
        await boot();
        for (let i = 0; i < 20; i++) await fire(i % 2 === 0 ? 'alliance_update' : 'diplomacy_update', { allianceId: `a${i}`, kind: 'relation' });
        const immediate = heard.length;
        expect(immediate).toBeGreaterThanOrEqual(1);
        expect(immediate).toBeLessThanOrEqual(3);
        await cool();
        expect(heard).toHaveLength(immediate + 1);
        expect(heard.at(-1)).toEqual({});
        for (const d of heard) expect(Object.keys(d as object).every((k) => k === 'kind')).toBe(true);
    });
});
