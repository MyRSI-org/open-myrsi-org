// The emergency action message as a record: the server half. Migration 013 holds the tables and the
// three functions; lib/eam.ts holds the words, lists, limits and derivations; this module is every
// read and write of the two tables but one (the 90-day sweep, lib/db/sweeps/retention.ts).
// tests/eamRecipientsInventory.test.ts holds that to be so: nothing else names `eam_recipients` (seen
// is readable here only, and a message's delivery is on no member's record and in no report).
//
// A THREAD. The first send is the head; a second send within ten minutes of it is an update line (no
// new rows, no ring, the Discord post edited); a stand-down is its own action and its own line, and
// it rings everyone the head was written for. The head's recipients are frozen at the send, in SQL,
// from ROLE IDS: the receive set (lib/eam.ts EAM_RECEIVE_GRANTS) through the role walk
// (lib/db/permissionHolders.ts rolesHoldingPermission), the system Client role removed by its ROLE
// ID. No row, no EAM: every member read here is filtered by the caller's own recipient row, and
// missing, foreign, not-yours and pruned are ONE answer.
//
// WHAT IS STORED: states, never a per-person time; never who is on a net; never a name (a name is
// read when shown — a departed member reads as 'A former member'). The push and the Discord post
// carry the sender's name as it was at the send (the push reads "{Org} · Emergency" / "{Sender}:
// {message}"; the bell row names the sender and keeps the text in the app — rows live 180 days, the
// message 90).
//
// RULE 2: every function starts with its org guard; every read and write carries the org; a
// client-supplied thread id is asserted in the org before a sender's write (a SecurityDenial on a
// miss) and filtered by the caller's own row for a member's (the one 404). Explicit columns, the
// shared consts below (a by-id read reuses its list's const). Every list is ordered and capped at or
// under 1,000, keyset-paged where it can run long; counts are exact head counts; the realtime signal
// is `{ eamId, rev }` only (lib/eam.ts EAM_UPDATE_EVENT).

import { plainForDiscord } from '../commsBot/words.js';
import { randomUUID } from 'node:crypto';
import { supabase, broadcastToOrg, getSystemRoles, placedClientRoleId, moduleSwitchOf } from './common.js';
import { rolesHoldingPermission, HolderLookupUnavailable } from './permissionHolders.js';
import { notify } from './notifications.js';
import type { NotifyInput } from './notifications.js';
import { chunksOf } from './exactReads.js';
import type { Tables } from './rows.js';
import type { RecipientProfile } from '../pushTransport.js';
import type { PushDeliveryReport } from '../pushOutcome.js';
import { SecurityDenial, RenderableDenial, callerWordsOf } from '../errors.js';
import { startRead } from '../startRead.js';
import { log as baseLog } from '../log.js';
import { normaliseDiscordSnowflake, DISCORD_BOT_NOT_CONFIGURED_MESSAGE } from '../discordConfigKeys.js';
import { addMessageReactions, buildMentionContent, editDiscordChannelMessage, listGuildChannels, sendDiscordChannelMessage } from '../discord.js';
import { isDiscordBotOn } from './commsDiscord.js';
import { getOrgSecret } from '../secrets.js';
import { readCarrierConfig } from '../carrierConfig.js';
import { assertPublicLiveKitUrl } from '../ssrfGuard.js';
import { listParticipants, listRooms } from '../livekitRooms.js';
import { _resetLiveKitLastLive, liveKitLastLiveAt, noteLiveKitLive } from '../liveKitLastLive.js';
import { guestKeyOf, opNetIdentityOf, userIdOfOpNetIdentity, OP_NET_IDENTITY_PREFIX } from './opGuests.js';
import { pinOpsOpenTo } from './opSorties.js';
import { operationIdsReaderMaySee } from './opLinkVisibility.js';
import { memberIdOfIdentity } from '../memberIdentity.js';
import { OP_RADIO_ROOM_PREFIX, RADIO_ROOM_PREFIX, REQUEST_ROOM_TAG, UNIT_ROOM_TAG } from '../commsNets.js';
import { viewerCanSeeOperation, type OpViewer } from '../opVisibility.js';
import { COMMS_MODULE } from './uplift/steps/comms.js';
import { SIGNAL_OPERATOR_NOTICE_KEY } from './uplift/steps/eamNotes.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { CURSOR_TIMESTAMP_RE } from '../requestStates.js';
import {
    EAM_BODY_REFUSALS, EAM_DISCORD_ROLE_RE, EAM_INFLIGHT_MS, EAM_INFLIGHT_SECS, EAM_LIVE_LINES_MAX, EAM_LIVE_MS, EAM_THREAD_LINES_MAX,
    EAM_LIVE_SECS, EAM_MERGE_MS, EAM_MERGE_SECS, EAM_PUSH_TTL_S, EAM_RECEIVE_GRANTS, EAM_RECEIVE_PERMISSION,
    EAM_FORMER_UNIT, EAM_RECIPIENT_CAP, EAM_RETENTION_DAYS, applyTemplate, eamAddress, eamClock, eamDeliveryStateOf,
    eamHeadline, eamIsLive, eamPushStateOf, eamPushTag, isEamAppState, isEamDiscordOutcome, isEamId,
    isEamLineKind, isEamPushState, isEamTemplateKey, normaliseEamBody, templateKeyOf,
} from '../eam.js';
import type { EamDiscordOutcome, EamPushState, EamReachKind, EamTemplateKey } from '../eam.js';
import type { EamFacts, LiveKitFacts } from '../capabilityStatus.js';
import type {
    EamAckResult, EamDelivery, EamDeliveryRow, EamDeliveryState, EamDiscordResult, EamLine, EamLogEntry, EamLogPage,
    EamPerson, EamReach, EamReachTag, EamSendResult, EamStandDownResult, EamThread, EamWingReach, LiveEam,
} from '../../types.js';
import { OperationStatus } from '../../types.js';

const log = baseLog.child({ module: 'db.eam' });

// ── Words (the server's refusals; the client shows them as given) ──────────────────────────────────

export const EAM_WORDS = {
    /** The receive set could not be read: nothing was written. */
    audienceUnavailable: "Couldn't work out who gets it. Nothing was sent.",
    /** EA003: nobody but the sender holds the receive grant. */
    noAudience: 'Nobody else gets emergency messages. Nothing was sent.',
    /** The one 404: missing, another org's, not yours, or past its 90 days. */
    notAvailable: 'That message is no longer available.',
    notLive: 'That message is no longer live.',
    alreadyStoodDown: 'It was already stood down.',
    /** A send or stand-down that failed for a reason the sender cannot fix by editing it. */
    notSent: 'Not sent. Try again.',
    /** A retry whose first try could not be checked (054): it may or may not have gone out. Sent again, it never rings twice. */
    notConfirmed: "Couldn't confirm it went out. Try again.",
    /** The read behind a thread could not be completed. */
    readFailed: "Couldn't load the message. Try again.",
    reachLimited: 'Too many checks in a minute. Try again shortly.',
    /** A wing send (EA003) that would reach nobody but its sender. */
    noWingAudience: 'Nobody else in your wing gets emergency messages. Nothing was sent.',
    /** A wing send from a sender who sits in no unit. */
    noWing: "You're not in a unit, so there's no wing to send to. Nothing was sent.",
    /** An operation's copy lands on a log the whole op reads. */
    wingFromOperation: 'A message from an operation goes to everyone.',
} as const;

/** A person the app can no longer name: the spine's word (lib/db/notifications.ts). */
export const EAM_FORMER_MEMBER = 'A former member';

/** The bell row: it names the sender and keeps the message inside the app. */
export const eamBellTitle = (sender: string): string => `Emergency message from ${sender}`;
export const EAM_BELL_BODY = 'Open it now.';
/**
 * What a joint operation's allied guest is told, in their own org. Generic: no sender, no words, no org; the message itself
 * is read in the app, through their own row.
 */
export const EAM_GUEST_BELL_TITLE = 'Emergency message on a joint operation';
export const EAM_GUEST_PUSH_TITLE = 'Emergency on a joint operation';
export const EAM_GUEST_STAND_DOWN_TITLE = 'Emergency message stood down on a joint operation';
export const EAM_GUEST_STAND_DOWN_PUSH_TITLE = 'Stood down on a joint operation';
/** Every person on the host's thread as its guest reads them: never a name or a user id of another org. */
export const EAM_GUEST_PERSON = 'Operation command';
/** A guest on the host's delivery table: never their name or user id (their guest key on the operation instead). */
export const EAM_GUEST_ROW = 'Allied guest';
/** The stand-down's bell row (a reading: the push words are the owner's, the row's are ours, same shape). */
export const eamStandDownBellTitle = (actor: string): string => `Emergency message stood down by ${actor}`;
/** The push: the org, the sender and the message. */
export const eamPushTitle = (org: string): string => `${org} · Emergency`;
export const eamPushBody = (sender: string, body: string): string => `${sender}: ${body}`;
/** The stand-down push: it rings, with the original's time in the reader's own zone. */
export const eamStandDownPushTitle = (org: string): string => `${org} · Stood down`;
export const eamStandDownPushBody = (actor: string, sentAtLocal: string): string => `${actor} stood down the ${sentAtLocal} message.`;
/** When the org's branding name cannot be read. */
const ORG_NAME_FALLBACK = 'Your org';

// ── Errors ─────────────────────────────────────────────────────────────────────────────────────────

/** Input that could never be sent as given: api/actions/eam.ts answers it 400 with these words, no audit. */
export class EamInputError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EamInputError';
        Object.setPrototypeOf(this, EamInputError.prototype);
    }
}

/** The receive set could not be resolved. Thrown before anything is written; the message is safe to show. */
export class EamAudienceUnavailable extends Error {
    constructor() {
        super(EAM_WORDS.audienceUnavailable);
        this.name = 'EamAudienceUnavailable';
        Object.setPrototypeOf(this, EamAudienceUnavailable.prototype);
    }
}

/** A read this module needed did not come back. A fixed message; the cause goes to the log only. */
export class EamReadUnavailable extends Error {
    constructor() {
        super(EAM_WORDS.readFailed);
        this.name = 'EamReadUnavailable';
        Object.setPrototypeOf(this, EamReadUnavailable.prototype);
    }
}

/** The ONE answer for a thread a member may not read or touch: missing, foreign, not theirs, pruned. */
function notAvailable(organizationId: string): RenderableDenial {
    return new RenderableDenial(EAM_WORDS.notAvailable, {
        auditEvent: 'eam.not_available',
        outcome: 'refused',
        clientCode: 'EAM_GONE',
        httpStatus: 404,
        fields: { organizationId },
    });
}

// ── Columns (the by-id reads reuse the list's) ──────────────────────

/** A thread's head: the live read, the by-id read, the log, the delivery read and the reach share it. */
const EAM_HEAD_COLS = 'id, sender_id, body, template_key, created_at, current_rev, last_line_at, recipients, over_cap, fanned_out_at, stood_down_at, stood_down_by, discord_channel_id, discord_message_id, discord_ping, discord_outcome, reach, reach_unit_id, operation_id';
/** A thread's later lines (updates and the stand-down). */
const EAM_LINE_COLS = 'id, head_id, kind, rev, sender_id, body, template_key, created_at';
/** One member's row on a thread, as the delivery table reads it. */
const EAM_RECIPIENT_COLS = 'user_id, push, app, acked_rev, state_rank';
/** A member's own row, as the live read and the acknowledgement read it. */
const EAM_OWN_ROW_COLS = 'eam_id, acked_rev, app';
/** A name, read when shown: org-scoped, departed rows included so they can be named as departed. */
const EAM_NAME_COLS = 'id, name, display_name, deleted_at';

type HeadRow = Pick<Tables<'eam_messages'>,
    'id' | 'sender_id' | 'body' | 'template_key' | 'created_at' | 'current_rev' | 'last_line_at' | 'recipients'
    | 'over_cap' | 'fanned_out_at' | 'stood_down_at' | 'stood_down_by' | 'discord_channel_id' | 'discord_message_id'
    | 'discord_ping' | 'discord_outcome' | 'reach' | 'reach_unit_id' | 'operation_id'>;
type LineRow = Pick<Tables<'eam_messages'>, 'id' | 'head_id' | 'kind' | 'rev' | 'sender_id' | 'body' | 'template_key' | 'created_at'>;
type RecipientRow = Pick<Tables<'eam_recipients'>, 'user_id' | 'push' | 'app' | 'acked_rev' | 'state_rank'>;
type OwnRow = Pick<Tables<'eam_recipients'>, 'eam_id' | 'acked_rev' | 'app'>;
type NameRow = { id: number; name: string | null; display_name: string | null; deleted_at: string | null };

// ── Bounds ─────────────────────────────────────────────────────────────────────────────────────────

/** The newest heads the live read considers (a live thread is 3 h; three an hour already warns). */
const LIVE_HEADS_MAX = 50;
/** OPERATE › Broadcasts: heads a page. */
export const EAM_LOG_PAGE = 50;
/** Who didn't get it: rows a page. */
export const EAM_DELIVERY_PAGE = 100;
/** One notify() call names at most this many members (the URL-length bound on its id read). */
export const EAM_NOTIFY_CHUNK = 200;
/** notify() calls in flight at once on a send's fan-out. */
const NOTIFY_CONCURRENCY = 4;
/** Head counts in flight at once (the log's acknowledged counts). */
const COUNT_CONCURRENCY = 8;
/** Threads of one live list hydrated at once (each at most two statements). */
const LIVE_HYDRATE_CONCURRENCY = 4;
/** The merge targets the reach looks at (a merge window holds very few heads). */
const MERGE_TARGETS_MAX = 5;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

// ── Small helpers ──────────────────────────────────────────────────────────────────────────────────

const isUserId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** The time `ms` before `nowMs`, as Postgres compares it. */
const isoBefore = (nowMs: number, ms: number): string => new Date(nowMs - ms).toISOString();

/** The 90 days a thread is kept from its head: a by-id read never reaches past the sweep. */
const retentionFloor = (nowMs: number): string => isoBefore(nowMs, EAM_RETENTION_DAYS * DAY_MS);

const clockOf = (h: Pick<HeadRow, 'last_line_at' | 'stood_down_at' | 'created_at'>) =>
    ({ lastLineAt: h.last_line_at ?? h.created_at, stoodDownAt: h.stood_down_at });

/** Run `fn` over `items`, at most `limit` at once, results in order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
    const out: R[] = new Array(items.length);
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < items.length) {
            const i = next++;
            out[i] = await fn(items[i]);
        }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
    return out;
}

/** The request id: the composer's uuid, or one minted here for a stale tab that sent none. */
function requestIdOf(raw: unknown): string {
    if (raw === undefined || raw === null || raw === '') return randomUUID();
    if (!isEamId(raw)) throw new EamInputError(EAM_WORDS.notSent);
    return raw.toLowerCase();
}

/** The template a send records: one of the six, kept only while the message still starts with its words. */
function templateOf(raw: unknown, body: string): EamTemplateKey | null {
    if (raw === undefined || raw === null || raw === '') return null;
    if (!isEamTemplateKey(raw)) throw new EamInputError(EAM_WORDS.notSent);
    return templateKeyOf(body) === raw ? raw : null;
}

/** The message, normalised and checked, or the sender's own words for why not. Never truncated. */
function bodyOf(raw: unknown): string {
    const n = normaliseEamBody(raw);
    if (!n.ok) throw new EamInputError(EAM_BODY_REFUSALS[n.reason]);
    return n.body;
}

/** The forced caller id (the dispatcher's `userId`). Anything else is a caller bug, not a request. */
function actorIdOf(fn: string, id: unknown): number {
    if (!isUserId(id)) throw new Error(`${fn}: the caller's member id is required`);
    return id;
}

// ── Names, read when shown ────────────────────────────────────────────────────────────────────

/**
 * The names of `ids` in this org, read now. A departed member (deleted_at set), a row gone, or an id
 * outside the org reads as 'A former member'. Throws EamReadUnavailable on a failed read: a name the
 * app could not read is never printed as a departure.
 */
async function namesOf(organizationId: string, ids: readonly (number | null)[]): Promise<Map<number, string>> {
    const wanted = [...new Set(ids.filter(isUserId))].sort((a, b) => a - b);
    const out = new Map<number, string>();
    for (const chunk of chunksOf(wanted)) {
        const { data, error } = await supabase.from('users')
            .select(EAM_NAME_COLS)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) {
            log.warn('eam: names could not be read', { organizationId, code: error.code });
            throw new EamReadUnavailable();
        }
        for (const r of (data ?? []) as NameRow[]) {
            if (r.deleted_at) continue;
            const shown = (typeof r.display_name === 'string' && r.display_name.trim()) || (typeof r.name === 'string' && r.name.trim()) || '';
            if (shown) out.set(r.id, shown);
        }
    }
    return out;
}

const personOf = (id: number | null, names: ReadonlyMap<number, string>): EamPerson =>
    ({ id, name: (id !== null && names.get(id)) || EAM_FORMER_MEMBER });

// ── Who receives ──────────────────────────────────────────────────────────────────────────────

/**
 * The role ids an emergency message is written for in this org: every role whose grants hold the
 * receive set, the system Client role removed by its ROLE ID. A failed read, a saturated walk (more
 * roles or grants than one walk reads) or a Client role that cannot be placed throws
 * EamAudienceUnavailable: a guessed audience could hold a Client, so nothing is sent on one.
 */
export async function eamAudienceRoles(organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('eamAudienceRoles: organizationId is required');
    let walk: { roleIds: number[]; saturated: boolean };
    try {
        walk = await rolesHoldingPermission(organizationId, EAM_RECEIVE_PERMISSION, {
            match: { anyOf: EAM_RECEIVE_GRANTS },
        });
    } catch (err) {
        if (err instanceof HolderLookupUnavailable) {
            log.warn('eam: the receive set could not be read', { organizationId, step: err.step, code: err.pgCode });
            throw new EamAudienceUnavailable();
        }
        throw err;
    }
    if (walk.saturated) {
        log.warn('eam: the receive set is saturated', { organizationId });
        throw new EamAudienceUnavailable();
    }
    return walk.roleIds;
}

// ── The reach: everyone, or the sender's own wing ────────────────────────────────────────

/**
 * `broadcast:eam`'s `reach`: absent or `org` is everyone, `wing` the sender's unit and every unit
 * under it, read in SQL off the sender's own row (never a request value). Anything else could never be
 * sent: a 400.
 */
export function eamSendReachOf(raw: unknown): EamReachKind {
    if (raw === undefined || raw === null || raw === 'org') return 'org';
    if (raw === 'wing') return 'wing';
    throw new EamInputError(EAM_WORDS.notSent);
}

/** A head's reach as stored: `wing` only when the row says so (045's CHECK), everything else everyone's. */
const reachKindOf = (h: Pick<HeadRow, 'reach'>): EamReachKind => (h.reach === 'wing' ? 'wing' : 'org');

/**
 * The units named by these wing heads, read when shown (org-scoped). A unit that is gone reads as
 * EAM_FORMER_UNIT; a failed read is null (the tag then names no unit; never a guess). Never throws.
 */
async function unitNamesOf(organizationId: string, heads: readonly Pick<HeadRow, 'reach' | 'reach_unit_id'>[]): Promise<Map<number, string> | null> {
    const ids = [...new Set(heads.filter((h) => reachKindOf(h) === 'wing' && isUserId(h.reach_unit_id)).map((h) => Number(h.reach_unit_id)))];
    const out = new Map<number, string>();
    if (ids.length === 0) return out;
    try {
        const { data, error } = await supabase.from('units')
            .select('id, name')
            .eq('organization_id', organizationId)
            .in('id', ids)
            .order('id')
            .limit(ids.length);
        if (error) {
            log.warn('eam: wing unit names could not be read', { organizationId, code: error.code });
            return null;
        }
        for (const u of (data ?? []) as Array<{ id: number; name: string | null }>) {
            const name = typeof u.name === 'string' ? u.name.trim() : '';
            if (name) out.set(u.id, name);
        }
        return out;
    } catch (err) {
        log.warn('eam: wing unit names could not be read', { organizationId, err });
        return null;
    }
}

/** A head's reach as a screen names it: everyone, or its wing ("A former unit" once gone; null when unread). */
function reachTagOf(h: Pick<HeadRow, 'reach' | 'reach_unit_id'>, units: ReadonlyMap<number, string> | null): EamReachTag {
    if (reachKindOf(h) !== 'wing') return { kind: 'org' };
    if (!isUserId(h.reach_unit_id)) return { kind: 'wing', unitName: EAM_FORMER_UNIT };
    if (units === null) return { kind: 'wing', unitName: null };
    return { kind: 'wing', unitName: units.get(Number(h.reach_unit_id)) ?? EAM_FORMER_UNIT };
}

// ── The Discord ping (moved from lib/db/system.ts, unchanged in what it admits) ────────────────────

/** What the sender chose to ping. Absent = a client older than the picker: the old @here + configured role. */
export type EamPingTarget = 'none' | 'here' | 'everyone' | string;
export type ResolvedEamPing = { legacy: true } | { roleId?: string | null; here?: boolean; everyone?: boolean };

/**
 * The sender's choice as mention options, refusing anything that is not this org's. Shape-checked (a
 * bad shape is a 400 with its words), then asserted to be a synced role of THIS org (a
 * SecurityDenial); before anything is written. A lookup that FAILS degrades to no ping, loudly: an
 * emergency message is never refused because a role could not be checked.
 */
export async function resolveEamPing(pingTarget: unknown, organizationId: string): Promise<ResolvedEamPing> {
    if (!organizationId) throw new Error('resolveEamPing: organizationId is required');
    if (pingTarget === undefined || pingTarget === null) return { legacy: true };
    if (pingTarget === 'none') return {};
    if (pingTarget === 'here') return { here: true };
    if (pingTarget === 'everyone') return { everyone: true };

    let roleId: string | null;
    try {
        roleId = normaliseDiscordSnowflake(pingTarget, 'pingTarget');
    } catch (err) {
        throw new EamInputError(callerWordsOf(err, EAM_WORDS.notSent));
    }
    if (!roleId) return {};

    const { data, error } = await supabase.from('synced_discord_roles')
        .select('id')
        .eq('id', roleId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    // COULD NOT CHECK is not the same as NOT YOURS.
    if (error) {
        log.error('EAM ping role could not be verified — sending without a ping', { organizationId, code: error.code });
        return {};
    }
    if (!data) {
        throw new SecurityDenial('That Discord role is not available to your organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId },
        });
    }
    return { roleId };
}

/** What the head stores as its mention: a word or the role id. A legacy send stores its @here (a reading). */
function storedPingOf(ping: ResolvedEamPing): string {
    if ('legacy' in ping) return 'here';
    if (ping.everyone) return 'everyone';
    if (ping.here) return 'here';
    if (ping.roleId && EAM_DISCORD_ROLE_RE.test(ping.roleId)) return ping.roleId;
    return 'none';
}

/** A ping as mention options (no legacy marker: a stored ping is always an explicit choice). */
type MentionPing = Exclude<ResolvedEamPing, { legacy: true }>;

/** The mention a stored ping makes again (the stand-down's follow-up post). */
function mentionOfStored(stored: string | null): MentionPing {
    if (stored === 'here') return { here: true };
    if (stored === 'everyone') return { everyone: true };
    if (stored && EAM_DISCORD_ROLE_RE.test(stored)) return { roleId: stored };
    return {};
}

// ── Settings the fan-out reads (the org's name, the Discord route) ─────────────────────────────────

interface EamSettings {
    read: boolean;
    orgName: string;
    /** The org's icon for the Discord card's footer: an http(s) URL, or null. */
    orgIconUrl: string | null;
    eamChannelId: string | null;
    eamPingRoleId: string | null;
}

async function readEamSettings(organizationId: string): Promise<EamSettings> {
    const { data, error } = await supabase.from('settings')
        .select('key, value')
        .eq('organization_id', organizationId)
        .in('key', ['discordConfig', 'brandingConfig'])
        .limit(2);
    if (error) {
        log.warn('eam: settings could not be read', { organizationId, code: error.code });
        return { read: false, orgName: ORG_NAME_FALLBACK, orgIconUrl: null, eamChannelId: null, eamPingRoleId: null };
    }
    const byKey = new Map<string, unknown>();
    for (const r of (data ?? []) as Array<{ key: string; value: unknown }>) byKey.set(r.key, r.value);
    const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
    const branding = obj(byKey.get('brandingConfig'));
    const discord = obj(byKey.get('discordConfig'));
    const snowflake = (v: unknown): string | null => (typeof v === 'string' && EAM_DISCORD_ROLE_RE.test(v.trim()) ? v.trim() : null);
    const name = typeof branding.name === 'string' ? branding.name.trim() : '';
    const icon = typeof branding.iconUrl === 'string' ? branding.iconUrl.trim() : '';
    return {
        read: true,
        orgName: name || ORG_NAME_FALLBACK,
        orgIconUrl: /^https?:\/\/\S+$/i.test(icon) ? icon : null,
        eamChannelId: snowflake(discord.eamChannelId),
        eamPingRoleId: snowflake(discord.eamPingRoleId),
    };
}

// ── The push options every EAM ring shares ─────────────────────────────────────────────────────────

/**
 * NotifyInput['push'] with the device's own words REQUIRED. `content` is the push's title and body for
 * one recipient (the row keeps `title` / `body`). A function, because the stand-down's {HH:MM} is the
 * reader's own zone. For the org voice notify() also sets the transport itself (tag, ring, TTL, urgency,
 * data); the same values set here are harmless duplicates.
 */
export type EamPushOptions = Exclude<NotifyInput['push'], false | undefined> & {
    content: (profile: RecipientProfile) => { title: string; body: string };
};

function eamPushOptions(
    headId: string,
    rev: number,
    content: EamPushOptions['content'],
    onSettled?: (report: PushDeliveryReport) => void | Promise<void>,
): EamPushOptions {
    return {
        tag: eamPushTag(headId),
        requireInteraction: true,
        renotify: true,
        ttlSeconds: EAM_PUSH_TTL_S,
        urgency: 'high',
        // The revision this push rang at, which its Acknowledge button acknowledges (api/sw.ts).
        data: { type: 'eam', eamId: headId, rev },
        content,
        ...(onSettled ? { onSettled } : {}),
    };
}

// ── The realtime signal ────────────────────────────────────────────────────────────────────────────

/**
 * `eam_update` (lib/eam.ts EAM_UPDATE_EVENT) on the BASE channel — written as a literal so
 * tests/realtimeChannelParity.test.ts can classify the emit site. The payload is `{ eamId, rev }` and
 * nothing else: every member's socket hears it and re-reads through the gated `eam_live`.
 */
async function emitUpdate(organizationId: string, eamId: string, rev: number): Promise<void> {
    try {
        await broadcastToOrg(organizationId, 'eam_update', { eamId, rev });
    } catch (err) {
        log.warn('eam: the update signal failed', { organizationId, eamId, err });
    }
}

// ── Push outcomes (the transport's report → the delivery states) ───────────────────────────────────

/**
 * Write what the push transport learned for a head's recipients: one UPDATE per state per chunk of
 * ids, only over rows still `pending` (the first report stands — a later push for the same thread
 * never rewrites it). A member whose subscriptions could not be read is `unknown`. Never throws.
 */
export async function recordEamPushOutcomes(organizationId: string, eamId: string, report: PushDeliveryReport): Promise<void> {
    if (!organizationId) throw new Error('recordEamPushOutcomes: organizationId is required');
    try {
        const unread = new Set(report.unreadUserIds.filter(isUserId));
        const byState = new Map<EamPushState, number[]>();
        const add = (state: EamPushState, id: number) => {
            const list = byState.get(state) ?? [];
            list.push(id);
            byState.set(state, list);
        };
        for (const id of unread) add('unknown', id);
        for (const [id, outcome] of report.byUser) {
            if (!isUserId(id) || unread.has(id)) continue;
            add(eamPushStateOf(outcome, false), id);
        }
        for (const [state, ids] of byState) {
            for (const chunk of chunksOf(ids.sort((a, b) => a - b))) {
                const { error } = await supabase.from('eam_recipients')
                    .update({ push: state })
                    .eq('organization_id', organizationId)
                    .eq('eam_id', eamId)
                    .eq('push', 'pending')
                    .in('user_id', chunk);
                if (error) log.warn('eam: push outcomes not recorded', { organizationId, eamId, state, code: error.code });
            }
        }
    } catch (err) {
        log.warn('eam: push outcomes threw', { organizationId, eamId, err });
    }
}

// ── Discord ────────────────────────────────────────────────────────────────────────────────────────

// The Discord card keeps the look the EAM had before v16: the siren title, the strong red, the message in a block,
// Priority and Issued, the org's name and icon in the footer. v16 adds who sent it and the link into the app. The ping
// rides alone above the card.
/** A live message's card. */
const DISCORD_EAM_COLOUR = 0xdc2626;
/** The card of a message that was stood down: no longer live. */
const DISCORD_EAM_STOOD_DOWN_COLOUR = 0x6b7280;
/** The stand-down's own post: the all clear. */
const DISCORD_EAM_ALL_CLEAR_COLOUR = 0x16a34a;
export const EAM_DISCORD_TITLE = '🚨 EMERGENCY ACTION MESSAGE';
export const EAM_DISCORD_STAND_DOWN_TITLE = '✅ STAND DOWN';
export const EAM_DISCORD_PRIORITY = 'Critical · Override Broadcast';
const DISCORD_TITLE_MAX = 256;
const DISCORD_FIELD_MAX = 1024;
const DISCORD_FOOTER_MAX = 2048;
/** Room for the block's fences and the link inside Discord's 4,096-character description. */
const DISCORD_BLOCK_MAX = 3800;
/** The words of the link every post and edit carries to the message in the app. */
export const EAM_DISCORD_LINK_WORDS = 'Open in MyRSI';
/** The ✅ Acknowledge button's words (28c), and its custom_id: `eam_ack:<head>:<rev>`, answered by lib/commsBot/commands.ts through broadcast:eam_ack. */
export const EAM_ACK_BUTTON_LABEL = 'Acknowledge';
export const EAM_ACK_EMOJI = '✅';
export const EAM_ACK_BUTTON_PREFIX = 'eam_ack';
export const eamAckCustomId = (headId: string, rev: number): string => `${EAM_ACK_BUTTON_PREFIX}:${headId}:${rev}`;

/**
 * The post's buttons (28c), only while the org's bot is on: ✅ Acknowledge at the revision the post shows (so pressing it after an update
 * acknowledges the update), and Open in MyRSI when there is an https link. Off, or stood down: none (`[]` takes them off an edited post).
 */
function eamButtons(botOn: boolean, headId: string, rev: number, link: string | null): unknown[] {
    if (!botOn) return [];
    const buttons: unknown[] = [{ type: 2, style: 2, label: EAM_ACK_BUTTON_LABEL, emoji: { name: EAM_ACK_EMOJI }, custom_id: eamAckCustomId(headId, rev) }];
    if (link && /^https:\/\//.test(link)) buttons.push({ type: 2, style: 5, label: EAM_DISCORD_LINK_WORDS, url: link });
    return [{ type: 1, components: buttons }];
}

/** The bot is on for this org (comms_discord_links.enabled). A failed read is off: the post is then today's, and nothing offers what may not answer. */
async function botIsOn(organizationId: string): Promise<boolean> {
    try {
        return await isDiscordBotOn(organizationId);
    } catch (err) {
        log.warn('eam: the bot state could not be read', { organizationId, err: err });
        return false;
    }
}

const clip = (s: string, max: number): string => ([...s].length > max ? [...s].slice(0, max - 1).join('') + '…' : s);
/** Member text shown as written: in a block that the text itself cannot close. */
const block = (text: string): string => '```\n' + clip(text.replace(/```/g, '`\u200b`\u200b`'), DISCORD_BLOCK_MAX) + '\n```';
/** A name or a line in a field, shown as written: Discord's formatting characters escaped, so it cannot make a link. */
const plain = plainForDiscord;
/** Discord's own date stamp, shown in each reader's zone and format (the old card's Issued). */
const discordTime = (iso: string): string => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? `<t:${Math.floor(ms / 1000)}:F>` : iso;
};

interface DiscordPost { outcome: EamDiscordOutcome; channelId: string | null; messageId: string | null; ping: string }

/** What the action handlers hand a send or a stand-down for its Discord post. */
export interface EamPostOptions {
    /**
     * The org's link base (lib/db.ts getOrgTenantUrl: its configured app URL, else its subdomain),
     * asked for only when a post or an edit is made. The handlers pass it because lib/db.ts is the
     * barrel this module must not import (the cycle lib/db/system.ts's own import note describes).
     */
    appUrl?: () => Promise<string | null | undefined>;
}

/** The link into the app for one message, asked for once and only when a post needs it. */
type EamLink = () => Promise<string | null>;

function linkFor(opts: EamPostOptions, headId: string): EamLink {
    let asked: Promise<string | null> | null = null;
    const ask = async (): Promise<string | null> => {
        if (!opts.appUrl) return null;
        try {
            const base = await opts.appUrl();
            if (typeof base !== 'string' || !/^https?:\/\/[^\s/?#]+/i.test(base.trim())) return null;
            return `${base.trim().replace(/\/+$/, '')}/${eamAddress(headId)}`;
        } catch (err) {
            log.warn('eam: the app link could not be read; Discord gets the message without it', { eamId: headId, err });
            return null;
        }
    };
    return () => (asked ??= ask());
}

/** Whose card it is: the org's name and icon, as the old card's footer showed them. */
interface EamBrand { orgName: string; iconUrl: string | null }
const brandOf = (settings: EamSettings): EamBrand => ({ orgName: settings.orgName, iconUrl: settings.orgIconUrl });

interface EamCardInput {
    title: string;
    /** The member's words, shown in the block. */
    text: string;
    fields: ReadonlyArray<{ name: string; value: string }>;
    colour: number;
    at: string;
    link: string | null;
    brand: EamBrand;
}

/** One EAM card: the words in a block, then the link into the app. */
function eamCard(c: EamCardInput) {
    return {
        title: clip(c.title, DISCORD_TITLE_MAX),
        ...(c.link ? { url: c.link } : {}),
        description: [block(c.text), c.link ? `[${EAM_DISCORD_LINK_WORDS}](${c.link})` : ''].filter(Boolean).join('\n'),
        color: c.colour,
        fields: c.fields.map((f) => ({ name: f.name, value: clip(f.value, DISCORD_FIELD_MAX), inline: true })),
        footer: {
            text: clip(`${c.brand.orgName} Command Authority`, DISCORD_FOOTER_MAX),
            ...(c.brand.iconUrl ? { icon_url: c.brand.iconUrl } : {}),
        },
        timestamp: c.at,
    };
}

/** The mention a send makes: a legacy client keeps @here plus the configured role, as before. */
function mentionFor(ping: ResolvedEamPing, configuredRole: string | null) {
    return buildMentionContent('legacy' in ping ? { here: true, roleId: configuredRole } : ping);
}

/**
 * The head's post: the ping above the card, the card attributed to its sender; with the bot on, the two drawn buttons (`headId`
 * at revision 1). Exported for the button's test.
 */
export function headPostPayload(ping: ResolvedEamPing, configuredRole: string | null, body: string, sender: string, at: string, link: string | null, brand: EamBrand, buttons: { botOn: boolean; headId: string }) {
    const components = eamButtons(buttons.botOn, buttons.headId, 1, link);
    return {
        ...mentionFor(ping, configuredRole),
        ...(components.length > 0 ? { components } : {}),
        embeds: [eamCard({
            title: EAM_DISCORD_TITLE,
            text: body,
            fields: [
                { name: 'Priority', value: EAM_DISCORD_PRIORITY },
                { name: 'Sent by', value: plain(sender) },
                { name: 'Issued', value: discordTime(at) },
            ],
            colour: DISCORD_EAM_COLOUR,
            at,
            link,
            brand,
        })],
    };
}

async function postHead(organizationId: string, headId: string, ping: ResolvedEamPing, settings: EamSettings, body: string, sender: string, at: string, link: EamLink): Promise<DiscordPost> {
    const stored = storedPingOf(ping);
    if (!settings.read) return { outcome: 'failed', channelId: null, messageId: null, ping: stored };
    const channelId = settings.eamChannelId;
    if (!channelId) return { outcome: 'not_set', channelId: null, messageId: null, ping: stored };
    try {
        const token = await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
        if (!token) return { outcome: 'no_bot', channelId, messageId: null, ping: stored };
        const botOn = await botIsOn(organizationId);
        const res = await sendDiscordChannelMessage(channelId, headPostPayload(ping, settings.eamPingRoleId, body, sender, at, await link(), brandOf(settings), { botOn, headId }), organizationId);
        if (res.error || !res.messageId) return { outcome: 'failed', channelId, messageId: null, ping: stored };
        const messageId = EAM_DISCORD_ROLE_RE.test(res.messageId) ? res.messageId : null;
        // The ✅ a member adds is an acknowledgement (lib/discordGateway/reactions.ts): seeded only while the bot is on to count it.
        if (botOn && messageId) await addMessageReactions(channelId, messageId, [EAM_ACK_EMOJI], organizationId).catch(() => undefined);
        return { outcome: 'posted', channelId, messageId, ping: stored };
    } catch (err) {
        log.warn('eam: the Discord post failed', { organizationId, err });
        return { outcome: 'failed', channelId, messageId: null, ping: stored };
    }
}

/**
 * Edit the head's post in place: the same ping text, a new card (an edit notifies nobody, so nothing in it can ping), and its buttons
 * drawn again: at the thread's current revision while it is live and the bot is on, none once it is stood down or the bot is off.
 */
async function editHeadPost(
    organizationId: string, head: HeadRow, card: ReturnType<typeof eamCard>, link: string | null,
): Promise<'edited' | 'failed' | null> {
    if (!head.discord_channel_id || !head.discord_message_id) return null;
    const mention = buildMentionContent(mentionOfStored(head.discord_ping));
    const components = head.stood_down_at ? [] : eamButtons(await botIsOn(organizationId), head.id, head.current_rev ?? 1, link);
    try {
        const res = await editDiscordChannelMessage(head.discord_channel_id, head.discord_message_id, {
            content: mention.content,
            allowed_mentions: { parse: [] },
            embeds: [card],
            components,
        }, organizationId);
        return res.ok ? 'edited' : 'failed';
    } catch (err) {
        log.warn('eam: the Discord edit failed', { organizationId, eamId: head.id, err });
        return 'failed';
    }
}

/**
 * A thread's Discord work in this process runs one turn at a time, in the order it was asked for:
 * the head's post (its message ids stored the moment it is in), then each edit. A merge or a
 * stand-down that landed while the head was still fanning out used to find no message to edit, and
 * Discord never heard of it. Every edit renders the thread as it stands at its turn (syncPost), so
 * turns asked for out of order still end on the newest words.
 */
const discordTurns = new Map<string, Promise<void>>();

function onDiscordTurn<T>(headId: string, task: () => Promise<T>): Promise<T> {
    const before = discordTurns.get(headId) ?? Promise.resolve();
    const run = before.then(task);
    const after = run.then(() => undefined, () => undefined);
    discordTurns.set(headId, after);
    void after.then(() => { if (discordTurns.get(headId) === after) discordTurns.delete(headId); });
    return run;
}

/**
 * Edit the head's post to the thread as it stands now: that it was stood down, or its newest words,
 * each attributed to its own sender. `edited` is null when there is no post to edit, or the post
 * still says what the head said. Throws EamReadUnavailable when the thread cannot be read.
 */
async function syncPost(
    organizationId: string, headId: string, nowMs: number, link: EamLink,
): Promise<{ edited: 'edited' | 'failed' | null; head: HeadRow | null; brand?: EamBrand }> {
    const head = await readHead(organizationId, headId, nowMs);
    if (!head || !head.discord_channel_id || !head.discord_message_id) return { edited: null, head };
    if (!head.stood_down_at && (head.current_rev ?? 1) <= 1) return { edited: null, head };
    const later = await readLines(organizationId, headId);
    const brand = brandOf(await readEamSettings(organizationId));
    if (head.stood_down_at) {
        // The post keeps the words that were sent, greyed and marked stood down; the stand-down's own words go in its
        // follow-up post, which is the one that pings.
        const by = personOf(head.stood_down_by, await namesOf(organizationId, [head.stood_down_by])).name;
        const href = await link();
        const edited = await editHeadPost(organizationId, head, eamCard({
            title: `${EAM_DISCORD_TITLE} · STOOD DOWN`,
            text: head.body,
            fields: [
                { name: 'Stood down by', value: plain(by) },
                { name: 'Stood down', value: discordTime(head.stood_down_at) },
            ],
            colour: DISCORD_EAM_STOOD_DOWN_COLOUR,
            at: head.stood_down_at,
            link: href,
            brand,
        }), href);
        return { edited, head, brand };
    }
    const update = later.find((l) => l.kind === 'update');
    if (!update) return { edited: null, head };
    const by = personOf(update.sender_id, await namesOf(organizationId, [update.sender_id])).name;
    const href = await link();
    const edited = await editHeadPost(organizationId, head, eamCard({
        title: `${EAM_DISCORD_TITLE} · UPDATED`,
        text: update.body,
        fields: [
            { name: 'Priority', value: EAM_DISCORD_PRIORITY },
            { name: 'Updated by', value: plain(by) },
            { name: 'Updated', value: discordTime(update.created_at) },
        ],
        colour: DISCORD_EAM_COLOUR,
        at: update.created_at,
        link: href,
        brand,
    }), href);
    return { edited, head, brand };
}

/** What a thread's Discord post did on a call that did not post: the stored outcome, or `failed` when not yet known. */
function discordOfHead(head: HeadRow | null, merged: boolean): EamDiscordResult {
    if (!head) return 'failed';
    if (merged && head.discord_message_id) return 'edited';
    return isEamDiscordOutcome(head.discord_outcome) ? head.discord_outcome : 'failed';
}

// ── The ✅ reaction's reads ─────────────────────────

/** What a reaction needs of a head: which thread, at which revision. */
const EAM_REACTION_COLS = 'id, current_rev';
/** What the catch-up needs of a head: where its post is. */
const EAM_CATCH_UP_COLS = 'id, discord_channel_id, discord_message_id';
/** Heads younger than this are caught up after a fresh identify. */
export const EAM_CATCH_UP_MAX_AGE_MS = 2 * 60 * 60_000;
const EAM_CATCH_UP_HEADS_MAX = 20;

/** The head whose Discord post is `messageId`, in THIS org (049's index), inside retention; null for any other message. A failed read throws. */
export async function findEamHeadByDiscordMessage(organizationId: string, messageId: string, nowMs: number = Date.now()): Promise<{ eamId: string; currentRev: number } | null> {
    if (!organizationId) throw new Error('findEamHeadByDiscordMessage: organizationId is required');
    if (!EAM_DISCORD_ROLE_RE.test(messageId)) return null;
    const { data, error } = await supabase.from('eam_messages')
        .select(EAM_REACTION_COLS)
        .eq('organization_id', organizationId)
        .eq('discord_message_id', messageId)
        .is('head_id', null)
        .gt('created_at', retentionFloor(nowMs))
        .limit(1)
        .maybeSingle();
    if (error) throw new Error(`findEamHeadByDiscordMessage: ${error.code ?? 'read failed'}`);
    const row = data as { id: string; current_rev: number | null } | null;
    return row ? { eamId: row.id, currentRev: row.current_rev ?? 1 } : null;
}

/** Heads under 2 h old, not stood down, with a post: the ones a fresh identify catches up. A failed read throws. */
export async function listReactionCatchUpHeads(organizationId: string, nowMs: number): Promise<Array<{ eamId: string; channelId: string; messageId: string }>> {
    if (!organizationId) throw new Error('listReactionCatchUpHeads: organizationId is required');
    const { data, error } = await supabase.from('eam_messages')
        .select(EAM_CATCH_UP_COLS)
        .eq('organization_id', organizationId)
        .is('head_id', null)
        .is('stood_down_at', null)
        .not('discord_message_id', 'is', null)
        .not('discord_channel_id', 'is', null)
        .gt('created_at', isoBefore(nowMs, EAM_CATCH_UP_MAX_AGE_MS))
        .order('created_at', { ascending: false })
        .limit(EAM_CATCH_UP_HEADS_MAX);
    if (error) throw new Error(`listReactionCatchUpHeads: ${error.code ?? 'read failed'}`);
    return ((data ?? []) as Array<{ id: string; discord_channel_id: string | null; discord_message_id: string | null }>)
        .filter((r) => r.discord_channel_id !== null && r.discord_message_id !== null && EAM_DISCORD_ROLE_RE.test(r.discord_channel_id) && EAM_DISCORD_ROLE_RE.test(r.discord_message_id))
        .map((r) => ({ eamId: r.id, channelId: r.discord_channel_id as string, messageId: r.discord_message_id as string }));
}

// ── Reads of a head ────────────────────────────────────────────────────────────────────────────────

/** A head of this org, kept (inside 90 days), or null. Throws EamReadUnavailable on a failed read. */
async function readHead(organizationId: string, eamId: string, nowMs: number): Promise<HeadRow | null> {
    const { data, error } = await supabase.from('eam_messages')
        .select(EAM_HEAD_COLS)
        .eq('id', eamId)
        .eq('organization_id', organizationId)
        .is('head_id', null)
        .gt('created_at', retentionFloor(nowMs))
        .maybeSingle();
    if (error) {
        log.warn('eam: a head could not be read', { organizationId, code: error.code });
        throw new EamReadUnavailable();
    }
    return (data as HeadRow | null) ?? null;
}

/**
 * A sender's assert: `eamId` names a head of THIS org, or nothing is written and the
 * dispatcher audits one denial. Missing and another org's read the same.
 */
async function assertEamHeadInOrg(organizationId: string, eamId: string, nowMs: number): Promise<HeadRow> {
    const head = await readHead(organizationId, eamId, nowMs);
    if (!head) {
        throw new SecurityDenial('That message is not in your organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, eamId },
        });
    }
    return head;
}

/** Acknowledged of a head's recipients, the sender left out: an exact head count, or null when it did not come back. */
async function countAcknowledged(organizationId: string, head: Pick<HeadRow, 'id' | 'sender_id'>): Promise<number | null> {
    let q = supabase.from('eam_recipients')
        .select('user_id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('eam_id', head.id)
        .eq('state_rank', 3);
    if (head.sender_id !== null) q = q.neq('user_id', head.sender_id);
    const { count, error } = await q;
    if (error || typeof count !== 'number') {
        if (error) log.warn('eam: acknowledgements could not be counted', { organizationId, code: error.code });
        return null;
    }
    return count;
}

// ── Sending (broadcast:eam) ────────────────────────────────────────────────────────────────────────

export interface EamActor {
    /** The forced caller (the dispatcher's `userId`). */
    id: number;
    /** Their name as the session has it; read again when absent. */
    name?: string | null;
}

export interface EamSendInput {
    body?: unknown;
    /** A tab older than 16.0 sends `message`: read as `body` when `body` is absent. */
    message?: unknown;
    templateKey?: unknown;
    pingTarget?: unknown;
    requestId?: unknown;
    /** Absent or `org` everyone, `wing` the sender's own wing (eamSendReachOf). */
    reach?: unknown;
    /**
     * The live operation it is sent from, which the caller has checked (api/actions/eam.ts liveOperationFor). A new thread
     * carries it from its first statement, and a send merges only into a thread of the same operation (or of none, like it): so
     * an org-wide line never lands in a joint operation's thread its allied guests read (059).
     */
    operationId?: string | null;
}

/**
 * What sendEam answers the server: the client's result plus `headOperationId`, the operation the thread's head carries (written
 * by eam_send itself, 059). A retry answers the head's, whatever operation the retry names, so its caller reaches an operation's
 * guests and writes its log only for the head's own operation. The action strips it before the client is answered.
 */
export type EamSendOutcome = EamSendResult & { headOperationId: string | null };

type SendRow = { line_id: string; head_id: string; merged: boolean; replayed: boolean; rev: number; recipients: number; over_cap: number; recipient_ids: number[] | null; heads_last_hour: number };
type StandDownRow = { line_id: string; rev: number; replayed: boolean; recipient_ids: number[] | null };
type RpcError = { code?: string; message?: string } | null;

/** A sender whose name could not be read at all (the session always carries one; this is the last resort). */
const SENDER_FALLBACK = 'A member';

/** The name a push and a Discord post carry: the session's, else read now. Never throws. */
async function nameAtSend(organizationId: string, actor: EamActor): Promise<string> {
    const given = typeof actor.name === 'string' ? actor.name.trim() : '';
    if (given) return given;
    try {
        const names = await namesOf(organizationId, [actor.id]);
        return names.get(actor.id) ?? SENDER_FALLBACK;
    } catch {
        return SENDER_FALLBACK;
    }
}

/** eam_send / eam_stand_down errors in words: EA001 a request that could never be sent, EA002 not a member, EA003 nobody else. */
function rpcRefusal(fn: string, organizationId: string, actorId: number, error: NonNullable<RpcError>, reach: EamReachKind = 'org'): Error {
    switch (error.code) {
        case 'EA001':
        case '23514':
            return new EamInputError(EAM_WORDS.notSent);
        case 'EA002':
            return new SecurityDenial('You cannot send emergency messages for this organization.', {
                auditEvent: 'authz.eam.sender_denied',
                fields: { organizationId, userId: actorId },
            });
        case 'EA003':
            return new RenderableDenial(reach === 'wing' ? EAM_WORDS.noWingAudience : EAM_WORDS.noAudience, {
                auditEvent: 'eam.send.no_audience',
                outcome: 'refused',
                clientCode: 'EAM_NO_AUDIENCE',
                httpStatus: 409,
                fields: { organizationId },
            });
        case 'EA004':
            return new RenderableDenial(EAM_WORDS.noWing, {
                auditEvent: 'eam.send.no_wing',
                outcome: 'refused',
                clientCode: 'EAM_NO_WING',
                httpStatus: 409,
                fields: { organizationId },
            });
        default:
            log.error(`eam: ${fn} failed`, { organizationId, code: error.code });
            return new Error(EAM_WORDS.notSent);
    }
}

/** The bell row and push for one chunk of a new head's recipients. A failure is logged, never thrown. */
async function notifyChunk(input: Omit<NotifyInput, 'to'>, chunk: number[], what: string): Promise<number> {
    try {
        const res = await notify({ ...input, to: { users: chunk } });
        return res.recipientIds.length;
    } catch (err) {
        log.error(`eam: ${what} notices failed for a chunk`, { organizationId: input.organizationId, size: chunk.length, err });
        return 0;
    }
}

/**
 * broadcast:eam — send an emergency action message. In this order: the message, the template and the
 * request id are checked, and the ping resolved (a foreign role refused), before anything is read or
 * written; the receive set's role ids; ONE eam_send (replay, merge or a new head with its frozen
 * recipients). A replay answers what it did. A merge signals, edits the Discord post and rings
 * nothing. A new head: (a) the signal; (b) the bell rows and pushes, 200 members a call, the sender
 * never told; (c) the Discord post, attributed, with its link into the app, its message ids stored
 * the moment it is in; (d) the head stamped fanned out. Every leg after (a) is caught and recorded,
 * never thrown; the result says what Discord did.
 */
export async function sendEam(
    organizationId: string, sender: EamActor, input: EamSendInput, nowMs: number = Date.now(), opts: EamPostOptions = {},
): Promise<EamSendOutcome> {
    if (!organizationId) throw new Error('sendEam: organizationId is required');
    const senderId = actorIdOf('sendEam', sender?.id);

    // 1. Everything the send is made of, checked before any read or write.
    const body = bodyOf(input.body !== undefined ? input.body : input.message);
    // A tab older than 16.0: it sends `message`, no `body` and no request id, and its composer
    // never says "Updates the {HH:MM} message. No new push." So its send never merges: a stale
    // sender's new emergency rings everyone, as the screen they pressed Send on promised.
    const staleTab = input.body === undefined && input.message !== undefined
        && (input.requestId === undefined || input.requestId === null || input.requestId === '');
    const templateKey = templateOf(input.templateKey, body);
    const requestId = requestIdOf(input.requestId);
    const reach = eamSendReachOf(input.reach);
    const operationId = input.operationId ?? null;
    if (operationId !== null && (!isEamId(operationId) || reach === 'wing')) throw new Error('sendEam: an operation id that could never be sent from');
    const ping = await resolveEamPing(input.pingTarget, organizationId);

    // 2. Who receives: role ids; the members are frozen in SQL, a wing's from the sender's own row.
    const roleIds = await eamAudienceRoles(organizationId);
    if (roleIds.length === 0) throw rpcRefusal('eam_send', organizationId, senderId, { code: 'EA003' }, reach);

    // 3. One call: the lock, the replay, the merge or the new head and its recipients.
    const { data, error } = await supabase.rpc('eam_send', {
        p_org: organizationId,
        p_sender: senderId,
        p_body: body,
        p_request: requestId,
        p_role_ids: roleIds,
        p_cap: EAM_RECIPIENT_CAP,
        p_merge_secs: staleTab ? 0 : EAM_MERGE_SECS,
        p_inflight_secs: EAM_INFLIGHT_SECS,
        ...(templateKey ? { p_template: templateKey } : {}),
        ...(reach === 'wing' ? { p_wing: true } : {}),
        // 059: only a send from an operation passes it (a new head carries it; a merge stays within it).
        ...(operationId !== null ? { p_operation: operationId } : {}),
    });
    if (error) throw rpcRefusal('eam_send', organizationId, senderId, error, reach);
    const row = (Array.isArray(data) ? data[0] : null) as SendRow | null | undefined;
    if (!row) {
        log.error('eam: eam_send answered no row', { organizationId });
        throw new Error(EAM_WORDS.notSent);
    }
    const headId = row.head_id;
    const base = {
        eamId: headId,
        lineId: row.line_id,
        rev: row.rev,
        recipients: row.recipients,
        overCap: row.over_cap,
        sentLastHour: row.heads_last_hour,
    };

    // 4a. A retry: what it did, nothing again. Unless it is the head's own send and that head's fan-out never started: then this
    // retry claims it and finishes it, once. eam_send answers a replay before it looks at p_operation, so the head's own operation
    // is answered: never the one this retry names.
    if (row.replayed) {
        if (!row.merged && row.line_id === headId) {
            const finished = await finishUnclaimedFanOut(organizationId, sender, senderId, headId, ping, nowMs, opts);
            if (finished !== null) return { ...base, merged: false, replayed: false, discord: finished.discord, headOperationId: finished.operationId };
        }
        const head = await readHead(organizationId, headId, nowMs).catch(() => null);
        return { ...base, merged: row.merged, replayed: true, discord: discordOfHead(head, row.merged), headOperationId: head?.operation_id ?? null };
    }

    const senderName = await nameAtSend(organizationId, sender);
    const at = new Date(nowMs).toISOString();
    const link = linkFor(opts, headId);

    // 4b. A merge: the signal and the Discord edit, on its turn after the head's post. No rows, no
    // push.
    if (row.merged) {
        await emitUpdate(organizationId, headId, row.rev);
        // A thread sent from an operation updates on its guests' screens too (their signal; an update rings nobody). Since 059 a
        // merge stays within its operation, so the line was sent from it.
        await tellHeadGuests(organizationId, headId, row.rev, operationId, 'update');
        let discord: EamDiscordResult = 'failed';
        try {
            discord = await onDiscordTurn(headId, async () => {
                const { edited, head } = await syncPost(organizationId, headId, nowMs, link);
                return edited ?? discordOfHead(head, false);
            });
        } catch (err) {
            log.warn('eam: the merge edit could not run', { organizationId, eamId: headId, err });
        }
        // 059's merge predicate: the head carries this send's operation (or none, like it).
        return { ...base, merged: true, replayed: false, discord, headOperationId: operationId };
    }

    // 4c. A new thread: its fan-out claimed first (054), so this send and a retry of it ring once between them. A claim that
    // fails says so in words (a retry finishes it); a claim another process holds means that process rings.
    const claim = await claimFanOut(organizationId, headId, false);
    if (claim === 'unavailable') throw new Error(EAM_WORDS.notSent);
    if (claim === 'taken') {
        const head = await readHead(organizationId, headId, nowMs).catch(() => null);
        return { ...base, merged: false, replayed: true, discord: discordOfHead(head, false), headOperationId: head?.operation_id ?? null };
    }
    const recipients = (row.recipient_ids ?? []).filter((id) => isUserId(id) && id !== senderId);
    const discord = await fanOutHead(organizationId, headId, { senderId, senderName, body, ping, reach, at, nowMs, link }, recipients);
    // A new head: eam_send wrote this send's operation on it (059).
    return { ...base, merged: false, replayed: false, discord, headOperationId: operationId };
}

/** What a head's fan-out is made of. */
interface FanOutFacts {
    senderId: number;
    senderName: string;
    body: string;
    ping: ResolvedEamPing;
    reach: EamReachKind;
    /** The instant the post says it was sent. */
    at: string;
    nowMs: number;
    link: EamLink;
}

/**
 * A new thread's fan-out, once its claim is held: (a) the signal (the head and its rows are committed, so every re-read finds them);
 * (b) the bell rows and pushes, 200 members a call, the sender never told; (c) the Discord post; (d) the head stamped fanned out.
 * Every leg after (a) is caught and recorded, never thrown. Answers what Discord did.
 */
async function fanOutHead(organizationId: string, headId: string, f: FanOutFacts, recipients: readonly number[]): Promise<EamDiscordResult> {
    const { senderId, senderName, body, ping, reach, at, nowMs, link } = f;
    await emitUpdate(organizationId, headId, 1);
    const settings = await readEamSettings(organizationId);

    // (b) and (c) together: the bell rows and pushes, and the Discord post.
    const notice: Omit<NotifyInput, 'to'> = {
        organizationId,
        kind: 'fyi',
        category: 'emergency',
        voice: 'org',
        source: 'eam',
        sourceId: headId,
        type: 'eam',
        title: eamBellTitle(senderName),
        body: EAM_BELL_BODY,
        link: eamAddress(headId),
        excludeUserIds: [senderId],
        push: eamPushOptions(
            headId,
            1,
            () => ({ title: eamPushTitle(settings.orgName), body: eamPushBody(senderName, body) }),
            (report) => recordEamPushOutcomes(organizationId, headId, report),
        ),
    };
    const [, post] = await Promise.all([
        mapLimit(chunksOf([...recipients], EAM_NOTIFY_CHUNK), NOTIFY_CONCURRENCY, (chunk) => notifyChunk(notice, chunk, 'send')),
        // The head's own Discord turn: a merge or a stand-down asked for meanwhile waits for it. A wing
        // head posts nothing: it stores `not_set` with no ping, so no edit or stand-down ever finds a
        // post to change.
        onDiscordTurn(headId, async () => {
            const made: DiscordPost = reach === 'wing'
                ? { outcome: 'not_set', channelId: null, messageId: null, ping: 'none' }
                : await postHead(organizationId, headId, ping, settings, body, senderName, at, link);
            await stampPost(organizationId, headId, made);
            // Anything another process did to the thread while this post was going out found no
            // message to edit: bring the post up to date (a no-op when nothing did).
            if (made.messageId) await syncPost(organizationId, headId, nowMs, link).catch(() => null);
            return made;
        }).catch((err): DiscordPost => {
            log.warn('eam: the Discord post could not run', { organizationId, eamId: headId, err });
            return { outcome: 'failed', channelId: null, messageId: null, ping: storedPingOf(ping) };
        }),
    ]);

    // (d) The head is fanned out: the stamp the in-flight guard reads.
    await stampFanOut(organizationId, headId);
    return post.outcome;
}

/**
 * Claim a head's fan-out: one UPDATE on a head of this org whose fan-out nobody has claimed and that never finished one, so of a
 * send and its retries exactly one rings. `live` (a retry finishing it) also needs the thread not stood down.
 */
async function claimFanOut(organizationId: string, headId: string, live: boolean): Promise<'claimed' | 'taken' | 'unavailable'> {
    let q = supabase.from('eam_messages')
        .update({ fan_out_claimed_at: new Date().toISOString() })
        .eq('id', headId)
        .eq('organization_id', organizationId)
        .is('head_id', null)
        .is('fan_out_claimed_at', null)
        .is('fanned_out_at', null);
    if (live) q = q.is('stood_down_at', null);
    const { data, error } = await q.select('id');
    if (error) {
        log.error('eam: the fan-out could not be claimed', { organizationId, eamId: headId, code: error.code });
        return 'unavailable';
    }
    return Array.isArray(data) && data.length > 0 ? 'claimed' : 'taken';
}

/** The most member ids one page of a head's recipients holds (PostgREST's ceiling). */
const RECIPIENT_ID_PAGE = 1000;

/** Every member a head was written for, by id, a page at a time (keyset on user_id). Null when any page did not come back. */
async function recipientIdsOf(organizationId: string, headId: string): Promise<number[] | null> {
    const ids: number[] = [];
    let after = 0;
    for (let pages = 0; pages <= Math.ceil(EAM_RECIPIENT_CAP / RECIPIENT_ID_PAGE); pages++) {
        const { data, error } = await supabase.from('eam_recipients')
            .select('user_id')
            .eq('organization_id', organizationId)
            .eq('eam_id', headId)
            .gt('user_id', after)
            .order('user_id', { ascending: true })
            .limit(RECIPIENT_ID_PAGE);
        if (error) {
            log.warn("eam: a head's recipients could not be read", { organizationId, eamId: headId, code: error.code });
            return null;
        }
        const page = ((data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id).filter(isUserId);
        ids.push(...page);
        if (page.length < RECIPIENT_ID_PAGE) return ids;
        after = page[page.length - 1];
    }
    // More pages than the cap allows: never ring a part as if it were the whole.
    log.error("eam: a head's recipients ran past the cap", { organizationId, eamId: headId });
    return null;
}

/**
 * A retry of a head's own send. When that head's fan-out was never claimed and the thread is not stood down, this retry reads who it was written for, claims it and runs
 * it: what Discord did, and the operation the head carries. Null when there is nothing to finish (claimed or finished already, by this process or another). It refuses
 * in words when it cannot tell (`notConfirmed`) or cannot finish (`notSent`), and never claims before the recipients are in hand, so a refused retry leaves the next one
 * able to finish it.
 */
async function finishUnclaimedFanOut(
    organizationId: string, sender: EamActor, senderId: number, headId: string, ping: ResolvedEamPing, nowMs: number, opts: EamPostOptions,
): Promise<{ discord: EamDiscordResult; operationId: string | null } | null> {
    const { data, error } = await supabase.from('eam_messages')
        .select('id, body, reach, created_at, operation_id')
        .eq('id', headId)
        .eq('organization_id', organizationId)
        .is('head_id', null)
        .is('fan_out_claimed_at', null)
        .is('fanned_out_at', null)
        .is('stood_down_at', null)
        .maybeSingle();
    if (error) {
        log.warn('eam: a retry could not check its head', { organizationId, eamId: headId, code: error.code });
        throw new Error(EAM_WORDS.notConfirmed);
    }
    const head = data as Pick<Tables<'eam_messages'>, 'id' | 'body' | 'reach' | 'created_at' | 'operation_id'> | null;
    if (!head) return null;
    const all = await recipientIdsOf(organizationId, headId);
    if (all === null) throw new Error(EAM_WORDS.notSent);
    const claim = await claimFanOut(organizationId, headId, true);
    if (claim === 'unavailable') throw new Error(EAM_WORDS.notSent);
    if (claim === 'taken') return null;
    const senderName = await nameAtSend(organizationId, sender);
    log.info('eam: a retry finished a fan-out that never ran', { organizationId, eamId: headId });
    const discord = await fanOutHead(organizationId, headId, {
        senderId,
        senderName,
        body: head.body,
        ping,
        reach: reachKindOf(head),
        at: head.created_at,
        nowMs,
        link: linkFor(opts, headId),
    }, all.filter((id) => id !== senderId));
    return { discord, operationId: head.operation_id ?? null };
}

/** The head's Discord post, stored the moment it is in: the next Discord turn (an edit) reads these ids. */
async function stampPost(organizationId: string, headId: string, post: DiscordPost): Promise<void> {
    const { error } = await supabase.from('eam_messages')
        .update({
            discord_channel_id: post.channelId,
            discord_message_id: post.messageId,
            discord_ping: post.ping,
            discord_outcome: post.outcome,
        })
        .eq('id', headId)
        .eq('organization_id', organizationId)
        .is('head_id', null);
    if (error) log.warn('eam: the Discord post could not be recorded', { organizationId, eamId: headId, code: error.code });
}

/** The head is fanned out (its rows written, its pushes asked for, its Discord turn done): what the in-flight guard reads. */
async function stampFanOut(organizationId: string, headId: string): Promise<void> {
    const { error } = await supabase.from('eam_messages')
        .update({ fanned_out_at: new Date().toISOString() })
        .eq('id', headId)
        .eq('organization_id', organizationId)
        .is('head_id', null);
    if (error) log.error('eam: the head could not be stamped fanned out', { organizationId, eamId: headId, code: error.code });
}

// ── An EAM sent from a live operation ─────────────

/** The operation a thread was sent from (its head's), or null. Org-scoped; a read error is null. */
export async function eamOperationId(organizationId: string, headId: string): Promise<string | null> {
    if (!organizationId) throw new Error('eamOperationId: organizationId is required');
    if (!isEamId(headId)) return null;
    const { data, error } = await supabase.from('eam_messages')
        .select('operation_id')
        .eq('id', headId)
        .eq('organization_id', organizationId)
        .is('head_id', null)
        .maybeSingle();
    if (error) return null;
    const id = (data as { operation_id?: string | null } | null)?.operation_id;
    return typeof id === 'string' ? id : null;
}

// ── A live joint operation's allied guests ──────────────────────────────────────

/** The accepted allies, seats and guest rows one read takes; a read that fills it is refused as unreadable, never cut. */
const GUEST_ALLIES_MAX = 200;
const GUEST_SEATS_MAX = 1000;
const GUEST_ROWS_MAX = 1000;

/** An allied guest an emergency message reaches: their user id (never sent to the host's screens) and their own org. */
export interface EamGuest { userId: number; orgId: string }

type GuestOwnRow = { eam_id: string; organization_id: string; acked_rev: number | null; app: string };

function guestsUnread(organizationId: string, step: string, code?: string): EamReadUnavailable {
    log.warn("eam: a joint operation's guests could not be read", { organizationId, step, code });
    return new EamReadUnavailable();
}

/** Of `ids` (members of `orgId`), those under an active ban there now (filterActivelyBanned's rule). Throws when unread. */
async function activelyBannedAmong(orgId: string, ids: readonly number[], nowMs: number): Promise<Set<number>> {
    const { data, error } = await supabase.from('organization_bans')
        .select('user_id, expires_at')
        .eq('organization_id', orgId)
        .in('user_id', [...ids])
        .is('lifted_at', null)
        .order('user_id', { ascending: true })
        .limit(GUEST_SEATS_MAX);
    if (error) throw guestsUnread(orgId, 'bans', error.code);
    const out = new Set<number>();
    for (const r of (data ?? []) as Array<{ user_id: number; expires_at: string | null }>) {
        if (r.expires_at === null || Date.parse(r.expires_at) > nowMs) out.add(r.user_id);
    }
    return out;
}

/**
 * Who of a live operation's allied guests an emergency message sent from it reaches: a member of an ACCEPTED ally on this
 * operation who holds an assigned seat on it, live in their own org, on one of THAT org's receive roles (eamAudienceRoles: its
 * Client role out by its ROLE ID) and not under an active ban there. Never a member of the host (eam_send reads those), never
 * anyone of an org not accepted on this operation. The caller has checked the operation is the host's own, live and visible to
 * the sender. Throws EamReadUnavailable (or EamAudienceUnavailable) when anything could not be read.
 */
export async function eamGuestsOf(hostOrg: string, operationId: string, nowMs: number = Date.now()): Promise<EamGuest[]> {
    if (!hostOrg) throw new Error('eamGuestsOf: organizationId is required');
    if (!isEamId(operationId)) return [];
    const { data: allyRows, error: allyError } = await supabase.from('operation_allied_orgs')
        .select('organization_id')
        .eq('operation_id', operationId)
        .eq('accepted', true)
        .order('organization_id', { ascending: true })
        .limit(GUEST_ALLIES_MAX);
    if (allyError || (allyRows ?? []).length >= GUEST_ALLIES_MAX) throw guestsUnread(hostOrg, 'allies', allyError?.code);
    const allies = new Set(((allyRows ?? []) as Array<{ organization_id: string }>).map((r) => r.organization_id).filter((o) => o !== hostOrg));
    if (allies.size === 0) return [];

    const { data: seatRows, error: seatError } = await supabase.from('operation_slot_assignments')
        .select('user_id')
        .eq('operation_id', operationId)
        .eq('status', 'assigned')
        .order('user_id', { ascending: true })
        .limit(GUEST_SEATS_MAX);
    if (seatError || (seatRows ?? []).length >= GUEST_SEATS_MAX) throw guestsUnread(hostOrg, 'seats', seatError?.code);
    const seated = [...new Set(((seatRows ?? []) as Array<{ user_id: number }>).map((r) => r.user_id).filter(isUserId))];
    if (seated.length === 0) return [];

    // Each seated person of another org, read by id (people the operation already names), live.
    const byOrg = new Map<string, Array<{ id: number; roleId: number | null }>>();
    for (const chunk of chunksOf(seated)) {
        const { data, error } = await supabase.from('users')
            .select('id, organization_id, role_id')
            .in('id', chunk)
            .neq('organization_id', hostOrg)
            .is('deleted_at', null)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) throw guestsUnread(hostOrg, 'people', error.code);
        for (const r of (data ?? []) as Array<{ id: number; organization_id: string | null; role_id: number | null }>) {
            if (!r.organization_id || !allies.has(r.organization_id)) continue;
            byOrg.set(r.organization_id, [...(byOrg.get(r.organization_id) ?? []), { id: r.id, roleId: r.role_id }]);
        }
    }

    const out: EamGuest[] = [];
    for (const [orgId, members] of byOrg) {
        // The guest org's OWN receive set, as its own sends are written: its Client role out by its id.
        const roles = new Set(await eamAudienceRoles(orgId));
        const onRole = members.filter((m) => m.roleId !== null && roles.has(m.roleId));
        if (onRole.length === 0) continue;
        const banned = await activelyBannedAmong(orgId, onRole.map((m) => m.id), nowMs);
        for (const m of onRole) if (!banned.has(m.id)) out.push({ userId: m.id, orgId });
    }
    return out.sort((a, b) => a.userId - b.userId);
}

/** Of `ids` (a head's recipients), the ones of another org than the host: its guests, by their own org. Null when unread. */
async function guestsAmong(hostOrg: string, ids: readonly number[]): Promise<EamGuest[] | null> {
    const out: EamGuest[] = [];
    for (const chunk of chunksOf([...new Set(ids.filter(isUserId))])) {
        const { data, error } = await supabase.from('users')
            .select('id, organization_id')
            .in('id', chunk)
            .neq('organization_id', hostOrg)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) {
            log.warn("eam: a thread's guests could not be read", { organizationId: hostOrg, code: error.code });
            return null;
        }
        for (const r of (data ?? []) as Array<{ id: number; organization_id: string | null }>) {
            if (r.organization_id) out.push({ userId: r.id, orgId: r.organization_id });
        }
    }
    return out;
}

/**
 * In each guest's OWN org: the id-only `eam_update` on that org's channel, then one generic notice and push through notify()
 * (EAM_GUEST_*: no sender, no words, no org), which drops that org's Clients by its own Client ROLE ID. Answers how many were
 * told. Never throws.
 */
async function tellGuests(hostOrg: string, headId: string, rev: number, guests: readonly EamGuest[], kind: 'send' | 'stand_down' | 'update'): Promise<number> {
    const byOrg = new Map<string, number[]>();
    for (const g of guests) byOrg.set(g.orgId, [...(byOrg.get(g.orgId) ?? []), g.userId]);
    let told = 0;
    for (const [orgId, ids] of byOrg) {
        await emitUpdate(orgId, headId, rev);
        // An update line rings nobody: the signal alone, as for the host's members.
        if (kind === 'update') continue;
        const notice: Omit<NotifyInput, 'to'> = {
            organizationId: orgId,
            kind: 'fyi',
            category: 'emergency',
            voice: 'org',
            source: 'eam',
            sourceId: headId,
            type: 'eam',
            title: kind === 'send' ? EAM_GUEST_BELL_TITLE : EAM_GUEST_STAND_DOWN_TITLE,
            body: EAM_BELL_BODY,
            link: eamAddress(headId),
            push: eamPushOptions(
                headId,
                rev,
                () => ({ title: kind === 'send' ? EAM_GUEST_PUSH_TITLE : EAM_GUEST_STAND_DOWN_PUSH_TITLE, body: EAM_BELL_BODY }),
                kind === 'send' ? (report) => recordEamPushOutcomes(hostOrg, headId, report) : undefined,
            ),
        };
        for (const chunk of chunksOf(ids, EAM_NOTIFY_CHUNK)) told += await notifyChunk(notice, chunk, `guest ${kind}`);
    }
    return told;
}

/** A merge or a stand-down on a thread sent from an operation: its guests told in their own orgs (best-effort, logged). */
async function tellHeadGuests(hostOrg: string, headId: string, rev: number, operationId: string | null, kind: 'stand_down' | 'update', frozen?: readonly number[]): Promise<number> {
    if (!operationId) return 0;
    try {
        const ids = frozen ?? await recipientIdsOf(hostOrg, headId);
        const guests = ids === null ? null : await guestsAmong(hostOrg, ids);
        if (guests === null) {
            log.error("eam: a thread's guests were not told: they could not be read", { organizationId: hostOrg, eamId: headId, kind });
            return 0;
        }
        return guests.length > 0 ? await tellGuests(hostOrg, headId, rev, guests, kind) : 0;
    } catch (err) {
        log.error("eam: a thread's guests were not told", { organizationId: hostOrg, eamId: headId, kind, err });
        return 0;
    }
}

/** The head's count raised by `by` (the log, acknowledged-of and the stand-down's figure then say the guests too). */
async function raiseHeadCount(hostOrg: string, headId: string, by: number): Promise<void> {
    const { data, error } = await supabase.from('eam_messages')
        .select('recipients')
        .eq('id', headId)
        .eq('organization_id', hostOrg)
        .is('head_id', null)
        .maybeSingle();
    const was = (data as { recipients?: number | null } | null)?.recipients;
    if (error || typeof was !== 'number') {
        log.warn("eam: the head's count could not be raised for its guests", { organizationId: hostOrg, eamId: headId, code: error?.code });
        return;
    }
    const { error: upError } = await supabase.from('eam_messages')
        .update({ recipients: was + by })
        .eq('id', headId)
        .eq('organization_id', hostOrg)
        .is('head_id', null)
        .eq('recipients', was);
    if (upError) log.warn("eam: the head's count could not be raised for its guests", { organizationId: hostOrg, eamId: headId, code: upError.code });
}

/**
 * A NEW thread sent from a live operation reaches the operation's allied guests too: their rows written beside the host's
 * (eam_recipients in the head's org, so the delivery, the acknowledgement and the 90 days are the thread's own), the head's count
 * raised by them, the host's signal again (its delivery table reads them), then tellGuests. Never throws: the host's send stands
 * whatever happens here; a guest read that fails is logged and reaches nobody. Answers how many guests it reached.
 */
export async function reachEamGuests(hostOrg: string, headId: string, operationId: string, nowMs: number = Date.now()): Promise<number> {
    if (!hostOrg) throw new Error('reachEamGuests: organizationId is required');
    if (!isEamId(headId)) return 0;
    try {
        const guests = await eamGuestsOf(hostOrg, operationId, nowMs);
        if (guests.length === 0) return 0;
        const { data, error } = await supabase.from('eam_recipients')
            .insert(guests.map((g) => ({ eam_id: headId, organization_id: hostOrg, user_id: g.userId })))
            .select('user_id');
        if (error) {
            // 23505: an earlier try of this send wrote them (and told them).
            log.warn("eam: a joint operation's guests could not be written", { organizationId: hostOrg, eamId: headId, code: error.code });
            return 0;
        }
        const written = new Set(((data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id));
        const reached = guests.filter((g) => written.has(g.userId));
        if (reached.length === 0) return 0;
        await raiseHeadCount(hostOrg, headId, reached.length);
        await emitUpdate(hostOrg, headId, 1);
        await tellGuests(hostOrg, headId, 1, reached, 'send');
        return reached.length;
    } catch (err) {
        log.error("eam: a joint operation's guests were not reached", { organizationId: hostOrg, eamId: headId, err });
        return 0;
    }
}

/**
 * A guest's own rows on threads of ANOTHER org than theirs, each with its head: only while the operation the thread was sent from
 * is Active and the reader's org is still an accepted ally on it (the grant dies with the operation). `only` narrows to one
 * thread; `live` keeps the live ones. A failed read throws EamReadUnavailable (never a confident empty).
 */
async function guestThreadsOf(
    viewerOrg: string, viewerId: number, nowMs: number, opts: { only?: string; live: boolean },
): Promise<Array<{ hostOrg: string; head: HeadRow; own: GuestOwnRow }>> {
    let q = supabase.from('eam_recipients')
        .select('eam_id, organization_id, acked_rev, app')
        .eq('user_id', viewerId)
        .neq('organization_id', viewerOrg);
    if (opts.only) q = q.eq('eam_id', opts.only);
    const { data, error } = await q.order('eam_id', { ascending: true }).limit(GUEST_ROWS_MAX);
    if (error || (data ?? []).length >= GUEST_ROWS_MAX) throw guestsUnread(viewerOrg, 'rows', error?.code);
    const rows = (data ?? []) as GuestOwnRow[];
    if (rows.length === 0) return [];

    const byOrg = new Map<string, GuestOwnRow[]>();
    for (const r of rows) byOrg.set(r.organization_id, [...(byOrg.get(r.organization_id) ?? []), r]);
    const out: Array<{ hostOrg: string; head: HeadRow; own: GuestOwnRow }> = [];
    for (const [hostOrg, own] of byOrg) {
        let hq = supabase.from('eam_messages')
            .select(EAM_HEAD_COLS)
            .eq('organization_id', hostOrg)
            .is('head_id', null)
            .in('id', own.map((r) => r.eam_id))
            .gt('created_at', retentionFloor(nowMs));
        if (opts.live) hq = hq.gt('last_line_at', isoBefore(nowMs, EAM_LIVE_MS));
        const { data: headData, error: headError } = await hq.order('id', { ascending: true }).limit(GUEST_ROWS_MAX);
        if (headError) throw guestsUnread(viewerOrg, 'heads', headError.code);
        const heads = ((headData ?? []) as HeadRow[]).filter((h) => typeof h.operation_id === 'string' && (!opts.live || eamIsLive(clockOf(h), nowMs)));
        if (heads.length === 0) continue;
        const opIds = [...new Set(heads.map((h) => String(h.operation_id)))];
        const { data: opData, error: opError } = await supabase.from('operations')
            .select('id')
            .eq('organization_id', hostOrg)
            .in('id', opIds)
            .eq('status', OperationStatus.Active)
            .order('id', { ascending: true })
            .limit(opIds.length);
        if (opError) throw guestsUnread(viewerOrg, 'operations', opError.code);
        const active = ((opData ?? []) as Array<{ id: string }>).map((o) => o.id);
        if (active.length === 0) continue;
        const { data: allyData, error: allyError } = await supabase.from('operation_allied_orgs')
            .select('operation_id')
            .eq('organization_id', viewerOrg)
            .eq('accepted', true)
            .in('operation_id', active)
            .order('operation_id', { ascending: true })
            .limit(active.length);
        if (allyError) throw guestsUnread(viewerOrg, 'allies', allyError.code);
        const open = new Set(((allyData ?? []) as Array<{ operation_id: string }>).map((a) => a.operation_id));
        const mine = new Map(own.map((r) => [r.eam_id, r]));
        for (const h of heads) {
            const r = mine.get(h.id);
            if (r && open.has(String(h.operation_id))) out.push({ hostOrg, head: h, own: r });
        }
    }
    return out;
}

// ── Standing down (broadcast:eam_stand_down) ───────────────────────────────────────────────────────

export interface EamStandDownInput { eamId?: unknown; body?: unknown; requestId?: unknown }

/** Of `ids`, the members now on the system Client role (by ROLE ID). Null when it cannot be read. */
async function clientsAmong(organizationId: string, ids: readonly number[], clientRoleId: number): Promise<Set<number> | null> {
    const { data, error } = await supabase.from('users')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('role_id', clientRoleId)
        .in('id', ids)
        .order('id', { ascending: true })
        .limit(ids.length);
    if (error) {
        log.warn('eam: the Client re-check could not be read', { organizationId, code: error.code });
        return null;
    }
    return new Set(((data ?? []) as Array<{ id: number }>).map((r) => r.id));
}

/**
 * broadcast:eam_stand_down — never inferred from a message's text. The thread is asserted in the org
 * first (a sender's write: a SecurityDenial on a miss); eam_stand_down claims it (exactly one caller
 * wins). Not live, or already stood down: a 409 in words. The winner signals, rings every member the
 * head was written for but the one standing it down — anyone on the system Client role since the send
 * is left out — edits the Discord post and posts one follow-up with the head's mention (an edit
 * notifies nobody), on the thread's Discord turn.
 */
export async function standDownEam(
    organizationId: string, actor: EamActor, input: EamStandDownInput, nowMs: number = Date.now(), opts: EamPostOptions = {},
): Promise<EamStandDownResult> {
    if (!organizationId) throw new Error('standDownEam: organizationId is required');
    const actorId = actorIdOf('standDownEam', actor?.id);
    if (!isEamId(input.eamId)) throw new EamInputError(EAM_WORDS.notAvailable);
    const eamId = input.eamId.toLowerCase();
    const rawBody = input.body === undefined || input.body === null || input.body === '' ? applyTemplate('stand_down') : input.body;
    const body = bodyOf(rawBody);
    const requestId = requestIdOf(input.requestId);

    const head = await assertEamHeadInOrg(organizationId, eamId, nowMs);

    const { data, error } = await supabase.rpc('eam_stand_down', {
        p_org: organizationId,
        p_head: eamId,
        p_actor: actorId,
        p_body: body,
        p_request: requestId,
        p_live_secs: EAM_LIVE_SECS,
    });
    if (error) throw rpcRefusal('eam_stand_down', organizationId, actorId, error);
    const row = (Array.isArray(data) ? data[0] : null) as StandDownRow | null | undefined;
    if (!row) {
        // Nothing was written: say which (the head as it is now; a failed read says "not live").
        const current = await readHead(organizationId, eamId, nowMs).catch(() => null);
        const stood = !!current?.stood_down_at;
        throw new RenderableDenial(stood ? EAM_WORDS.alreadyStoodDown : EAM_WORDS.notLive, {
            auditEvent: 'eam.stand_down.refused',
            outcome: 'refused',
            clientCode: stood ? 'EAM_ALREADY_STOOD_DOWN' : 'EAM_NOT_LIVE',
            httpStatus: 409,
            fields: { organizationId, eamId },
        });
    }
    if (row.replayed) {
        return { eamId, rev: row.rev, recipients: head.recipients ?? 0, replayed: true, discord: discordOfHead(head, false) };
    }

    await emitUpdate(organizationId, eamId, row.rev);
    const actorName = await nameAtSend(organizationId, actor);
    const at = new Date(nowMs).toISOString();
    const settings = await readEamSettings(organizationId);

    const link = linkFor(opts, eamId);
    const [told, guestsTold, discord] = await Promise.all([
        ringStandDown(organizationId, eamId, row.rev, actorId, actorName, settings.orgName, head.created_at, row.recipient_ids ?? []),
        // The stand-down reaches every guest the send did, in their own orgs, in the same generic words.
        tellHeadGuests(organizationId, eamId, row.rev, head.operation_id ?? null, 'stand_down', row.recipient_ids ?? []),
        onDiscordTurn(eamId, () => discordStandDown(organizationId, eamId, actorName, body, at, nowMs, link)).catch((): EamDiscordResult => 'failed'),
    ]);
    return { eamId, rev: row.rev, recipients: told + guestsTold, replayed: false, discord };
}

async function ringStandDown(
    organizationId: string, eamId: string, rev: number, actorId: number, actorName: string, orgName: string, sentAt: string, frozen: number[],
): Promise<number> {
    let clientRoleId: number | null = null;
    try {
        const id = (await getSystemRoles(organizationId))?.client?.id;
        clientRoleId = typeof id === 'number' ? id : null;
    } catch (err) {
        log.warn('eam: the Client role could not be read for the stand-down', { organizationId, err });
    }
    const notice: Omit<NotifyInput, 'to'> = {
        organizationId,
        kind: 'fyi',
        category: 'emergency',
        voice: 'org',
        source: 'eam',
        sourceId: eamId,
        type: 'eam',
        title: eamStandDownBellTitle(actorName),
        body: EAM_BELL_BODY,
        link: eamAddress(eamId),
        excludeUserIds: [actorId],
        // {HH:MM} as every EAM sentence says it (lib/eam.ts eamClock): 24-hour, in the reader's own
        // zone, whatever date format they chose elsewhere — the band and the takeover say the same.
        push: eamPushOptions(eamId, rev, (profile) => ({
            title: eamStandDownPushTitle(orgName),
            body: eamStandDownPushBody(actorName, eamClock(sentAt, profile.timezone)),
        })),
    };
    const ids = frozen.filter((id) => isUserId(id) && id !== actorId);
    const counts = await mapLimit(chunksOf(ids, EAM_NOTIFY_CHUNK), NOTIFY_CONCURRENCY, async (chunk) => {
        let keep = chunk;
        if (clientRoleId !== null) {
            // Re-checked against the roles as they are now: a member made a Client since the send
            // is not rung. A read that fails rings the chunk, which was Client-free at the send (a
            // reading: a stand-down that reached nobody is the worse failure).
            const clients = await clientsAmong(organizationId, chunk, clientRoleId);
            if (clients) keep = chunk.filter((id) => !clients.has(id));
        }
        return keep.length > 0 ? notifyChunk(notice, keep, 'stand-down') : 0;
    });
    return counts.reduce((a, b) => a + b, 0);
}

/**
 * The stand-down on Discord, on the thread's Discord turn (after the head's post, in this process):
 * the post edited to say it was stood down, and ONE follow-up with the head's mention, because an
 * edit notifies nobody. The head is read at the turn, so a stand-down asked for while the head was
 * still fanning out still finds its message.
 */
async function discordStandDown(organizationId: string, eamId: string, actorName: string, body: string, at: string, nowMs: number, link: EamLink): Promise<EamDiscordResult> {
    let synced: { edited: 'edited' | 'failed' | null; head: HeadRow | null; brand?: EamBrand };
    try {
        synced = await syncPost(organizationId, eamId, nowMs, link);
    } catch (err) {
        log.warn('eam: the stand-down edit could not run', { organizationId, eamId, err });
        return 'failed';
    }
    const { edited, head, brand } = synced;
    if (edited === null || !head) return discordOfHead(head, false);
    if (!head.discord_channel_id) return edited;
    const original = eamHeadline(head.body);
    try {
        const mention = buildMentionContent(mentionOfStored(head.discord_ping));
        const url = await link();
        const res = await sendDiscordChannelMessage(head.discord_channel_id, {
            ...mention,
            embeds: [eamCard({
                title: EAM_DISCORD_STAND_DOWN_TITLE,
                text: body,
                fields: [
                    { name: 'Stood down by', value: plain(actorName) },
                    { name: 'Stands down', value: plain(original) },
                    { name: 'Issued', value: discordTime(at) },
                ],
                colour: DISCORD_EAM_ALL_CLEAR_COLOUR,
                at,
                link: url,
                brand: brand ?? { orgName: ORG_NAME_FALLBACK, iconUrl: null },
            })],
        }, organizationId);
        if (res.error) return 'failed';
    } catch (err) {
        log.warn('eam: the stand-down follow-up failed', { organizationId, eamId: head.id, err });
        return 'failed';
    }
    return edited;
}

// ── Reading a thread as a member (eam_live, the boot key, the 1c address) ──────────────────────────

/** The viewer as the dispatcher and the read path hold them (toUser). */
export interface EamViewer extends OpViewer {
    id: number;
    roleId?: number | null;
    permissions?: string[] | null;
}

/**
 * Is `viewer` on the system Client ROLE ID? A Client role that cannot be placed throws EamReadUnavailable: the reader
 * then says it could not tell, never an empty list that reads as "nothing is live" (or the one 404 as "gone").
 */
async function isClientViewer(organizationId: string, viewer: EamViewer): Promise<boolean> {
    const clientRoleId = await placedClientRoleId(organizationId);
    if (clientRoleId === null) throw new EamReadUnavailable();
    return viewer.roleId === clientRoleId;
}

/**
 * A thread's later lines, newest first: at most EAM_LIVE_LINES_MAX − 1, so the head's own line always
 * fits beside them. Cut there, a thread with twenty updates would lose its first send, and every
 * surface would name the oldest update's writer and time as the thread's. A merge is never refused,
 * so twenty in ten minutes is possible.
 */
async function readLines(organizationId: string, headId: string): Promise<LineRow[]> {
    const { data, error } = await supabase.from('eam_messages')
        .select(EAM_LINE_COLS)
        .eq('organization_id', organizationId)
        .eq('head_id', headId)
        .order('rev', { ascending: false })
        .limit(EAM_LIVE_LINES_MAX - 1);
    if (error) {
        log.warn('eam: lines could not be read', { organizationId, code: error.code });
        throw new EamReadUnavailable();
    }
    return (data ?? []) as LineRow[];
}

const lineOf = (r: Pick<LineRow, 'id' | 'kind' | 'rev' | 'sender_id' | 'body' | 'template_key' | 'created_at'>, who: (id: number | null) => EamPerson): EamLine => ({
    id: r.id,
    kind: isEamLineKind(r.kind) ? r.kind : 'update',
    rev: r.rev,
    body: r.body,
    templateKey: isEamTemplateKey(r.template_key) ? r.template_key : null,
    sender: who(r.sender_id),
    at: r.created_at,
});

/** Every person on a host's thread as its allied guest reads them: no name, no id of another org. */
const guestPerson = (): EamPerson => ({ id: null, name: EAM_GUEST_PERSON });

/**
 * One thread as `viewer` sees it, from its head and the viewer's own row. `guest`: the viewer is an allied guest on the
 * operation it was sent from, reading the host's thread: every person is EAM_GUEST_PERSON and the host's count is not theirs
 * (`acks` null), nothing of the host's members is read.
 */
async function hydrate(organizationId: string, head: HeadRow, own: Pick<OwnRow, 'acked_rev'>, viewerId: number, nowMs: number, guest = false): Promise<LiveEam> {
    const [later, acks] = await Promise.all([readLines(organizationId, head.id), guest ? Promise.resolve(null) : countAcknowledged(organizationId, head)]);
    const names = guest ? new Map<number, string>() : await namesOf(organizationId, [head.sender_id, head.stood_down_by, ...later.map((l) => l.sender_id)]);
    const who = guest ? guestPerson : (id: number | null) => personOf(id, names);
    const lines = [
        ...later.map((l) => lineOf(l, who)),
        lineOf({ ...head, kind: 'send', rev: 1 }, who),
    ].slice(0, EAM_LIVE_LINES_MAX);
    const standDownLine = later.find((l) => l.kind === 'stand_down');
    return {
        id: head.id,
        rev: head.current_rev ?? 1,
        sentAt: head.created_at,
        updatedAt: head.last_line_at ?? head.created_at,
        live: eamIsLive(clockOf(head), nowMs),
        lines,
        stoodDown: head.stood_down_at
            ? { at: head.stood_down_at, by: who(head.stood_down_by), rev: standDownLine?.rev ?? head.current_rev ?? 1 }
            : null,
        you: { ackedRev: own.acked_rev ?? null, sender: !guest && head.sender_id === viewerId },
        acks: acks === null ? null : { count: acks, of: head.recipients ?? 0 },
        reach: reachKindOf(head),
        ...(guest ? { guest: true as const } : {}),
    };
}

/**
 * Every live thread `viewer` holds a row on, newest first. A Client gets nothing, by the system
 * Client ROLE ID. Throws EamReadUnavailable on a failed read, a Client role that cannot be placed
 * included (the boot then says `liveEamsUnavailable`, never "nothing is live").
 */
export async function getLiveEamsFor(organizationId: string, viewer: EamViewer, nowMs: number = Date.now()): Promise<LiveEam[]> {
    if (!organizationId) throw new Error('getLiveEamsFor: organizationId is required');
    if (!viewer || !isUserId(viewer.id)) return [];
    if (await isClientViewer(organizationId, viewer)) return [];

    // The guest half asks nothing of this org's threads: its rows are read beside them.
    const guestRead = startRead(() => newestGuestThreads(organizationId, viewer.id, nowMs));
    const { data, error } = await supabase.from('eam_messages')
        .select(EAM_HEAD_COLS)
        .eq('organization_id', organizationId)
        .is('head_id', null)
        .gt('last_line_at', isoBefore(nowMs, EAM_LIVE_MS))
        .order('last_line_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(LIVE_HEADS_MAX);
    if (error) {
        log.warn('eam: live heads could not be read', { organizationId, code: error.code });
        throw new EamReadUnavailable();
    }
    const heads = ((data ?? []) as HeadRow[]).filter((h) => eamIsLive(clockOf(h), nowMs));
    const out: LiveEam[] = [];
    if (heads.length > 0) {
        const { data: rows, error: rowsError } = await supabase.from('eam_recipients')
            .select(EAM_OWN_ROW_COLS)
            .eq('organization_id', organizationId)
            .eq('user_id', viewer.id)
            .in('eam_id', heads.map((h) => h.id))
            .order('eam_id', { ascending: true })
            .limit(LIVE_HEADS_MAX);
        if (rowsError) {
            log.warn('eam: own rows could not be read', { organizationId, code: rowsError.code });
            throw new EamReadUnavailable();
        }
        const mine = new Map(((rows ?? []) as OwnRow[]).map((r) => [r.eam_id, r]));
        const held = heads.flatMap((h) => { const own = mine.get(h.id); return own ? [{ h, own }] : []; });
        out.push(...await mapLimit(held, LIVE_HYDRATE_CONCURRENCY, ({ h, own }) => hydrate(organizationId, h, own, viewer.id, nowMs)));
    }
    // The live threads of a joint operation this member sits on as an allied guest, read from the host's org. They take
    // only the room the member's own org's threads leave: another org never pushes those out of the list.
    const room = LIVE_HEADS_MAX - out.length;
    if (room <= 0) return out;
    const guest = await liveGuestThreadsOf(organizationId, viewer.id, nowMs, room, guestRead);
    if (guest.length === 0) return out;
    return [...out, ...guest].sort(newestFirst);
}

/** A member's live allied-guest threads, not yet hydrated, newest first. A failed read throws (liveGuestThreadsOf leaves them out). */
async function newestGuestThreads(viewerOrg: string, viewerId: number, nowMs: number) {
    return (await guestThreadsOf(viewerOrg, viewerId, nowMs, { live: true }))
        .map((g) => ({ ...g, updatedAt: g.head.last_line_at ?? g.head.created_at, id: g.head.id }))
        .sort(newestFirst);
}

/** The live list's order: the newest line first, then the id (a stable tie-break). */
const newestFirst = (a: Pick<LiveEam, 'updatedAt' | 'id'>, b: Pick<LiveEam, 'updatedAt' | 'id'>): number =>
    b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id);

/**
 * A member's live allied-guest threads, the newest `room` of them, hydrated as a guest reads them (only those: a host that
 * writes many never costs the read more than `room` hydrations). Never at the cost of their own org's: another org's rows are
 * not this org's to fail on, so a guest half that cannot be read (a failed read, or more rows than one read takes, which a
 * host could write) is left out, logged, and the member's own live emergencies still answer.
 */
async function liveGuestThreadsOf(viewerOrg: string, viewerId: number, nowMs: number, room: number, read: ReturnType<typeof newestGuestThreads>): Promise<LiveEam[]> {
    try {
        return await mapLimit((await read).slice(0, room), LIVE_HYDRATE_CONCURRENCY, (g) => hydrate(g.hostOrg, g.head, g.own, viewerId, nowMs, true));
    } catch (err) {
        log.warn("eam: a member's allied-guest threads were left out of their live list", { organizationId: viewerOrg, userId: viewerId, err });
        return [];
    }
}

/**
 * One thread by id, for its recipient (the 1c address `?eam=<id>`, `eam_live?id=`): within its 90
 * days, `live` may be false. Null — the one answer — when it is missing, another org's, not theirs,
 * pruned, or the viewer is a Client. Throws EamReadUnavailable when the Client role cannot be placed.
 */
export async function getEamFor(organizationId: string, viewer: EamViewer, eamId: string, nowMs: number = Date.now()): Promise<LiveEam | null> {
    if (!organizationId) throw new Error('getEamFor: organizationId is required');
    if (!viewer || !isUserId(viewer.id) || !isEamId(eamId)) return null;
    if (await isClientViewer(organizationId, viewer)) return null;
    const id = eamId.toLowerCase();
    const head = await readHead(organizationId, id, nowMs);
    if (!head) {
        // A host's thread this member holds a guest row on, while its operation is live and their org on it.
        const [g] = await guestThreadsOf(organizationId, viewer.id, nowMs, { only: id, live: false });
        return g ? hydrate(g.hostOrg, g.head, g.own, viewer.id, nowMs, true) : null;
    }
    const own = await readOwnRow(organizationId, id, viewer.id);
    if (!own) return null;
    return hydrate(organizationId, head, own, viewer.id, nowMs);
}

async function readOwnRow(organizationId: string, eamId: string, userId: number): Promise<OwnRow | null> {
    const { data, error } = await supabase.from('eam_recipients')
        .select(EAM_OWN_ROW_COLS)
        .eq('organization_id', organizationId)
        .eq('eam_id', eamId)
        .eq('user_id', userId)
        .maybeSingle();
    if (error) {
        log.warn('eam: an own row could not be read', { organizationId, code: error.code });
        throw new EamReadUnavailable();
    }
    return (data as OwnRow | null) ?? null;
}

// ── Acknowledging and receipts (broadcast:eam_ack, broadcast:eam_receipt) ──────────────────────────

export interface EamAckInput { eamId?: unknown; rev?: unknown }
export interface EamReceiptInput { eamId?: unknown; state?: unknown }

/**
 * broadcast:eam_ack — the caller's own row: one conditional UPDATE. The revision only rises, never
 * past the thread's current one; acknowledging again is a no-op that answers the same. Missing,
 * another org's, not theirs and pruned are the one 404.
 */
export async function ackEam(organizationId: string, userId: number, input: EamAckInput, nowMs: number = Date.now()): Promise<EamAckResult> {
    if (!organizationId) throw new Error('ackEam: organizationId is required');
    const me = actorIdOf('ackEam', userId);
    if (!isEamId(input.eamId)) throw notAvailable(organizationId);
    if (typeof input.rev !== 'number' || !Number.isSafeInteger(input.rev) || input.rev < 1) throw new EamInputError(EAM_WORDS.notAvailable);
    const eamId = input.eamId.toLowerCase();

    const thread = await threadFor(organizationId, me, eamId, nowMs);
    if (!thread) throw notAvailable(organizationId);
    const { org, head, guest } = thread;
    const target = Math.min(input.rev, head.current_rev ?? 1);

    const { data, error } = await supabase.from('eam_recipients')
        .update({ acked_rev: target })
        .eq('organization_id', org)
        .eq('eam_id', eamId)
        .eq('user_id', me)
        .or(`acked_rev.is.null,acked_rev.lt.${target}`)
        .select('acked_rev');
    if (error) {
        log.warn('eam: an acknowledgement could not be written', { organizationId, code: error.code });
        throw new Error(EAM_WORDS.notSent);
    }
    let ackedRev: number;
    const written = ((data ?? []) as Array<{ acked_rev: number | null }>)[0];
    if (written && typeof written.acked_rev === 'number') {
        ackedRev = written.acked_rev;
    } else {
        // Nothing moved: not theirs (the 404), or already acknowledged at this revision or later.
        const own = await readOwnRow(org, eamId, me);
        if (!own) throw notAvailable(organizationId);
        ackedRev = typeof own.acked_rev === 'number' ? own.acked_rev : target;
    }
    // A guest is not told the host's count.
    const acks = guest ? null : await countAcknowledged(org, head);
    return { ackedRev, acks: acks === null ? null : { count: acks, of: head.recipients ?? 0 } };
}

/**
 * The thread a member's own write lands on: a head of their own org, or a host's head they hold a guest row on while its
 * operation is live and their org accepted on it. Null for the one 404. Throws EamReadUnavailable on a failed read.
 */
async function threadFor(organizationId: string, userId: number, eamId: string, nowMs: number): Promise<{ org: string; head: HeadRow; guest: boolean } | null> {
    const head = await readHead(organizationId, eamId, nowMs);
    if (head) return { org: organizationId, head, guest: false };
    const [g] = await guestThreadsOf(organizationId, userId, nowMs, { only: eamId, live: false });
    return g ? { org: g.hostOrg, head: g.head, guest: true } : null;
}

/** The states a receipt may move a row up FROM (upgrade only: none → delivered → seen). */
const RECEIPT_FROM: Readonly<Record<'delivered' | 'seen', readonly string[]>> = {
    delivered: ['none'],
    seen: ['none', 'delivered'],
};

/**
 * broadcast:eam_receipt — the app's own receipts on the caller's own row, upgrade only. "Delivered"
 * once the read landed, "seen" once the takeover was drawn in a visible, focused tab. The one 404
 * as above.
 */
export async function recordEamReceipt(organizationId: string, userId: number, input: EamReceiptInput): Promise<{ app: 'none' | 'delivered' | 'seen' }> {
    if (!organizationId) throw new Error('recordEamReceipt: organizationId is required');
    const me = actorIdOf('recordEamReceipt', userId);
    if (!isEamId(input.eamId)) throw notAvailable(organizationId);
    if (input.state !== 'delivered' && input.state !== 'seen') throw new EamInputError(EAM_WORDS.notAvailable);
    const eamId = input.eamId.toLowerCase();
    const state = input.state;

    const write = (org: string) => supabase.from('eam_recipients')
        .update({ app: state })
        .eq('organization_id', org)
        .eq('eam_id', eamId)
        .eq('user_id', me)
        .in('app', [...RECEIPT_FROM[state]])
        .select('app');
    let org = organizationId;
    let { data, error } = await write(org);
    if (!error && ((data ?? []) as unknown[]).length === 0 && !(await readOwnRow(org, eamId, me))) {
        // Not a row of their own org's: a guest row on a host's thread, while its operation is live.
        const [g] = await guestThreadsOf(organizationId, me, Date.now(), { only: eamId, live: false });
        if (!g) throw notAvailable(organizationId);
        org = g.hostOrg;
        ({ data, error } = await write(org));
    }
    if (error) {
        log.warn('eam: a receipt could not be written', { organizationId, code: error.code });
        throw new Error(EAM_WORDS.notSent);
    }
    if (((data ?? []) as unknown[]).length > 0) return { app: state };
    const own = await readOwnRow(org, eamId, me);
    if (!own) throw notAvailable(organizationId);
    return { app: isEamAppState(own.app) ? own.app : 'none' };
}

// ── OPERATE › Broadcasts: the log (eam_log) ────────────────────────────────────────────────────────

/** `<created_at>|<id>`: the log's keyset, the timestamp verbatim (a Date round-trip drops microseconds). */
export const eamLogCursorOf = (createdAt: string, id: string): string => `${createdAt}|${id}`;

/** Postgres refuses a time zone displacement of 16 hours or more (22009); Date.parse takes up to 23:59. */
const CURSOR_OFFSET_MAX_HOURS = 15;

/**
 * A cursor's timestamp: the shape, and a real instant. The shape alone admits `2026-13-45`, `25:61`
 * or `+99:99`, Date.parse alone admits 30 February and `+16:00` … `+23:59`; Postgres refuses each
 * (22008 / 22009), which would come back as a 500 instead of the 400 a bad cursor is (as
 * requests_page gates its own). A rejection test only: the value travels verbatim (a Date round-trip
 * drops PostgREST's microseconds).
 */
function isCursorInstant(at: string): boolean {
    if (!CURSOR_TIMESTAMP_RE.test(at) || !/T/.test(at) || Number.isNaN(Date.parse(at))) return false;
    const offset = /[+-](\d{2}):?\d{2}$/.exec(at);
    if (offset && Number(offset[1]) > CURSOR_OFFSET_MAX_HOURS) return false;
    const y = Number(at.slice(0, 4));
    const m = Number(at.slice(5, 7));
    const d = Number(at.slice(8, 10));
    const day = new Date(Date.UTC(y, m - 1, d));
    return day.getUTCFullYear() === y && day.getUTCMonth() === m - 1 && day.getUTCDate() === d;
}

/** A log cursor, or null when it is not one (a 400 at the subset, before any read). */
export function parseEamLogCursor(raw: unknown): { at: string; id: string } | null {
    if (typeof raw !== 'string' || raw.length > 120) return null;
    const cut = raw.lastIndexOf('|');
    if (cut <= 0) return null;
    const at = raw.slice(0, cut);
    const id = raw.slice(cut + 1);
    if (!isCursorInstant(at) || !isEamId(id)) return null;
    return { at, id: id.toLowerCase() };
}

function logEntryOf(
    head: HeadRow, names: ReadonlyMap<number, string>, acknowledged: number | null, nowMs: number, units: ReadonlyMap<number, string> | null,
): EamLogEntry {
    return {
        id: head.id,
        sentAt: head.created_at,
        sender: personOf(head.sender_id, names),
        headline: eamHeadline(head.body),
        lines: head.current_rev ?? 1,
        recipients: head.recipients ?? 0,
        overCap: head.over_cap ?? 0,
        acknowledged,
        stoodDown: head.stood_down_at
            ? { at: head.stood_down_at, by: personOf(head.stood_down_by, names), rev: head.current_rev ?? 1 }
            : null,
        live: eamIsLive(clockOf(head), nowMs),
        discord: isEamDiscordOutcome(head.discord_outcome) ? head.discord_outcome : null,
        reach: reachTagOf(head, units),
    };
}

/**
 * eam_log — the org's threads of the last 90 days, newest first, EAM_LOG_PAGE a page, keyset on
 * (created_at, id). Each: the sender (read now), the headline, the line count (each line made one
 * revision, so it is the head's revision), reach, acknowledged (exact; null when it could not be
 * counted), the stand-down, live, the Discord outcome. A bad cursor throws (the subset checks first).
 */
export async function listEamLog(organizationId: string, cursor: string | null | undefined, nowMs: number = Date.now()): Promise<EamLogPage> {
    if (!organizationId) throw new Error('listEamLog: organizationId is required');
    const after = cursor === undefined || cursor === null ? null : parseEamLogCursor(cursor);
    if (cursor !== undefined && cursor !== null && after === null) throw new EamInputError(EAM_WORDS.readFailed);

    let q = supabase.from('eam_messages')
        .select(EAM_HEAD_COLS)
        .eq('organization_id', organizationId)
        .is('head_id', null)
        .gt('created_at', retentionFloor(nowMs));
    if (after) q = q.or(`created_at.lt.${after.at},and(created_at.eq.${after.at},id.lt.${after.id})`);
    const { data, error } = await q
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(EAM_LOG_PAGE + 1);
    if (error) {
        log.warn('eam: the log could not be read', { organizationId, code: error.code });
        throw new EamReadUnavailable();
    }
    const rows = (data ?? []) as HeadRow[];
    const page = rows.slice(0, EAM_LOG_PAGE);
    const names = await namesOf(organizationId, page.flatMap((h) => [h.sender_id, h.stood_down_by]));
    const [acks, since, units] = await Promise.all([
        mapLimit(page, COUNT_CONCURRENCY, (h) => countAcknowledged(organizationId, h)),
        logSinceOf(organizationId, nowMs),
        unitNamesOf(organizationId, page),
    ]);
    const entries = page.map((h, i) => logEntryOf(h, names, acks[i], nowMs, units));
    const last = page[page.length - 1];
    return { entries, next: rows.length > EAM_LOG_PAGE && last ? eamLogCursorOf(last.created_at, last.id) : null, since };
}

const LOG_START_NOTICE = { version: '16.0', module: COMMS_MODULE, key: SIGNAL_OPERATOR_NOTICE_KEY } as const;

/**
 * The day the log began, while that is inside its 90 days: nothing was back-filled (013), so before
 * then "the last 90 days" would claim a window the app never kept. Null once the log spans 90 days, or
 * when the day cannot be read (the line falls back).
 */
async function logSinceOf(organizationId: string, nowMs: number): Promise<string | null> {
    try {
        const { data, error } = await supabase.from('release_notices')
            .select('created_at')
            .eq('organization_id', organizationId)
            .eq('version', LOG_START_NOTICE.version)
            .eq('module', LOG_START_NOTICE.module)
            .eq('key', LOG_START_NOTICE.key)
            .order('created_at', { ascending: true })
            .limit(1)
            .maybeSingle();
        if (error) {
            log.warn('eam: the log\'s first day could not be read', { organizationId, code: error.code });
            return null;
        }
        const at = (data as { created_at?: unknown } | null)?.created_at;
        if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return null;
        return Date.parse(at) > Date.parse(retentionFloor(nowMs)) ? at : null;
    } catch (err) {
        log.warn('eam: the log\'s first day read threw', { organizationId, err });
        return null;
    }
}

// ── Who didn't get it (eam_delivery) ───────────────────────────────────────────────────────────────

/** `<state_rank>:<user_id>`: the delivery table's keyset over the members still out (rank 0-2). */
export const eamDeliveryCursorOf = (rank: number, userId: number): string => `${rank}:${userId}`;

export function parseEamDeliveryCursor(raw: unknown): { rank: number; userId: number } | null {
    if (typeof raw !== 'string') return null;
    const m = /^([0-2]):([1-9][0-9]{0,9})$/.exec(raw);
    if (!m) return null;
    const userId = Number(m[2]);
    return Number.isSafeInteger(userId) && userId <= 2_147_483_647 ? { rank: Number(m[1]), userId } : null;
}

/** The keyset's form when a page ends on an allied guest: their operation net identity, never their user id. */
const GUEST_DELIVERY_CURSOR_RE = new RegExp(`^([0-2]):(${OP_NET_IDENTITY_PREFIX}[0-9a-f]{32})$`);

const RANK_STATE: Readonly<Record<number, EamDeliveryState>> = { 0: 'not_reached', 1: 'delivered', 2: 'seen', 3: 'acknowledged' };

/** The four states' exact counts over a head's recipients, the sender left out. Null when any did not come back. */
async function stateCounts(organizationId: string, head: Pick<HeadRow, 'id' | 'sender_id'>): Promise<Record<EamDeliveryState, number> | null> {
    const counts = await Promise.all([0, 1, 2, 3].map(async (rank) => {
        let q = supabase.from('eam_recipients')
            .select('user_id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .eq('eam_id', head.id)
            .eq('state_rank', rank);
        if (head.sender_id !== null) q = q.neq('user_id', head.sender_id);
        const { count, error } = await q;
        return error || typeof count !== 'number' ? null : count;
    }));
    if (counts.some((c) => c === null)) return null;
    return { not_reached: counts[0] ?? 0, delivered: counts[1] ?? 0, seen: counts[2] ?? 0, acknowledged: counts[3] ?? 0 };
}

/**
 * eam_delivery — one thread's members who have not acknowledged, "not reached" first, EAM_DELIVERY_PAGE
 * a page, keyset (state_rank, user_id), with the four exact counts. States only: no time on any row.
 * `net` only for a `radio:manage` holder, only while the thread is live, read live and never stored; an
 * operation's net is named only when the viewer can see that operation. Null — the subset's 404 — when
 * the thread is missing, another org's or pruned.
 */
export async function getEamDelivery(
    organizationId: string, viewer: EamViewer, eamId: string, cursor: string | null | undefined, nowMs: number = Date.now(),
): Promise<EamDelivery | null> {
    if (!organizationId) throw new Error('getEamDelivery: organizationId is required');
    if (!isEamId(eamId)) return null;
    const guestCursor = typeof cursor === 'string' ? GUEST_DELIVERY_CURSOR_RE.exec(cursor) : null;
    let after = cursor === undefined || cursor === null || guestCursor ? null : parseEamDeliveryCursor(cursor);
    if (cursor !== undefined && cursor !== null && after === null && !guestCursor) throw new EamInputError(EAM_WORDS.readFailed);
    const head = await readHead(organizationId, eamId.toLowerCase(), nowMs);
    if (!head) return null;
    const opId = typeof head.operation_id === 'string' ? head.operation_id : null;
    if (guestCursor) {
        // A page that ended on an allied guest carries their operation net identity, never their user id.
        const guestId = opId ? userIdOfOpNetIdentity(opId, guestCursor[2]) : null;
        if (guestId === null) throw new EamInputError(EAM_WORDS.readFailed);
        after = { rank: Number(guestCursor[1]), userId: guestId };
    }

    let q = supabase.from('eam_recipients')
        .select(EAM_RECIPIENT_COLS)
        .eq('organization_id', organizationId)
        .eq('eam_id', head.id)
        .lt('state_rank', 3);
    if (after) q = q.or(`state_rank.gt.${after.rank},and(state_rank.eq.${after.rank},user_id.gt.${after.userId})`);
    const [{ data, error }, counts] = await Promise.all([
        q.order('state_rank', { ascending: true }).order('user_id', { ascending: true }).limit(EAM_DELIVERY_PAGE + 1),
        stateCounts(organizationId, head),
    ]);
    if (error) {
        log.warn('eam: the delivery rows could not be read', { organizationId, code: error.code });
        throw new EamReadUnavailable();
    }
    if (counts === null) throw new EamReadUnavailable();
    const all = (data ?? []) as RecipientRow[];
    const page = all.slice(0, EAM_DELIVERY_PAGE);

    // A thread sent from an operation may hold its allied guests' rows; each is drawn by their guest key on that
    // operation and EAM_GUEST_ROW, never their name, user id or net.
    let guestIds = new Set<number>();
    if (opId && page.length > 0) {
        const guests = await guestsAmong(organizationId, page.map((r) => r.user_id));
        if (guests === null) throw new EamReadUnavailable();
        guestIds = new Set(guests.map((g) => g.userId));
    }

    const live = eamIsLive(clockOf(head), nowMs);
    // "Manages comms" is comms:manage (radio:manage its alias, lib/permissionImplications.ts).
    const mayReadNets = live && permissionSatisfied(viewer?.permissions ?? [], 'comms:manage');
    const nets = mayReadNets ? await netColumn(organizationId, viewer, page.map((r) => r.user_id).filter((id) => !guestIds.has(id))) : null;

    const names = await namesOf(organizationId, [head.sender_id, head.stood_down_by, ...page.map((r) => r.user_id).filter((id) => !guestIds.has(id))]);
    const rows: EamDeliveryRow[] = [];
    for (const r of page) {
        const push: EamPushState = isEamPushState(r.push) ? r.push : 'unknown';
        const app = isEamAppState(r.app) ? r.app : 'none';
        const state = eamDeliveryStateOf({ push, app, ackedRev: r.acked_rev ?? null });
        // Only the not-yet-acknowledged are listed (the read asked for state_rank < 3).
        if (state === 'acknowledged') continue;
        if (opId && guestIds.has(r.user_id)) {
            rows.push({ userId: guestKeyOf(opId, r.user_id), name: EAM_GUEST_ROW, state, push, app });
            continue;
        }
        const row: EamDeliveryRow = { userId: r.user_id, name: names.get(r.user_id) ?? EAM_FORMER_MEMBER, state, push, app };
        if (nets) row.net = nets.byUser.get(r.user_id) ?? { state: 'unknown' };
        rows.push(row);
    }
    const last = page[page.length - 1];
    const lastKey = last && opId && guestIds.has(last.user_id) ? opNetIdentityOf(opId, last.user_id) : last?.user_id;
    return {
        eam: logEntryOf(head, names, counts.acknowledged, nowMs, await unitNamesOf(organizationId, [head])),
        counts,
        rows,
        next: all.length > EAM_DELIVERY_PAGE && last && lastKey !== undefined ? `${last.state_rank ?? 0}:${lastKey}` : null,
        netsReadable: !!nets && nets.readable,
        asOf: new Date(nowMs).toISOString(),
    };
}

/**
 * eam_thread — one thread whole for the readers of the log (`admin:broadcast:eam`, Client-refused, the subset's gate):
 * the first send, every update and the stand-down, oldest first, each with its sender (read now) and time. Inside the
 * 90 days only (readHead): missing, another org's and pruned are the same null (the one 404). At most
 * EAM_THREAD_LINES_MAX lines; `total` is the head's revision, so a cut read is said, never drawn as the whole thread.
 */
export async function getEamThread(organizationId: string, eamId: string, nowMs: number = Date.now()): Promise<EamThread | null> {
    if (!organizationId) throw new Error('getEamThread: organizationId is required');
    if (!isEamId(eamId)) return null;
    const head = await readHead(organizationId, eamId.toLowerCase(), nowMs);
    if (!head) return null;
    const { data, error } = await supabase.from('eam_messages')
        .select(EAM_LINE_COLS)
        .eq('organization_id', organizationId)
        .eq('head_id', head.id)
        .order('rev', { ascending: true })
        .limit(EAM_THREAD_LINES_MAX - 1);
    if (error) {
        log.warn('eam: the thread could not be read', { organizationId, code: error.code });
        throw new EamReadUnavailable();
    }
    const later = (data ?? []) as LineRow[];
    const names = await namesOf(organizationId, [head.sender_id, ...later.map((l) => l.sender_id)]);
    const who = (id: number | null) => personOf(id, names);
    const lines = [lineOf({ ...head, kind: 'send', rev: 1 }, who), ...later.map((l) => lineOf(l, who))];
    return { eamId: head.id, lines, total: Math.max(head.current_rev ?? 1, lines.length) };
}

// ── LiveKit occupancy: read live, never stored; cached 15 s per org in memory ─────────────────

/** Members on a LiveKit net now, by member id → the rooms they are in. Server memory only. */
type NetOccupancy =
    | { state: 'not_configured' }
    | { state: 'unavailable'; checkedAt: string }
    | { state: 'live'; asOf: string; complete: boolean; rooms: ReadonlyMap<number, readonly string[]> };

export const EAM_NET_CACHE_MS = 15_000;
const NET_CACHE_MAX = 1_000;
const NET_READ_TIMEOUT_MS = 4_000;
const NET_PARTICIPANT_CONCURRENCY = 6;
const NET_PARTICIPANT_READS_MAX = 50;
const NET_ROOMS_MAX = 1_000;
const netCache = new Map<string, { at: number; value: Promise<NetOccupancy> }>();

/** The room names this app mints: `radio-…` (channel, unit, request) and `op-radio-<uuid>`. */
type RoomRef = { kind: 'channel'; id: string } | { kind: 'unit'; id: number } | { kind: 'request'; id: string } | { kind: 'operation'; id: string };
// eslint-disable-next-line no-control-regex -- control characters are exactly what this refuses
const ROOM_TEXT_ID_RE = /^[^"\\\u0000-\u001f\u007f]{1,200}$/;

export function parseEamRoom(name: string): RoomRef | null {
    if (name.startsWith(OP_RADIO_ROOM_PREFIX)) {
        const id = name.slice(OP_RADIO_ROOM_PREFIX.length);
        return isEamId(id) ? { kind: 'operation', id: id.toLowerCase() } : null;
    }
    if (!name.startsWith(RADIO_ROOM_PREFIX)) return null;
    const rest = name.slice(RADIO_ROOM_PREFIX.length);
    if (rest.startsWith(UNIT_ROOM_TAG)) {
        const raw = rest.slice(UNIT_ROOM_TAG.length);
        if (!/^[1-9][0-9]{0,9}$/.test(raw) || Number(raw) > 2_147_483_647) return null;
        return { kind: 'unit', id: Number(raw) };
    }
    if (rest.startsWith(REQUEST_ROOM_TAG)) {
        const id = rest.slice(REQUEST_ROOM_TAG.length);
        return ROOM_TEXT_ID_RE.test(id) ? { kind: 'request', id } : null;
    }
    return ROOM_TEXT_ID_RE.test(rest) ? { kind: 'channel', id: rest } : null;
}

async function readOccupancy(organizationId: string): Promise<NetOccupancy> {
    const unavailable = (): NetOccupancy => ({ state: 'unavailable', checkedAt: new Date().toISOString() });
    let config;
    try {
        config = await readCarrierConfig(organizationId, 'livekit');
    } catch {
        return unavailable();
    }
    if (config.state === 'unconfigured') return { state: 'not_configured' };
    if (config.state === 'unreadable') return unavailable();
    let url: string;
    try {
        url = assertPublicLiveKitUrl(config.url);
    } catch {
        return unavailable();
    }
    let rooms;
    try {
        rooms = await listRooms(url, config.apiKey, config.apiSecret, { hostOrgId: organizationId, timeoutMs: NET_READ_TIMEOUT_MS });
    } catch {
        return unavailable();
    }
    const asOf = new Date().toISOString();
    // A room is skipped only on a count LiveKit gave as 0: an unknown count is read.
    const ours = rooms.filter((r) => parseEamRoom(r.name) !== null && r.numParticipants !== 0);
    if (ours.length > NET_ROOMS_MAX) return unavailable();
    const byMember = new Map<number, string[]>();
    let complete = true;
    const reads = ours.slice(0, NET_PARTICIPANT_READS_MAX);
    if (ours.length > reads.length) complete = false;
    await mapLimit(reads, NET_PARTICIPANT_CONCURRENCY, async (room) => {
        try {
            const people = await listParticipants(url, config.apiKey, config.apiSecret, room.name, { hostOrgId: organizationId, timeoutMs: NET_READ_TIMEOUT_MS });
            // A shared operation net knows its callers by an identity that is never a user id; read back here.
            const ref = parseEamRoom(room.name);
            for (const p of people) {
                // A number past users.id's range names nobody, and never reaches eam_reach_counts' p_on_net.
                const id = memberIdOfIdentity(p.identity)
                    ?? (ref?.kind === 'operation' ? userIdOfOpNetIdentity(String(ref.id), p.identity) : null);
                if (id === null) continue;
                const list = byMember.get(id) ?? [];
                list.push(room.name);
                byMember.set(id, list);
            }
        } catch (e) {
            // A room that closed after the list (404) is simply gone; anything else leaves us not knowing.
            if ((e as { status?: unknown } | null)?.status !== 404) complete = false;
        }
    });
    return { state: 'live', asOf, complete, rooms: byMember };
}

/** The org's LiveKit occupancy, read at most once per EAM_NET_CACHE_MS (concurrent callers share the read). */
async function occupancyOf(organizationId: string, nowMs: number = Date.now()): Promise<NetOccupancy> {
    const hit = netCache.get(organizationId);
    if (hit && nowMs - hit.at < EAM_NET_CACHE_MS) return hit.value;
    if (netCache.size >= NET_CACHE_MAX) pruneEamNetCache(nowMs);
    if (netCache.size >= NET_CACHE_MAX) {
        const oldest = netCache.keys().next();
        if (!oldest.done) netCache.delete(oldest.value);
    }
    const value = readOccupancy(organizationId)
        .then((v) => { if (v.state === 'live') noteLiveKitLive(organizationId, v.asOf); return v; })
        .catch((): NetOccupancy => ({ state: 'unavailable', checkedAt: new Date().toISOString() }));
    netCache.set(organizationId, { at: nowMs, value });
    return value;
}

/**
 * The status page: our own nets as the page reads them, through the same 15 s occupancy read the composer uses. Unreadable carries
 * when this process last read them live, by ANY live read (lib/liveKitLastLive.ts: the board's as well as this one), so the frozen
 * time is the board's own; null after a restart (the page says it cannot say since when).
 */
export async function eamNetStatus(organizationId: string, nowMs: number = Date.now()): Promise<LiveKitFacts> {
    if (!organizationId) throw new Error('eamNetStatus: organizationId is required');
    const occ = await occupancyOf(organizationId, nowMs);
    if (occ.state === 'live') return { state: 'live', complete: occ.complete };
    if (occ.state === 'unavailable') return { state: 'unavailable', lastLiveAt: liveKitLastLiveAt(organizationId) };
    return { state: 'not_configured' };
}

/**
 * The status page's emergency-message row: whether the server can push at all, the Discord route as the composer says it, and how many
 * of the whole audience (nobody left out as a sender: p_sender 0 matches no member) have no push device and are on no net. Counts
 * only. The count is null, never 0, when it could not be made: the audience or the count unread, or our nets unreadable (then nobody
 * could be placed on a net). `audience` is `unread` when the audience read (the one the send itself makes) failed: a send now would be
 * refused, and the row says it could not check.
 */
export async function eamStatusFacts(organizationId: string, nowMs: number = Date.now()): Promise<EamFacts> {
    if (!organizationId) throw new Error('eamStatusFacts: organizationId is required');
    const [settings, occupancy, roleIds] = await Promise.all([
        readEamSettings(organizationId),
        occupancyOf(organizationId, nowMs),
        eamAudienceRoles(organizationId).catch(() => null),
    ]);
    const route: EamFacts['route'] = settings.read ? await discordStatusRouteOf(organizationId, settings) : 'unread';
    let unreachable: number | null = null;
    // An incomplete nets read would count a member on an unread net as unreachable: no figure then, never an exact wrong one.
    if (roleIds !== null && occupancy.state !== 'unavailable' && !(occupancy.state === 'live' && !occupancy.complete)) {
        const onNet = occupancy.state === 'live' ? [...occupancy.rooms.keys()].sort((a, b) => a - b) : null;
        try {
            const { data, error } = await supabase.rpc('eam_reach_counts', {
                p_org: organizationId,
                p_sender: 0,
                p_role_ids: roleIds,
                p_cap: EAM_RECIPIENT_CAP,
                ...(onNet ? { p_on_net: onNet } : {}),
            });
            const counts = (Array.isArray(data) ? data[0] : null) as ReachRow | null | undefined;
            if (!error && counts && typeof counts.no_push_no_net === 'number') unreachable = counts.no_push_no_net;
            else log.warn('eam: the status page could not count the unreachable', { organizationId, code: error?.code });
        } catch {
            log.warn('eam: the status page could not count the unreachable', { organizationId });
        }
    }
    return {
        pushConfigured: !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
        route,
        audience: roleIds === null ? 'unread' : 'read',
        unreachable,
    };
}

/**
 * The emergency channel's route as the status page says it. Not the composer's discordRouteOf, which names a set channel even
 * when Discord would refuse the post: here a listing Discord refused or failed (a rejected token, a missing permission, an
 * unknown guild, a 5xx, a timeout) is `unread`, could not check, never NORMAL, since postHead posts with that same token; and a
 * good listing without the channel is `gone`: nothing will post there.
 */
async function discordStatusRouteOf(organizationId: string, settings: EamSettings): Promise<EamFacts['route']> {
    if (!settings.eamChannelId) return 'not_set';
    try {
        const listed = await listGuildChannels(organizationId);
        // postHead posts on the token alone: a token with no server bound still posts, but its channel cannot be checked.
        if (listed.error === DISCORD_BOT_NOT_CONFIGURED_MESSAGE) return (await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN')) ? 'unread' : 'no_bot';
        if (listed.error) return 'unread';
        return listed.channels.some((c) => c.id === settings.eamChannelId) ? 'set' : 'gone';
    } catch {
        return 'unread';
    }
}

/** Drop expired occupancy reads (server.ts's cleanup interval). Returns how many went. */
export function pruneEamNetCache(nowMs: number = Date.now()): number {
    let removed = 0;
    for (const [org, entry] of netCache) {
        if (nowMs - entry.at >= EAM_NET_CACHE_MS) { netCache.delete(org); removed++; }
    }
    return removed;
}

/** Test-only: forget every cached occupancy read. */
export function _resetEamNetCache(): void {
    netCache.clear();
    _resetLiveKitLastLive();
}

/**
 * Room labels for the delivery table: a standing or unit net by name, an op's only when the viewer may see it: operations:view, the
 * Operations switch on (a switch that cannot be read names none), and the operation's own clearance and roster rules.
 */
async function roomLabels(organizationId: string, viewer: EamViewer, roomNames: readonly string[]): Promise<Map<string, string> | null> {
    const refs = new Map<string, RoomRef>();
    for (const n of roomNames) { const r = parseEamRoom(n); if (r) refs.set(n, r); }
    const idsOf = <K extends RoomRef['kind']>(kind: K) => [...new Set([...refs.values()].filter((r) => r.kind === kind).map((r) => r.id))];
    const channelIds = idsOf('channel') as string[];
    const unitIds = idsOf('unit') as number[];
    const opIds = idsOf('operation') as string[];
    try {
        const [channels, units, ops] = await Promise.all([
            channelIds.length === 0 ? Promise.resolve({ data: [], error: null }) : supabase.from('radio_channels')
                .select('id, name').eq('organization_id', organizationId).in('id', channelIds).order('id').limit(channelIds.length),
            unitIds.length === 0 ? Promise.resolve({ data: [], error: null }) : supabase.from('units')
                .select('id, name').eq('organization_id', organizationId).in('id', unitIds).order('id').limit(unitIds.length),
            opIds.length === 0 ? Promise.resolve({ data: [], error: null }) : supabase.from('operations')
                .select('id, name, owner_id, clearance_level, is_special, limiting_markers:operation_limiting_markers(marker_id)')
                .eq('organization_id', organizationId).in('id', opIds).order('id').limit(opIds.length),
        ]);
        if (channels.error || units.error || ops.error) return null;
        const channelName = new Map(((channels.data ?? []) as Array<{ id: string; name: string | null }>).map((c) => [c.id, c.name]));
        const unitName = new Map(((units.data ?? []) as Array<{ id: number; name: string | null }>).map((u) => [u.id, u.name]));
        type OpRow = { id: string; name: string | null; owner_id: number | null; clearance_level: number | null; is_special: boolean | null; limiting_markers: Array<{ marker_id: number }> | null };
        const opRows = (ops.data ?? []) as OpRow[];
        // Roster only: a PIN operation's name and who is on its net are its roster's, what the stub withholds. Named only to a viewer
        // who opens it in FULL (its staff, a live deputy, its roster); a failed read throws, and no labels are drawn.
        const pinOps = await pinOpsOpenTo(organizationId, { ...viewer, organizationId }, opRows);
        const opsReadable = opRows.length > 0 && permissionSatisfied(viewer.permissions ?? [], 'operations:view')
            && (await moduleSwitchOf(organizationId, 'operations')) === true;
        // The rule for an operation named beside another record: a draft only to its staff, a live deputy and its roster. A
        // failed read throws, and no labels are drawn.
        const maySee = opsReadable ? await operationIdsReaderMaySee(organizationId, { ...viewer, organizationId }, opRows.map((op) => String(op.id))) : new Set<string>();
        const opName = new Map<string, string>();
        for (const op of opRows) {
            const id = String(op.id).toLowerCase();
            const visible = opsReadable && maySee.has(id) && (!pinOps.pin.has(id) || pinOps.open.has(id)) && viewerCanSeeOperation({
                ownerId: op.owner_id ?? undefined,
                clearanceLevel: op.clearance_level,
                limitingMarkers: (op.limiting_markers ?? []).map((m) => ({ id: m.marker_id })),
            }, viewer);
            opName.set(String(op.id).toLowerCase(), visible && op.name ? op.name : 'An operation net');
        }
        const out = new Map<string, string>();
        for (const [room, ref] of refs) {
            const label = ref.kind === 'channel' ? channelName.get(ref.id)
                : ref.kind === 'unit' ? unitName.get(ref.id)
                    : ref.kind === 'operation' ? opName.get(ref.id)
                        : 'A request net';
            out.set(room, label && label.trim() ? label : 'Another net');
        }
        return out;
    } catch (err) {
        log.warn('eam: net labels could not be read', { organizationId, err });
        return null;
    }
}

/** The delivery page's `net` column, and whether the nets could be read at all. */
async function netColumn(organizationId: string, viewer: EamViewer, userIds: readonly number[]): Promise<{ readable: boolean; byUser: Map<number, NonNullable<EamDeliveryRow['net']>> }> {
    const byUser = new Map<number, NonNullable<EamDeliveryRow['net']>>();
    const occ = await occupancyOf(organizationId);
    if (occ.state !== 'live') {
        for (const id of userIds) byUser.set(id, { state: 'unknown' });
        return { readable: false, byUser };
    }
    const rooms = [...new Set(userIds.flatMap((id) => occ.rooms.get(id) ?? []))];
    const labels = rooms.length > 0 ? await roomLabels(organizationId, viewer, rooms) : new Map<string, string>();
    for (const id of userIds) {
        const theirs = occ.rooms.get(id);
        if (theirs && theirs.length > 0) {
            const label = labels?.get(theirs[0]);
            byUser.set(id, label ? { state: 'on', label } : { state: 'unknown' });
        } else {
            byUser.set(id, occ.complete ? { state: 'off' } : { state: 'unknown' });
        }
    }
    return { readable: true, byUser };
}

// ── The reach, before sending (broadcast:eam_reach) ────────────────────────────────────────────────

type ReachRow = { recipients: number; over_cap: number; push_people: number; push_devices: number; on_net: number; no_push_no_net: number };

/** The Discord route as the composer says it: set (with the channel's name when the bot can list it), not set, or no bot. */
async function discordRouteOf(organizationId: string, settings: EamSettings): Promise<EamReach['discord']> {
    if (!settings.eamChannelId) return { state: 'not_set' };
    try {
        const listed = await listGuildChannels(organizationId);
        // postHead posts on the token alone: a token with no server bound still posts (and so has a ping), its channel unnamed.
        if (listed.error === DISCORD_BOT_NOT_CONFIGURED_MESSAGE) {
            return (await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN')) ? { state: 'set', channelName: null } : { state: 'no_bot' };
        }
        const channel = listed.channels.find((c) => c.id === settings.eamChannelId);
        return { state: 'set', channelName: channel?.name ?? null };
    } catch {
        return { state: 'set', channelName: null };
    }
}

/**
 * broadcast:eam_reach — the composer's count, before sending: counts only, never a member id or a name (a name
 * list would make the composer a who's-offline probe), and nothing about who has the app open. The figure is what
 * a send now would write (eam_reach_counts runs eam_send's own predicate). Nets: LiveKit only, `unavailable` when
 * it cannot be read (never 0). `live` is the thread a send now would update (the merge line): from `operationId`,
 * only that operation's (059).
 */
export async function eamReach(organizationId: string, sender: EamActor, nowMs: number = Date.now(), operationId: string | null = null): Promise<EamReach> {
    if (!organizationId) throw new Error('eamReach: organizationId is required');
    // From a live operation (the handler checked it), the allied guests seated on it are counted too; a count that failed
    // is `unavailable`, never 0. Read first, beside nothing of the rest.
    const guests: number | 'unavailable' | null = operationId
        ? await eamGuestsOf(organizationId, operationId, nowMs).then((g) => g.length, () => 'unavailable' as const)
        : null;
    const senderId = actorIdOf('eamReach', sender?.id);
    const roleIds = await eamAudienceRoles(organizationId);
    const [occupancy, settings, wingUnit] = await Promise.all([
        occupancyOf(organizationId, nowMs), readEamSettings(organizationId), senderWingOf(organizationId, senderId),
    ]);
    // Unread settings would make the Discord tile a guess ("not set" when it is): the reach fails instead.
    if (!settings.read) throw new EamReadUnavailable();
    const onNet = occupancy.state === 'live' ? [...occupancy.rooms.keys()].sort((a, b) => a - b) : null;

    const { data, error } = await supabase.rpc('eam_reach_counts', {
        p_org: organizationId,
        p_sender: senderId,
        p_role_ids: roleIds,
        p_cap: EAM_RECIPIENT_CAP,
        ...(onNet ? { p_on_net: onNet } : {}),
    });
    const counts = (Array.isArray(data) ? data[0] : null) as ReachRow | null | undefined;
    if (error || !counts) {
        log.warn('eam: the reach could not be counted', { organizationId, code: error?.code });
        throw new EamReadUnavailable();
    }

    const [mergeTarget, standDown, lastHour, discord, wing] = await Promise.all([
        mergeTargetOf(organizationId, nowMs, { reach: 'org', operationId }),
        standDownTargetsOf(organizationId, nowMs),
        supabase.from('eam_messages')
            .select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId)
            .is('head_id', null)
            .gt('created_at', isoBefore(nowMs, HOUR_MS)),
        discordRouteOf(organizationId, settings),
        wingReachOf(organizationId, senderId, roleIds, wingUnit, occupancy, onNet, nowMs),
    ]);
    if (lastHour.error || typeof lastHour.count !== 'number') throw new EamReadUnavailable();

    return {
        recipients: counts.recipients,
        overCap: counts.over_cap,
        push: pushOf(counts),
        nets: netsOf(occupancy, counts),
        discord,
        noPushNoNet: counts.no_push_no_net,
        live: mergeTarget,
        standDown,
        sentLastHour: lastHour.count,
        checkedAt: new Date(nowMs).toISOString(),
        wing,
        ...(guests !== null ? { guests } : {}),
    };
}

const pushOf = (counts: ReachRow): EamReach['push'] => ({
    people: counts.push_people,
    devices: counts.push_devices,
    configured: !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY),
});

const netsOf = (occupancy: NetOccupancy, counts: ReachRow): EamReach['nets'] => (occupancy.state === 'live'
    ? { state: 'live', people: counts.on_net, complete: occupancy.complete, asOf: occupancy.asOf }
    : occupancy.state === 'unavailable'
        ? { state: 'unavailable', checkedAt: occupancy.checkedAt }
        : { state: 'not_configured' });

/** The sender's own unit, off their own row: null when they sit in none; `unreadable` when it could not be read. */
type SenderWing = { unitId: number; unitName: string | null } | null | 'unreadable';

async function senderWingOf(organizationId: string, senderId: number): Promise<SenderWing> {
    try {
        const { data, error } = await supabase.from('users')
            .select('unit_id')
            .eq('id', senderId)
            .eq('organization_id', organizationId)
            .is('deleted_at', null)
            .maybeSingle();
        if (error) {
            log.warn('eam: the sender\'s unit could not be read', { organizationId, code: error.code });
            return 'unreadable';
        }
        const unitId = (data as { unit_id?: unknown } | null)?.unit_id;
        if (!isUserId(unitId)) return null;
        const unit = await supabase.from('units')
            .select('id, name')
            .eq('id', unitId)
            .eq('organization_id', organizationId)
            .maybeSingle();
        const name = unit.error ? null : (unit.data as { name?: unknown } | null)?.name;
        return { unitId, unitName: typeof name === 'string' && name.trim() ? name.trim() : null };
    } catch (err) {
        log.warn('eam: the sender\'s unit could not be read', { organizationId, err });
        return 'unreadable';
    }
}

/**
 * The wing side of the reach: eam_reach_counts with p_wing (the same rule eam_send freezes for a wing,
 * its root read in SQL off the sender's own row), and the wing thread a wing send now would update.
 * Null when the sender sits in no unit (nothing is offered). Anything that could not be read, the
 * unit's own row included, is `unavailable`, never a 0: the composer then offers the plain choice.
 */
async function wingReachOf(
    organizationId: string, senderId: number, roleIds: number[], unit: SenderWing, occupancy: NetOccupancy, onNet: number[] | null, nowMs: number,
): Promise<EamWingReach | null> {
    if (unit === null) return null;
    if (unit === 'unreadable') return { state: 'unavailable', unitName: null };
    const { unitId, unitName } = unit;
    // Uncounted, the wing's own merge target is still read: a send the server would merge is announced either way
    // (absent when that read failed too: then nobody can say).
    const uncounted = async (): Promise<EamWingReach> => {
        const live = await mergeTargetOf(organizationId, nowMs, { reach: 'wing', unitId }).catch(() => undefined);
        return live === undefined ? { state: 'unavailable', unitName } : { state: 'unavailable', unitName, live };
    };
    // The unit's name unread, its id known: uncounted, and still the thread a wing send would update.
    if (unitName === null) return uncounted();
    try {
        const { data, error } = await supabase.rpc('eam_reach_counts', {
            p_org: organizationId,
            p_sender: senderId,
            p_role_ids: roleIds,
            p_cap: EAM_RECIPIENT_CAP,
            ...(onNet ? { p_on_net: onNet } : {}),
            p_wing: true,
        });
        const counts = (Array.isArray(data) ? data[0] : null) as ReachRow | null | undefined;
        if (error || !counts) {
            log.warn('eam: the wing could not be counted', { organizationId, code: error?.code });
            return await uncounted();
        }
        const live = await mergeTargetOf(organizationId, nowMs, { reach: 'wing', unitId });
        return {
            state: 'ready',
            unitName,
            recipients: counts.recipients,
            overCap: counts.over_cap,
            push: pushOf(counts),
            nets: netsOf(occupancy, counts),
            noPushNoNet: counts.no_push_no_net,
            live,
        };
    } catch (err) {
        log.warn('eam: the wing could not be counted', { organizationId, err });
        return uncounted();
    }
}

/**
 * The org's threads a stand-down may name now, eam_stand_down's own window (not stood down, the last
 * line inside EAM_LIVE_MS), newest first. The sender's composer offers Stand down from this, not from
 * the threads the sender holds a row on: a holder who joined, was promoted or was over the cap after
 * the send still has a way to call a false alarm off ("cannot be quietly deleted"). Counts and a
 * first sentence only, and only to the sender permission (the reach's own gate) — the same a holder
 * reads in OPERATE › Broadcasts.
 */
async function standDownTargetsOf(organizationId: string, nowMs: number): Promise<EamReach['standDown']> {
    const { data, error } = await supabase.from('eam_messages')
        .select(EAM_HEAD_COLS)
        .eq('organization_id', organizationId)
        .is('head_id', null)
        .is('stood_down_at', null)
        .gt('last_line_at', isoBefore(nowMs, EAM_LIVE_MS))
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(LIVE_HEADS_MAX);
    if (error) throw new EamReadUnavailable();
    const heads = (data ?? []) as HeadRow[];
    const units = await unitNamesOf(organizationId, heads);
    return heads.map((h) => ({
        eamId: h.id,
        sentAt: h.created_at,
        updatedAt: h.last_line_at ?? h.created_at,
        headline: eamHeadline(h.body),
        recipients: h.recipients ?? 0,
        reach: reachTagOf(h, units),
    }));
}

/**
 * The thread a send now would update: eam_send's own merge rule, read, within ONE reach (045): an everyone send merges
 * only into an everyone thread, a wing send only into its own wing's; and (059) a send from an operation only into
 * that operation's thread, a send from none only into a thread of none (a wing is never from one).
 */
async function mergeTargetOf(
    organizationId: string, nowMs: number, side: { reach: 'org'; operationId: string | null } | { reach: 'wing'; unitId: number },
): Promise<EamReach['live']> {
    let q = supabase.from('eam_messages')
        .select(EAM_HEAD_COLS)
        .eq('organization_id', organizationId)
        .is('head_id', null)
        .is('stood_down_at', null)
        .eq('reach', side.reach);
    if (side.reach === 'wing') q = q.eq('reach_unit_id', side.unitId).is('operation_id', null);
    else q = side.operationId === null ? q.is('operation_id', null) : q.eq('operation_id', side.operationId);
    const { data, error } = await q
        .gt('created_at', isoBefore(nowMs, EAM_MERGE_MS))
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(MERGE_TARGETS_MAX);
    if (error) throw new EamReadUnavailable();
    const inflightFloor = nowMs - EAM_INFLIGHT_MS;
    const head = ((data ?? []) as HeadRow[]).find((h) => h.fanned_out_at !== null || Date.parse(h.created_at) > inflightFloor);
    if (!head) return null;
    const names = await namesOf(organizationId, [head.sender_id]);
    return { eamId: head.id, sentAt: head.created_at, sender: personOf(head.sender_id, names), headline: eamHeadline(head.body), recipients: head.recipients ?? 0 };
}
