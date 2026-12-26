import type { DiscordBotRead, DiscordBotTurnOff, DiscordBotTurnOn } from '../../types.js';
import { cache } from '../cache.js';
import { supabase } from '../db/common.js';
import { toBotInteractionLink, type BotInteractionLink } from '../db/mappers.js';
import type { Tables } from '../db/rows.js';
import { log as baseLog } from '../log.js';
import { publicAddress } from '../installation.js';
import { botInviteHref, putGuildCommands, readBotApplication, readBotGuildChecklist, setInteractionsEndpoint } from '../discord.js';
import { getOrgSecret, readBotSecrets } from '../secrets.js';
import { closeGatewayFor, pokeGatewayLinks } from '../discordGateway/registry.js';
import { BOT_COMMAND_SET, BOT_COMMANDS_REV } from './commandSet.js';
import { BOT_BAD_GUILD, BOT_COMMANDS_REFUSED, BOT_COMMANDS_REFUSED_OFF, BOT_DISCORD_SILENT, BOT_FOREIGN_APP, BOT_NO_ADDRESS, BOT_NO_BOT, BOT_OFF_FIRST, BOT_TOKEN_REFUSED } from './words.js';

const log = baseLog.child({ module: 'lib.commsBot.link' });

/** The row could not be read or written. The code goes to the log; what reaches a screen is words, never the database's. */
function rowFailure(organizationId: string, code: string | undefined): Error {
    log.warn('the bot link could not be read or written', { organizationId, code: code ?? 'unknown' });
    return new Error('The bot could not be saved or read. Try again in a moment.');
}

/**
 * The org's bot link as the signed route reads it, always from memory: every row's link columns (`enabled, application_id, public_key, guild_id`,
 * Discord's `verify_key` public by Discord's design) read whole with the list's keyset pages of 1,000, at most once a minute. No delivery reads a row:
 * a linked org and an org with no row (a made-up id, a deleted org's whose application still points here) answer alike, from the same map, so neither
 * the time of an answer nor a count of reads tells which orgs turned the bot on, and nothing has to count reads on Discord's shared addresses.
 *
 * A list answers while it is under LINKS_TTL_MS old, so a row another process wrote is answered within a minute. Past LINKS_REFRESH_MS the next read
 * starts behind the answer, so while deliveries keep coming none waits. Past the minute a delivery waits for the one read that is out (every org alike,
 * so the wait tells nothing), for up to LINKS_WAIT_MS: Discord wants an answer inside 3 s. The last list answers instead, for up to LINKS_STALE_MS, only
 * while the last read failed or the one out has not answered in that time; with none that young, the delivery waits for the read whatever its time, and a
 * read that failed is the caller's (the route's 503). A failed read is tried again after LINKS_RETRY_MS at the soonest, whatever the traffic. A list past
 * LINKS_PAGES_MAX pages is refused, never cut: a cut list would answer "no link" for an org that has one.
 *
 * `forgetInteractionLink` (a turn-on, a turn-off, a Check again) re-reads that org's row at once, and that read answers for the org until a list read
 * started after it lands: Discord's PING during Turn on finds the new row, and a list read already out cannot answer with the old one. A delivery for
 * that org while its re-read is out waits for it. A re-read that failed answers the org's 503 until such a list lands, and asks for one at once.
 */

const LINK_SELECT = 'enabled, application_id, public_key, guild_id' as const;
const LINKS_SELECT = `organization_id, ${LINK_SELECT}` as const;
const LINKS_TTL_MS = 60_000;
const LINKS_REFRESH_MS = 45_000;
const LINKS_WAIT_MS = 1_500;
const LINKS_STALE_MS = 5 * 60_000;
const LINKS_RETRY_MS = 5_000;
const LINKS_PAGE = 1_000;
const LINKS_PAGES_MAX = 50;

type LinkRow = Pick<Tables<'comms_discord_links'>, 'organization_id' | 'enabled' | 'application_id' | 'public_key' | 'guild_id'>;
type Links = ReadonlyMap<string, BotInteractionLink>;

/** Every read below takes the next number when it starts: a later number saw every write a forget announced before it. */
let reads = 0;
let links: { byOrg: Links; at: number; seq: number } | null = null;
let linksLoad: Promise<Links> | null = null;
let linksTriedAt = Number.NEGATIVE_INFINITY;
/** A forget's re-read failed: the next delivery starts a list read, with the last list answering meanwhile. */
let linksDue = false;
/** The last list read failed: the last list answers past the minute (up to LINKS_STALE_MS) while the next is tried. */
let linksFailed = false;
/** The read out that a delivery waited LINKS_WAIT_MS for in vain: until it lands, the last list answers at once. */
let linksSlow: Promise<Links> | null = null;

/** One org's re-read after a forget. `answer` rejects when the read failed. */
interface Reread { seq: number; answer: Promise<BotInteractionLink | null>; failed: boolean }
const rereads = new Map<string, Reread>();

async function readLinks(): Promise<Map<string, BotInteractionLink>> {
    const byOrg = new Map<string, BotInteractionLink>();
    let after = '';
    for (let page = 0; page < LINKS_PAGES_MAX; page++) {
        let query = supabase.from('comms_discord_links').select(LINKS_SELECT);
        if (after) query = query.gt('organization_id', after);
        const { data, error } = await query.order('organization_id', { ascending: true }).limit(LINKS_PAGE);
        if (error) throw new Error(`readInteractionLink: ${error.code ?? 'read failed'}`);
        const rows = (data ?? []) as LinkRow[];
        for (const row of rows) byOrg.set(String(row.organization_id).toLowerCase(), toBotInteractionLink(row));
        if (rows.length < LINKS_PAGE) return byOrg;
        after = rows[rows.length - 1].organization_id;
    }
    throw new Error('readInteractionLink: more rows than the list holds');
}

function loadLinks(nowMs: number): Promise<Links> {
    if (linksLoad) return linksLoad;
    linksTriedAt = nowMs;
    const seq = ++reads;
    // Only the load still current writes (a test's reset drops one that is out).
    const load: Promise<Links> = readLinks()
        .then((byOrg) => {
            if (linksLoad !== load) return byOrg;
            links = { byOrg, at: nowMs, seq };
            linksFailed = false;
            // A re-read older than this list is answered by it; a newer one still answers for its org.
            for (const [org, reread] of rereads) if (reread.seq < seq) rereads.delete(org);
            linksDue = [...rereads.values()].some((r) => r.failed);
            return byOrg;
        }, (e: unknown) => {
            if (linksLoad === load) linksFailed = true;
            throw e;
        })
        .finally(() => { if (linksLoad === load) linksLoad = null; });
    linksLoad = load;
    return load;
}

/** Whether a list read may start now: one is out (it is joined), or the last began LINKS_RETRY_MS ago. */
const mayTryAt = (nowMs: number): boolean => linksLoad !== null || nowMs - linksTriedAt >= LINKS_RETRY_MS;

/** The list while it is under a minute old and nothing asked for another, else null. Past LINKS_REFRESH_MS it starts the next read behind the answer. */
function youngLinks(nowMs: number): Links | null {
    if (!links || linksDue || nowMs - links.at >= LINKS_TTL_MS) return null;
    if (nowMs - links.at >= LINKS_REFRESH_MS && mayTryAt(nowMs)) loadLinks(nowMs).catch(() => undefined);
    return links.byOrg;
}

/** The read out, or `held` once it has failed or not answered within LINKS_WAIT_MS (then `held` answers at once until it lands). */
async function waitedFor(load: Promise<Links>, held: Links): Promise<Links> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), LINKS_WAIT_MS); });
    try {
        const landed = await Promise.race([load, late]);
        if (landed) return landed;
        if (linksLoad === load) linksSlow = load;
        return held;
    } catch {
        return held;
    } finally {
        clearTimeout(timer);
    }
}

/** The list as of the last read (see above). Throws when no list young enough can answer. */
async function heldLinks(nowMs: number): Promise<Links> {
    const young = youngLinks(nowMs);
    if (young) return young;
    const held = links && nowMs - links.at < LINKS_STALE_MS ? links : null;
    const mayTry = mayTryAt(nowMs);
    // At once from the last list: under the minute (a forget's failed re-read asked for the next), after a failed read, or while the read out is late.
    if (held && (nowMs - held.at < LINKS_TTL_MS || linksFailed || !mayTry || (linksLoad !== null && linksLoad === linksSlow))) {
        if (mayTry) loadLinks(nowMs).catch(() => undefined);
        return held.byOrg;
    }
    if (!mayTry) throw new Error('readInteractionLink: the list could not be read');
    const load = loadLinks(nowMs);
    return held ? waitedFor(load, held.byOrg) : load;
}

export async function readInteractionLink(organizationId: string, nowMs: number = Date.now()): Promise<BotInteractionLink | null> {
    if (!organizationId) throw new Error('readInteractionLink: organizationId is required');
    const org = organizationId.toLowerCase();
    // A young list answers with no await. The list is asked first even for an org a forget re-read, so its refresh never waits on that org's traffic.
    const listed = youngLinks(nowMs) ?? await heldLinks(nowMs);
    const reread = rereads.get(org);
    return reread ? reread.answer : listed.get(org) ?? null;
}

/** A turn-on, a turn-off or a Check again changed the row: this process re-reads it at once and answers the org from that read (see above). */
export function forgetInteractionLink(organizationId: string): void {
    const org = organizationId.toLowerCase();
    const reread: Reread = { seq: ++reads, answer: Promise.resolve(null), failed: false };
    reread.answer = Promise.resolve()
        .then(() => supabase.from('comms_discord_links').select(LINK_SELECT).eq('organization_id', org).maybeSingle())
        .then(({ data, error }) => {
            if (error) throw new Error(`readInteractionLink: ${error.code ?? 'read failed'}`);
            return data ? toBotInteractionLink(data) : null;
        })
        .catch((e: unknown) => {
            reread.failed = true;
            if (rereads.get(org) === reread) linksDue = true;
            throw e instanceof Error ? e : new Error('readInteractionLink: read failed');
        });
    // Nobody may be waiting: a failure is answered to whoever asks next, never left unhandled.
    reread.answer.catch(() => undefined);
    rereads.set(org, reread);
}

/** Test-only: clear the list and the re-reads so cases do not bleed into each other. */
export function _resetInteractionLinkCache(): void {
    links = null;
    linksLoad = null;
    linksTriedAt = Number.NEGATIVE_INFINITY;
    linksDue = false;
    linksFailed = false;
    linksSlow = null;
    rereads.clear();
}

// ── Turn on, off, Check again, the panel ─────────────────────────────────

/**
 * The address Discord calls for this org. `DISCORD_INTERACTIONS_ORIGIN` names another public origin (a tunnel, for an instance Discord cannot reach by its own name);
 * otherwise APP_URL, which must be https for Discord to accept it. Never from a request's Host: this string goes to Discord and is compared with what Discord holds.
 */
export function interactionsAddress(organizationId: string): string | null {
    if (!organizationId) throw new Error('interactionsAddress: organizationId is required');
    const origin = (process.env.DISCORD_INTERACTIONS_ORIGIN?.trim() || (publicAddress() ?? '')).replace(/\/+$/, '');
    if (!/^https:\/\/[^\s/?#]+$/i.test(origin)) return null;
    return `${origin}/api/discord/interactions/${organizationId}`;
}

const PANEL_SELECT = 'enabled, application_id, guild_id, state, keep_op_channels, updated_at' as const;
const CHECKLIST_TTL_MS = 60_000;
const GUILD_ID = /^[0-9]{17,20}$/;

interface PanelRow {
    enabled: boolean;
    application_id: string;
    guild_id: string;
    state: string;
    keep_op_channels: boolean;
    updated_at: string;
}

const STATES: ReadonlySet<string> = new Set(['connecting', 'live', 'unavailable', 'token_rejected', 'url_lost']);
const stateOf = (raw: string): DiscordBotRead['state'] => (STATES.has(raw) ? raw as DiscordBotRead['state'] : null);

async function readPanelRow(organizationId: string): Promise<PanelRow | null> {
    const { data, error } = await supabase.from('comms_discord_links').select(PANEL_SELECT).eq('organization_id', organizationId).maybeSingle();
    // Never "no row" for a read that failed: the screen says it could not load.
    if (error) throw rowFailure(organizationId, error.code);
    return (data as PanelRow | null) ?? null;
}

/** The bot's checklist, cached a minute: the panel opens without three calls to Discord each time. A failed read is null, and is not cached. */
async function checklistFor(organizationId: string, botToken: string, row: PanelRow, refresh: boolean): Promise<DiscordBotRead['checklist']> {
    const key = `discord_bot_checklist:${organizationId}`;
    if (!refresh) {
        const hit = cache.get<NonNullable<DiscordBotRead['checklist']>>(key);
        if (hit) return hit;
    }
    const app = await readBotApplication(botToken);
    if (!app.ok || app.value.id !== row.application_id) return null;
    const checklist = await readBotGuildChecklist(botToken, row.guild_id, app.value.botUserId);
    if (checklist) cache.set(key, checklist, CHECKLIST_TTL_MS);
    return checklist;
}

/** The token and the guild id, or the failure in words: "no bot" is a claim, and a read that failed cannot make it. */
const botSecretsOf = (organizationId: string): ReturnType<typeof readBotSecrets> =>
    readBotSecrets(organizationId).catch((e: Error) => { throw rowFailure(organizationId, e.message); });

/** Subset `discord_bot`. A row's facts, and the checklist while the bot is on. A failed read of the row or the settings throws; the screen says so. */
export async function readBotPanel(organizationId: string, opts: { refresh?: boolean } = {}): Promise<DiscordBotRead> {
    if (!organizationId) throw new Error('readBotPanel: organizationId is required');
    const [row, { botToken, guildId }] = await Promise.all([readPanelRow(organizationId), botSecretsOf(organizationId)]);
    return {
        configured: !!botToken && !!guildId,
        enabled: row?.enabled ?? false,
        state: row ? stateOf(row.state) : null,
        keepOpChannels: row?.keep_op_channels ?? false,
        updatedAt: row?.updated_at ?? null,
        checklist: row?.enabled && botToken ? await checklistFor(organizationId, botToken, row, opts.refresh === true) : null,
        inviteHref: row ? botInviteHref(row.application_id, row.guild_id) : null,
    };
}

/** A refusal in words, or the panel after it. */
export type BotTurnOnResult = { ok: true; read: DiscordBotTurnOn } | { ok: false; words: string };

const silentOr = (status: number | null, words: string): string => (status === null || status >= 500 || status === 429 ? BOT_DISCORD_SILENT : words);

/**
 * Turn on, and Check again: the same act, so it can run twice. In this order: the token and the guild, or words. Discord's own word on the application. A URL
 * that is not this org's address, or an application another org holds, refuses before anything is written (one application, one org: Discord gives an application one URL).
 * The row FIRST, not yet enabled: Discord pings the address during the PATCH and the route answers PING from the row's key. Then the URL, if it is not already
 * ours; then the commands, on this guild only; only then enabled. A URL Discord refuses to set leaves the row as it stood and answers the address to paste.
 * A row that names another application or guild goes off in that same write: nothing has landed there yet, and only the commands landing turn it on.
 */
export async function turnBotOn(organizationId: string, actorId: number): Promise<BotTurnOnResult> {
    if (!organizationId) throw new Error('turnBotOn: organizationId is required');
    const { botToken, guildId } = await botSecretsOf(organizationId);
    if (!botToken || !guildId) return { ok: false, words: BOT_NO_BOT };
    // A guild id that is not one would go straight into Discord's path: said as what it is, not as no bot.
    if (!GUILD_ID.test(guildId)) return { ok: false, words: BOT_BAD_GUILD };

    const ours = interactionsAddress(organizationId);
    if (!ours) return { ok: false, words: BOT_NO_ADDRESS };

    const app = await readBotApplication(botToken);
    if (!app.ok) return { ok: false, words: app.status === 401 ? BOT_TOKEN_REFUSED : BOT_DISCORD_SILENT };
    if (app.value.interactionsUrl !== null && app.value.interactionsUrl !== ours) return { ok: false, words: BOT_FOREIGN_APP };

    // Across orgs on purpose, and only ever which org: one application, one org, whichever holds it.
    const held = await supabase.from('comms_discord_links').select('organization_id').eq('application_id', app.value.id).maybeSingle();
    if (held.error) throw rowFailure(organizationId, held.error.code);
    if (held.data && (held.data as { organization_id: string }).organization_id !== organizationId) return { ok: false, words: BOT_FOREIGN_APP };

    // A Check again that fails leaves an org already on as it was, but only for the application and guild it is on: the route now answers those, and they hold no commands.
    const own = await readPanelRow(organizationId);
    const moved = own !== null && (own.application_id !== app.value.id || own.guild_id !== guildId);
    const written = await supabase.from('comms_discord_links').upsert({
        organization_id: organizationId,
        application_id: app.value.id,
        public_key: app.value.verifyKey,
        guild_id: guildId,
        ...(moved ? { enabled: false, state: 'connecting', commands_rev: 0, told_lost_at: null } : {}),
        updated_by: actorId,
        updated_at: new Date().toISOString(),
    }, { onConflict: 'organization_id' });
    // The UNIQUE on application_id, for two orgs turning on the same bot at once.
    if (written.error?.code === '23505') return { ok: false, words: BOT_FOREIGN_APP };
    if (written.error) throw rowFailure(organizationId, written.error.code);
    forgetInteractionLink(organizationId);
    pokeGatewayLinks();

    if (app.value.interactionsUrl !== ours) {
        const set = await setInteractionsEndpoint(botToken, ours);
        if (!set.ok) {
            if (set.status === 400) return { ok: true, read: { ...await readBotPanel(organizationId), pasteAddress: ours } };
            return { ok: false, words: silentOr(set.status, BOT_TOKEN_REFUSED) };
        }
    }

    const commands = await putGuildCommands(botToken, app.value.id, guildId, BOT_COMMAND_SET);
    if (!commands.ok) return { ok: false, words: silentOr(commands.status, own?.enabled === true && !moved ? BOT_COMMANDS_REFUSED : BOT_COMMANDS_REFUSED_OFF) };
    // Moved to another guild on the same application: the old guild's commands come off, as far as Discord will (they would answer the
    // one sentence there). Another application's old guild is out of this token's reach.
    if (own !== null && own.application_id === app.value.id && own.guild_id !== guildId && GUILD_ID.test(own.guild_id)) {
        await putGuildCommands(botToken, app.value.id, own.guild_id, []);
    }

    const on = await supabase.from('comms_discord_links').update({
        enabled: true,
        state: 'connecting',
        commands_rev: BOT_COMMANDS_REV,
        told_lost_at: null,
        updated_by: actorId,
        updated_at: new Date().toISOString(),
    }).eq('organization_id', organizationId);
    if (on.error) throw rowFailure(organizationId, on.error.code);
    forgetInteractionLink(organizationId);
    // The running worker lists the links at its next tick (registry.ts), as it did every minute before it held a listing.
    pokeGatewayLinks();

    return { ok: true, read: { ...await readBotPanel(organizationId, { refresh: true }), pasteAddress: null } };
}

/**
 * Turn off. The row first, so the route stops answering whatever Discord then does; this org's voice rows go; then, as far as Discord will, its commands come
 * off this guild and the URL is cleared, only if it is ours. This process's socket for the org closes with the row (the lease holder's next tick closes it
 * anywhere else). `discordLeft` says Discord did not finish: the commands may still show, and they answer the one sentence.
 */
export async function turnBotOff(organizationId: string, actorId: number): Promise<DiscordBotTurnOff> {
    if (!organizationId) throw new Error('turnBotOff: organizationId is required');
    const row = await readPanelRow(organizationId);
    if (!row) return { ...await readBotPanel(organizationId), discordLeft: false };

    const off = await supabase.from('comms_discord_links').update({
        enabled: false,
        state: 'connecting',
        told_lost_at: null,
        updated_by: actorId,
        updated_at: new Date().toISOString(),
    }).eq('organization_id', organizationId);
    if (off.error) throw rowFailure(organizationId, off.error.code);
    forgetInteractionLink(organizationId);
    cache.invalidate(`discord_bot_checklist:${organizationId}`);
    closeGatewayFor(organizationId);
    // A held listing would still name the link enabled and open the socket again: the next tick lists afresh.
    pokeGatewayLinks();

    const voice = await supabase.from('comms_discord_voice').delete().eq('organization_id', organizationId);
    if (voice.error) throw rowFailure(organizationId, voice.error.code);

    let discordLeft = true;
    const botToken = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
    if (botToken) {
        const app = await readBotApplication(botToken);
        if (app.ok && app.value.id === row.application_id) {
            const cleared = app.value.interactionsUrl === interactionsAddress(organizationId)
                ? (await setInteractionsEndpoint(botToken, null)).ok
                : true;
            const commands = await putGuildCommands(botToken, row.application_id, row.guild_id, []);
            discordLeft = !cleared || !commands.ok;
        }
    }
    return { ...await readBotPanel(organizationId), discordLeft };
}

/** Keep op channels, the one setting on the row. Allowlisted: nothing else from a payload reaches it. */
export async function updateBotSettings(organizationId: string, actorId: number, settings: { keepOpChannels: boolean }): Promise<{ ok: true; read: DiscordBotRead } | { ok: false; words: string }> {
    if (!organizationId) throw new Error('updateBotSettings: organizationId is required');
    const { data, error } = await supabase.from('comms_discord_links')
        .update({ keep_op_channels: settings.keepOpChannels, updated_by: actorId, updated_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .select('organization_id')
        .maybeSingle();
    if (error) throw rowFailure(organizationId, error.code);
    if (!data) return { ok: false, words: BOT_OFF_FIRST };
    // The row was written afresh (its updated_at moved): the worker's next tick lists it and tells the socket's voice tracker.
    pokeGatewayLinks();
    return { ok: true, read: await readBotPanel(organizationId) };
}
