/**
 * Connections: what each service's health says, in words, from the org's config plus the live checks the page makes when
 * it opens — the bot's channel list (`discord:list_channels_admin`) and the two voice carriers' own answers
 * (`radio:status` for LiveKit, `starcomms:status` for the Star Comms shard). Pure: no React, so the pages and the tests
 * read the same rules.
 *
 * Nothing here counts failures over time: the health ledger (dropped counts, the quiet alert, "degraded 4d") is
 * deferred. A check that did not come back is "Couldn't read this." on the page — never a zero and never Healthy.
 * No credential is read, shown or written anywhere on these pages.
 */
import { MODULE_ALERT_ROUTES, NOTICE_ROUTES, resolveDestination, type AlertRoute, type AlertRouteGroup } from '../../../../../lib/alertRoutes';
import { DISCORD_BOT_NOT_CONFIGURED_MESSAGE, type TenantWritableDiscordKey } from '../../../../../lib/discordConfigKeys';
import { unavailableSentence, type VoiceCarrier } from '../../../../../lib/occupancy';
import type { ConsolePageId } from '../../../../../lib/adminConsole/pages';
import type { BotChecklist, DiscordBotRead, DiscordConfig, DiscordRole, GuildChannelSummary, ListGuildChannelsResult, RadioStatusRead, Role, StarCommsStatusRead } from '../../../../../types';
import { grouped } from '../shell/consoleNav';

// ── The live checks ────────────────────────────────────────────────────────────────────────────

/** A live check: still out, its answer, or no answer at all (the read itself failed). */
export type LiveCheck<T> = { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error' };

/**
 * The org's voice, both carriers' own answers. Either one is a voice server — the header's radio is drawn for
 * either — so the Radio card reads both, and one that did not answer fails the whole check.
 */
export interface VoiceRead {
    livekit: RadioStatusRead;
    starComms: StarCommsStatusRead;
    /**
     * Star Comms' keys are in the portal but its module is off: the shard is not asked (every `starcomms:` action
     * answers 403 while the module is off), and the org has switched that voice server off itself.
     */
    starCommsOff?: boolean;
}

/** Text (0) and announcement (5): the two channel kinds a bot can post an embed to. */
const POSTABLE_TYPES: ReadonlySet<number> = new Set([0, 5]);

const isChannel = (v: unknown): v is GuildChannelSummary => {
    if (v === null || typeof v !== 'object') return false;
    const c = v as Record<string, unknown>;
    return typeof c.id === 'string' && typeof c.name === 'string' && typeof c.type === 'number';
};

/**
 * The channel list's answer, read defensively (the setup wizard's rule): a body that is not the shape is "no answer",
 * never an empty, healthy list.
 */
export function landChannels(raw: unknown): ListGuildChannelsResult | null {
    if (raw === null || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!Array.isArray(r.channels)) return null;
    if (r.error !== null && typeof r.error !== 'string') return null;
    return {
        channels: r.channels.filter(isChannel),
        error: typeof r.error === 'string' ? r.error : null,
        guildId: typeof r.guildId === 'string' ? r.guildId : null,
        guildName: typeof r.guildName === 'string' && r.guildName.trim() !== '' ? r.guildName.trim() : null,
        categories: Array.isArray(r.categories) ? r.categories.filter(isCategory).map(({ id, name }) => ({ id, name })) : [],
    };
}

const isCategory = (v: unknown): v is { id: string; name: string } => {
    if (v === null || typeof v !== 'object') return false;
    const c = v as Record<string, unknown>;
    return typeof c.id === 'string' && typeof c.name === 'string';
};

const CHECKLIST_KEYS: ReadonlyArray<keyof BotChecklist> = ['send', 'react', 'connect', 'move', 'manageChannels'];

/**
 * The `discord_bot` subset in its shape, or null: the section then says it could not load, never "off". Rebuilt field by field, so nothing else the server might send
 * reaches a screen. A checklist that is not all five is no checklist: a missing answer never reads as a "no".
 */
export function landBotRead(raw: unknown): DiscordBotRead | null {
    const bot = (raw as { discordBot?: unknown } | null | undefined)?.discordBot;
    if (bot === null || typeof bot !== 'object') return null;
    const b = bot as Record<string, unknown>;
    if (typeof b.configured !== 'boolean' || typeof b.enabled !== 'boolean') return null;
    const checks = b.checklist as Record<string, unknown> | null | undefined;
    const checklist = checks && CHECKLIST_KEYS.every((k) => typeof checks[k] === 'boolean') ? (checks as unknown as BotChecklist) : null;
    return {
        configured: b.configured,
        enabled: b.enabled,
        state: typeof b.state === 'string' ? (b.state as DiscordBotRead['state']) : null,
        keepOpChannels: b.keepOpChannels === true,
        updatedAt: typeof b.updatedAt === 'string' ? b.updatedAt : null,
        checklist,
        inviteHref: typeof b.inviteHref === 'string' && b.inviteHref.startsWith('https://discord.com/') ? b.inviteHref : null,
    };
}

/** The channels the bot can post to, in the server's order. */
export function postableChannels(result: ListGuildChannelsResult | null): GuildChannelSummary[] {
    if (!result || result.error !== null) return [];
    return result.channels.filter((c) => POSTABLE_TYPES.has(c.type)).sort((a, b) => a.position - b.position);
}

/** The bot is in the server and answered: the only truthful "connected". */
export const botConnected = (result: ListGuildChannelsResult | null): boolean => result !== null && result.error === null;
/** The server's own sentence for "no bot yet" (one constant, both programs). */
export const botNotSetUp = (result: ListGuildChannelsResult | null): boolean => result !== null && result.error === DISCORD_BOT_NOT_CONFIGURED_MESSAGE;

// ── The routes ─────────────────────────────────────────────────────────────────────────────────

const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export interface RouteView {
    route: AlertRoute;
    /** The setting the row writes; null for a route that is in-app only (the appeal). */
    key: TenantWritableDiscordKey | null;
    /** The channel saved on this route itself ('' when none). */
    own: string;
    /** The saved channel is not in the bot's list (only said once the list has answered). */
    missing: boolean;
    /** The channel an empty route inherits (crafting → new requests), or null. */
    inherits: string | null;
    /** The channel it inherits is not in the bot's list: the route is not posted either (crafting falls back to it). */
    inheritsMissing: boolean;
}

/**
 * Every route of one group in the one vocabulary's order, with what it posts to now: the module group (the default:
 * "Where things get posted", the index's routing, the health) or the notice group. `missing` needs the bot's list;
 * without one (still reading, or the bot did not answer) nothing is called missing.
 */
export function routeViews(cfg: Partial<DiscordConfig>, result: ListGuildChannelsResult | null, group: AlertRouteGroup = 'module'): RouteView[] {
    const listed = botConnected(result) ? new Set(postableChannels(result).map((c) => c.id)) : null;
    return (group === 'notice' ? NOTICE_ROUTES : MODULE_ALERT_ROUTES).map((route) => {
        const dest = resolveDestination(route, cfg);
        const own = route.configKey ? trimmed(cfg[route.configKey]) : '';
        const inherits = own === '' && dest.inheritedFrom !== null ? dest.channelId : null;
        return {
            route,
            key: route.configKey,
            own,
            missing: listed !== null && own !== '' && !listed.has(own),
            inherits,
            inheritsMissing: listed !== null && inherits !== null && !listed.has(inherits),
        };
    });
}

/** The routes whose OWN saved channel the bot cannot see — the ones a re-route or a repair points somewhere else. */
export const missingRoutes = (views: readonly RouteView[]): RouteView[] => views.filter((v) => v.missing);

/**
 * Every route not being posted because of a lost channel: its own, or the one it falls back to (crafting posts to the
 * request channel when it has none — api/actions/blueprints.ts), so a lost request channel silences both.
 */
export const notPostingRoutes = (views: readonly RouteView[]): RouteView[] => views.filter((v) => v.missing || v.inheritsMissing);

/** "a", "a and b", "a, b and c". */
export const joinWords = (words: readonly string[]): string =>
    words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;

/**
 * The Discord page's lost-channel banner (1j), counted in CHANNELS — two routes on one lost channel are one lost
 * channel — and naming every route that is not being posted, the ones that fall back to a lost channel included.
 */
export function lostChannelWords(views: readonly RouteView[]): { title: string; body: string } {
    const lost = missingRoutes(views);
    const channels = new Set(lost.map((v) => v.own)).size;
    const silenced = notPostingRoutes(views).map((v) => v.route.name);
    const routes = lost.map((v) => v.route.name);
    const one = silenced.length === 1;
    const title = channels === 1
        ? `The channel for ${joinWords(routes.map((r) => r.toLowerCase()))} isn’t in the bot’s list`
        : `${grouped(channels)} channels aren’t in the bot’s list`;
    const what = channels === 1 ? 'It was deleted, or the bot lost access to it.' : 'They were deleted, or the bot lost access to them.';
    return {
        title,
        body: `${what} ${joinWords(silenced)} ${one ? 'isn’t' : 'aren’t'} being posted to Discord until ${one ? 'it points' : 'they point'} at a channel that works; the app still tells the people who act on ${one ? 'it' : 'them'}.`,
    };
}

// ── Health, in words (a state spelled out beside every service, never colour alone) ───────

/** A registered status word (lib/statusVocabulary.ts), the one line under it, and the fix this page offers. */
export interface Health {
    word: 'Healthy' | 'Channel missing' | 'Unavailable' | 'Not set up' | 'Active' | 'Off' | 'Trusted';
    line: string;
    /** `reroute`: point the route at a channel that works. `portal`: only the owner's portal can fix it. */
    fix?: 'reroute' | 'portal';
}

export const PORTAL_WORDS = 'the Admin console, under Connections';

const channelsWord = (n: number): string => (n === 1 ? 'channel' : 'channels');

/** Discord: the bot's answer, the routes it can and cannot post to. */
export function discordHealth(result: ListGuildChannelsResult, cfg: Partial<DiscordConfig>): Health {
    if (botNotSetUp(result)) {
        return { word: 'Not set up', line: `No bot in your server yet. An admin connects one in ${PORTAL_WORDS}.`, fix: 'portal' };
    }
    if (result.error !== null) return { word: 'Unavailable', line: result.error };
    const views = routeViews(cfg, result);
    const saved = new Set(views.filter((v) => v.own !== '').map((v) => v.own));
    const lost = new Set(missingRoutes(views).map((v) => v.own));
    const where = result.guildName ? `Connected to ${result.guildName}` : 'Connected';
    if (saved.size === 0) return { word: 'Healthy', line: `${where}. Nothing posts to a channel yet.` };
    const reachable = saved.size - lost.size;
    const counted = `${grouped(reachable)} of ${grouped(saved.size)} ${channelsWord(saved.size)} reachable`;
    if (lost.size === 0) return { word: 'Healthy', line: `${where} · ${counted}.` };
    // Every route the lost channels silence, the ones falling back to them included (crafting → the request channel).
    const names = joinWords(notPostingRoutes(views).map((v) => v.route.name));
    return { word: 'Channel missing', line: `${counted}. Not posting: ${names}.`, fix: 'reroute' };
}

/** The voice carriers in the order they are named. */
const voiceCarriers = (read: VoiceRead): Array<{ name: string; carrier: VoiceCarrier; read: RadioStatusRead | StarCommsStatusRead }> => [
    { name: 'LiveKit', carrier: 'livekit', read: read.livekit },
    { name: 'Star Comms', carrier: 'starcomms', read: read.starComms },
];

const answering = (names: readonly string[]): string => `${names.join(' and ')} ${names.length === 1 ? 'is' : 'are'} answering.`;

/**
 * Radio: each voice carrier's own answer. "No voice server" only when neither LiveKit nor Star Comms is set up; a
 * carrier that did not answer is named in its own words, and one that did is said beside it.
 */
export function radioHealth(read: VoiceRead): Health {
    const set = voiceCarriers(read).filter((c) => c.read.configured);
    if (set.length === 0) {
        // The org set Star Comms up and switched its module off: its own choice, said as such — never "no voice server".
        if (read.starCommsOff === true) return { word: 'Off', line: 'Star Comms is set up, but its module is switched off in Modules. There is no LiveKit server.' };
        return { word: 'Not set up', line: `No voice server yet: nobody can join a voice net until an admin sets one up in ${PORTAL_WORDS}.`, fix: 'portal' };
    }
    const down: string[] = [];
    const up: string[] = [];
    for (const c of set) {
        if (!c.read.configured) continue;
        if (c.read.source === 'unavailable') down.push(unavailableSentence(c.carrier, c.read.reason));
        else up.push(c.name);
    }
    if (down.length > 0) return { word: 'Unavailable', line: [...down, ...(up.length > 0 ? [answering(up)] : [])].join(' ') };
    return { word: 'Healthy', line: answering(up) };
}

/** AI: from the org's config (no live check): whether the org's own key is saved, and the AI page's own switch. */
export function aiHealth(fact: 'own_key' | 'not_set_up', enabled: boolean): Health {
    if (fact === 'not_set_up') return { word: 'Not set up', line: `No AI key. An admin adds one in ${PORTAL_WORDS}.`, fix: 'portal' };
    return enabled
        ? { word: 'Active', line: 'Your own key, billed to you. AI features are on.' }
        : { word: 'Off', line: 'Your own key is saved. AI features are switched off on the AI page.' };
}

/** Intel feeds: how many the org trusts. */
export function intelHealth(feeds: number): Health {
    return feeds > 0
        ? { word: 'Trusted', line: `${grouped(feeds)} trusted ${feeds === 1 ? 'feed' : 'feeds'}.` }
        : { word: 'Not set up', line: 'No feeds trusted yet.' };
}

// ── The portal rail ──────────────────────────────────────────────

export type ServiceKey = 'discord' | 'radio' | 'ai' | 'intel';

export const SERVICE_PAGE: Readonly<Record<ServiceKey, ConsolePageId>> = Object.freeze({
    discord: 'connections.discord',
    radio: 'connections.radio',
    ai: 'connections.ai',
    intel: 'connections.intel',
});

export const SERVICE_NAME: Readonly<Record<ServiceKey, string>> = Object.freeze({
    discord: 'Discord',
    radio: 'Radio',
    ai: 'AI',
    intel: 'Intel feeds',
});

/** What the portal holds for Discord: the fact, never the token. */
export function discordPortalLine(check: LiveCheck<ListGuildChannelsResult>): string | null {
    if (check.status !== 'ok') return check.status === 'error' ? 'Couldn’t check the bot.' : null;
    if (botNotSetUp(check.data)) return 'Not connected';
    if (check.data.error !== null) return 'Set, but the bot didn’t answer';
    return check.data.guildName ? `Connected to ${check.data.guildName}` : 'Connected';
}

/** What the portal holds for voice: which carriers are set up, never their keys. */
export function radioPortalLine(check: LiveCheck<VoiceRead>): string | null {
    if (check.status !== 'ok') return check.status === 'error' ? 'Couldn’t check the voice server.' : null;
    // Star Comms' keys count as set up with its module off: the portal holds them, the console just doesn't ask.
    const set = voiceCarriers(check.data).filter((c) => c.read.configured || (c.carrier === 'starcomms' && check.data.starCommsOff === true)).map((c) => c.name);
    return set.length > 0 ? `${set.join(' and ')} · set up` : 'None configured';
}

export function aiPortalLine(fact: 'own_key' | 'not_set_up'): string {
    return fact === 'own_key' ? 'Your own key, billed to you' : 'No key';
}

// ── Discord roles → this org (1j; event-driven, rank or permission set, never a unit) ───────────

/**
 * The permission sets a Discord role may hand out on a sync, or null when the system sets cannot be placed (fail
 * closed: the set column is not drawn). The Client set is out by its ROLE ID (orgMeta, the server's answer). The
 * Admin set is out too — a sync would hand it to whoever holds the Discord role, so whoever manages roles in the
 * server would decide who runs the org; it is placed exactly as the server places the system sets
 * (lib/db/common.ts getSystemRoles: the `is_system` rows in id order, Client first, Admin fourth), and the client
 * draws the column only when its first system set IS the server's Client role.
 */
export function mappableSets(roles: readonly Role[], clientRoleId: number | null | undefined): Role[] | null {
    if (typeof clientRoleId !== 'number') return null;
    const system = roles.filter((r) => r.is_system === true).sort((a, b) => a.id - b.id);
    if (system.length < 4 || system[0].id !== clientRoleId) return null;
    const adminId = system[3].id;
    return roles.filter((r) => r.id !== clientRoleId && r.id !== adminId).sort((a, b) => a.id - b.id);
}

/** The roles with a rank or a set mapped. */
export function mappedCount(roles: readonly DiscordRole[], rankMappings: Record<string, string>, roleMappings: Record<string, string>): number {
    return roles.filter((r) => !!rankMappings[r.id] || !!roleMappings[r.id]).length;
}

/**
 * A refused mapping in the editor's words (the escalation guard, lib/db/users.ts assertCanAssignRole, answers the
 * same refusals as assigning a set by hand).
 */
export function mappingRefusal(words: string): string {
    if (/higher privileges than your own/i.test(words)) return 'You can’t map a Discord role to a permission set above your own.';
    if (/only Admins can assign the Admin role/i.test(words)) return 'Only someone on the Admin set can hand out the Admin set.';
    if (/missing admin:user:update_role/i.test(words)) return 'Mapping a permission set needs admin:user:update_role.';
    // The server's refusal of a write that would take a stored set away (a card that predates another admin's set
    // mapping, api/actions/admin.ts admin:update_rank_mapping); the refresh after it shows the set.
    if (/hands out a permission set/i.test(words)) return 'This role hands out a permission set now, so changing it needs admin:user:update_role.';
    return words;
}
