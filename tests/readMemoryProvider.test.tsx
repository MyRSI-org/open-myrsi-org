import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

// Going back to a page: whose the tab's memory is, decided as it renders, above every page. A page that mounts in the same commit
// as a role change already finds nothing; a sign-out, a closed platform, a 401 or a ban (whichever call was told) and an act,
// sent or answered, empty it, for a page that opens and for the one on screen.

const h = vi.hoisted(() => ({
    user: null as Record<string, unknown> | null,
    features: { fleet: { enabled: true } } as Record<string, unknown>,
    maintenance: null as Record<string, unknown> | null,
    settings: null as Record<string, unknown> | null,
    // The org's record as DataContext holds it: the same object until its modules change, so a scope that does not follow the close is seen.
    meta: null as { features: Record<string, unknown>; clientRoleId: number | null } | null,
    clientRoleId: 5 as number | null,
    // The org stream's state (lib/liveClient.ts liveState) as the provider mounts.
    live: 'open' as string | null,
    subset: vi.fn(),
}));
vi.mock('../lib/liveClient', async (orig) => ({ ...(await orig<typeof import('../lib/liveClient')>()), liveState: () => h.live }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ currentUser: h.user }) }));
vi.mock('../contexts/DataContext', () => ({
    useData: () => {
        if (h.meta?.features !== h.features || h.meta.clientRoleId !== h.clientRoleId) h.meta = { features: h.features, clientRoleId: h.clientRoleId };
        return { orgMeta: h.meta, platformSettings: h.settings };
    },
}));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ maintenance: h.maintenance }) }));

const { default: apiService } = await import('../services/apiService');
const { ReadMemoryProvider } = await import('../contexts/ReadMemoryProvider');
const { useFleetRead } = await import('../components/views/fleet/useFleetRead');
const { LIVE_SIGNAL_EVENT, LIVE_STATE_EVENT } = await import('../contexts/DataCoreContext');
const stream = (state: string) => act(() => { window.dispatchEvent(new CustomEvent(LIVE_STATE_EVENT, { detail: state })); });

const OK = { status: 'ok' } as const;
const answer = { berths: { ...OK, rows: [{ id: 1 }] }, unplaced: { ...OK, count: 0 } };
const me = (over: Record<string, unknown> = {}) => ({ id: 7, organizationId: 'org-1', role: 'Member', roleId: 3, permissions: ['fleet:view'], ...over });
const Page: React.FC = () => {
    const { state } = useFleetRead('fleet_berths', (raw) => raw as typeof answer, undefined, true);
    return <p data-testid="said">{state.status === 'ok' && state.remembered ? 'remembered' : state.status}</p>;
};
const App: React.FC<{ open: boolean }> = ({ open }) => <ReadMemoryProvider>{open ? <Page /> : <p>elsewhere</p>}</ReadMemoryProvider>;
const settle = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const said = () => screen.getByTestId('said').textContent;

let app: ReturnType<typeof render>;
const at = (open: boolean) => app.rerender(<App open={open} />);
const visited = async () => {
    app = render(<App open />);
    await settle();
    expect(said()).toBe('ok');
    at(false);
};

beforeEach(() => {
    h.user = me();
    h.features = { fleet: { enabled: true } };
    h.maintenance = null;
    h.settings = null;
    h.clientRoleId = 5;
    h.live = 'open';
    h.subset.mockReset().mockResolvedValue(answer);
    vi.spyOn(apiService, 'getStateSubset').mockImplementation(h.subset);
});
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('the tab\'s read memory', () => {
    it('a page that mounts again opens on its last answer', async () => {
        await visited();
        at(true);
        expect(said()).toBe('remembered');
        await settle();
        expect(said()).toBe('ok');
        expect(h.subset).toHaveBeenCalledTimes(2);
    });

    it.each([
        ['a role change', () => { h.user = me({ roleId: 4 }); }],
        ['a permission lost', () => { h.user = me({ permissions: [] }); }],
        ['a module switched', () => { h.features = { fleet: { enabled: true }, warehouse: { enabled: false } }; }],
        ['another member', () => { h.user = me({ id: 8 }); }],
        ['another org', () => { h.user = me({ organizationId: 'org-2' }); }],
        ['a sign-out', () => { h.user = null; }],
        ['a move to the Client role (its id alone, the permissions the same)', () => { h.user = me({ roleId: 5 }); }],
        ['a clearance', () => { h.user = me({ clearanceLevel: { id: 2, level: 2 } }); }],
        ['a caveat', () => { h.user = me({ limitingMarkers: [{ id: 3 }] }); }],
    ])('%s in the very commit the page mounts in: it opens on nothing', async (_what, change) => {
        await visited();
        change();
        at(true);
        expect(said()).toBe('loading');
    });

    it.each(['connecting', 'degraded', 'closed'])('the stream %s: the remembered answer leaves the page on screen, and nothing is kept until it opens', async (state) => {
        await visited();
        h.subset.mockReturnValue(new Promise(() => undefined));
        at(true);
        expect(said()).toBe('remembered');
        await stream(state);
        expect(said()).toBe('loading');
        h.subset.mockReset().mockResolvedValue(answer);
        at(false);
        at(true);
        await settle();
        expect(said()).toBe('ok');
        at(false);
        at(true);
        expect(said()).toBe('loading');
        await settle();
        await stream('open');
        at(false);
        at(true);
        expect(said()).toBe('loading');
        await settle();
        at(false);
        at(true);
        expect(said()).toBe('remembered');
    });

    it('a stream not open as the provider mounts: nothing is kept', async () => {
        h.live = 'connecting';
        await visited();
        at(true);
        expect(said()).toBe('loading');
    });

    it.each([
        ['on the Client role (its id)', () => { h.user = me({ roleId: 5 }); }],
        ['whose role cannot be placed (no Client role id)', () => { h.clientRoleId = null; }],
        ['holding no staff permission', () => { h.user = me({ permissions: ['blueprint:view'] }); }],
    ])('a viewer %s: a query moved by staff signals alone is never remembered', async (_what, change) => {
        change();
        await visited();
        at(true);
        expect(said()).toBe('loading');
        await settle();
        expect(said()).toBe('ok');
    });

    it('a member signed out and in again finds nothing from before', async () => {
        await visited();
        h.user = null;
        at(false);
        h.user = me();
        at(true);
        expect(said()).toBe('loading');
    });

    it('a role change while a remembered answer is on screen takes it off', async () => {
        await visited();
        h.subset.mockReturnValue(new Promise(() => undefined));
        at(true);
        expect(said()).toBe('remembered');
        h.user = me({ roleId: 4 });
        at(true);
        expect(said()).toBe('loading');
    });

    it.each([
        ['a move to the Client role (its id alone)', () => { h.user = me({ roleId: 5 }); }],
        ['a clearance', () => { h.user = me({ clearanceLevel: { id: 2, level: 2 } }); }],
        ['a caveat', () => { h.user = me({ limitingMarkers: [{ id: 3 }] }); }],
        ['a module switched off, the member the same', () => { h.features = { fleet: { enabled: false } }; }],
    ])('%s while a remembered answer is on screen takes it off in that render', async (_what, change) => {
        await visited();
        h.subset.mockReturnValue(new Promise(() => undefined));
        at(true);
        expect(said()).toBe('remembered');
        change();
        at(true);
        expect(said()).toBe('loading');
    });

    it.each([
        ["the boot's or the heartbeat's answer", () => { h.maintenance = { on: true, bypass: false, phase: 'closed', window: null }; }, () => { h.maintenance = { on: false, bypass: false, phase: 'none', window: null }; }],
        ['the settings flag, no answer', () => { h.settings = { maintenance_mode: true }; }, () => { h.settings = {}; }],
        ['the operator who passes', () => { h.maintenance = { on: true, bypass: true, phase: 'closed', window: null }; }, () => { h.maintenance = null; }],
    ])('a close no refusal told (%s): off the open page in that render, and nothing from before it once it opens', async (_what, close, open) => {
        await visited();
        h.subset.mockReturnValue(new Promise(() => undefined));
        at(true);
        expect(said()).toBe('remembered');
        close();
        at(true);
        expect(said()).toBe('loading');
        at(false);
        open();
        at(false);
        at(true);
        expect(said()).toBe('loading');
    });

    it('a closed platform empties it; saving paused does not', async () => {
        await visited();
        (apiService as unknown as { emitPlatformSignal: (s: unknown) => void }).emitPlatformSignal({ kind: 'paused', window: null });
        at(true);
        expect(said()).toBe('remembered');
        await settle();
        at(false);
        apiService.signalClosedAnswer({ code: 'PLATFORM_CLOSED', message: 'Closed for now.' });
        at(true);
        expect(said()).toBe('loading');
    });

    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const flush = () => act(async () => { await new Promise((r) => { setTimeout(r, 0); }); });

    it.each([
        ['a 401 to a read that is not ruled in', 401, {}, () => apiService.getPersonnelRecord(1)],
        ['a ban told to a read that is not ruled in', 403, { code: 'ORG_BANNED' }, () => apiService.getPersonnelRecord(1)],
        ['a suspension told to one', 403, { suspended: true, notice: 'Suspended.' }, () => apiService.getWikiHome()],
        ['a 401 to an act', 401, { message: 'no' }, () => apiService.rpc('notifications:mark_read', {})],
        ['a suspension told to an act', 403, { code: 'ORG_SUSPENDED', message: 'no' }, () => apiService.rpc('notifications:mark_read', {})],
        ['a 401 to an upload', 401, { message: 'no' }, () => apiService.uploadOrgMedia(new Blob(['x']), 'fleet')],
        ['a 401 to the boot read', 401, {}, () => apiService.getInitialState()],
    ] as Array<[string, number, unknown, () => Promise<unknown>]>)('%s empties it, for the next page and for the one on screen', async (_what, status, body, call) => {
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        // A ban met by an act reloads the tab; jsdom has no reload to give.
        vi.spyOn(apiService as unknown as { handleOrgBanned: () => void }, 'handleOrgBanned').mockImplementation(() => undefined);
        for (const onScreen of [false, true]) {
            h.subset.mockReset().mockResolvedValue(answer);
            await visited();
            h.subset.mockReturnValue(new Promise(() => undefined));
            if (onScreen) {
                at(true);
                expect(said()).toBe('remembered');
            }
            vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json(status, body))));
            await call().catch(() => undefined);
            await flush();
            at(true);
            expect(said()).toBe('loading');
            app.unmount();
        }
    });

    it('a 403 that is neither, to a read that is not ruled in, and a 500, take nothing', async () => {
        await visited();
        for (const [status, body] of [[403, { message: 'Not yours.' }], [403, null], [500, { code: 'ORG_BANNED' }]] as const) {
            vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json(status, body))));
            await apiService.getPersonnelRecord(1).catch(() => undefined);
            await flush();
        }
        vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('<html>', { status: 403 }))));
        await apiService.getPersonnelRecord(1).catch(() => undefined);
        await flush();
        at(true);
        expect(said()).toBe('remembered');
    });

    it('a ban or a 401 heard leaves the refusal as its caller reads it, whatever a listener does', async () => {
        vi.spyOn(apiService as unknown as { handleOrgBanned: () => void }, 'handleOrgBanned').mockImplementation(() => undefined);
        const stop = apiService.onStandingLost(() => { throw new Error('a listener'); });
        vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json(403, { code: 'ORG_BANNED', message: 'You are banned.', ban: { reason: 'x' } }))));
        await expect(apiService.rpc('user:heartbeat', {})).rejects.toMatchObject({ message: 'You are banned.', code: 'ORG_BANNED', status: 403, body: { ban: { reason: 'x' } } });
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json(401, { message: 'Sign in again.' }))));
        await expect(apiService.rpc('user:heartbeat', {})).rejects.toMatchObject({ message: 'Sign in again.', status: 401 });
        stop();
    });

    it('a session the live stream ended empties it', async () => {
        await visited();
        apiService.setPortalSessionHooks({ onSessionRevoked: () => true });
        apiService.endSession();
        apiService.setPortalSessionHooks({});
        at(true);
        expect(said()).toBe('loading');
    });

    it('the word that the session is over, told by whoever heard it: the next page and the one on screen', async () => {
        for (const onScreen of [false, true]) {
            h.subset.mockReset().mockResolvedValue(answer);
            await visited();
            h.subset.mockReturnValue(new Promise(() => undefined));
            if (onScreen) {
                at(true);
                expect(said()).toBe('remembered');
            }
            act(() => { apiService.tellStandingLost(); });
            if (onScreen) expect(said()).toBe('loading');
            at(true);
            expect(said()).toBe('loading');
            app.unmount();
        }
    });

    it('an act still out: the query is gone as it is sent, from the page on screen too, and a read begun in between keeps nothing', async () => {
        await visited();
        h.subset.mockReturnValue(new Promise(() => undefined));
        at(true);
        expect(said()).toBe('remembered');
        let answered: (r: Response) => void = () => undefined;
        vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { answered = r; })));
        let sent: Promise<unknown> = Promise.resolve();
        act(() => { sent = apiService.rpc('fleet:move_berth', {}); });
        expect(said()).toBe('loading');
        at(false);
        // A page that opens and reads before the act is answered: its answer is the one before the act.
        h.subset.mockReset().mockResolvedValue(answer);
        at(true);
        expect(said()).toBe('loading');
        await settle();
        expect(said()).toBe('ok');
        at(false);
        await act(async () => { answered(json(200, { data: {} })); await sent; });
        at(true);
        expect(said()).toBe('loading');
        await settle();
        at(false);
        // Nothing is out: the answer after it is remembered again.
        at(true);
        expect(said()).toBe('remembered');
    });

    it('a 401 on the read empties it', async () => {
        await visited();
        h.subset.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 401 }));
        at(true);
        await settle();
        expect(said()).toBe('unavailable');
        at(false);
        at(true);
        expect(said()).toBe('loading');
    });

    it.each([
        ['answered', () => Promise.resolve(new Response(JSON.stringify({ data: {} }), { status: 200, headers: { 'content-type': 'application/json' } }))],
        ['refused', () => Promise.resolve(new Response(JSON.stringify({ message: 'no' }), { status: 400, headers: { 'content-type': 'application/json' } }))],
        ['lost on the way', () => Promise.reject(new Error('network'))],
    ])('an act of this member\'s that was %s leaves nothing it may have moved', async (_what, fetched) => {
        await visited();
        vi.stubGlobal('fetch', vi.fn(fetched));
        await apiService.rpc('notifications:mark_read', {}).catch(() => undefined);
        at(true);
        expect(said()).toBe('remembered');
        await settle();
        at(false);
        await apiService.rpc('fleet:create_berth', {}).catch(() => undefined);
        at(true);
        expect(said()).toBe('loading');
    });

    it.each([['fleet_update', 'loading'], ['user_update', 'loading'], ['features_update', 'loading'], ['settings_update', 'loading'], ['announcement_update', 'remembered']])(
        'the live event %s, as it arrives: %s', async (event, word) => {
            await visited();
            window.dispatchEvent(new CustomEvent(LIVE_SIGNAL_EVENT, { detail: event }));
            at(true);
            expect(said()).toBe(word);
        },
    );

    it.each(['app:realtime:user-update', 'app:realtime:reconnected'])('%s, told by the tab itself, empties it', async (name) => {
        await visited();
        window.dispatchEvent(new CustomEvent(name, { detail: {} }));
        at(true);
        expect(said()).toBe('loading');
    });

    it('a listener\'s fault never changes the answer the caller of an act sees', async () => {
        vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ data: 4 }), { status: 200, headers: { 'content-type': 'application/json' } }))));
        const stop = apiService.onAct(() => { throw new Error('a listener'); });
        await expect(apiService.rpc('fleet:create_berth', {})).resolves.toEqual({ data: 4 });
        stop();
    });

    it('the provider leaving lets go of its listeners', async () => {
        await visited();
        const heard = (apiService as unknown as Record<'actListeners' | 'platformListeners' | 'standingListeners', Set<unknown>>);
        const sizes = () => [heard.actListeners.size, heard.platformListeners.size, heard.standingListeners.size];
        expect(sizes()).toEqual([1, 1, 1]);
        app.unmount();
        expect(sizes()).toEqual([0, 0, 0]);
    });
});
