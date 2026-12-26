import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, waitFor, cleanup, act } from '@testing-library/react';
import {
    CANVAS_CHANNELS, CANVAS_DISCORD_CONFIG, CANVAS_DISCORD_ROLES, CANVAS_NOW, CANVAS_MAPPING_RANKS, CANVAS_RANK_MAPPINGS, CANVAS_ROLE_MAPPINGS, CANVAS_SETS,
    canvasChannelList, canvasHome, pageMeta,
} from './fixtures/consoleCanvasOrg';
import { ALERT_ROUTES, ALERT_ROUTE_CONFIG_KEYS, MODULE_ALERT_ROUTES, NOTICE_ROUTES, alertRouteForKey } from '../lib/alertRoutes';
import { canOpenPage, consolePage, listedOnIndex } from '../lib/adminConsole/pages';
import { DISCORD_BOT_NOT_CONFIGURED_MESSAGE } from '../lib/discordConfigKeys';
import { fullPermissionMap } from '../api/services';

// =============================================================================
//   - health in WORDS beside each service the viewer opens, from config plus the two live checks made on open
//     (the bot's channel list, LiveKit's answer); a check that did not come back is "Couldn't read this." and
//     Try again, never Healthy; "status checked HH:MM" is this tab's receipt time.
//   - routing rows from ALERT_ROUTES, each change ONE key, a saved channel the bot cannot see is "Channel missing"
//     and re-routable in place; the routing is drawn only for admin:config:discord.
//   - the portal rail names credentials and renders none — no credential field anywhere.
//   - the Discord roles map to a rank or a permission set; the set column only for admin:user:update_role, never
//     offering the Client set (by ROLE ID) or the Admin set; a refused mapping is said in words;
//   - INVITE FOR CLIENTS (the client Discord invite, from Identity & theme) is on the Discord page, on its own
//     write's permission (admin:config:branding); a holder of that alone opens the page for it and is asked
//     nothing of the bot.
// =============================================================================

const ROUTE_ID = Object.fromEntries(ALERT_ROUTES.map((r) => [r.id, r]));

const h = vi.hoisted(() => ({
    perms: new Set<string>(),
    roleId: 4,
    clientRoleId: 1 as number | null,
    reads: new Map<string, () => unknown>(),
    channels: null as unknown,
    channelsThrow: false,
    radio: { configured: false } as unknown,
    radioThrow: false,
    starComms: { configured: false } as unknown,
    starCommsThrow: false,
    features: {} as Record<string, unknown>,
    starCommsConfig: {} as Record<string, unknown>,
    rpcLog: [] as Array<{ action: string; payload: unknown }>,
    discordConfig: {} as Record<string, unknown>,
    aiConfig: { enabled: true } as Record<string, unknown>,
    updateDiscordConfig: vi.fn<(c: Record<string, unknown>) => Promise<void>>(),
    hero: {} as Record<string, unknown>,
    updateHeroCardConfig: vi.fn<(c: unknown) => Promise<void>>(),
    updateRankMapping: vi.fn<(d: string, r: string, s?: string) => Promise<void>>(),
    syncDiscordRoles: vi.fn<() => Promise<void>>(),
    setIsSyncUsersModalOpen: vi.fn(),
    openConsole: vi.fn(),
    synced: [] as unknown[],
    rankMappings: {} as Record<string, string>,
    roleMappings: {} as Record<string, string>,
    fmt: Object.assign((s?: string | null) => String(s ?? ''), { prefs: { timezone: 'UTC' } }),
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const base = q.split('&')[0];
            const answer = h.reads.get(q) ?? h.reads.get(base);
            if (!answer) throw new Error(`no read for ${q}`);
            return answer();
        },
    },
}));
vi.mock('../contexts/AuthContext', async () => {
    const { permissionSatisfied } = await import('../lib/permissionImplications');
    return {
        useAuth: () => ({
            currentUser: { id: 7, name: 'Jim Halloran', roleId: h.roleId, permissions: [...h.perms], timezone: 'UTC' },
            hasPermission: (p: string) => permissionSatisfied([...h.perms], p),
        }),
        useFormatDate: () => h.fmt,
    };
});
const DATA = {
    get orgMeta() { return { features: h.features, clientRoleId: h.clientRoleId }; },
    governmentsFeatureConfig: { enabled: false },
    rpcAction: async (action: string, payload?: unknown) => {
        h.rpcLog.push({ action, payload });
        if (action === 'discord:list_channels_admin') {
            if (h.channelsThrow) throw new Error('offline');
            return h.channels;
        }
        if (action === 'radio:status') {
            if (h.radioThrow) throw new Error('offline');
            return h.radio;
        }
        if (action === 'starcomms:status') {
            if (h.starCommsThrow) throw new Error('offline');
            return h.starComms;
        }
        return {};
    },
};
vi.mock('../contexts/DataContext', () => ({ useData: () => DATA }));
vi.mock('../contexts/GovernmentContext', () => ({ useGovernment: () => ({ governmentsFeatureConfig: { enabled: false } }) }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({
        roles: CANVAS_SETS, ranks: CANVAS_MAPPING_RANKS, syncedDiscordRoles: h.synced, rankMappings: h.rankMappings, roleMappings: h.roleMappings,
        syncDiscordRoles: h.syncDiscordRoles, updateRankMapping: h.updateRankMapping,
    }),
}));
vi.mock('../contexts/ConfigContext', () => ({
    useConfig: () => ({
        discordConfig: h.discordConfig, aiConfig: h.aiConfig, starCommsConfig: h.starCommsConfig, updateDiscordConfig: h.updateDiscordConfig,
        heroCardConfig: h.hero, updateHeroCardConfig: h.updateHeroCardConfig,
    }),
}));
vi.mock('../contexts/ModalRegistryContext', () => ({ useModalRegistry: () => ({ setIsSyncUsersModalOpen: h.setIsSyncUsersModalOpen }) }));
vi.mock('../contexts/NavigationContext', () => ({
    useNavigation: () => ({ consolePage: 'connections', consoleItem: null, openConsole: h.openConsole }),
}));

const ConnectionsIndexPage = (await import('../components/views/admin/console/connections/ConnectionsIndexPage')).default;
const DiscordPage = (await import('../components/views/admin/console/connections/DiscordPage')).default;
const { ConsoleHomeProvider } = await import('../components/views/admin/console/shell/ConsoleHomeContext');
const model = await import('../components/views/admin/console/connections/connectionsModel');

const OWNER = ['admin:config:discord', 'comms:manage', 'admin:config:ai', 'intel:manage', 'admin:user:update_role'];

function renderIndex() {
    return render(<ConsoleHomeProvider refreshKey={0}><ConnectionsIndexPage page="connections" item={null} /></ConsoleHomeProvider>);
}
function renderDiscord() {
    return render(<ConsoleHomeProvider refreshKey={0}><DiscordPage page="connections.discord" item={null} /></ConsoleHomeProvider>);
}
const card = (name: string) => screen.getByRole('article', { name });
const settle = async () => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); }); };

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(CANVAS_NOW);
    h.perms = new Set(OWNER);
    h.roleId = 4;
    h.clientRoleId = 1;
    h.channels = canvasChannelList();
    h.channelsThrow = false;
    h.radio = { configured: false };
    h.radioThrow = false;
    h.starComms = { configured: false };
    h.starCommsThrow = false;
    h.features = { intel: { enabled: true } };
    h.starCommsConfig = {};
    h.rpcLog = [];
    h.discordConfig = { ...CANVAS_DISCORD_CONFIG };
    h.hero = { title: 'Kept', subtitle: '', backgroundImageUrl: '', discordUrl: 'https://discord.gg/lyra', organizationUrl: '' };
    h.updateHeroCardConfig.mockReset().mockResolvedValue(undefined);
    h.aiConfig = { enabled: true };
    h.synced = CANVAS_DISCORD_ROLES;
    h.rankMappings = { ...CANVAS_RANK_MAPPINGS };
    h.roleMappings = { ...CANVAS_ROLE_MAPPINGS };
    h.updateDiscordConfig.mockReset().mockResolvedValue(undefined);
    h.updateRankMapping.mockReset().mockResolvedValue(undefined);
    h.syncDiscordRoles.mockReset().mockResolvedValue(undefined);
    h.setIsSyncUsersModalOpen.mockReset();
    h.openConsole.mockReset();
    h.reads = new Map(Object.entries({
        console_home: () => canvasHome(),
        console_page_meta: () => pageMeta('connections.discord', 'admin:config:discord'),
    }));
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('Connections — health, in words, for the services the viewer opens', () => {
    it('the canvas org: Discord has lost a channel, Radio is not set up, AI is on its own key, three feeds are trusted', async () => {
        renderIndex();
        await waitFor(() => expect(within(card('Discord')).getByTestId('health-word')).toHaveTextContent('Channel missing'));
        // Crafting has no channel of its own and falls back to the request channel — the lost one — so it is not
        // posting either (api/actions/blueprints.ts: craftingRequestChannelId || newRequestChannelId).
        expect(within(card('Discord')).getByTestId('health-line')).toHaveTextContent('2 of 3 channels reachable. Not posting: New service request and Crafting request.');
        expect(within(card('Radio')).getByTestId('health-word')).toHaveTextContent('Not set up');
        await waitFor(() => expect(within(card('AI')).getByTestId('health-word')).toHaveTextContent('Active'));
        expect(within(card('Feeds and keys')).getByTestId('health-word')).toHaveTextContent('Trusted');
        expect(within(card('Feeds and keys')).getByTestId('health-line')).toHaveTextContent('3 trusted feeds.');
        // The card is named and marked as its page is (Feeds and keys, the key), and opens that page.
        expect(card('Feeds and keys').querySelector('i.fa-key')).not.toBeNull();
        expect(card('Feeds and keys').querySelector('i.fa-filter')).toBeNull();
        fireEvent.click(within(card('Feeds and keys')).getByRole('button', { name: 'Feeds and keys' }));
        expect(h.openConsole.mock.calls.at(-1)?.[0]).toBe('connections.intel');
        // The live checks, each once, on the actions their own pages sit on — the channel list past its cache, and LiveKit.
        // The Star Comms shard is asked only while its module is on (every starcomms: action answers 403 while it is off).
        expect(h.rpcLog.map((r) => r.action).sort()).toEqual(['discord:list_channels_admin', 'radio:status']);
        expect(h.rpcLog.find((r) => r.action === 'discord:list_channels_admin')?.payload).toEqual({ forceRefresh: true });
        expect(fullPermissionMap['discord:list_channels_admin']).toBe('admin:config:discord');
        expect(fullPermissionMap['radio:status']).toBe('comms:manage');
        expect(fullPermissionMap['starcomms:status']).toBe('comms:manage');
    });

    it('an org whose voice runs on Star Comms is not told it has no voice server (either carrier is one)', async () => {
        h.features = { intel: { enabled: true }, starcomms: { enabled: true } };
        h.starComms = { configured: true, source: 'live', asOf: '2026-10-03T19:10:00.000Z', operationOpen: false, nets: [] };
        renderIndex();
        await waitFor(() => expect(within(card('Radio')).getByTestId('health-word')).toHaveTextContent('Healthy'));
        expect(within(card('Radio')).getByTestId('health-line')).toHaveTextContent('Star Comms is answering.');
        expect(within(card('Radio')).queryByRole('link', { name: /Set up on the server/ })).toBeNull();
        expect(screen.getByTestId('portal-row-radio')).toHaveTextContent('Star Comms · set up');
        expect(h.rpcLog.map((r) => r.action).sort()).toEqual(['discord:list_channels_admin', 'radio:status', 'starcomms:status']);
    });

    it('Star Comms set up with its module off: never asked (it would answer 403), and said as Off (the org switched it off) — never "no voice server"', async () => {
        h.starCommsConfig = { configured: true };
        renderIndex();
        await waitFor(() => expect(within(card('Radio')).getByTestId('health-word')).toHaveTextContent('Off'));
        expect(within(card('Radio')).getByTestId('health-line')).toHaveTextContent('Star Comms is set up, but its module is switched off in Modules. There is no LiveKit server.');
        expect(within(card('Radio')).queryByRole('link', { name: /Set up on the server/ })).toBeNull();
        expect(screen.getByTestId('portal-row-radio')).toHaveTextContent('Star Comms · set up');
        expect(h.rpcLog.map((r) => r.action)).not.toContain('starcomms:status');
    });

    it('a voice carrier that did not answer is named; one that did is said beside it', async () => {
        h.features = { intel: { enabled: true }, starcomms: { enabled: true } };
        h.radio = { configured: true, source: 'live', asOf: '2026-10-03T19:10:00.000Z', activeChannels: [] };
        h.starComms = { configured: true, source: 'unavailable', checkedAt: '2026-10-03T19:10:00.000Z', reason: 'unreachable' };
        renderIndex();
        await waitFor(() => expect(within(card('Radio')).getByTestId('health-word')).toHaveTextContent('Unavailable'));
        expect(within(card('Radio')).getByTestId('health-line')).toHaveTextContent('Star Comms may be down or having problems right now. LiveKit is answering.');
        expect(screen.getByTestId('portal-row-radio')).toHaveTextContent('LiveKit and Star Comms · set up');
    });

    it('A Star Comms read that did not come back is "Couldn\'t read this." on Radio, never a voice server said to be missing', async () => {
        h.features = { intel: { enabled: true }, starcomms: { enabled: true } };
        h.starCommsThrow = true;
        renderIndex();
        await waitFor(() => expect(card('Radio')).toHaveAttribute('data-state', 'failed'));
        expect(within(card('Radio')).queryByText('Not set up')).toBeNull();
        expect(screen.getByTestId('portal-row-radio')).toHaveTextContent('Couldn’t check the voice server.');
    });

    it('"status checked HH:MM" is this tab\'s receipt time of the checks, in the viewer\'s zone, 24-hour', async () => {
        renderIndex();
        await waitFor(() => expect(screen.getByText('status checked 19:11')).toBeInTheDocument());
    });

    it('a viewer who opens only AI sees only AI: no Discord or Radio card, no routing, no live check, no portal rows for them', async () => {
        h.perms = new Set(['admin:config:ai']);
        renderIndex();
        await waitFor(() => expect(within(card('AI')).getByTestId('health-word')).toHaveTextContent('Active'));
        expect(screen.queryByRole('article', { name: 'Discord' })).toBeNull();
        expect(screen.queryByRole('article', { name: 'Radio' })).toBeNull();
        expect(screen.queryByRole('article', { name: 'Feeds and keys' })).toBeNull();
        expect(screen.queryByTestId('routing')).toBeNull();
        expect(h.rpcLog).toEqual([]);
        expect(screen.queryByTestId('portal-row-discord')).toBeNull();
        expect(screen.queryByTestId('portal-row-radio')).toBeNull();
        expect(screen.getByTestId('portal-row-ai')).toHaveTextContent('Your own key, billed to you');
    });

    it('a keys-only viewer (admin:config:api) opens Feeds and keys but gets no Intel feeds card: its figure is intel:manage\'s, never a skeleton for ever', async () => {
        h.perms = new Set(['admin:config:api']);
        // The server sends intelFeeds only to an intel:manage holder (lib/db/console.ts).
        { const base = canvasHome(); h.reads.set('console_home', () => ({ ...base, areas: { ...base.areas, connections: { state: 'ok', data: {} } } }) as never); }
        renderIndex();
        await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
        expect(screen.queryByRole('article', { name: 'Feeds and keys' })).toBeNull();
        expect(document.querySelector('[data-state="loading"]')).toBeNull();
        // The registry agrees (server and client read it): the page opens for them, and is not listed on the index.
        const on = () => true;
        expect(canOpenPage(['admin:config:api'], 'connections.intel', on)).toBe(true);
        expect(listedOnIndex(['admin:config:api'], consolePage('connections.intel'))).toBe(false);
        expect(canOpenPage(['admin:config:api'], 'connections', on)).toBe(false);
        expect(listedOnIndex(['intel:manage'], consolePage('connections.intel'))).toBe(true);
    });

    it('with Intelligence switched off there is no Intel feeds card, for an intel:manage holder who also holds the keys', async () => {
        h.features = { intel: { enabled: false } };
        h.perms = new Set([...OWNER, 'admin:config:api']);
        renderIndex();
        await settle();
        expect(screen.queryByRole('article', { name: 'Feeds and keys' })).toBeNull();
        expect(document.body.textContent).not.toMatch(/trusted feeds?/);
    });

    it('the routing is drawn for admin:config:discord alone (the write\'s own permission) — Radio\'s holder has none', async () => {
        h.perms = new Set(['comms:manage']);
        renderIndex();
        await waitFor(() => expect(within(card('Radio')).getByTestId('health-word')).toHaveTextContent('Not set up'));
        expect(screen.queryByTestId('routing')).toBeNull();
        expect(screen.queryByRole('combobox')).toBeNull();
        expect(fullPermissionMap['admin:update_discord_config']).toBe('admin:config:discord');
        // Nothing of the services they do not open, and no word about re-routing, which they cannot do.
        expect(screen.queryByRole('article', { name: 'AI' })).toBeNull();
        expect(screen.queryByRole('article', { name: 'Discord' })).toBeNull();
        expect(screen.queryByTestId('portal-row-ai')).toBeNull();
        expect(screen.queryByTestId('portal-row-discord')).toBeNull();
        expect(screen.getByTestId('portal-row-radio')).toHaveTextContent('None configured');
        expect(screen.getByTestId('portal-rail')).not.toHaveTextContent('re-routed here');
        expect(h.rpcLog.map((r) => r.action)).toEqual(['radio:status']);
    });

    it('a Discord holder alone: the bot\'s channel list is checked, LiveKit never asked; no Radio card or portal row', async () => {
        h.perms = new Set(['admin:config:discord']);
        renderIndex();
        await waitFor(() => expect(within(card('Discord')).getByTestId('health-word')).toHaveTextContent('Channel missing'));
        await settle();
        expect(h.rpcLog.map((r) => r.action)).toEqual(['discord:list_channels_admin']);
        expect(screen.queryByRole('article', { name: 'Radio' })).toBeNull();
        expect(screen.queryByTestId('portal-row-radio')).toBeNull();
    });

    it('whoever may route is told a broken connection can be re-routed here, without a credential', async () => {
        renderIndex();
        await waitFor(() => expect(within(card('Discord')).getByTestId('health-word')).toHaveTextContent('Channel missing'));
        expect(screen.getByTestId('portal-rail')).toHaveTextContent('A connection that is broken can still be re-routed here');
    });

    it('Check again reads both once more and waits while a round is out', async () => {
        renderIndex();
        const again = screen.getByRole('button', { name: 'Check again' });
        expect(again).toHaveAttribute('aria-busy', 'true');
        await waitFor(() => expect(within(card('Discord')).getByTestId('health-word')).toHaveTextContent('Channel missing'));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Check again' })).not.toHaveAttribute('aria-busy'));
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
        await waitFor(() => expect(h.rpcLog).toHaveLength(4));
        expect(h.rpcLog.slice(2).map((r) => r.action).sort()).toEqual(['discord:list_channels_admin', 'radio:status']);
    });

    it('A channel check that did not come back is "Couldn\'t read this." with Try again — never Healthy, never an empty route list', async () => {
        h.channelsThrow = true;
        renderIndex();
        await waitFor(() => expect(card('Discord')).toHaveAttribute('data-state', 'failed'));
        expect(within(card('Discord')).getByText("Couldn't read this.")).toBeInTheDocument();
        expect(within(card('Discord')).queryByText('Healthy')).toBeNull();
        expect(within(screen.getByTestId('routing')).getByText("Couldn't read this.")).toBeInTheDocument();
        expect(within(screen.getByTestId('routing')).queryByRole('combobox')).toBeNull();
        // Try again reads both again.
        h.channelsThrow = false;
        fireEvent.click(within(card('Discord')).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(within(card('Discord')).getByTestId('health-word')).toHaveTextContent('Channel missing'));
    });

    it('a body that is not the channel list\'s shape is no answer, not an empty healthy list', async () => {
        h.channels = { nope: true };
        renderIndex();
        await waitFor(() => expect(card('Discord')).toHaveAttribute('data-state', 'failed'));
    });

    it('the bot answering with an error is Unavailable with its words; no bot at all is Not set up, with nowhere else to go', async () => {
        h.channels = { channels: [], error: 'Discord bot token is invalid or has expired.', guildId: '1', guildName: null };
        const v = renderIndex();
        await waitFor(() => expect(within(card('Discord')).getByTestId('health-word')).toHaveTextContent('Unavailable'));
        expect(within(card('Discord')).getByTestId('health-line')).toHaveTextContent('Discord bot token is invalid or has expired.');
        v.unmount();
        h.channels = { channels: [], error: DISCORD_BOT_NOT_CONFIGURED_MESSAGE, guildId: null, guildName: null };
        renderIndex();
        await waitFor(() => expect(within(card('Discord')).getByTestId('health-word')).toHaveTextContent('Not set up'));
        expect(within(card('Discord')).queryByRole('link')).toBeNull();
        expect(screen.getByTestId('routing')).toHaveTextContent('Alerts can be routed once the bot is in your server.');
    });

    it('Radio: LiveKit unreachable is Unavailable in the carrier\'s words; a failed read is "Couldn\'t read this."', async () => {
        h.radio = { configured: true, source: 'unavailable', checkedAt: '2026-10-03T19:10:00.000Z', reason: 'unreachable' };
        const v = renderIndex();
        await waitFor(() => expect(within(card('Radio')).getByTestId('health-word')).toHaveTextContent('Unavailable'));
        expect(within(card('Radio')).getByTestId('health-line').textContent).toMatch(/LiveKit/);
        v.unmount();
        h.radioThrow = true;
        renderIndex();
        await waitFor(() => expect(card('Radio')).toHaveAttribute('data-state', 'failed'));
        expect(within(card('Radio')).queryByText('Healthy')).toBeNull();
    });

    it('AI with its own key switched off is Off; with no key, Not set up; a home read that failed is "Couldn\'t read this."', async () => {
        h.aiConfig = { enabled: false };
        const v = renderIndex();
        await waitFor(() => expect(within(card('AI')).getByTestId('health-word')).toHaveTextContent('Off'));
        v.unmount();
        h.reads.set('console_home', () => canvasHome({ areas: { ...canvasHome().areas, connections: { state: 'ok', data: { ai: 'not_set_up', intelFeeds: 0 } } } }));
        const w = renderIndex();
        await waitFor(() => expect(within(card('AI')).getByTestId('health-word')).toHaveTextContent('Not set up'));
        expect(within(card('Feeds and keys')).getByTestId('health-word')).toHaveTextContent('Not set up');
        w.unmount();
        h.reads.set('console_home', () => canvasHome({ areas: { ...canvasHome().areas, connections: { state: 'unavailable' } } }));
        renderIndex();
        await waitFor(() => expect(card('AI')).toHaveAttribute('data-state', 'failed'));
        expect(card('Feeds and keys')).toHaveAttribute('data-state', 'failed');
    });
});

describe('Connections — routing from the one vocabulary, one key per change', () => {
    it('every routable kind is a row named from ALERT_ROUTES, its description and the EAM note said; the appeal is in-app only', async () => {
        renderIndex();
        const routing = await screen.findByTestId('routing');
        await waitFor(() => expect(within(routing).getAllByRole('combobox')).toHaveLength(ALERT_ROUTE_CONFIG_KEYS.length));
        for (const key of ALERT_ROUTE_CONFIG_KEYS) {
            const route = alertRouteForKey(key);
            if (!route) throw new Error(`no route for ${key}`);
            expect(within(routing).getByRole('combobox', { name: `${route.name} channel` })).toBeInTheDocument();
            expect(routing.textContent).toContain(route.desc);
        }
        expect(routing.textContent).toContain(ROUTE_ID.eam.note as string);
        const appeal = within(routing).getByTestId('route-appeal');
        expect(within(appeal).queryByRole('combobox')).toBeNull();
        expect(within(appeal).getByTestId('route-locked')).toHaveTextContent('In-app only');
    });

    it('a saved channel the bot cannot see is "Channel missing", invalid, and Re-route lands on it', async () => {
        renderIndex();
        const select = await screen.findByRole('combobox', { name: `${ROUTE_ID.request.name} channel` }) as HTMLSelectElement;
        expect(select.value).toBe(CANVAS_CHANNELS.dispatch);
        expect(select.selectedOptions[0].textContent).toBe('Not in the bot’s list');
        expect(select).toHaveAttribute('aria-invalid', 'true');
        expect(within(screen.getByTestId('route-request')).getByText('Channel missing')).toBeInTheDocument();
        fireEvent.click(within(card('Discord')).getByRole('button', { name: 'Re-route' }));
        expect(document.activeElement).toBe(select);
    });

    it('a change writes exactly that one key, and the row says the server\'s refusal without its support reference', async () => {
        renderIndex();
        const select = await screen.findByRole('combobox', { name: `${ROUTE_ID.request.name} channel` });
        fireEvent.change(select, { target: { value: CANVAS_CHANNELS.dispatchLive } });
        await waitFor(() => expect(h.updateDiscordConfig).toHaveBeenCalledTimes(1));
        expect(h.updateDiscordConfig).toHaveBeenCalledWith({ newRequestChannelId: CANVAS_CHANNELS.dispatchLive });
        h.updateDiscordConfig.mockRejectedValueOnce(new Error('newRequestChannelId must be a Discord channel id. (ref: 9f2c)'));
        fireEvent.change(screen.getByRole('combobox', { name: `${ROUTE_ID.op.name} channel` }), { target: { value: CANVAS_CHANNELS.general } });
        const alert = await within(screen.getByTestId('route-op')).findByRole('alert');
        expect(alert).toHaveTextContent(/^newRequestChannelId must be a Discord channel id\.$/);
    });

    it('an empty route says what still happens in the app; crafting says what it inherits', async () => {
        renderIndex();
        const intel = await screen.findByTestId('route-intel');
        expect(within(intel).getByTestId('route-in-app')).toHaveTextContent(ROUTE_ID.intel.inApp);
        expect(within(screen.getByTestId('route-craft')).getByTestId('route-inherits')).toHaveTextContent('→ inherits the request channel');
        expect(within(screen.getByTestId('route-eam')).getByTestId('route-ping')).toHaveTextContent('Pings @here');
    });

    it('a route that falls back to the lost channel says so, and its empty choice is never "Not posted" while it inherits', async () => {
        renderIndex();
        const craft = await screen.findByTestId('route-craft');
        // The canvas org: crafting has no channel of its own and inherits the request channel the bot lost.
        expect(within(craft).getByTestId('route-inherits')).toHaveTextContent('→ inherits the request channel, which the bot can’t see');
        const select = within(craft).getByRole('combobox', { name: `${ROUTE_ID.craft.name} channel` }) as HTMLSelectElement;
        expect(select.value).toBe('');
        expect(select.selectedOptions[0].textContent).toBe('Same as requests');
        // A route that falls back to nothing is the plain "Not posted".
        expect((within(screen.getByTestId('route-intel')).getByRole('combobox') as HTMLSelectElement).selectedOptions[0].textContent).toBe('Not posted');
    });

    it('a route that inherits a reachable channel is not raised', async () => {
        h.discordConfig = { ...CANVAS_DISCORD_CONFIG, newRequestChannelId: CANVAS_CHANNELS.dispatchLive };
        renderIndex();
        const craft = await screen.findByTestId('route-craft');
        expect(within(craft).getByTestId('route-inherits')).toHaveTextContent('→ inherits #dispatch-live');
        expect(within(craft).getByTestId('route-inherits')).not.toHaveTextContent('can’t see');
        await waitFor(() => expect(within(card('Discord')).getByTestId('health-word')).toHaveTextContent('Healthy'));
    });

    it('the list did not come back but the bot is set: channel ids can still be typed, and a typed one saves on Save', async () => {
        h.channels = { channels: [], error: 'Could not reach the Discord API. Try again in a moment.', guildId: '1', guildName: null };
        renderIndex();
        const input = await screen.findByRole('textbox', { name: `${ROUTE_ID.intel.name} channel` });
        fireEvent.change(input, { target: { value: ' 101000000000000077 ' } });
        fireEvent.click(within(screen.getByTestId('route-intel')).getByRole('button', { name: 'Save' }));
        await waitFor(() => expect(h.updateDiscordConfig).toHaveBeenCalledWith({ intelChannelId: '101000000000000077' }));
    });
});

describe('Connections — no credential anywhere', () => {
    it('the index and the Discord page carry no credential field and never name a token or secret field', async () => {
        const v = renderIndex();
        await screen.findByTestId('routing');
        await waitFor(() => expect(screen.getAllByRole('combobox').length).toBeGreaterThan(0));
        const sweep = () => {
            expect(document.querySelector('input[type="password"]')).toBeNull();
            expect(screen.queryByLabelText(/token|secret|api key|client id|guild id/i)).toBeNull();
        };
        sweep();
        const rail = screen.getByTestId('portal-rail');
        expect(rail.querySelector('input, select, textarea')).toBeNull();
        expect(within(rail).getByTestId('portal-row-discord')).toHaveTextContent('Connected to Jim’s Rescue');
        expect(within(rail).queryByRole('link')).toBeNull();
        v.unmount();
        renderDiscord();
        await screen.findByTestId('routing');
        sweep();
        expect(screen.queryByRole('button', { name: /disconnect/i })).toBeNull();
    });
});

describe('Connections › Discord (1j)', () => {
    it('says which server the bot answered from, and repairs a lost channel in place with one write', async () => {
        renderDiscord();
        await waitFor(() => expect(screen.getByText('Jim’s Rescue', { selector: 'strong' }).parentElement).toHaveTextContent(/Connected to Jim’s Rescue · the bot can post to 5 channels\.$/));
        // The page's own check only: the bot's list past its cache, never LiveKit (Radio's page asks that).
        expect(h.rpcLog).toEqual([{ action: 'discord:list_channels_admin', payload: { forceRefresh: true } }]);
        const repair = screen.getByTestId('discord-repair');
        expect(repair).toHaveTextContent('The channel for new service request isn’t in the bot’s list');
        const button = within(repair).getByRole('button', { name: 'Repair' });
        expect(button).toBeDisabled();
        fireEvent.change(within(repair).getByRole('combobox', { name: `New channel for ${ROUTE_ID.request.name}` }), { target: { value: CANVAS_CHANNELS.dispatchLive } });
        fireEvent.click(button);
        await waitFor(() => expect(h.updateDiscordConfig).toHaveBeenCalledWith({ newRequestChannelId: CANVAS_CHANNELS.dispatchLive }));
    });

    it('two routes on ONE lost channel are said as one channel, never "2 channels"', async () => {
        h.discordConfig = { ...CANVAS_DISCORD_CONFIG, craftingRequestChannelId: CANVAS_CHANNELS.dispatch };
        renderDiscord();
        const repair = await screen.findByTestId('discord-repair');
        expect(repair).toHaveTextContent('The channel for new service request and crafting request isn’t in the bot’s list');
        expect(repair).not.toHaveTextContent('2 channels');
        expect(repair).toHaveTextContent('It was deleted, or the bot lost access to it. New service request and Crafting request aren’t being posted to Discord until they point at a channel that works');
    });

    it('two lost channels are said as two', async () => {
        h.discordConfig = { ...CANVAS_DISCORD_CONFIG, intelChannelId: '101000000000000555' };
        renderDiscord();
        const repair = await screen.findByTestId('discord-repair');
        expect(repair).toHaveTextContent('2 channels aren’t in the bot’s list');
        // Crafting falls back to the lost request channel, so it is named with them.
        expect(repair).toHaveTextContent('They were deleted, or the bot lost access to them. New service request, Intel bulletin and Crafting request aren’t being posted');
    });

    it('no repair panel when every saved channel is reachable', async () => {
        h.discordConfig = { ...CANVAS_DISCORD_CONFIG, newRequestChannelId: CANVAS_CHANNELS.dispatchLive };
        renderDiscord();
        await screen.findByRole('combobox', { name: `${ROUTE_ID.request.name} channel` });
        expect(screen.queryByTestId('discord-repair')).toBeNull();
    });

    it('the ping settings sit on their routes and each saves its own key', async () => {
        renderDiscord();
        const ping = await screen.findByRole('combobox', { name: 'Also ping' });
        fireEvent.change(ping, { target: { value: CANVAS_DISCORD_ROLES[1].id } });
        await waitFor(() => expect(h.updateDiscordConfig).toHaveBeenCalledWith({ eamPingRoleId: CANVAS_DISCORD_ROLES[1].id }));
    });

    // Light mode, item 5: a role's dot is Discord's colour drawn through lib/orgTheme.ts drawnColour. Killed by drawing the
    // stored colour raw on light (Medical's sky stands 2.1:1 on the panel) or fitting it on dark.
    it('light mode: a role\'s dot is its colour as stored on dark and fitted for a mark on light', async () => {
        const { drawnColour, MARK_FLOOR } = await import('../lib/orgTheme');
        const rgbOf = (hex: string) => `rgb(${[1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
        const medical = CANVAS_DISCORD_ROLES[1];
        const dot = async () => (await screen.findByTestId(`mapping-${medical.id}`)).querySelector('span.rounded-full') as HTMLElement;
        renderDiscord();
        expect((await dot()).style.background).toBe(rgbOf(medical.color));
        cleanup();
        document.body.setAttribute('data-ground', 'light');
        try {
            renderDiscord();
            const fitted = drawnColour(medical.color, 'light', MARK_FLOOR)!;
            expect(fitted).not.toBe(medical.color);
            expect((await dot()).style.background).toBe(rgbOf(fitted));
        } finally {
            document.body.removeAttribute('data-ground');
        }
    });

    it('the roles: a mapping opens to its selects; the set select offers neither the Client set nor the Admin set', async () => {
        renderDiscord();
        const command = await screen.findByTestId(`mapping-${CANVAS_DISCORD_ROLES[0].id}`);
        expect(within(command).getByTestId('mapping-words')).toHaveTextContent('Director · Deputy');
        expect(screen.getByTestId('mapped-count')).toHaveTextContent('3 mapped');
        fireEvent.click(within(command).getByRole('button', { name: /@Command: Director · Deputy\. Change/ }));
        const set = within(command).getByRole('combobox', { name: 'Permission set' }) as HTMLSelectElement;
        expect(Array.from(set.options).map((o) => o.textContent)).toEqual(['No set', 'Member', 'Dispatcher', 'Deputy', 'Comms officer']);
        fireEvent.change(set, { target: { value: '6' } });
        await waitFor(() => expect(h.updateRankMapping).toHaveBeenCalledWith(CANVAS_DISCORD_ROLES[0].id, '31', '6'));
        fireEvent.change(within(command).getByRole('combobox', { name: 'Rank' }), { target: { value: '32' } });
        await waitFor(() => expect(h.updateRankMapping).toHaveBeenLastCalledWith(CANVAS_DISCORD_ROLES[0].id, '32', '5'));
    });

    it('a role mapped to a set not offered here (the Admin set) shows that set, never "No set", and it cannot be picked again', async () => {
        h.roleMappings = { ...CANVAS_ROLE_MAPPINGS, [CANVAS_DISCORD_ROLES[1].id]: '4' };
        renderDiscord();
        const medical = await screen.findByTestId(`mapping-${CANVAS_DISCORD_ROLES[1].id}`);
        fireEvent.click(within(medical).getByRole('button'));
        const set = within(medical).getByRole('combobox', { name: 'Permission set' }) as HTMLSelectElement;
        expect(set.value).toBe('4');
        const saved = Array.from(set.options).find((o) => o.value === '4');
        expect(saved?.textContent).toBe('Admin');
        expect(saved?.disabled).toBe(true);
    });

    it('a saved ping role the fetched list no longer has is said as such, never "No role"', async () => {
        h.discordConfig = { ...CANVAS_DISCORD_CONFIG, eamPingRoleId: '209999999999999999' };
        renderDiscord();
        const eam = await screen.findByTestId('route-eam');
        const ping = within(eam).getByRole('combobox', { name: 'Also ping' }) as HTMLSelectElement;
        expect(ping.value).toBe('209999999999999999');
        expect(ping.selectedOptions[0]?.textContent).toBe('A role not in the fetched list');
    });

    it('a role mapped to a rank wears its insignia beside the words', async () => {
        const director = CANVAS_MAPPING_RANKS[0];
        director.iconUrl = 'https://cdn.example.org/dir.webp';
        try {
            renderDiscord();
            const command = await screen.findByTestId(`mapping-${CANVAS_DISCORD_ROLES[0].id}`);
            expect(command.querySelector('[data-rank-insignia] img')).toHaveAttribute('src', director.iconUrl);
            expect(document.querySelectorAll('[data-rank-insignia]')).toHaveLength(1);
        } finally {
            director.iconUrl = '';
        }
    });

    it('without admin:user:update_role: no set select at all, and a role that hands out a set is words only (no control)', async () => {
        h.perms = new Set(['admin:config:discord']);
        renderDiscord();
        const command = await screen.findByTestId(`mapping-${CANVAS_DISCORD_ROLES[0].id}`);
        expect(within(command).queryByRole('button')).toBeNull();
        expect(within(command).getByTestId('mapping-words')).toHaveTextContent('Director · Deputy');
        expect(screen.getByTestId('role-mapping')).toHaveTextContent('A role that hands out a permission set is changed only by someone holding admin:user:update_role.');
        const medical = screen.getByTestId(`mapping-${CANVAS_DISCORD_ROLES[1].id}`);
        fireEvent.click(within(medical).getByRole('button'));
        expect(within(medical).getByRole('combobox', { name: 'Rank' })).toBeInTheDocument();
        expect(within(medical).queryByRole('combobox', { name: 'Permission set' })).toBeNull();
    });

    it('the Client role\'s id unknown (or not the first system set): the set select is not drawn — fail closed', async () => {
        h.clientRoleId = null;
        const v = renderDiscord();
        const medical = await screen.findByTestId(`mapping-${CANVAS_DISCORD_ROLES[1].id}`);
        fireEvent.click(within(medical).getByRole('button'));
        expect(within(medical).queryByRole('combobox', { name: 'Permission set' })).toBeNull();
        v.unmount();
        h.clientRoleId = 2;
        renderDiscord();
        const m2 = await screen.findByTestId(`mapping-${CANVAS_DISCORD_ROLES[1].id}`);
        fireEvent.click(within(m2).getByRole('button'));
        expect(within(m2).queryByRole('combobox', { name: 'Permission set' })).toBeNull();
    });

    it('a refused set mapping is said on its card in the editor\'s words', async () => {
        h.updateRankMapping.mockRejectedValueOnce(new Error('Forbidden: cannot assign a role with higher privileges than your own (ref: a1b2)'));
        renderDiscord();
        const medical = await screen.findByTestId(`mapping-${CANVAS_DISCORD_ROLES[1].id}`);
        fireEvent.click(within(medical).getByRole('button'));
        fireEvent.change(within(medical).getByRole('combobox', { name: 'Permission set' }), { target: { value: '3' } });
        expect(await within(medical).findByRole('alert')).toHaveTextContent('You can’t map a Discord role to a permission set above your own.');
    });

    it('Fetch server roles and Sync all members; a fetch that fails says so', async () => {
        renderDiscord();
        fireEvent.click(await screen.findByRole('button', { name: 'Sync all members' }));
        expect(h.setIsSyncUsersModalOpen).toHaveBeenCalledWith(true);
        h.syncDiscordRoles.mockRejectedValueOnce(new Error('Discord bot lacks the Manage Roles permission.'));
        fireEvent.click(screen.getByRole('button', { name: 'Fetch server roles' }));
        expect(await within(screen.getByTestId('role-mapping')).findByRole('alert')).toHaveTextContent('Discord bot lacks the Manage Roles permission.');
    });

    it('no roles fetched yet says so, never an empty grid', async () => {
        h.synced = [];
        renderDiscord();
        expect(await screen.findByTestId('no-roles')).toHaveTextContent('No roles fetched yet.');
    });
});

describe('connectionsModel — the rules, pure', () => {
    it('mappableSets: Client by ROLE ID, Admin as the server places it (the fourth system set), or null', () => {
        expect(model.mappableSets(CANVAS_SETS, 1)?.map((r) => r.id)).toEqual([2, 3, 5, 6]);
        expect(model.mappableSets(CANVAS_SETS, null)).toBeNull();
        expect(model.mappableSets(CANVAS_SETS, 2)).toBeNull();
        expect(model.mappableSets(CANVAS_SETS.filter((r) => r.id !== 4), 1)).toBeNull();
    });

    it('discordHealth counts distinct saved channels, never the routes, and calls nothing missing before the list answers', () => {
        const views = model.routeViews({ ...CANVAS_DISCORD_CONFIG, craftingRequestChannelId: CANVAS_CHANNELS.opsFeed }, canvasChannelList());
        expect(model.missingRoutes(views).map((v) => v.route.id)).toEqual(['request']);
        expect(model.discordHealth(canvasChannelList(), { ...CANVAS_DISCORD_CONFIG, craftingRequestChannelId: CANVAS_CHANNELS.opsFeed }).line).toBe('2 of 3 channels reachable. Not posting: New service request.');
        expect(model.missingRoutes(model.routeViews(CANVAS_DISCORD_CONFIG, null))).toEqual([]);
        expect(model.discordHealth(canvasChannelList(), {}).word).toBe('Healthy');
        expect(model.discordHealth(canvasChannelList(), {}).line).toBe('Connected to Jim’s Rescue. Nothing posts to a channel yet.');
    });

    it('mappingRefusal turns the escalation guard\'s refusals into sentences and passes anything else through', () => {
        expect(model.mappingRefusal('Forbidden: only Admins can assign the Admin role')).toBe('Only someone on the Admin set can hand out the Admin set.');
        expect(model.mappingRefusal('Forbidden: missing admin:user:update_role permission')).toBe('Mapping a permission set needs admin:user:update_role.');
        // The server's refusal of a rank-only write over a stored set (tests/rankMappingSetGuard.test.ts feeds the
        // handler's own thrown words through this, so a reworded guard turns that file red).
        expect(model.mappingRefusal('Forbidden: this Discord role hands out a permission set; changing it needs admin:user:update_role'))
            .toBe('This role hands out a permission set now, so changing it needs admin:user:update_role.');
        expect(model.mappingRefusal('Something else.')).toBe('Something else.');
    });
});

describe('Connections › Discord: the page of the bot alone', () => {
    it('draws no client invite for anyone, an owner holding the branding permission included', async () => {
        h.perms = new Set([...OWNER, 'admin:config:branding']);
        renderDiscord();
        await settle();
        expect(screen.getByTestId('routing')).toBeInTheDocument();
        expect(screen.queryByTestId('client-invite')).toBeNull();
        expect(screen.queryByLabelText('Invite link')).toBeNull();
        expect(h.updateHeroCardConfig).not.toHaveBeenCalled();
    });

    it('the bot\'s section is admin:config:discord\'s: without it, not drawn and not read', async () => {
        let asked = 0;
        h.reads.set('discord_bot', () => {
            asked += 1;
            return { discordBot: { configured: true, enabled: false, state: null, keepOpChannels: false, updatedAt: null, checklist: null, inviteHref: null } };
        });
        h.perms = new Set(['admin:config:branding']);
        const v = renderDiscord();
        await settle();
        expect(screen.queryByTestId('discord-bot')).toBeNull();
        expect(asked).toBe(0);
        v.unmount();
        h.perms = new Set(OWNER);
        renderDiscord();
        await settle();
        expect(within(screen.getByTestId('discord-bot')).getByRole('heading', { name: 'Commands and voice' })).toBeInTheDocument();
        expect(asked).toBe(1);
    });

});

describe('Connections › Discord › Notices by kind (the notice group of ALERT_ROUTES)', () => {
    it('five rows from the notice group, each its kind and sentence, one key per change; the routing above keeps the module rows', async () => {
        h.discordConfig = { ...CANVAS_DISCORD_CONFIG, noticeWorkChannelId: CANVAS_CHANNELS.hrPrivate };
        renderDiscord();
        const notices = await screen.findByTestId('notice-routing');
        expect(within(notices).getByRole('heading', { name: 'Notices by kind' })).toBeInTheDocument();
        const rows = within(notices).getAllByTestId(/^route-(request|op|eam|intel|craft|appeal|notice_[a-z_]+)$/);
        expect(rows.map((r) => r.getAttribute('data-testid'))).toEqual(NOTICE_ROUTES.map((r) => `route-${r.id}`));
        for (const route of NOTICE_ROUTES) {
            const row = within(notices).getByTestId(`route-${route.id}`);
            expect(within(row).getByRole('combobox', { name: `${route.name} channel` })).toBeInTheDocument();
            expect(within(row).getByTestId('route-desc')).toHaveTextContent(`${route.desc}.`);
        }
        expect(within(notices).getByTestId('route-notice_about_me')).toHaveTextContent('Certificates members choose to announce.');
        expect((within(notices).getByRole('combobox', { name: 'Work waiting on me channel' }) as HTMLSelectElement).value).toBe(CANVAS_CHANNELS.hrPrivate);
        // An unset kind says what still happens: its notices reach their members in the app.
        expect(within(within(notices).getByTestId('route-notice_trade')).getByTestId('route-in-app')).toHaveTextContent('Still reaches the members it is for in the app.');
        // The routing above is the module group alone.
        const routing = screen.getByTestId('routing');
        expect(within(routing).queryAllByTestId(/^route-notice_/)).toHaveLength(0);
        expect(within(routing).getAllByTestId(/^route-(request|op|eam|intel|craft|appeal|notice_[a-z_]+)$/).map((r) => r.getAttribute('data-testid'))).toEqual(MODULE_ALERT_ROUTES.map((r) => `route-${r.id}`));
        fireEvent.change(within(notices).getByRole('combobox', { name: 'Trade channel' }), { target: { value: CANVAS_CHANNELS.general } });
        await waitFor(() => expect(h.updateDiscordConfig).toHaveBeenCalledWith({ noticeTradeChannelId: CANVAS_CHANNELS.general }));
        expect(h.updateDiscordConfig).toHaveBeenCalledTimes(1);
    });

    it('a saved notice channel the bot cannot see is "Channel missing" on its row', async () => {
        h.discordConfig = { ...CANVAS_DISCORD_CONFIG, noticeOrgBusinessChannelId: '101000000000000555' };
        renderDiscord();
        const row = await screen.findByTestId('route-notice_org_business');
        expect(within(row).getByText('Channel missing')).toBeInTheDocument();
        expect(within(row).getByRole('combobox', { name: 'Org business channel' })).toHaveAttribute('aria-invalid', 'true');
    });

    it('the emergency row says the emergency message’s own channel, has no picker, and goes to its route', async () => {
        renderDiscord();
        const row = await screen.findByTestId('notice-route-emergency');
        expect(row).toHaveTextContent('Emergency messages');
        expect(within(row).getByTestId('notice-emergency-channel')).toHaveTextContent('#announcements');
        expect(within(row).queryByRole('combobox')).toBeNull();
        fireEvent.click(within(row).getByRole('button', { name: 'Change the emergency message’s channel' }));
        expect(document.activeElement).toBe(screen.getByRole('combobox', { name: `${ROUTE_ID.eam.name} channel` }));
        expect(within(row).getByTestId('notice-emergency-words')).toHaveTextContent('Always posted in full to the emergency message’s own channel.');
    });

    it('with no emergency channel set, the row never says "Always posted" beside "Not posted"', async () => {
        h.discordConfig = { ...CANVAS_DISCORD_CONFIG, eamChannelId: '' };
        renderDiscord();
        const row = await screen.findByTestId('notice-route-emergency');
        expect(within(row).getByTestId('notice-emergency-channel')).toHaveTextContent('Not posted');
        expect(within(row).getByTestId('notice-emergency-words')).toHaveTextContent('Posted in full to the emergency message’s own channel once it has one.');
        expect(row).not.toHaveTextContent('Always posted');
    });

    it('hidden from a viewer without admin:config:discord, never greyed; not drawn while the bot is not in the server or did not answer', async () => {
        h.perms = new Set(['admin:config:branding']);
        const v = renderDiscord();
        await settle();
        expect(screen.queryByTestId('notice-routing')).toBeNull();
        expect(screen.queryByText('Notices by kind')).toBeNull();
        v.unmount();
        h.perms = new Set(OWNER);
        h.channels = { channels: [], error: DISCORD_BOT_NOT_CONFIGURED_MESSAGE, guildId: null, guildName: null };
        const w = renderDiscord();
        await waitFor(() => expect(screen.getByTestId('routing')).toHaveTextContent('Alerts can be routed once the bot is in your server.'));
        expect(screen.queryByTestId('notice-routing')).toBeNull();
        w.unmount();
        h.channelsThrow = true;
        renderDiscord();
        await settle();
        expect(screen.queryByTestId('notice-routing')).toBeNull();
    });
});
