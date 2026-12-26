/**
 * The status page, written in capabilities, not services. Five rows, each a thing a member does, with a state and what that
 * means for tonight. Pure: the server (lib/db/capabilityStatus.ts) gathers the org's facts once per CAPABILITY_STATUS_TTL_MS and
 * projects them here per viewer; the page (components/views/status/StatusView.tsx) words each line in the reader's own zone.
 * Type-only imports beside eamClock, so it compiles under both programs.
 *
 * The rules this file holds:
 *   - Could not check is never NORMAL, and a part we could not read never reads as fine.
 *   - FROZEN carries its time: `since` is always present on a frozen row, null only when this server cannot say (a restart
 *     forgets when the nets were last read), and the line says so.
 *   - A live incident or degraded notice on a row's part takes that row's state and words, for an org that runs the row on that
 *     part (a Discord notice never turns a row the org runs on LiveKit alone); one carrier's notice on a row whose other carrier
 *     is live is PARTLY, saying both; `database` and `platform` take every row. Emergency messages are never taken whole by one
 *     carrier: in-app always delivers, so a push or Discord notice leaves the row PARTLY with what still reaches people.
 *   - Emergency messages whose audience could not be read (the read the send itself needs) are COULD NOT CHECK, never NORMAL.
 *   - A time from another day says its date: "at 19:48 on 18 Nov", never a bare time of day.
 *   - The count of people no emergency message reaches goes only to a sender, and part names ("LiveKit") only to admin:access:
 *     both are left off the row here, on the server, for anyone else.
 *   - MyRSI doesn't check Star Comms voice (16.0, the owner's 11-22 answer): an org with a Star Comms net is never told it has not
 *     set up voice; the three voice rows say MyRSI doesn't check it. Whether it has one could not be read is COULD NOT CHECK there.
 */
import type { PlatformComponent } from './platformNotices.js';
import { eamClock } from './eam.js';

/** One answer per org per this long, however many members read the page (no member can drive LiveKit or Discord calls). */
export const CAPABILITY_STATUS_TTL_MS = 30_000;
/** The page re-reads this often while it is on screen. */
export const CAPABILITY_STATUS_POLL_MS = 60_000;

export const CAPABILITY_KEYS = ['voice', 'presence', 'moves', 'eam', 'rest'] as const;
export type CapabilityKey = typeof CAPABILITY_KEYS[number];

export const CAPABILITY_STATES = ['normal', 'partly', 'frozen', 'ask', 'unchecked', 'not_set_up', 'degraded', 'down'] as const;
export type CapabilityState = typeof CAPABILITY_STATES[number];

export type CapabilityTone = 'ok' | 'warn' | 'risk' | 'mute';

/** What each state looks like: the word in the STATE column, its hue and its glyph. Only `normal` is green. */
export const CAPABILITY_STATE_SPEC: Readonly<Record<CapabilityState, { word: string; tone: CapabilityTone; icon: string }>> = {
    normal: { word: 'NORMAL', tone: 'ok', icon: 'fa-check' },
    partly: { word: 'PARTLY', tone: 'warn', icon: 'fa-circle-half-stroke' },
    frozen: { word: 'FROZEN', tone: 'warn', icon: 'fa-snowflake' },
    ask: { word: "ASK, DON'T MOVE", tone: 'warn', icon: 'fa-hand' },
    unchecked: { word: 'COULD NOT CHECK', tone: 'warn', icon: 'fa-circle-question' },
    not_set_up: { word: 'NOT SET UP', tone: 'mute', icon: 'fa-minus' },
    degraded: { word: 'DEGRADED', tone: 'warn', icon: 'fa-signal' },
    down: { word: 'NOT WORKING', tone: 'risk', icon: 'fa-triangle-exclamation' },
};

/** The PART column: what a member does. */
export const CAPABILITY_LABELS: Readonly<Record<CapabilityKey, string>> = {
    voice: 'Talking on voice',
    presence: "Seeing who's on a net",
    moves: 'Moving someone between nets',
    eam: 'Emergency messages',
    rest: 'Everything else',
};

/** The parts behind each row, by their service names: shown to admin:access alone. */
export const CAPABILITY_PARTS: Readonly<Record<CapabilityKey, readonly string[]>> = {
    voice: ['LiveKit'],
    presence: ['LiveKit', 'Discord gateway'],
    moves: ['LiveKit', 'Discord gateway'],
    eam: ['Web push', 'Discord'],
    rest: ['Database', 'Notices'],
};

/** The rows a live notice on each part can take (lib/platformNotices.ts COMPONENT_SPEC); which it takes for one org is noticeFor's. */
export const COMPONENT_ROWS: Readonly<Record<PlatformComponent, readonly CapabilityKey[]>> = {
    voice: ['voice', 'presence', 'moves'],
    discord: ['presence', 'moves', 'eam'],
    push: ['eam'],
    catalogue: ['rest'],
    database: CAPABILITY_KEYS,
    platform: CAPABILITY_KEYS,
};

// ── The facts the server gathers (once per org per 30 s) ─────────────────────────────────────

/** Our own nets (LiveKit). `lastLiveAt`: when this server last read them live; null after a restart. */
export type LiveKitFacts =
    | { state: 'not_configured' }
    | { state: 'unavailable'; lastLiveAt: string | null }
    | { state: 'live'; complete: boolean };

/**
 * The org's Discord bot as bot B's worker reports it (lib/db/commsDiscord.ts readDiscordSight: on, seen, the last heartbeat) and
 * how many Discord voice nets carry a channel. `unread`: our own read of either failed.
 */
export type DiscordFacts =
    | { state: 'unread' }
    | { state: 'read'; on: boolean; seen: boolean; heartbeatAt: string | null; nets: number };

/** How many Star Comms nets the org has. MyRSI doesn't check Star Comms itself; `unread`: our count failed. */
export type StarCommsFacts =
    | { state: 'unread' }
    | { state: 'read'; nets: number };

export interface EamFacts {
    /** The server can send a push at all (its VAPID keys). */
    pushConfigured: boolean;
    /**
     * The emergency channel in Discord: not set; set and listed by the bot; set with no bot; set but no longer in the guild
     * (`gone`); or could not check (our settings read failed, or Discord refused or failed the bot's listing).
     */
    route: 'not_set' | 'set' | 'no_bot' | 'gone' | 'unread';
    /**
     * Who one would reach (eamAudienceRoles, the read the send itself makes): `unread` when it failed, and a send now would be
     * refused, so the row is COULD NOT CHECK.
     */
    audience: 'read' | 'unread';
    /** Of the whole audience, how many have no push device and are on no net. Null: could not count, never 0. */
    unreachable: number | null;
}

/** A live incident or degraded notice delivered to this org (getActiveTenantNotices), as the page reads it. */
export interface StatusNotice {
    kind: 'incident' | 'degraded';
    component: PlatformComponent;
    title: string;
    stillWorks: string;
    startsAt: string | null;
}

export interface CapabilityFacts {
    checkedAt: string;
    livekit: LiveKitFacts;
    discord: DiscordFacts;
    starComms: StarCommsFacts;
    eam: EamFacts;
    /** probeDatabase's answer (lib/platformHealth.ts). */
    database: { down: boolean; since: string | null };
    /** Null: the live notices could not be read. */
    notices: readonly StatusNotice[] | null;
}

// ── What a viewer gets ───────────────────────────────────────────────────────────────────────

export const CAPABILITY_LINE_KINDS = [
    'voice_ok', 'voice_unread', 'voice_none', 'voice_discord', 'voice_discord_unread',
    'presence_ok', 'presence_none', 'presence_frozen', 'presence_ours_live', 'presence_ours_some', 'presence_ours_frozen',
    'presence_discord_live', 'presence_discord_lost', 'presence_discord_unread', 'presence_ask',
    'moves_ok', 'moves_none', 'moves_in_discord', 'moves_discord_stuck', 'moves_discord_unread', 'moves_ours_ok', 'moves_ours_unseen', 'moves_discord_ok', 'moves_nobody',
    'starcomms_only', 'starcomms_also', 'starcomms_unread',
    'eam_ok', 'eam_no_push', 'eam_in_app', 'eam_audience_unread',
    'eam_discord_posts', 'eam_discord_no_bot', 'eam_discord_gone', 'eam_discord_unread', 'eam_unreachable', 'eam_uncounted',
    'rest_ok', 'rest_unread', 'rest_db_down',
] as const;
export type CapabilityLineKind = typeof CAPABILITY_LINE_KINDS[number];

/** One clause of a row's sentence. `at` is a time the reader's clock words; `n` a count. */
export type CapabilityLine =
    | { kind: CapabilityLineKind; at?: string | null; n?: number }
    | { kind: 'notice'; title: string; stillWorks: string };

export interface CapabilityRow {
    key: CapabilityKey;
    state: CapabilityState;
    lines: CapabilityLine[];
    /** Present on every frozen row: when it froze; null when we cannot say. */
    since?: string | null;
    /** admin:access only: the parts behind the row. */
    parts?: readonly string[];
}

export interface CapabilityStatus {
    checkedAt: string;
    rows: CapabilityRow[];
}

export interface CapabilityViewer {
    /** Holds the emergency message's send permission: the unreachable count is theirs. */
    sender: boolean;
    /** Holds admin:access: the part names are theirs. */
    admin: boolean;
}

type Line = CapabilityLine;
const line = (kind: CapabilityLineKind, extra: { at?: string | null; n?: number } = {}): Line => ({ kind, ...extra });
type Built = { state: CapabilityState; lines: Line[]; since?: string | null };

function voiceRow(f: CapabilityFacts): Built {
    if (f.livekit.state === 'live') return { state: 'normal', lines: [line('voice_ok')] };
    if (f.livekit.state === 'unavailable') return { state: 'unchecked', lines: [line('voice_unread')] };
    // Our own read of the Discord side failing is said as ours, never as "not set up"; Discord nets bound say so with the bot off too.
    if (f.discord.state === 'unread') return { state: 'unchecked', lines: [line('voice_discord_unread')] };
    return { state: 'not_set_up', lines: [line(f.discord.nets > 0 ? 'voice_discord' : 'voice_none')] };
}

type OursSide = { s: 'na' } | { s: 'live' } | { s: 'some' } | { s: 'frozen'; since: string | null };
type DiscordSide = { s: 'na' } | { s: 'live' } | { s: 'lost'; since: string | null } | { s: 'unread' };

function oursSide(f: CapabilityFacts): OursSide {
    const lk = f.livekit;
    if (lk.state === 'not_configured') return { s: 'na' };
    if (lk.state === 'unavailable') return { s: 'frozen', since: lk.lastLiveAt };
    return lk.complete ? { s: 'live' } : { s: 'some' };
}

function discordSide(f: CapabilityFacts): DiscordSide {
    const d = f.discord;
    if (d.state === 'unread') return { s: 'unread' };
    if (!d.on || d.nets === 0) return { s: 'na' };
    return d.seen ? { s: 'live' } : { s: 'lost', since: d.heartbeatAt };
}

function presenceRow(f: CapabilityFacts): Built {
    const ours = oursSide(f);
    const discord = discordSide(f);
    if (ours.s === 'na' && discord.s === 'na') return { state: 'not_set_up', lines: [line('presence_none')] };
    const oursOk = ours.s === 'na' || ours.s === 'live';
    const discordOk = discord.s === 'na' || discord.s === 'live';
    if (oursOk && discordOk) return { state: 'normal', lines: [line('presence_ok')] };
    const ask = line('presence_ask');
    // One carrier in use: its own words, the canvas's sentence when it froze.
    if (discord.s === 'na') {
        if (ours.s === 'frozen') return { state: 'frozen', since: ours.since, lines: [line('presence_frozen', { at: ours.since }), ask] };
        return { state: 'partly', lines: [line('presence_ours_some'), ask] };
    }
    if (ours.s === 'na') {
        if (discord.s === 'lost') return { state: 'frozen', since: discord.since, lines: [line('presence_discord_lost', { at: discord.since }), ask] };
        return { state: 'unchecked', lines: [line('presence_discord_unread')] };
    }
    // Both: each side says where it stands.
    const lines: Line[] = [];
    if (ours.s === 'live') lines.push(line('presence_ours_live'));
    else if (ours.s === 'some') lines.push(line('presence_ours_some'));
    else if (ours.s === 'frozen') lines.push(line('presence_ours_frozen', { at: ours.since }));
    if (discord.s === 'live') lines.push(line('presence_discord_live'));
    else if (discord.s === 'lost') lines.push(line('presence_discord_lost', { at: discord.since }));
    else if (discord.s === 'unread') lines.push(line('presence_discord_unread'));
    lines.push(ask);
    const nothingLive = (ours.s === 'frozen') && (discord.s === 'lost' || discord.s === 'unread');
    if (nothingLive) return { state: 'frozen', since: ours.s === 'frozen' ? ours.since : null, lines };
    return { state: 'partly', lines };
}

function movesRow(f: CapabilityFacts): Built {
    const lk = f.livekit;
    const ours: 'na' | 'ok' | 'unseen' = lk.state === 'not_configured' ? 'na' : lk.state === 'live' ? 'ok' : 'unseen';
    const d = f.discord;
    // A move onto a Discord net needs the worker to see the guild (lib/commsBot/moves.ts); a read we could not make moves nobody.
    const discord: 'na' | 'ok' | 'in_discord' | 'stuck' = d.state === 'unread' ? 'stuck'
        : d.nets === 0 ? 'na'
            : !d.on ? 'in_discord'
                : d.seen ? 'ok' : 'stuck';
    if (ours === 'na' && (discord === 'na' || discord === 'in_discord')) {
        return { state: 'not_set_up', lines: [line(discord === 'na' ? 'moves_none' : 'moves_in_discord')] };
    }
    if (ours === 'unseen' || discord === 'stuck') {
        const lines: Line[] = [];
        if (discord === 'stuck') lines.push(line(d.state === 'unread' ? 'moves_discord_unread' : 'moves_discord_stuck'));
        if (ours === 'ok') lines.push(line('moves_ours_ok'));
        if (ours === 'unseen') lines.push(line('moves_ours_unseen'));
        if (ours === 'unseen' && discord === 'ok') lines.push(line('moves_discord_ok'));
        if (ours === 'na') lines.push(line('moves_nobody'));
        return { state: 'ask', lines };
    }
    const lines: Line[] = [line('moves_ok')];
    if (discord === 'in_discord') lines.push(line('moves_in_discord'));
    return { state: 'normal', lines };
}

const EAM_ROUTE_LINE: Readonly<Record<EamFacts['route'], CapabilityLineKind | null>> = {
    not_set: null, set: 'eam_discord_posts', no_bot: 'eam_discord_no_bot', gone: 'eam_discord_gone', unread: 'eam_discord_unread',
};

/**
 * Emergency messages. In-app always delivers, so one carrier's notice (push, or Discord where the org posts there) leaves the row
 * PARTLY: the notice's words, then what still reaches people. A Discord notice replaces the Discord line it makes untrue ("posted
 * to Discord too") or explains ("couldn't check"); a channel gone is still said. The audience unread (a send now would be refused)
 * is COULD NOT CHECK whatever else holds. Only a database or platform notice takes the row whole (noticeFor).
 */
function eamRow(f: CapabilityFacts): Built {
    const e = f.eam;
    const on = noticesOn('eam', f);
    const push = firstOf(on.filter((n) => n.component === 'push'));
    const discord = firstOf(on.filter((n) => n.component === 'discord'));
    const lines: Line[] = [];
    if (push) lines.push(noticeLine(push));
    if (discord) lines.push(noticeLine(discord));
    if (e.audience === 'unread') return { state: 'unchecked', lines: [...lines, line('eam_audience_unread')] };
    lines.push(line(push ? 'eam_in_app' : e.pushConfigured ? 'eam_ok' : 'eam_no_push'));
    const route = discord && (e.route === 'set' || e.route === 'unread') ? null : EAM_ROUTE_LINE[e.route];
    if (route) lines.push(line(route));
    const state: CapabilityState = push || discord || !e.pushConfigured || e.route === 'no_bot' || e.route === 'gone' ? 'partly'
        : e.route === 'unread' ? 'unchecked'
            : 'normal';
    return { state, lines };
}

function restRow(f: CapabilityFacts): Built {
    if (f.database.down) return { state: 'down', lines: [line('rest_db_down', { at: f.database.since })] };
    if (f.notices === null) return { state: 'unchecked', lines: [line('rest_unread')] };
    return { state: 'normal', lines: [line('rest_ok')] };
}

/** The rows whose "not set up" line says the org has no voice at all. */
const NO_VOICE_LINES: ReadonlySet<CapabilityLine['kind']> = new Set(['voice_none', 'presence_none', 'moves_none']);

/**
 * Star Comms on a voice row (16.0): MyRSI doesn't check it, so a row that would say the org has not set up voice says the org talks on
 * Star Comms instead, and any other voice row of an org with a Star Comms net says MyRSI doesn't check it. Our count of its nets
 * failing turns only the "not set up" row, to COULD NOT CHECK: we cannot say the org has no voice.
 */
function withStarComms(built: Built, f: CapabilityFacts): Built {
    const sc = f.starComms;
    const noVoice = built.lines.length === 1 && NO_VOICE_LINES.has(built.lines[0].kind);
    if (sc.state === 'unread') return noVoice ? { state: 'unchecked', lines: [line('starcomms_unread')] } : built;
    if (!(sc.nets > 0)) return built;
    if (noVoice) return { state: 'not_set_up', lines: [line('starcomms_only')] };
    return { ...built, lines: [...built.lines, line('starcomms_also')] };
}

const VOICE_KEYS: ReadonlySet<CapabilityKey> = new Set(['voice', 'presence', 'moves']);

const BUILDERS: Readonly<Record<CapabilityKey, (f: CapabilityFacts) => Built>> = {
    voice: voiceRow, presence: presenceRow, moves: movesRow, eam: eamRow, rest: restRow,
};

/**
 * Whether this org runs the row on the notice's part. A Discord notice reaches every org with a server bound (its reach is a
 * guild id), so it takes Seeing and Moving only with a Discord voice net carrying a channel, and touches Emergency messages only
 * where one would post to Discord: a channel set, gone or unread (fail toward telling), never with no bot (nothing ever posts) or
 * no channel. Every other part's reach is already the org's use.
 */
function runsOn(component: PlatformComponent, key: CapabilityKey, f: CapabilityFacts): boolean {
    if (component !== 'discord') return true;
    // With the bot off the board shows our nets alone and moves nothing on Discord: a Discord notice there is not this org's.
    if (key === 'presence' || key === 'moves') return f.discord.state === 'read' && f.discord.on && f.discord.nets > 0;
    if (key === 'eam') return f.eam.route === 'set' || f.eam.route === 'gone' || f.eam.route === 'unread';
    return true;
}

/** The live notices on a part the org runs the row on. */
function noticesOn(key: CapabilityKey, f: CapabilityFacts): StatusNotice[] {
    if (!f.notices) return [];
    return f.notices.filter((n) => (COMPONENT_ROWS[n.component] ?? []).includes(key) && runsOn(n.component, key, f));
}

/** An incident over a degraded, the first of each in the slot's order. */
function firstOf(ns: readonly StatusNotice[]): StatusNotice | null {
    return ns.find((n) => n.kind === 'incident') ?? ns.find((n) => n.kind === 'degraded') ?? null;
}

/** The other carrier's side of a Seeing or Moving row while it is live: what the row still says beside the notice. */
function stillLive(other: 'voice' | 'discord', key: 'presence' | 'moves', f: CapabilityFacts): Line[] | null {
    if (other === 'discord') {
        const d = f.discord;
        if (d.state !== 'read' || !d.on || d.nets === 0 || !d.seen) return null;
        return key === 'presence' ? [line('presence_discord_live'), line('presence_ask')] : [line('moves_discord_ok')];
    }
    if (f.livekit.state !== 'live') return null;
    return key === 'presence'
        ? [line(f.livekit.complete ? 'presence_ours_live' : 'presence_ours_some'), line('presence_ask')]
        : [line('moves_ours_ok')];
}

type Taken = { notice: StatusNotice; partly: Line[] | null };

const noticeLine = (n: StatusNotice): Line => ({ kind: 'notice', title: n.title, stillWorks: n.stillWorks });

/**
 * The notice that takes a row: an incident over a degraded, the first of each in the slot's order, among the notices on a part the
 * org runs the row on. A voice or Discord notice alone on Seeing or Moving, while the other carrier is live, leaves the row PARTLY
 * with that side's words (`partly`); otherwise the notice takes the row whole. Emergency messages are taken only by a database or
 * platform notice: a push or Discord notice there is eamRow's own (PARTLY, in-app still delivers).
 */
function noticeFor(key: CapabilityKey, f: CapabilityFacts): Taken | null {
    const on = noticesOn(key, f);
    const notice = firstOf(key === 'eam' ? on.filter((n) => n.component !== 'push' && n.component !== 'discord') : on);
    if (!notice) return null;
    if ((key === 'presence' || key === 'moves') && (notice.component === 'voice' || notice.component === 'discord')
        && on.every((n) => n.component === notice.component)) {
        const partly = stillLive(notice.component === 'voice' ? 'discord' : 'voice', key, f);
        if (partly) return { notice, partly };
    }
    return { notice, partly: null };
}

/**
 * The page's answer for one viewer, projected on the server: the five rows in order, the sender's count only to a sender and the
 * part names only to admin:access (absent, not empty, for anyone else).
 */
export function capabilityStatusOf(f: CapabilityFacts, viewer: CapabilityViewer): CapabilityStatus {
    const rows = CAPABILITY_KEYS.map((key): CapabilityRow => {
        const taken = noticeFor(key, f);
        const raw: Built = !taken ? BUILDERS[key](f)
            : taken.partly ? { state: 'partly', lines: [noticeLine(taken.notice), ...taken.partly] }
                : { state: taken.notice.kind === 'incident' ? 'down' : 'degraded', lines: [noticeLine(taken.notice)] };
        const built = VOICE_KEYS.has(key) ? withStarComms(raw, f) : raw;
        const lines = [...built.lines];
        if (key === 'eam' && viewer.sender) {
            const n = f.eam.unreachable;
            lines.push(typeof n === 'number' && Number.isFinite(n) && n >= 0 ? line('eam_unreachable', { n }) : line('eam_uncounted'));
        }
        const row: CapabilityRow = { key, state: built.state, lines };
        if (built.state === 'frozen') row.since = built.since ?? null;
        if (viewer.admin) row.parts = CAPABILITY_PARTS[key];
        return row;
    });
    return { checkedAt: f.checkedAt, rows };
}

// ── The words (the page, in the reader's zone) ─────────────────────────────────────────────────

const DAYS = new Map<string, Intl.DateTimeFormat>();

/** The calendar day of `ms` in the reader's zone (the runtime's own when the zone is unknown, as eamClock does). */
function dayOf(ms: number, timezone: string | null | undefined): { day: string; month: string; year: string } {
    const tz = typeof timezone === 'string' && timezone.trim() !== '' ? timezone.trim() : undefined;
    const key = tz ?? '';
    let fmt = DAYS.get(key);
    if (!fmt) {
        try {
            fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' });
        } catch {
            fmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
        }
        DAYS.set(key, fmt);
    }
    const parts = fmt.formatToParts(ms);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((x) => x.type === type)?.value ?? '';
    return { day: part('day'), month: part('month'), year: part('year') };
}

/**
 * A time in the reader's zone: "19:48" on the reader's today, "19:48 on 18 Nov" on another day, with the year when it is not this
 * one. Null when there is no time to give.
 */
const clockOr = (at: string | null | undefined, timezone: string | null | undefined, nowMs: number): string | null => {
    if (typeof at !== 'string') return null;
    const words = eamClock(at, timezone);
    if (words === '·') return null;
    if (!Number.isFinite(nowMs)) return words;
    const then = dayOf(Date.parse(at), timezone);
    const today = dayOf(nowMs, timezone);
    if (then.day === today.day && then.month === today.month && then.year === today.year) return words;
    return `${words} on ${then.day} ${then.month}${then.year === today.year ? '' : ` ${then.year}`}`;
};

/** One clause in words. A time this server cannot give is said as such, never drawn as a guess; one from another day says its date. */
export function capabilityLineWords(l: CapabilityLine, timezone?: string | null, nowMs: number = Date.now()): string {
    if (l.kind === 'notice') {
        const title = l.title.trim();
        const lead = title === '' ? '' : /[.!?]$/.test(title) ? title : `${title}.`;
        return [lead, l.stillWorks.trim()].filter((s) => s !== '').join(' ');
    }
    const at = clockOr(l.at, timezone, nowMs);
    switch (l.kind) {
        case 'voice_ok': return 'Nets, push to talk and monitoring a second net all work.';
        case 'voice_unread': return "We couldn't reach your voice server just now, so we can't say whether talking works.";
        case 'voice_none': return 'Your org has not set up voice.';
        case 'voice_discord': return "Your org talks on Discord, which MyRSI doesn't carry.";
        case 'voice_discord_unread': return "We couldn't check your org's Discord voice just now.";
        case 'presence_ok': return 'The board shows who is on each net.';
        case 'presence_none': return 'Your org has not set up voice.';
        case 'presence_frozen': return at ? `Numbers are from ${at} and will not move.` : "Numbers will not move, and we can't say since when.";
        case 'presence_ours_live': return 'Our nets are live.';
        case 'presence_ours_some': return 'Some of our nets could not be read.';
        case 'presence_ours_frozen': return at ? `Numbers on our nets are from ${at} and will not move.` : "Numbers on our nets will not move, and we can't say since when.";
        case 'presence_discord_live': return 'Discord nets are live.';
        case 'presence_discord_lost': return at ? `We lost sight of Discord nets at ${at}.` : "We lost sight of Discord nets, and we can't say since when.";
        case 'presence_discord_unread': return "We couldn't check Discord just now.";
        case 'presence_ask': return 'Ask on voice instead of trusting the board.';
        case 'moves_ok': return 'Anyone on a net can be moved.';
        case 'moves_none': return 'Your org has not set up voice.';
        case 'moves_in_discord': return 'Discord nets are moved in Discord itself.';
        case 'moves_discord_stuck': return "Discord-carried nets can't be moved right now.";
        case 'moves_discord_unread': return "We couldn't check Discord just now.";
        case 'moves_ours_ok': return 'Ours still can. The board only offers a move where it works.';
        case 'moves_ours_unseen': return "We can't see who is on our nets, so ask people to change net on voice.";
        case 'moves_discord_ok': return 'Discord nets can still be moved.';
        case 'moves_nobody': return 'Ask people to change net on voice.';
        case 'starcomms_only': return "Your org talks on Star Comms, which MyRSI doesn't check.";
        case 'starcomms_also': return "MyRSI doesn't check Star Comms voice.";
        case 'starcomms_unread': return "We couldn't check your org's Star Comms nets just now.";
        case 'eam_ok': return 'Push and in-app are unaffected.';
        case 'eam_no_push': return "Phones and desktops won't ring right now. In-app still works.";
        case 'eam_in_app': return 'In-app still works.';
        case 'eam_audience_unread': return "We couldn't check who one would reach just now, so sending may fail.";
        case 'eam_discord_posts': return 'Each one is posted to Discord too.';
        case 'eam_discord_no_bot': return "Nothing will post to Discord: your bot isn't set up.";
        case 'eam_discord_gone': return 'Nothing will post to Discord: the channel is gone.';
        case 'eam_discord_unread': return "We couldn't check the Discord post just now.";
        case 'eam_unreachable': {
            const n = typeof l.n === 'number' ? l.n : 0;
            if (n === 0) return 'Everyone has a push device or is on a net.';
            return `${n.toLocaleString('en-GB')} ${n === 1 ? 'person has' : 'people have'} no push device and ${n === 1 ? 'is' : 'are'} not on a net. The composer will say so.`;
        }
        case 'eam_uncounted': return "We couldn't count who has no push device.";
        case 'rest_ok': return 'Everything else in MyRSI is working normally.';
        case 'rest_unread': return "We couldn't check for notices from MyRSI just now.";
        case 'rest_db_down': return at ? `Saving has been unreliable since ${at}.` : 'Saving may fail right now.';
    }
    return '';
}

/** A row's whole sentence, its times said against `nowMs` (the reader's today). */
export const capabilityRowWords = (row: CapabilityRow, timezone?: string | null, nowMs: number = Date.now()): string =>
    row.lines.map((l) => capabilityLineWords(l, timezone, nowMs)).filter((s) => s !== '').join(' ');

/** "Checked 40 seconds ago": never a future time, never a guess. */
export function checkedWords(checkedAt: string | null | undefined, nowMs: number): string {
    const at = typeof checkedAt === 'string' ? Date.parse(checkedAt) : NaN;
    if (!Number.isFinite(at)) return '';
    const s = Math.max(0, Math.round((nowMs - at) / 1000));
    if (s < 10) return 'Checked just now';
    if (s < 60) return `Checked ${s} seconds ago`;
    const m = Math.floor(s / 60);
    if (m < 60) return `Checked ${m} ${m === 1 ? 'minute' : 'minutes'} ago`;
    const h = Math.floor(m / 60);
    return `Checked ${h} ${h === 1 ? 'hour' : 'hours'} ago`;
}

/** The answer as the page lands it: anything out of shape is refused (the page keeps what it had and says the read failed). */
export function landCapabilityStatus(raw: unknown): CapabilityStatus | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as { checkedAt?: unknown; rows?: unknown };
    if (typeof r.checkedAt !== 'string' || !Array.isArray(r.rows)) return null;
    const rows: CapabilityRow[] = [];
    for (const x of r.rows) {
        if (!x || typeof x !== 'object') return null;
        const row = x as Partial<CapabilityRow>;
        if (!CAPABILITY_KEYS.includes(row.key as CapabilityKey) || !CAPABILITY_STATES.includes(row.state as CapabilityState) || !Array.isArray(row.lines)) return null;
        const lines = (row.lines as unknown[]).filter((l): l is CapabilityLine => {
            if (!l || typeof l !== 'object') return false;
            const k = (l as { kind?: unknown }).kind;
            if (k === 'notice') return typeof (l as { title?: unknown }).title === 'string' && typeof (l as { stillWorks?: unknown }).stillWorks === 'string';
            return CAPABILITY_LINE_KINDS.includes(k as CapabilityLineKind);
        });
        const out: CapabilityRow = { key: row.key as CapabilityKey, state: row.state as CapabilityState, lines };
        if (row.state === 'frozen') out.since = typeof row.since === 'string' ? row.since : null;
        if (Array.isArray(row.parts)) out.parts = row.parts.filter((p): p is string => typeof p === 'string');
        rows.push(out);
    }
    return { checkedAt: r.checkedAt, rows };
}
