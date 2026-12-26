// Persistent Notification Center — per-user inbox data layer, and the spine's two
// functions: `notify()` — one path in, three ways out — and `resolveNotifications()` —
// one statement that clears every inbox told about a subject the moment anybody does
// the work.
//
// SECURITY (Rules 1/2/4): the `notifications` table is service-role only. App
// code is therefore the ONLY boundary, so EVERY read and every member mutation
// is scoped by BOTH organization_id AND user_id, and userId is ALWAYS
// server-derived (never client-supplied — the caller passes the authed
// session's user id). Reads use an explicit column list (no wildcard) and are
// capped + ordered. Mutations assert ownership before touching a row and throw
// SecurityDenial on a cross-user id.
//
// WRITES: every row is written by `notify()`. The audience is resolved org-scoped
// in lib/db/notificationAudience.ts, one row is written PER RECIPIENT, ONE id-only
// realtime signal is emitted per call, and the web-push is a transport the row
// never depends on (a failed push loses nothing — the row is already there).
// `createNotification` is the single-recipient wrapper the older sites still call.
//
// CONTENT: a row and its push carry ONLY a generic summary + a deep link — never
// clearance-gated detail, amounts, names, reasons or the existence of a sealed case.
// A group row is read by everyone who holds the permission. The emergency message's
// PUSH names the sender and carries the line (`push.content`, the org voice only —
// notify() refuses it on anything else), while its bell row stays "Emergency message
// from {Sender}" / "Open it now." (a row lives 180 days, the EAM's text 90).
//
// THE ORG VOICE: `voice: 'org'` is the emergency message's alone and the emergency
// category speaks only in it, so the floor that can never be muted cannot be
// borrowed. For that voice the spine itself sets the push transport (one tag per
// thread, high urgency, ten minutes to live, the data the service worker rings on)
// and drops Clients by the system Client ROLE ID.
//
// The row type comes from the generated schema (Tables<'notifications'>); the
// toNotification mapper is co-located with this feature module (a future tidy
// could fold it into lib/db/mappers.ts alongside the other to<Entity> arrows).

import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { log } from '../log.js';
import { SecurityDenial } from '../errors.js';
// The socket half of the old push.ts. lib/push.ts now wraps notify(), so importing
// it here again would be a cycle; only this file and the quiet-hours release
// (lib/db/notificationHolds.ts) may call the transport (tests/deliverPushImporters.test.ts).
import { deliverPush, loadRecipientProfiles } from '../pushTransport.js';
import type { PushPayload, PushPayloadBuilder, RecipientProfile } from '../pushTransport.js';
import { PUSH_URGENCIES } from '../pushOutcome.js';
import type { PushDeliveryReport, PushUrgency } from '../pushOutcome.js';
import { EAM_PUSH_ACK_ACTION, EAM_PUSH_ACK_WORDS, EAM_PUSH_TTL_S, eamPushTag } from '../eam.js';
import { resolveAudience } from './notificationAudience.js';
import { readPrefsFor, pushOn } from './notificationPrefs.js';
import { holdInsideQuietHours } from './notificationHolds.js';
import type { StoredPrefs } from './notificationPrefs.js';
import { MUTABLE_CATEGORIES } from '../notificationPrefs.js';
import { readExactly } from './exactReads.js';
import { pgCodeOf } from './search/text.js';
import type { NotifyAudience } from './notificationAudience.js';
import {
    isNotificationKind, isNotificationCategory, isNotificationVoice, isNotificationLink,
    isNotificationSource, isNotificationSourceId, formatResolvedBy, parseResolvedBy,
    NOTIFICATION_RETENTION_DAYS, OPEN_ACTION_DELETE_REFUSAL, CLEARED_REASON, INBOX_SHOWN_FILTER, isRoomGroup, isRoomCategory, DISCORD_JOIN_HREF_RE,
} from '../notificationSpine.js';
import type { NotificationKind, NotificationCategory, NotificationVoice, ResolvedBy, NoticeRoom } from '../notificationSpine.js';
import { isRetiredPermission } from '../retiredPermissions.js';
import type { NoticeRouteCategory } from '../alertRoutes.js';
import type { PersistentNotification, NotificationResolvedBy } from '../../types.js';
import type { Tables } from './rows.js';

export type { NotifyAudience } from './notificationAudience.js';

type NotificationRow = Tables<'notifications'>;

// Explicit, minimal columns. organization_id/user_id are selected for the
// ownership check but deliberately NOT surfaced by the mapper.
const NOTIFICATION_COLS = 'id, organization_id, user_id, type, title, body, link, metadata, read_at, created_at, kind, category, source, source_id, resolved_at, resolved_by, voice';

const DEFAULT_LIST = 50;
const MAX_LIST = 100;
/**
 * Deepest inbox page a caller may request. Read/resolved rows are pruned at
 * NOTIFICATION_RETENTION_DAYS and the UI reads one MAX_LIST-sized page, so 10k is
 * ~100 pages past anything a single recipient can accumulate — it exists purely so
 * a deep-offset scan isn't reachable if a paged caller is ever added.
 */
const MAX_OFFSET = 10_000;
/**
 * Ceiling on ids per mark-read call. postgrest serialises .in() into the request
 * URI, so an unbounded id array is both a heavy query and an HTTP 414 that
 * silently no-ops (the same constraint pruneOldNotifications chunks around).
 * The client can only ever hold MAX_LIST rows, so 500 is 5x the largest honest
 * call; the genuinely unbounded case is markAllNotificationsRead, which is a
 * single WHERE with no id list.
 */
const MAX_MARK_READ_IDS = 500;

/** Ceiling on the resolver-name lookup — one page holds at most MAX_LIST rows. */
const RESOLVER_LOOKUP_LIMIT = 100;

type SpineQueryError = { code?: string; message?: string; hint?: string; details?: string };
type SpineQueryResult<T> = { data: T | null; error: SpineQueryError | null };

/**
 * Postgres answers a `.select(… kind …)` / `.eq('kind', …)` with 42703
 * (undefined_column), and PostgREST answers an insert or update naming `kind` /
 * `resolved_at` / … with PGRST204 (its schema cache has no such column). All three mean
 * "the spine is not here yet", and every spine read and write treats them alike — empty /
 * 0 / [] and never a 500 — the same tolerance createNotification always had for 42P01.
 * Anything else is a real failure and surfaces.
 */
const isSpineLag = (error: { code?: string } | null | undefined): boolean =>
    !!error && (error.code === '42P01' || error.code === '42703' || error.code === 'PGRST204');

/**
 * The missing-COLUMN mode (42703) is this table's alone, so a spine read maps a lag result to
 * "no rows" first (readInboxStrict). Every other result reaches its reader untouched.
 */
function tolerateSpineLag<T>(query: PromiseLike<SpineQueryResult<T>>, label: string): Promise<SpineQueryResult<T>> {
    return Promise.resolve(query).then((res) => {
        if (res.error && isSpineLag(res.error)) {
            log.warn(`${label}: spine columns not migrated yet`, { code: res.error.code });
            return { data: null, error: null };
        }
        return res;
    });
}

/**
 * A table not migrated yet (42P01) or an embed the schema cache cannot place (PGRST200, PGRST201). Never PGRST205: PostgREST answers
 * it for every table at once when its schema cache fails to reload over a healthy database, and read as no rows that is an empty
 * inbox for every member (lib/db/missingRelation.ts, tests/missingRelationGuard.test.ts): it throws like any other failure.
 */
const INBOX_TABLE_LAG = new Set(['42P01', 'PGRST200', 'PGRST201']);

/**
 * The inbox reads (the page and Needs you), STRICT: the spine's lag (tolerateSpineLag) and a table not migrated yet are no
 * rows, as before; any other failure throws our words with its PostgREST code alone, never the message, so
 * subset=notifications answers an error and never an empty inbox, "nothing owed", over a read that failed.
 */
async function readInboxStrict(query: PromiseLike<SpineQueryResult<NotificationRow[]>>, label: string): Promise<NotificationRow[]> {
    const { data, error } = await tolerateSpineLag(query, label);
    if (error) {
        if (error.code && INBOX_TABLE_LAG.has(error.code)) {
            log.warn(`${label}: the inbox table is not migrated yet`, { code: error.code });
            return [];
        }
        const e = new Error('The notifications could not be read.') as Error & { code?: string };
        const code = pgCodeOf(error);
        if (code) e.code = code;
        log.warn(`${label}: the read failed`, { code: code ?? null });
        throw e;
    }
    return Array.isArray(data) ? data : [];
}

/** How many people were told — notify() writes it onto every ACTION row. */
const recipientsOf = (metadata: Record<string, unknown>): number | null => {
    const n = Number(metadata.recipients);
    return Number.isFinite(n) ? n : null;
};

/**
 * Row → client shape. `resolvedBy` is decorated separately (decorateResolvedBy) because a
 * user resolver needs a name and that is one lookup per PAGE, not per row. A row whose
 * spine columns fail the vocabulary guards (a pre-migration read through a stale schema
 * cache) falls back to the migration's defaults — fyi / about_me / no voice.
 */
const toNotification = (row: NotificationRow, resolvedBy: NotificationResolvedBy | null = null): PersistentNotification => {
    const metadata = (row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)) ? row.metadata as Record<string, unknown> : {};
    return {
        id: row.id,
        type: row.type,
        title: row.title,
        body: row.body ?? '',
        link: row.link ?? null,
        metadata,
        readAt: row.read_at,
        createdAt: row.created_at,
        kind: isNotificationKind(row.kind) ? row.kind : 'fyi',
        category: isNotificationCategory(row.category) ? row.category : 'about_me',
        source: row.source ?? null,
        sourceId: row.source_id ?? null,
        resolvedAt: row.resolved_at ?? null,
        resolvedBy,
        voice: isNotificationVoice(row.voice) ? row.voice : null,
        recipients: recipientsOf(metadata),
    };
};

/**
 * Name who resolved each resolved row on the page. ONE org-scoped lookup for every
 * `user:<id>` on the page — never a per-row read, never unscoped. A resolver who is no
 * longer a live member of THIS org prints as 'A former member' (deleted_at is honoured
 * like every other roster read, so a foreign or departed name never rides a resolved row).
 * `system:<reason>` needs no lookup; an unparseable column is null, never a guess.
 */
async function decorateResolvedBy(organizationId: string, rows: NotificationRow[]): Promise<PersistentNotification[]> {
    const parsed = rows.map((r) => parseResolvedBy(r.resolved_by));
    const userIds = [...new Set(parsed.flatMap((p) => (p?.by === 'user' ? [p.userId] : [])))].slice(0, RESOLVER_LOOKUP_LIMIT);
    const names = new Map<number, string>();
    if (userIds.length > 0) {
        const { data, error } = await supabase.from('users')
            .select('id, name, display_name')
            .eq('organization_id', organizationId)
            .in('id', userIds)
            .is('deleted_at', null)
            .limit(RESOLVER_LOOKUP_LIMIT);
        if (error) log.warn('decorateResolvedBy lookup failed', { organizationId, code: error.code });
        for (const u of (data || []) as Array<{ id: number; name: string; display_name: string | null }>) {
            names.set(u.id, u.display_name?.trim() || u.name);
        }
    }
    return rows.map((row, i) => {
        const p = parsed[i];
        const resolvedBy: NotificationResolvedBy | null =
            p === null ? null
                : p.by === 'user' ? { by: 'user', userId: p.userId, name: names.get(p.userId) ?? 'A former member' }
                    : { by: 'system', reason: p.reason };
        return toNotification(row, resolvedBy);
    });
}

export interface CreateNotificationInput {
    type: string;
    title: string;
    body?: string;
    link?: string | null;
    metadata?: Record<string, unknown>;
    /** Defaults: kind 'fyi', category 'about_me' (the modal per-person notice). */
    kind?: NotificationKind;
    category?: NotificationCategory;
    source?: string;
    sourceId?: string;
    voice?: NotificationVoice;
}

/** Self-scoped list: newest-first, capped. orgId + userId are both server-derived. */
export async function getUserNotifications(
    organizationId: string,
    userId: number,
    opts: { unreadOnly?: boolean; limit?: number; offset?: number } = {},
): Promise<PersistentNotification[]> {
    if (!organizationId) throw new Error('getUserNotifications: organizationId is required');
    if (!userId || userId <= 0) throw new Error('getUserNotifications: userId is required');
    const limit = Math.min(Math.max(opts.limit ?? DEFAULT_LIST, 1), MAX_LIST);
    // Clamp the offset exactly like the limit: integer-ise, floor at 0 (a
    // negative value is a malformed .range()) and ceiling at MAX_OFFSET (a deep
    // offset still walks every skipped row). No caller passes an offset today
    // (api/query.ts sends limit only) — clamped here so the unclamped shape
    // can't be copied into a future caller-reachable paged path.
    const offset = Math.min(Math.max(Math.trunc(Number(opts.offset)) || 0, 0), MAX_OFFSET);
    let query = supabase.from('notifications')
        .select(NOTIFICATION_COLS)
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .or(INBOX_SHOWN_FILTER);
    if (opts.unreadOnly) query = query.is('read_at', null);
    query = query.order('created_at', { ascending: false }).limit(limit);
    if (offset > 0) query = query.range(offset, offset + limit - 1);
    const rows = await readInboxStrict(query, 'getUserNotifications');
    return decorateResolvedBy(organizationId, rows);
}

/** Unread badge count. Head-only count query; tolerates a not-yet-migrated table. */
export async function getUnreadCount(organizationId: string, userId: number): Promise<number> {
    if (!organizationId) throw new Error('getUnreadCount: organizationId is required');
    if (!userId || userId <= 0) throw new Error('getUnreadCount: userId is required');
    const { count, error } = await supabase.from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .is('read_at', null);
    if (error) {
        if (error.code === '42P01') return 0;
        handleSupabaseError({ error, message: 'Failed to count notifications' });
    }
    return count ?? 0;
}

/** Owed-work badge count: OPEN actions only. Migration lag → 0. */
export async function getOpenActionCount(organizationId: string, userId: number): Promise<number> {
    if (!organizationId) throw new Error('getOpenActionCount: organizationId is required');
    if (!userId || userId <= 0) throw new Error('getOpenActionCount: userId is required');
    const { count, error } = await supabase.from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('kind', 'action')
        .is('resolved_at', null);
    if (error) {
        if (isSpineLag(error)) return 0;
        handleSupabaseError({ error, message: 'Failed to count open actions' });
    }
    return count ?? 0;
}

/**
 * Every OPEN action owed to (org, user), OLDEST first — the whole Needs-you section, not
 * the slice of it that happens to fall inside the newest inbox page. That page is the
 * newest DEFAULT_LIST rows of ANY kind and a staff inbox crosses it in days (a row per
 * request, per alert, per reminder), so without this read an action older than the page was
 * counted on the badge (getOpenActionCount) and shown nowhere — the OLDEST owed work
 * vanished first, the exact diffusion-of-responsibility case 29c targets. It can only do
 * that from the list. api/query.ts merges it AHEAD of the page, deduped by id, under the
 * same subset keys. Same column const as the page (read-parity), same decorator (an open
 * row has no resolver, so no lookup fires), capped at MAX_LIST — the partial index
 * `(user_id) WHERE kind = 'action' AND resolved_at IS NULL` keeps it a short scan.
 */
export async function getOpenActions(organizationId: string, userId: number): Promise<PersistentNotification[]> {
    if (!organizationId) throw new Error('getOpenActions: organizationId is required');
    if (!userId || userId <= 0) throw new Error('getOpenActions: userId is required');
    const query = supabase.from('notifications')
        .select(NOTIFICATION_COLS)
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .order('created_at', { ascending: true })
        .limit(MAX_LIST);
    const rows = await readInboxStrict(query, 'getOpenActions');
    return decorateResolvedBy(organizationId, rows);
}

/**
 * The Needs-you list and the badge's count in ONE statement: getOpenActions' read with `{ count: 'exact' }` beside its rows,
 * the count every open action the same filters match, whatever MAX_LIST cut (one snapshot, so the badge is never fewer than
 * the rows). It replaces the pair `getOpenActions` + `getOpenActionCount` on subset=notifications and keeps both their
 * failure rules: a failure that is not lag throws (an error, never an empty inbox or a 0 badge); on the spine's lag or a
 * table not migrated yet the rows are none, as getOpenActions answers, and the count is getOpenActionCount's own read (a
 * lagging column on the list's select need not lag the count's), so that path sends the two statements it always sent; a
 * count the answer does not carry is read the same way, never drawn as 0.
 */
export async function getOpenActionsCounted(organizationId: string, userId: number): Promise<{ rows: PersistentNotification[]; count: number }> {
    if (!organizationId) throw new Error('getOpenActionsCounted: organizationId is required');
    if (!userId || userId <= 0) throw new Error('getOpenActionsCounted: userId is required');
    const answer = await supabase.from('notifications')
        .select(NOTIFICATION_COLS, { count: 'exact' })
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .order('created_at', { ascending: true })
        .limit(MAX_LIST);
    const lag = !!answer.error && (isSpineLag(answer.error) || INBOX_TABLE_LAG.has(answer.error.code ?? ''));
    const rows = await readInboxStrict(Promise.resolve(answer as SpineQueryResult<NotificationRow[]>), 'getOpenActionsCounted');
    const counted = !lag && typeof answer.count === 'number' && Number.isInteger(answer.count) && answer.count >= rows.length;
    const count = counted ? (answer.count as number) : await getOpenActionCount(organizationId, userId);
    return { rows: await decorateResolvedBy(organizationId, rows), count };
}

/** The most open owed rows the week's owed tag answers (MAX_LIST); its reader reads one more to tell whole from cut. */
export const OPEN_ACTIONS_STRICT_MAX = MAX_LIST;

/** One open owed row as the week's owed tag reads it: where it links, and who owes it by source. */
export interface OpenActionPointer { link: string | null; source: string | null; type: string }

/**
 * The week's owed tag: the member's own open action rows, STRICT, beside getOpenActions (which throws on a failed read but
 * cannot tell whole from cut). The same row rule, narrowed to `link, source, type`, read at OPEN_ACTIONS_STRICT_MAX + 1 so the
 * caller tells a cut; a failed read throws its PostgREST code alone, never the message.
 */
export async function readOpenActionsStrict(organizationId: string, userId: number): Promise<OpenActionPointer[]> {
    if (!organizationId) throw new Error('readOpenActionsStrict: organizationId is required');
    if (!Number.isSafeInteger(userId) || userId <= 0) throw new Error('readOpenActionsStrict: userId is required');
    const { data, error } = await supabase.from('notifications')
        .select('link, source, type')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('kind', 'action')
        .is('resolved_at', null)
        .order('created_at', { ascending: true })
        .limit(OPEN_ACTIONS_STRICT_MAX + 1);
    if (error || !Array.isArray(data)) {
        const e = new Error('could not read the open actions') as Error & { code?: string };
        const code = pgCodeOf(error);
        if (code) e.code = code;
        throw e;
    }
    return (data as Array<{ link: unknown; source: unknown; type: unknown }>).map((r) => ({
        link: typeof r.link === 'string' ? r.link : null,
        source: typeof r.source === 'string' ? r.source : null,
        type: typeof r.type === 'string' ? r.type : '',
    }));
}

// ── The spine: notify() and resolveNotifications() ────────────────────────────

export interface NotifyInput {
    organizationId: string;
    to: NotifyAudience;
    kind: NotificationKind;
    category: NotificationCategory;
    /** REQUIRED when kind === 'action'. Optional on fyi — it is what read-time grouping keys on. */
    source?: string;
    sourceId?: string;
    /** The bell's icon key (legacy `type`). Free text. */
    type: string;
    title: string;
    body?: string;
    /** A view key or a 1c address (isNotificationLink). Anything else becomes null with a log.warn. */
    link?: string | null;
    /** Minimal non-sensitive ids only. notify() writes `recipients: N` onto every ACTION row. */
    metadata?: Record<string, unknown>;
    voice?: NotificationVoice;
    /** Per-recipient title/body (timezone-dependent). Wins over title/body for that recipient. */
    perRecipient?: (profile: RecipientProfile) => { title: string; body?: string };
    /**
     * Web-push transport. Default: sent (generic title+body). `false` = bell only. `ttlSeconds` /
     * `urgency` go to the push service as TTL / Urgency (unset = the transport's defaults);
     * `onSettled` receives what the transport learned per member once delivery settles
     * (lib/pushOutcome.ts), never blocking the caller — the EAM records its delivery states from it.
     */
    push?: false | {
        tag?: string;
        icon?: string;
        requireInteraction?: boolean;
        renotify?: boolean;
        data?: Record<string, unknown>;
        ttlSeconds?: number;
        urgency?: PushUrgency;
        onSettled?: (report: PushDeliveryReport) => void | Promise<void>;
        /**
         * The device's own words, when they are not the row's — the org voice ONLY (the EAM: "{Org}
         * · Emergency" / "{Sender}: {line}"); notify() refuses it on every other notice, so every
         * other push says exactly what its bell row says. A function renders per recipient (their
         * timezone, like `perRecipient`); a render that throws or comes back blank pushes the row's
         * words instead.
         */
        content?: PushText | ((profile: RecipientProfile) => PushText);
    };
    /** Applied after audience resolution (the actor of a self-fired event, a retained responder). */
    excludeUserIds?: number[];
    /**
     * What the one id-only signal names. The `notification_update` rides the base channel every member's socket joins
     * (Clients included), so naming the members a cleared-only notice was written for tells every socket who is cleared,
     * and when. Server-chosen, never a client value. 'recipients' (the default): the members a row was written for.
     * 'audience': every member `signalAudience` resolves to (a permission's whole audience), whoever a row was
     *     written for, so the signal is the same whichever of them were told. A recipient outside it gets no signal
     *     (logged), never named on its own; an audience that cannot be read sends nothing (logged), never the recipients.
     *   'none': nothing. The acting client reads its own inbox again (lib/inboxRefresh.ts); every other recipient sees
     *     the row on their next read.
     * Intelligence uses it on every notice (lib/db/intelNotices.ts); payouts, HR and Justice adopt it later.
     */
    signal?: 'recipients' | 'audience' | 'none';
    /** REQUIRED with signal 'audience': whom the signal names. */
    signalAudience?: NotifyAudience;
    /**
     * Send a test (`user:test_push`) alone. Accepted only for one recipient who is `callerId` (the session's member, forced by the
     * dispatcher), the SELF_TEST_TYPE type, no voice, a push and the default signal; refused on anything else before a row is
     * written. It skips the member's preferences, quiet hours and Discord (no private message), so the test always reaches the
     * device. No other caller passes it.
     */
    selfTest?: { callerId: number };
    /**
     * Also post this notice in the org's Discord channel for its kind, the title and the link only
     * (lib/db/notificationRooms.ts postNoticeToRoom, once an hour per source and kind). `group` is the permission the
     * recipient list was drawn from, one of ROOM_GROUPS (lib/notificationSpine.ts). Refused before anything is written
     * (checkRoom). A notice whose rows reached fewer than two members posts nothing.
     */
    room?: NoticeRoom;
    /**
     * An invite onto a net that lives in Discord is joined there. The bell row keeps `link`. Anything else is refused before a row
     * is written.
     */
    discordJoinHref?: string;
}

/** The only shape `discordJoinHref` takes: Discord's own channel address, two snowflakes (one rule with the bell's, lib/notificationSpine.ts). */
export { DISCORD_JOIN_HREF_RE };

/** The bell's icon key of Send a test, the one notice `selfTest` may carry. */
export const SELF_TEST_TYPE = 'system-test';

export interface NotifyResult { recipientIds: number[]; notificationIds: number[] }

/** What a device shows: the notification's title and body. */
export interface PushText { title: string; body: string }

/** postgrest serialises the row array into one request; 500 keeps it well under the gateway limit. */
const INSERT_CHUNK = 500;
/** Supabase drops an oversized broadcast SILENTLY — 200 ids per emit stays inside the payload limit. */
const EMIT_CHUNK = 200;
const PUSH_FALLBACK_BODY = 'Open the dashboard to view.';
/** The emergency message's subject word (`source`), the one source the org voice may carry. */
const EAM_SOURCE = 'eam';
/** Four weeks: the push services' own ceiling on TTL, and web-push's default. */
const PUSH_TTL_MAX_S = 2_419_200;

const isPushText = (v: unknown): v is PushText => {
    if (v === null || typeof v !== 'object') return false;
    const t = v as { title?: unknown; body?: unknown };
    return typeof t.title === 'string' && t.title.trim() !== '' && typeof t.body === 'string' && t.body.trim() !== '';
};

/**
 * The push options, refused before anything is written (a caller bug, like every notify() check).
 * Outside the org voice a push may neither say more than its row (`content`) nor ring as the
 * emergency message: the service worker keys its alarm on `data.type === 'eam'`, and an `eam-` tag
 * would replace a live emergency notification on the device.
 */
function checkPushOptions(push: NotifyInput['push'], voice: NotificationVoice | undefined): void {
    if (push === undefined || push === false) return;
    if (push === null || typeof push !== 'object') throw new Error('notify: push is false or an object');
    const { ttlSeconds, urgency, onSettled, content, data, tag } = push;
    if (ttlSeconds !== undefined && !(Number.isInteger(ttlSeconds) && ttlSeconds >= 0 && ttlSeconds <= PUSH_TTL_MAX_S)) {
        throw new Error('notify: push.ttlSeconds is whole seconds, from 0 to four weeks');
    }
    if (urgency !== undefined && !(PUSH_URGENCIES as readonly string[]).includes(urgency)) throw new Error('notify: unknown push.urgency');
    if (onSettled !== undefined && typeof onSettled !== 'function') throw new Error('notify: push.onSettled is a function');
    if (voice === 'org') {
        if (content !== undefined && typeof content !== 'function' && !isPushText(content)) throw new Error('notify: push.content needs a title and a body');
        return;
    }
    if (content !== undefined) throw new Error("notify: only the emergency message's push says more than its row (push.content needs the org voice)");
    if (data?.type === 'eam' || (typeof tag === 'string' && /^eam(?:-|$)/.test(tag))) {
        throw new Error('notify: only the emergency message rings as one (data.type or tag eam)');
    }
}

/**
 * `selfTest` is Send a test's alone (user:test_push): one recipient who is the caller, the system-test type, no voice, no
 * room, a push, the default signal, nothing excluded. Anything else is a caller bug, refused before a row is written, so no
 * other notice can borrow the way past a member's choices.
 */
function checkSelfTest(input: NotifyInput, signal: string): void {
    const callerId = input.selfTest?.callerId;
    const users = (input.to as { users?: unknown } | null)?.users;
    const one = typeof callerId === 'number' && Number.isSafeInteger(callerId) && callerId > 0
        && Array.isArray(users) && users.length === 1 && users[0] === callerId
        && Object.keys(input.to).length === 1;
    if (!one || input.type !== SELF_TEST_TYPE || input.voice !== undefined || input.room !== undefined || input.push === false
        || signal !== 'recipients' || (input.excludeUserIds?.length ?? 0) > 0) {
        throw new Error('notify: selfTest is Send a test alone (one recipient who is the caller, the system-test type, no voice, no room, a push)');
    }
}

/**
 * Who of these recipients gets the push, by their own choices. Reads the preferences once (100 a chunk) and keeps the
 * members whose kind pushes (effectivePush: a stored switch, else the default reading). A read that fails pushes to
 * NOBODY for this notice (logged; every row is already written): quieter, never louder. Never called for the org voice
 * (the emergency message: the floor reads nothing) or Send a test. The read is handed on, so quiet hours read no more.
 */
async function pushRecipientsByChoice(organizationId: string, category: NotificationCategory, recipientIds: readonly number[], type: string): Promise<{ ids: number[]; prefs: Map<number, StoredPrefs>; read: boolean }> {
    const kind = MUTABLE_CATEGORIES.find((c) => c === category);
    if (kind === undefined) {
        // The emergency category speaks only in the org voice (checked above), which never comes here: no switchable kind
        // is no push rather than a push past the member's choices.
        log.error('notify: no push sent, a notice outside the org voice has no switchable kind', { organizationId, type });
        return { ids: [], prefs: new Map(), read: false };
    }
    let prefs: Map<number, StoredPrefs>;
    try {
        prefs = await readPrefsFor(organizationId, recipientIds);
    } catch (err) {
        log.warn('notify: no push sent, the recipients\' preferences could not be read (the rows are written)', { organizationId, type, recipients: recipientIds.length, err });
        return { ids: [], prefs: new Map(), read: false };
    }
    return { ids: recipientIds.filter((id) => pushOn(prefs.get(id), kind)), prefs, read: true };
}

/**
 * The deliveries notify() starts after its rows and does not wait for, each held here from the moment notify() starts it
 * until it has run. Each ends in its own catch (logged), so none rejects; were one to, its hold still ends and nothing is
 * left unhandled (tests/noticeDeliveryRejects.test.ts).
 */
const deliveriesInFlight = new Set<Promise<unknown>>();

function holdUntilRun(delivery: Promise<unknown>): void {
    deliveriesInFlight.add(delivery);
    // Dropped on either end, and the bookkeeping itself never rejects: `finally` would pass a rejection on, unhandled.
    const drop = (): void => { deliveriesInFlight.delete(delivery); };
    void delivery.then(drop, drop);
}

/**
 * Resolves once every delivery notify() has started has run, those started meanwhile included; never rejects. notify()
 * itself never waits for them (they never delay the push or the caller): this is the one end a caller that must know they
 * ran (a test reading what reached Discord, a clean stop) waits on, never the clock.
 */
export async function noticeDeliveriesSettled(): Promise<void> {
    while (deliveriesInFlight.size > 0) await Promise.allSettled([...deliveriesInFlight]);
}

/**
 * A member's own Discord: the private messages for this notice, fire-and-forget after the push decision, handed the push's
 * own preference read (lib/db/notificationDm.ts: each member whose kind has Discord on, the title and the link only, never
 * held by quiet hours). Deferred to a later turn, so it never delays the push; a fault is logged and loses nothing. Loaded
 * here, not at the top: it reaches lib/secrets.ts, which imports the lib/db.ts barrel.
 */
function messageByDiscord(
    organizationId: string,
    category: NotificationCategory,
    notice: { title: string; link: string | null; source: string | null; type: string; joinHref: string | null },
    memberIds: readonly number[],
    prefs: ReadonlyMap<number, StoredPrefs>,
): void {
    holdUntilRun(Promise.resolve()
        .then(async () => {
            const { messageMembersByDiscord } = await import('./notificationDm.js');
            return messageMembersByDiscord(organizationId, category, notice, memberIds, prefs);
        })
        .catch((err: unknown) => {
            log.warn('notify: the Discord messages failed; the rows stand', { organizationId, type: notice.type, err: (err as { name?: string })?.name ?? 'error' });
        }));
}

/** A declared post goes out only when its rows reached at least this many members (never to one member). */
const ROOM_MIN_RECIPIENTS = 2;

/**
 * A declared post, refused before anything is written (a caller bug, like every notify() check): a room is read by people the
 * notice was not written for, so it carries only what the whole group may know. Refused: a signal other than `recipients` (who was
 * told is itself sensitive), the emergency category, a voice, words per recipient, bell only (`push: false` stays bell only), a
 * retired permission, a group outside ROOM_GROUPS, and a group that is not the one the recipients were drawn from: a `{ permission
 * }` notice posts only under that same permission, a `{ users }` notice names the list its caller drew from a group, and a notice
 * to roles, staff or command was drawn from no permission at all.
 */
function checkRoom(input: NotifyInput, signal: string): void {
    const room = input.room;
    if (room === undefined) return;
    if (room === null || typeof room !== 'object' || typeof room.group !== 'string' || !room.group.trim()) {
        throw new Error('notify: room names its group (the permission the recipients were drawn from)');
    }
    if (signal !== 'recipients') throw new Error('notify: room posts only a notice signalled to its recipients');
    if (input.category === 'emergency') throw new Error("notify: room never carries the emergency category (the emergency message has its own channel)");
    if (input.voice !== undefined) throw new Error('notify: room never carries a voice');
    if (input.perRecipient !== undefined) throw new Error('notify: room posts one title, never words per recipient');
    if (input.push === false) throw new Error('notify: room never posts a bell-only notice');
    if (isRetiredPermission(room.group)) throw new Error('notify: room group is a retired permission');
    if (!isRoomGroup(room.group)) throw new Error('notify: room group is not a permission that may post (ROOM_GROUPS)');
    const to: unknown = input.to;
    const drawnFrom = to !== null && typeof to === 'object' && Object.hasOwn(to, 'permission') ? (to as { permission: unknown }).permission : undefined;
    if (drawnFrom !== undefined) {
        if (drawnFrom !== room.group) throw new Error("notify: room group is the permission the notice is sent to (its `to`), never another");
    } else if (!(to !== null && typeof to === 'object' && Object.hasOwn(to, 'users'))) {
        throw new Error('notify: room posts only a notice sent to a permission or to members drawn from one');
    }
    if (room.category !== undefined && !isRoomCategory(room.category)) {
        throw new Error("notify: room category is a kind's channel (ROOM_CATEGORIES; never the emergency one)");
    }
}

/**
 * The declared post, fire-and-forget after the rows: the notice's own title and its link, keyed on source and kind, and
 * nothing else (never the body, the metadata or a recipient). Deferred to a later turn, so it never delays the push; a
 * post that fails, rejects or throws is logged and loses nothing (the bell has every row). The rooms module is loaded
 * here, not at the top: it reaches lib/secrets.ts, which imports the lib/db.ts barrel, which re-exports this file.
 */
function postDeclaredNotice(organizationId: string, category: NoticeRouteCategory, notice: { title: string; link: string | null; source: string | null; type: string }): void {
    holdUntilRun(Promise.resolve()
        .then(async () => {
            const { postNoticeToRoom } = await import('./notificationRooms.js');
            return postNoticeToRoom(organizationId, category, { title: notice.title, link: notice.link, source: notice.source, type: notice.type });
        })
        .catch((err: unknown) => {
            log.warn('notify: the channel post failed; the rows stand', { organizationId, type: notice.type, err });
        }));
}

/** A device text from a per-recipient render, or the row's words when the render throws or comes back blank. */
function renderPushText(render: (profile: RecipientProfile) => PushText, profile: RecipientProfile, rowText: () => PushText): PushText {
    try {
        const text = render(profile);
        if (isPushText(text)) return { title: text.title, body: text.body };
        log.warn('notify: push.content came back blank; the row text is pushed instead', { userId: profile.userId });
    } catch (err) {
        log.warn('notify: push.content threw; the row text is pushed instead', { userId: profile.userId, err });
    }
    return rowText();
}

const isDeliveryReport = (v: unknown): v is PushDeliveryReport =>
    v !== null && typeof v === 'object'
    && (v as { byUser?: unknown }).byUser instanceof Map
    && Array.isArray((v as { unreadUserIds?: unknown }).unreadUserIds);

/**
 * Run the delivery and hand the transport's report to the caller's `onSettled`, never blocking notify()
 * (it is not awaited) and never rejecting: a callback that throws is logged. The transport is called
 * synchronously, before notify() returns. A transport that threw, rejected, or answered with something
 * that is not a report is "could not tell" for every recipient, never "no device".
 */
async function settlePush(
    deliver: () => Promise<unknown>,
    recipientIds: readonly number[],
    onSettled: ((report: PushDeliveryReport) => void | Promise<void>) | undefined,
    context: { organizationId: string; type: string },
): Promise<void> {
    let report: PushDeliveryReport;
    try {
        const answer = await deliver();
        report = isDeliveryReport(answer) ? answer : { byUser: new Map(), unreadUserIds: [...recipientIds] };
    } catch (err) {
        // Best-effort transport — the rows are already written.
        log.warn('notify: the push transport failed', { ...context, err });
        report = { byUser: new Map(), unreadUserIds: [...recipientIds] };
    }
    if (!onSettled) return;
    try {
        await onSettled(report);
    } catch (err) {
        log.error('notify: push.onSettled threw', { ...context, err });
    }
}

/**
 * The service worker opens `data.url`. A view key opens the dashboard on that view; a 1c
 * address (`?view=…&request=…`) is already query params (components/layout/AddressableRecords.tsx).
 */
const pushUrlFor = (link: string | null): string =>
    link === null ? '/' : link.startsWith('?') ? '/' + link : '/?view=' + link;

/**
 * ONE id-only signal per call on the BASE channel — `{ targetUserIds }` and nothing else:
 * never a notification id, never content. Every member's socket receives it and each
 * client acts only if it is named, then refetches its self-scoped, gated subset. Chunked
 * at EMIT_CHUNK because an oversized broadcast is dropped without an error.
 */
async function emitNotificationUpdate(organizationId: string, targetUserIds: number[]): Promise<void> {
    const ids = [...new Set(targetUserIds)];
    if (ids.length === 0) return;
    if (ids.length > EMIT_CHUNK) {
        log.info('notification_update emitted in chunks', { organizationId, recipients: ids.length, chunks: Math.ceil(ids.length / EMIT_CHUNK) });
    }
    for (let i = 0; i < ids.length; i += EMIT_CHUNK) {
        await broadcastToOrg(organizationId, 'notification_update', { targetUserIds: ids.slice(i, i + EMIT_CHUNK) });
    }
}

/** Drop undefined keys so a push payload is exactly what was asked for (and stringifies the same). */
const compact = <T extends Record<string, unknown>>(o: T): T => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
    return out as T;
};

/**
 * 29d — one path in, three ways out. Writes a row per recipient, emits one id-only
 * realtime signal, and sends the web-push last and fire-and-forget (a failed push loses
 * nothing — the row is already there).
 *
 * `to` is resolved org-scoped and capped in lib/db/notificationAudience.ts; an id outside
 * the org is dropped, never written. An action carries its subject so
 * resolveNotifications() can clear every copy at once, and `metadata.recipients` — how many
 * people were told — so the centre can say "9 managers can do this · nobody has".
 * Validation throws (a caller bug); a bad `link` is dropped with a warning and the row
 * still writes (a bad link must never fail the mutation). Migration lag (isSpineLag — a
 * missing column as much as a missing table) returns empty, as createNotification always
 * has.
 *
 * `voice: 'org'` is refused unless the category is `emergency` and the source `eam`, and
 * `emergency` is refused without it. That voice never reaches a Client, its push transport is
 * set here, and only its push may carry its own words (`push.content`). The push report reaches
 * `push.onSettled` once delivery settles; notify() never waits for it.
 */
export async function notify(input: NotifyInput): Promise<NotifyResult> {
    const empty: NotifyResult = { recipientIds: [], notificationIds: [] };

    // 1. Validate — against the spine's guards, so a row can never carry a word the
    //    CHECK constraints would refuse (and the refusal would be an opaque 500).
    const { organizationId, kind, category, voice, type, title, perRecipient } = input;
    if (!organizationId) throw new Error('notify: organizationId is required');
    if (!isNotificationKind(kind)) throw new Error('notify: kind must be fyi or action');
    if (!isNotificationCategory(category)) throw new Error('notify: unknown category');
    if (voice !== undefined && !isNotificationVoice(voice)) throw new Error('notify: unknown voice');
    if (typeof type !== 'string' || !type.trim()) throw new Error('notify: type is required');
    if (typeof title !== 'string' || !title.trim()) throw new Error('notify: title is required');
    const source = input.source ?? null;
    const sourceId = input.sourceId ?? null;
    if (kind === 'action') {
        // An action needs a subject, or it is a permanent, undeletable badge item.
        if (!isNotificationSource(source) || !isNotificationSourceId(sourceId)) {
            throw new Error('notify: an action needs a subject (source + sourceId)');
        }
    } else {
        if (source !== null && !isNotificationSource(source)) throw new Error('notify: malformed source');
        if (sourceId !== null && !isNotificationSourceId(sourceId)) throw new Error('notify: malformed sourceId');
    }
    // The org voice is the emergency message's alone, and the emergency floor — the one category
    // that can never be muted — speaks only in it. The emergency message names its thread: the
    // device tag is cut from it.
    if (voice === 'org' && (category !== 'emergency' || source !== EAM_SOURCE)) {
        throw new Error("notify: the org voice is the emergency message's alone (category emergency, source eam)");
    }
    if (category === 'emergency' && voice !== 'org') throw new Error('notify: an emergency notice speaks in the org voice');
    if (voice === 'org' && sourceId === null) throw new Error('notify: the emergency message names its thread (sourceId)');
    checkPushOptions(input.push, voice);
    if (input.discordJoinHref !== undefined && !(typeof input.discordJoinHref === 'string' && DISCORD_JOIN_HREF_RE.test(input.discordJoinHref))) {
        throw new Error('notify: discordJoinHref is a Discord channel address or nothing');
    }
    const signal = input.signal ?? 'recipients';
    if (signal !== 'recipients' && signal !== 'audience' && signal !== 'none') throw new Error('notify: unknown signal');
    if (signal === 'audience' && (input.signalAudience === undefined || input.signalAudience === null)) {
        throw new Error('notify: an audience signal needs its signalAudience');
    }
    const selfTest = input.selfTest !== undefined;
    if (selfTest) checkSelfTest(input, signal);
    checkRoom(input, signal);
    let link: string | null = null;
    if (input.link != null) {
        if (isNotificationLink(input.link)) link = input.link;
        else log.warn('notify: link dropped', { type });
    }

    // 2. Audience — org-scoped, deleted_at IS NULL, deduped, capped (notificationAudience.ts). The
    //    org voice never reaches a Client, whatever list the caller built.
    let recipientIds = await resolveAudience(organizationId, input.to, { excludeClients: voice === 'org' });

    // 3. Exclusions (the actor of a self-fired event, a retained responder). Nobody left →
    //    nothing is written, emitted or pushed.
    if (input.excludeUserIds && input.excludeUserIds.length > 0) {
        const excluded = new Set(input.excludeUserIds);
        recipientIds = recipientIds.filter((id) => !excluded.has(id));
    }
    if (recipientIds.length === 0) return empty;

    // 4. One row per recipient. Rows exist individually — grouping is read-time.
    const metadata: Record<string, unknown> = { ...(input.metadata ?? {}) };
    if (kind === 'action') metadata.recipients = recipientIds.length;
    const profiles = perRecipient ? await loadRecipientProfiles(recipientIds) : null;
    const contentFor = (userId: number): { title: string; body?: string } => {
        if (!perRecipient) return { title, body: input.body };
        return perRecipient(profiles?.get(userId) ?? { userId, timezone: null, dateFormat: null });
    };
    const rows = recipientIds.map((userId) => {
        const content = contentFor(userId);
        return {
            organization_id: organizationId,
            user_id: userId,
            type,
            title: content.title,
            body: content.body ?? null,
            link,
            metadata,
            kind,
            category,
            source,
            source_id: sourceId,
            voice: voice ?? null,
        };
    });
    const notificationIds: number[] = [];
    const writtenUserIds: number[] = [];
    for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        const { data, error } = await supabase.from('notifications')
            .insert(rows.slice(i, i + INSERT_CHUNK))
            .select('id, user_id');
        if (error) {
            if (isSpineLag(error)) return empty;
            handleSupabaseError({ error, message: 'Failed to create notifications' });
        }
        for (const r of (data || []) as Array<{ id: number; user_id: number }>) {
            notificationIds.push(r.id);
            writtenUserIds.push(r.user_id);
        }
    }

    // 5. Realtime: one id-only signal, chunked. Event name unchanged (realtime parity). The caller may name the whole
    //    audience instead of the recipients, or nobody.
    if (signal === 'recipients') {
        await emitNotificationUpdate(organizationId, writtenUserIds);
    } else if (signal === 'audience') {
        let audience: number[] = [];
        try {
            audience = await resolveAudience(organizationId, input.signalAudience as NotifyAudience, { excludeClients: false });
        } catch (err) {
            log.warn('notify: signal not sent, its audience could not be read', { organizationId, type, err });
        }
        const named = new Set(audience);
        const outside = writtenUserIds.filter((id) => !named.has(id)).length;
        if (outside > 0 && audience.length > 0) log.warn('notify: recipients outside the signal audience get no signal', { organizationId, type, outside });
        await emitNotificationUpdate(organizationId, audience);
    }

    // The Discord egress rule: a declared notice (`room`, checked above) posts its own title and link in the org's
    // channel for its kind, fire-and-forget, never the body, the metadata or a recipient; fewer than two members told
    // posts nothing. The emergency message keeps its own channel path and never takes this one. A room that names its own
    // kind posts in that kind's channel (Government's owed votes: Work on the bell, Org business in the room).
    if (input.room !== undefined && category !== 'emergency' && writtenUserIds.length >= ROOM_MIN_RECIPIENTS) {
        postDeclaredNotice(organizationId, input.room.category ?? category, { title, link, source, type });
    }

    // 6. Push — last, and fire-and-forget: the row is already there. The transport is
    //    SSRF-pinned, per-send timed out, and reports what it learned to `onSettled`.
    if (input.push !== false) {
        const push = input.push ?? {};
        // The floor: the org voice (the emergency message) reads NOTHING here, no preference and no quiet hours, and
        // pushes to every recipient as before. Send a test skips the member's choices too (checkSelfTest). Every other
        // notice pushes only to the members whose kind pushes; a preference read that fails pushes to nobody. Of those, a
        // member inside quiet hours gets a hold row carrying their bell row's id instead (lib/db/notificationHolds.ts),
        // released as one summary push when the window ends.
        let pushTo: number[] = recipientIds;
        // The preference read the push made, handed on to the private messages (null: none made, or it failed).
        let choices: Map<number, StoredPrefs> | null = null;
        if (voice !== 'org' && !selfTest) {
            const chosen = await pushRecipientsByChoice(organizationId, category, recipientIds, type);
            if (chosen.read) choices = chosen.prefs;
            if (chosen.ids.length > 0) {
                const notificationIdOf = new Map<number, number>();
                writtenUserIds.forEach((userId, i) => { notificationIdOf.set(userId, notificationIds[i]); });
                try {
                    pushTo = await holdInsideQuietHours({
                        organizationId, type, memberIds: chosen.ids, prefs: chosen.prefs, notificationIdOf, profiles, nowMs: Date.now(),
                    });
                } catch (err) {
                    log.warn('notify: no push sent, quiet hours could not be read (the rows are written)', { organizationId, type, err });
                    pushTo = [];
                }
            } else {
                pushTo = [];
            }
        }
        // For the org voice (the emergency message, `sourceId` its thread) the spine sets the
        // transport, so no caller can ship it weaker — one tag per thread (a stand-down replaces
        // its own; a second thread never replaces the first), it always rings and stays, high
        // urgency, ten minutes to live, and the data the service worker rings on.
        const thread = voice === 'org' ? sourceId : null;
        const base = compact({
            tag: thread !== null ? eamPushTag(thread) : (push.tag ?? `notification-${notificationIds[0] ?? type}`),
            icon: push.icon,
            requireInteraction: thread !== null ? true : push.requireInteraction,
            renotify: thread !== null ? true : push.renotify,
            data: { ...(push.data ?? {}), ...(thread !== null ? { type: 'eam', eamId: thread } : {}), url: pushUrlFor(link) },
            // The emergency message alone is acknowledged from the notification (api/sw.ts).
            actions: thread !== null ? [{ action: EAM_PUSH_ACK_ACTION, title: EAM_PUSH_ACK_WORDS }] : undefined,
        });
        const rowText = (profile: RecipientProfile): PushText => {
            const content = perRecipient ? perRecipient(profile) : { title, body: input.body };
            return { title: content.title, body: content.body || PUSH_FALLBACK_BODY };
        };
        // Every push says what its row says, except the org voice's own `content` (checkPushOptions).
        const deviceText = push.content;
        let payload: PushPayload | PushPayloadBuilder;
        if (typeof deviceText === 'function') {
            payload = (profile: RecipientProfile) => ({ ...base, ...renderPushText(deviceText, profile, () => rowText(profile)) });
        } else if (deviceText !== undefined) {
            payload = { ...base, title: deviceText.title, body: deviceText.body };
        } else if (perRecipient) {
            payload = (profile: RecipientProfile) => ({ ...base, ...rowText(profile) });
        } else {
            payload = { ...base, title, body: input.body || PUSH_FALLBACK_BODY };
        }
        const transport = {
            ttlSeconds: thread !== null ? EAM_PUSH_TTL_S : push.ttlSeconds,
            urgency: thread !== null ? 'high' as const : push.urgency,
            // The org's own turn among the urgent sends (lib/pushTransport.ts: round-robin by lane).
            lane: organizationId,
        };
        if (pushTo.length > 0) {
            holdUntilRun(settlePush(() => deliverPush(pushTo, payload, transport), pushTo, push.onSettled, { organizationId, type }));
        }
        // A member's own Discord: one call, after the push decision, sharing its read. Only a notice signalled to its
        // recipients (a quiet signal never reaches Discord), in no voice (never the emergency message), never Send a test,
        // and only when the choices were read (a failed read sends nothing: quieter). Bell only never reaches here. Never
        // held by quiet hours: the choices decide, not the push's list.
        if (choices !== null && voice === undefined && signal === 'recipients' && !selfTest) {
            messageByDiscord(organizationId, category, { title, link, source, type, joinHref: input.discordJoinHref ?? null }, writtenUserIds, choices);
        }
    }

    // 7. Done.
    return { recipientIds, notificationIds };
}

export interface ResolveInput {
    organizationId: string;
    source: string;
    /** Omitted ⇒ EVERY open action of that source in the org — allowed ONLY with scope 'group' and a system resolver (a module reset). */
    sourceId?: string;
    resolvedBy: ResolvedBy;
    scope: 'group' | 'self';
    /** REQUIRED when scope === 'self': the one recipient whose row resolves. */
    userId?: number;
    /**
     * One subject can carry MORE than one kind of owed work: a request's filed triage and the
     * crew asks written against it ride the same source / sourceId, and a completing act does
     * not always settle both (a triage earns the filed work; only a terminal close withdraws
     * an ask). `types` narrows the statement to those row types; `excludeTypes` leaves them
     * standing. Mutually exclusive, both optional; neither ⇒ every open action of the
     * subject, as before. Server-chosen words only — never a client value.
     */
    types?: readonly string[];
    excludeTypes?: readonly string[];
    /**
     * What the one id-only signal names. The `notification_update` rides the base channel every member's socket
     * joins (Clients included), so a signal that names the rows a resolve CLOSED tells every socket who had not
     * acted yet, and so who had: a vote's end would name every member who did not vote. Server-chosen, never a
     * client value. 'resolved' (the default): the recipients of the rows this call resolved. 'none': nothing. The
     * caller's own client reads its inbox again (a voter's own cast). 'audience': every recipient of an action row
     * on this subject under the call's type filter, resolved or not
     *     (scope self: the named recipient, whatever resolved). That is the set the subject's opening notify named, so
     *     the signal is the same whoever had acted. Needs a sourceId. A read that fails sends nothing (logged): never
     *     the resolved set in its place.
     */
    signal?: 'resolved' | 'none' | 'audience';
    /**
     * With signal 'audience' only: name this audience (a permission's WHOLE audience, as the opening notify's
     * `signalAudience` did) instead of the subject's recipients. The recipients of a cleared-only or asker-excluded opening
     * are themselves a statement (who is cleared, who asked); a permission's audience says nothing. A read that fails sends
     * nothing (logged).
     */
    signalAudience?: NotifyAudience;
    /**
     * Scope 'self' only: the row is stamped resolved at the time it was OWED (its own created_at), never this call's moment. A
     * voter's own cast resolves their owed vote (government/notices.ts resolveOwnVote), and a cast's moment is what a secret
     * ballot no longer keeps: the inbox row must not keep it beside the ballot either.
     */
    stampOwedTime?: boolean;
}

/** A voter's own owed rows on one subject: a handful (one, unless a notify was repeated). */
const OWN_ROWS_CAP = 50;

/** One subject's action rows, at most this many: a vote's audience is at most MAX_RECIPIENTS a notify. */
const AUDIENCE_SIGNAL_CAP = 20_000;

/** Every recipient of an action row on this subject (resolved or not), under the call's type filter. Exact; throws. */
async function subjectAudience(organizationId: string, source: string, sourceId: string, types: string[] | undefined, excludeTypes: string[] | undefined): Promise<number[]> {
    const rows = await readExactly<{ id: number; user_id: number }>("the subject's recipients", AUDIENCE_SIGNAL_CAP,
        () => {
            let q = supabase.from('notifications').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).eq('source', source).eq('source_id', sourceId).eq('kind', 'action');
            if (types !== undefined) q = q.in('type', types);
            if (excludeTypes !== undefined) q = q.not('type', 'in', `(${excludeTypes.join(',')})`);
            return q;
        },
        (from, to) => {
            let q = supabase.from('notifications').select('id, user_id')
                .eq('organization_id', organizationId).eq('source', source).eq('source_id', sourceId).eq('kind', 'action');
            if (types !== undefined) q = q.in('type', types);
            if (excludeTypes !== undefined) q = q.not('type', 'in', `(${excludeTypes.join(',')})`);
            return q.order('id', { ascending: true }).range(from, to);
        });
    return rows.map((r) => r.user_id);
}

/** A row `type` a resolve may name: the shape every writer uses (a lower-case word — `crew_ask`, `new-request`). Guards the PostgREST list. */
const RESOLVE_TYPE_RE = /^[a-z][a-z0-9_-]{0,63}$/;

function typeFilter(label: 'types' | 'excludeTypes', list: readonly string[] | undefined): string[] | undefined {
    if (list === undefined) return undefined;
    if (!Array.isArray(list) || list.length === 0) throw new Error(`resolveNotifications: ${label} must name at least one type`);
    const distinct = [...new Set(list)];
    if (distinct.some((t) => typeof t !== 'string' || !RESOLVE_TYPE_RE.test(t))) throw new Error(`resolveNotifications: malformed ${label}`);
    return distinct;
}

/**
 * 29b — one statement, matching every open action row for that subject across every inbox, or —
 * scope 'self' — only the named recipient's copy. Server-internal: called from the completing
 * mutation's response path, never dispatchable. Org-scoped; only OPEN ACTION rows are touched,
 * so an fyi or an already-resolved row can never be re-stamped. Emits the resolved rows'
 * `targetUserIds` so every inbox refetches and shows the fade. Rows resolved. Never throws on a
 * not-yet-migrated table or column (isSpineLag → 0).
 */
export async function resolveNotifications(input: ResolveInput): Promise<number> {
    const { organizationId, source, sourceId, resolvedBy, scope, userId } = input;
    if (!organizationId) throw new Error('resolveNotifications: organizationId is required');
    if (!isNotificationSource(source)) throw new Error('resolveNotifications: malformed source');
    if (sourceId !== undefined && !isNotificationSourceId(sourceId)) throw new Error('resolveNotifications: malformed sourceId');
    if (scope !== 'group' && scope !== 'self') throw new Error('resolveNotifications: scope must be group or self');
    const selfUserId = scope === 'self' ? userId : undefined;
    if (scope === 'self' && !(typeof selfUserId === 'number' && Number.isInteger(selfUserId) && selfUserId > 0)) {
        throw new Error('resolveNotifications: scope self needs the recipient userId');
    }
    // Resolving EVERY open action of a source is a module reset: group scope and a system
    // resolver with a reason — a member's completing act always names one subject.
    if (sourceId === undefined && (scope !== 'group' || resolvedBy?.by !== 'system')) {
        throw new Error('resolveNotifications: resolving a whole source needs scope group and a system resolver');
    }
    if (input.types !== undefined && input.excludeTypes !== undefined) {
        throw new Error('resolveNotifications: types and excludeTypes are mutually exclusive');
    }
    const signal = input.signal ?? 'resolved';
    if (signal !== 'resolved' && signal !== 'none' && signal !== 'audience') throw new Error('resolveNotifications: unknown signal');
    if (signal === 'audience' && sourceId === undefined) throw new Error('resolveNotifications: an audience signal needs one subject');
    if (input.signalAudience !== undefined && signal !== 'audience') throw new Error('resolveNotifications: a signalAudience needs signal audience');
    const types = typeFilter('types', input.types);
    const excludeTypes = typeFilter('excludeTypes', input.excludeTypes);
    const resolvedByText = formatResolvedBy(resolvedBy);
    if (input.stampOwedTime === true && selfUserId === undefined) throw new Error('resolveNotifications: stampOwedTime needs scope self');
    if (input.stampOwedTime === true) {
        const rows = await resolveAtOwedTime(organizationId, source, sourceId, selfUserId as number, types, excludeTypes, resolvedByText);
        if (signal === 'resolved') await emitNotificationUpdate(organizationId, rows.map((r) => r.user_id));
        else if (signal === 'audience') await emitNotificationUpdate(organizationId, [selfUserId as number]);
        return rows.length;
    }

    let query = supabase.from('notifications')
        .update({ resolved_at: new Date().toISOString(), resolved_by: resolvedByText })
        .eq('organization_id', organizationId)
        .eq('source', source)
        .eq('kind', 'action')
        .is('resolved_at', null);
    if (sourceId !== undefined) query = query.eq('source_id', sourceId);
    if (selfUserId !== undefined) query = query.eq('user_id', selfUserId);
    if (types !== undefined) query = query.in('type', types);
    if (excludeTypes !== undefined) query = query.not('type', 'in', `(${excludeTypes.join(',')})`);
    const { data, error } = await query.select('id, user_id');
    if (error) {
        if (isSpineLag(error)) return 0;
        handleSupabaseError({ error, message: 'Failed to resolve notifications' });
    }
    const rows = (data || []) as Array<{ id: number; user_id: number }>;
    if (signal === 'resolved') {
        await emitNotificationUpdate(organizationId, rows.map((r) => r.user_id));
    } else if (signal === 'audience') {
        let audience: number[] = [];
        try {
            audience = input.signalAudience !== undefined
                ? await resolveAudience(organizationId, input.signalAudience, { excludeClients: false })
                : selfUserId !== undefined ? [selfUserId] : await subjectAudience(organizationId, source, sourceId as string, types, excludeTypes);
        } catch (err) {
            log.warn("resolve signal not sent: the subject's recipients could not be read", { organizationId, source, err });
        }
        await emitNotificationUpdate(organizationId, audience);
    }
    return rows.length;
}

/**
 * One recipient's open action rows, each stamped resolved at its own created_at (stampOwedTime): read, then written by id while
 * still open, so a row resolved meanwhile is never stamped again. A row whose time cannot be read is stamped at the start of
 * its UTC day. Rows resolved.
 */
async function resolveAtOwedTime(
    organizationId: string, source: string, sourceId: string | undefined, userId: number,
    types: string[] | undefined, excludeTypes: string[] | undefined, resolvedByText: string,
): Promise<Array<{ id: number; user_id: number }>> {
    let read = supabase.from('notifications').select('id, created_at')
        .eq('organization_id', organizationId)
        .eq('source', source)
        .eq('kind', 'action')
        .eq('user_id', userId)
        .is('resolved_at', null);
    if (sourceId !== undefined) read = read.eq('source_id', sourceId);
    if (types !== undefined) read = read.in('type', types);
    if (excludeTypes !== undefined) read = read.not('type', 'in', `(${excludeTypes.join(',')})`);
    const { data: open, error: readErr } = await read.order('id', { ascending: true }).limit(OWN_ROWS_CAP);
    if (readErr) {
        if (isSpineLag(readErr)) return [];
        handleSupabaseError({ error: readErr, message: 'Failed to resolve notifications' });
    }
    const byTime = new Map<string, number[]>();
    for (const r of (open ?? []) as Array<{ id: number; created_at: string | null }>) {
        // The row's own time exactly as the database wrote it (its microseconds kept: an ISO round trip cut them, so
        // resolved_at landed up to 999 microseconds before created_at); the day stamp only when it is missing or unreadable.
        const at = typeof r.created_at === 'string' && r.created_at !== '' && Number.isFinite(Date.parse(r.created_at))
            ? r.created_at
            : new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000).toISOString();
        byTime.set(at, [...(byTime.get(at) ?? []), r.id]);
    }
    const resolved: Array<{ id: number; user_id: number }> = [];
    for (const [at, ids] of byTime) {
        const { data, error } = await supabase.from('notifications')
            .update({ resolved_at: at, resolved_by: resolvedByText })
            .eq('organization_id', organizationId)
            .in('id', ids)
            .is('resolved_at', null)
            .select('id, user_id');
        if (error) {
            if (isSpineLag(error)) return resolved;
            handleSupabaseError({ error, message: 'Failed to resolve notifications' });
        }
        resolved.push(...((data ?? []) as Array<{ id: number; user_id: number }>));
    }
    return resolved;
}

/**
 * KEPT: the single-recipient helper the older sites call. Now a thin wrapper over notify()
 * — it writes its row through the same path (org-scoped audience, id-only signal, push
 * last) and returns that row mapped, or null when nothing was written (a recipient outside
 * the org, or migration lag). CONTRACT: `input` must carry only NON-SENSITIVE summary
 * content + a deep-link — never clearance-gated detail (it seeds a durable row AND rides a
 * push payload).
 */
export async function createNotification(
    organizationId: string,
    userId: number,
    input: CreateNotificationInput,
): Promise<PersistentNotification | null> {
    if (!organizationId) throw new Error('createNotification: organizationId is required');
    if (!userId || userId <= 0) throw new Error('createNotification: userId is required');
    if (!input?.type || !input?.title) throw new Error('createNotification: type and title are required');
    const { notificationIds } = await notify({
        organizationId,
        to: { users: [userId] },
        kind: input.kind ?? 'fyi',
        category: input.category ?? 'about_me',
        source: input.source,
        sourceId: input.sourceId,
        type: input.type,
        title: input.title,
        body: input.body,
        link: input.link ?? null,
        metadata: input.metadata,
        voice: input.voice,
    });
    const id = notificationIds[0];
    if (id === undefined) return null;
    const { data, error } = await supabase.from('notifications')
        .select(NOTIFICATION_COLS)
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('id', id)
        .maybeSingle();
    if (error) {
        if (error.code === '42P01') return null;
        handleSupabaseError({ error, message: 'Failed to create notification' });
    }
    // A row this fresh has no resolver — no decorator round-trip.
    return data ? toNotification(data as NotificationRow) : null;
}

/**
 * Assert every id belongs to (org, user); throw SecurityDenial on any foreign id (BOLA).
 * Deliberately NOT .limit()-ed: the result set is already bounded by ids.length
 * (callers cap that at MAX_MARK_READ_IDS), and a truncating limit here would
 * turn owned rows into phantom "foreign" ids and deny a legitimate call.
 */
async function assertNotificationsOwned(organizationId: string, userId: number, ids: number[]): Promise<void> {
    const { data, error } = await supabase.from('notifications')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .in('id', ids);
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to validate notifications' });
    const owned = new Set((data || []).map((r: { id: number }) => r.id));
    const foreign = ids.filter((id) => !owned.has(id));
    if (foreign.length > 0) {
        throw new SecurityDenial('One or more notifications do not belong to this user.', {
            auditEvent: 'authz.cross_user.denied',
            fields: { organizationId, userId, count: foreign.length },
        });
    }
}

/** Mark specific notifications read. Asserts ownership first. Returns rows updated. */
export async function markNotificationsRead(
    organizationId: string,
    userId: number,
    notificationIds: number[],
): Promise<number> {
    if (!organizationId) throw new Error('markNotificationsRead: organizationId is required');
    if (!userId || userId <= 0) throw new Error('markNotificationsRead: userId is required');
    const ids = (notificationIds || []).filter((id) => Number.isInteger(id) && id > 0);
    if (ids.length === 0) return 0;
    // Bound the client-supplied id list — it drives two .in() queries whose cost
    // and URI length scale with it. Fail loudly rather than truncating: a silent
    // slice would leave notifications unread with no signal.
    if (ids.length > MAX_MARK_READ_IDS) {
        throw new Error(`Too many notifications in one request (max ${MAX_MARK_READ_IDS}). Mark them in batches, or use mark-all-read.`);
    }
    await assertNotificationsOwned(organizationId, userId, ids);
    const { data, error } = await supabase.from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .in('id', ids)
        .is('read_at', null)
        .select('id');
    if (error) handleSupabaseError({ error, message: 'Failed to mark notifications read' });
    return (data || []).length;
}

/** Mark every unread notification for (org, user) read. Returns rows updated. */
export async function markAllNotificationsRead(organizationId: string, userId: number): Promise<number> {
    if (!organizationId) throw new Error('markAllNotificationsRead: organizationId is required');
    if (!userId || userId <= 0) throw new Error('markAllNotificationsRead: userId is required');
    const { data, error } = await supabase.from('notifications')
        .update({ read_at: new Date().toISOString() })
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .is('read_at', null)
        .select('id');
    if (error && error.code !== '42P01') handleSupabaseError({ error, message: 'Failed to mark all notifications read' });
    return (data || []).length;
}

/**
 * Clear read: hide every notice of (org, user) that is READ and a notice (`kind = 'fyi'`) and not cleared yet. An action
 * row, owed or done, is never taken: owed work clears only when somebody does it (resolveNotifications), and a done row
 * goes by its own Remove or the retention sweep. hidden, never deleted. One WHERE, no id list; the count is the
 * statement's own (`count: 'exact'`, no rows returned), null when the server did not say. Something hidden, or a count not
 * said, sends the member's other tabs one id-only `notification_update`; nothing hidden sends nothing.
 */
export async function clearReadNotifications(organizationId: string, userId: number): Promise<number | null> {
    if (!organizationId) throw new Error('clearReadNotifications: organizationId is required');
    if (!Number.isInteger(userId) || userId <= 0) throw new Error('clearReadNotifications: userId is required');
    const { count, error } = await supabase.from('notifications')
        .update({ resolved_at: new Date().toISOString(), resolved_by: formatResolvedBy({ by: 'system', reason: CLEARED_REASON }) }, { count: 'exact' })
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('kind', 'fyi')
        .not('read_at', 'is', null)
        .is('resolved_at', null);
    if (error) handleSupabaseError({ error, message: 'Failed to clear read notifications' });
    const cleared = typeof count === 'number' ? count : null;
    if (cleared !== 0) await emitNotificationUpdate(organizationId, [userId]);
    return cleared;
}

/**
 * Delete one notification, scoped to (org, user) so a foreign id no-ops without leaking.
 * An UNRESOLVED ACTION row cannot be deleted — it is owed work and clears when somebody
 * does it. That refusal is a plain Error (the member's own row, not an authz event)
 * carrying OPEN_ACTION_DELETE_REFUSAL verbatim so the UI says the same thing. A missing
 * / foreign row still no-ops silently (unchanged).
 */
export async function deleteNotification(organizationId: string, userId: number, notificationId: number): Promise<void> {
    if (!organizationId) throw new Error('deleteNotification: organizationId is required');
    if (!userId || userId <= 0) throw new Error('deleteNotification: userId is required');
    if (!Number.isInteger(notificationId) || notificationId <= 0) throw new Error('deleteNotification: valid notificationId is required');
    const { data: row, error: readError } = await supabase.from('notifications')
        .select('id, kind, resolved_at')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('id', notificationId)
        .maybeSingle();
    if (readError && readError.code !== '42P01') handleSupabaseError({ error: readError, message: 'Failed to delete notification' });
    if (!row) return;
    const target = row as { id: number; kind: string; resolved_at: string | null };
    if (target.kind === 'action' && target.resolved_at === null) throw new Error(OPEN_ACTION_DELETE_REFUSAL);
    const { error } = await supabase.from('notifications')
        .delete()
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('id', notificationId);
    if (error) handleSupabaseError({ error, message: 'Failed to delete notification' });
}

/**
 * Retention sweep: everything READ OR RESOLVED is deleted at `days` (default
 * NOTIFICATION_RETENTION_DAYS = 180). An OPEN action is never selected; owed work does
 * not expire because nobody did it. A notification is a pointer; the record it points at
 * is permanent and lives in its module. The UI only ever surfaces the latest 100 per
 * recipient (getUserNotifications MAX_LIST), so anything this old is already
 * unreachable. Platform-wide (all orgs/users): this is a server-side maintenance job,
 * NOT a user action, so it is intentionally not org/user scoped. Works in bounded steps:
 * a page of the OLDEST matching ids, then a delete of exactly those ids in <=500-id
 * chunks — postgrest serialises .in() into the request URI, so a whole-batch delete of
 * thousands of ids would overflow the gateway limit (HTTP 414) and silently no-op (same
 * reason deduplicateIntelReports chunks at 500). The delete repeats the retention
 * predicate, so it can only ever remove a row the select was allowed to pick.
 *
 * The loop ends on an EMPTY page — never a short one. A page that deletes nothing (a
 * failed or empty delete) also ends the run, so it can never spin on the same rows.
 * Never throws — returns the rows deleted, in total and per org.
 */
export async function pruneOldNotificationsByOrg(days = NOTIFICATION_RETENTION_DAYS): Promise<{ total: number; byOrg: Record<string, number> }> {
    const PAGE = 500;
    const DELETE_CHUNK = 500;
    const MAX_PAGES = 5000; // runaway backstop: 5000 * 500 = 2.5M rows/run
    // An fyi row, or an action somebody resolved. An open action (kind =
    // action AND resolved_at IS NULL) never matches this filter.
    const RETAINABLE = 'kind.eq.fyi,resolved_at.not.is.null';
    let total = 0;
    const byOrg: Record<string, number> = {};
    try {
        // Inside the try so a bad `days` (NaN → new Date(NaN).toISOString() throws)
        // is caught and returns 0 rather than escaping the "never throws" contract.
        const cutoff = new Date(Date.now() - Math.max(days, 1) * 86_400_000).toISOString();
        for (let i = 0; i < MAX_PAGES; i++) {
            const { data, error } = await supabase.from('notifications')
                .select('id, organization_id')
                .lt('created_at', cutoff)
                .or(RETAINABLE)
                .order('created_at', { ascending: true })
                .order('id', { ascending: true })
                .limit(PAGE);
            if (error) {
                if (error.code !== '42P01') log.warn('pruneOldNotifications select failed', { code: error.code });
                break;
            }
            const rows = (data as Array<{ id: number; organization_id: string }> | null) ?? [];
            if (rows.length === 0) break;
            let deleted = 0;
            let failed = false;
            for (let j = 0; j < rows.length; j += DELETE_CHUNK) {
                const chunk = rows.slice(j, j + DELETE_CHUNK);
                const { data: gone, error: delErr } = await supabase.from('notifications')
                    .delete()
                    .in('id', chunk.map((r) => r.id))
                    .lt('created_at', cutoff)
                    .or(RETAINABLE)
                    .select('id, organization_id');
                if (delErr) { log.warn('pruneOldNotifications delete failed', { code: delErr.code }); failed = true; break; }
                for (const r of (gone as Array<{ id: number; organization_id: string }> | null) ?? []) {
                    deleted += 1;
                    byOrg[r.organization_id] = (byOrg[r.organization_id] || 0) + 1;
                }
            }
            total += deleted;
            if (failed) break;
            if (deleted === 0) {
                log.warn('pruneOldNotifications made no progress; stopping', { page: rows.length });
                break;
            }
        }
    } catch (e) {
        log.warn('pruneOldNotifications threw', { err: e });
    }
    // A count, not contents — ids and org ids only.
    log.info('pruneOldNotifications swept', { total, byOrg });
    return { total, byOrg };
}

/** The retention sweep's total (see pruneOldNotificationsByOrg). */
export async function pruneOldNotifications(days = NOTIFICATION_RETENTION_DAYS): Promise<number> {
    return (await pruneOldNotificationsByOrg(days)).total;
}
