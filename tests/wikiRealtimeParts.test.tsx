import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import React from 'react';

// =============================================================================
// `wiki_update { part }` (lib/wikiRealtime.ts), both halves. The server: a create, a delete, a reorder, an import and a
// save that renames, moves, locks or reclassifies a page send `tree`; a save of the words alone sends `page`; Mark as
// checked sends `home` (tests/wikiMarks.test.ts). Every payload is the part alone: no page id, title, level or name. The
// client (DataCoreContext): a wiki:view holder re-reads the tree and relays the part to the open page and the home as
// `app:realtime:wiki-update`, rebuilt from the part alone (a forged id or title never rides it; a word that is not a part
// relays as "re-read what you show"); a staff viewer without wiki:view hears nothing.
// =============================================================================

const h = vi.hoisted(() => ({
    world: null as unknown as import('./fixtures/wikiWorld').World,
    spine: null as unknown as ReturnType<typeof import('./fixtures/wikiNoticeSpine').wikiNoticeSpine>,
    sent: [] as Array<[string, unknown]>,
    channels: [] as unknown[],
}));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (clientOf(h.world) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/common.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/common')>()),
    broadcastToOrg: async (_org: unknown, event: string, payload: unknown) => { h.sent.push([event, payload]); },
}));
vi.mock('../lib/db/notifications.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/notifications')>()),
    notify: (i: Record<string, unknown>) => h.spine.notify(i),
    resolveNotifications: (i: Record<string, unknown>) => h.spine.resolveNotifications(i),
}));

interface FakeChannel {
    name: string;
    handlers: Map<string, (payload: unknown) => void>;
    on(kind: string, filter: { event?: string }, cb: (payload: unknown) => void): FakeChannel;
    subscribe(cb?: (status: string) => void): FakeChannel;
}
vi.mock('../lib/liveClient', async (orig) => (await import('./helpers/fakeLiveClient')).fakeLiveModule(await orig(), h));
vi.mock('../services/apiService', () => ({
    default: { rpc: async () => ({ data: null }), getStateSubset: async () => ({}), getInitialState: async () => ({}) },
}));

import { makeWorld, clientOf } from './fixtures/wikiWorld';
import { newOrg, seedWiki, viewer, P, U, MARK } from './fixtures/wikiWorldSeed';
import { wikiNoticeSpine } from './fixtures/wikiNoticeSpine';
import { createWikiPage, updateWikiPage, deleteWikiPage, reorderWikiPages, importWikiPages } from '../lib/db/wiki';
import { WIKI_UPDATE_EVENT } from '../lib/wikiRealtime';
import { _resetRealtimeHealth } from '../lib/realtimeHealth';
import type { WikiExportBundle } from '../types';

const { DataCoreProvider, useDataCore } = await import('../contexts/DataCoreContext');

const words = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
let org: string;
const HIGH = () => viewer(org, { id: U.high, clearanceLevel: { level: 3 }, limitingMarkers: [{ id: MARK.alpha }, { id: MARK.noforn }] });

describe('the server sends the part, and the part alone', () => {
    beforeEach(() => {
        org = newOrg();
        h.world = makeWorld(seedWiki(org));
        h.spine = wikiNoticeSpine(() => h.world);
        h.sent = [];
    });
    const parts = () => h.sent.map(([event, payload]) => [event, payload]);
    const after = async (act: () => Promise<unknown>) => { h.sent = []; await act(); return parts(); };

    it('a create, a delete and a reorder: `tree`', async () => {
        let id = '';
        expect(await after(async () => { id = (await createWikiPage({ title: 'New', parentPageId: P.open, content: words('x') }, U.high, org, HIGH())).id; }))
            .toEqual([['wiki_update', { part: 'tree' }]]);
        expect(await after(() => reorderWikiPages([{ id, sortOrder: 0 }], org, HIGH()))).toEqual([['wiki_update', { part: 'tree' }]]);
        expect(await after(() => deleteWikiPage(id, org, HIGH()))).toEqual([['wiki_update', { part: 'tree' }]]);
    });

    it('a save of the words alone: `page`; a rename, a move, a lock, a reclassification or a tree field of the template: `tree`', async () => {
        const id = (await createWikiPage({ title: 'Doc', parentPageId: null, content: words('one') }, U.high, org, HIGH())).id;
        expect(await after(() => updateWikiPage(id, { overwrite: true, content: words('two') }, U.high, org, HIGH()))).toEqual([['wiki_update', { part: 'page' }]]);
        // The same title sent back with new words is still a save of the words.
        expect(await after(() => updateWikiPage(id, { overwrite: true, title: 'Doc', content: words('three') }, U.high, org, HIGH()))).toEqual([['wiki_update', { part: 'page' }]]);
        expect(await after(() => updateWikiPage(id, { overwrite: true, menuStructureLocked: false }, U.high, org, HIGH()))).toEqual([['wiki_update', { part: 'page' }]]);
        for (const change of [{ title: 'Doc renamed' }, { parentPageId: P.open }, { menuStructureLocked: true }, { classificationLevel: 2 }, { markerIds: [MARK.noforn] }, { template: 'doctrine' }, { doctrineStatus: 'current' }, { summary: 'In short.' }]) {
            expect(await after(() => updateWikiPage(id, { ...change, overwrite: true }, U.high, org, HIGH())), JSON.stringify(change)).toEqual([['wiki_update', { part: 'tree' }]]);
        }
    });

    it('an import: `tree`', async () => {
        const bundle: WikiExportBundle = {
            version: 1, exportedAt: '2026-10-20T00:00:00Z', sourceOrg: { id: org, name: 'Org' }, wikiHomeConfig: null,
            pages: [{ id: 'b-0', parentPageId: null, title: 'Imported', slug: 'imported-x1', content: words('i'), classificationLevel: 0, sortOrder: 0, markerNames: [] }],
        };
        expect(await after(() => importWikiPages(bundle, 'new', false, U.high, org, HIGH()))).toEqual([['wiki_update', { part: 'tree' }]]);
    });
});

// ── The client half ──────────────────────────────────────────────────────────────────────────────────────────────────

describe('the client re-reads the tree and relays the part, rebuilt', () => {
    let core: ReturnType<typeof useDataCore>;
    let fetched: string[];
    let relayed: unknown[];
    const Probe: React.FC = () => {
        const value = useDataCore();
        React.useEffect(() => { core = value; }, [value]);
        return null;
    };
    const onRelay = (e: Event) => { relayed.push((e as CustomEvent).detail); };
    beforeEach(() => {
        h.channels = [];
        fetched = [];
        relayed = [];
        _resetRealtimeHealth();
        window.addEventListener(WIKI_UPDATE_EVENT, onRelay);
    });
    afterEach(() => { window.removeEventListener(WIKI_UPDATE_EVENT, onRelay); cleanup(); });

    async function boot(perms: string[]) {
        render(<DataCoreProvider><Probe /></DataCoreProvider>);
        await act(async () => {
            core.registerFetchDataSubset(async (subset: string) => { fetched.push(subset); });
            core.registerViewPermissions(perms, false, 1);
            core.registerFeatureFlags({ warehouseEnabled: false, governmentsEnabled: false, financesEnabled: false, quartermasterEnabled: false });
            await core.notifyDbConnected('org-1');
        });
    }
    async function fire(payload: unknown) {
        const ch = (h.channels as FakeChannel[]).filter((c) => c.name === 'live').at(-1);
        expect(ch, 'the viewer must be on the staff channel for this test to mean anything').toBeDefined();
        const handler = ch?.handlers.get('wiki_update');
        expect(handler).toBeTypeOf('function');
        await act(async () => { handler?.({ payload }); });
    }

    it('each part: the tree re-read and the part relayed; a forged id or title never rides the relay', async () => {
        await boot(['wiki:view']);
        await fire({ part: 'page', id: P.l3, title: 'Operation Nightglass doctrine' });
        expect(fetched).toEqual(['wiki']);
        expect(relayed).toEqual([{ part: 'page' }]);
        await fire({ part: 'home' });
        await fire({ part: 'tree' });
        expect(relayed).toEqual([{ part: 'page' }, { part: 'home' }, { part: 'tree' }]);
    });

    it('a word that is not a part, or no payload: re-read what you show (no part)', async () => {
        await boot(['wiki:view']);
        await fire({ part: 'everything' });
        await fire(undefined);
        expect(relayed).toEqual([{}, {}]);
    });

    it('a staff viewer without wiki:view hears nothing', async () => {
        await boot(['hr:view']);
        await fire({ part: 'tree' });
        expect(fetched).toEqual([]);
        expect(relayed).toEqual([]);
    });
});
