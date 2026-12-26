// =============================================================================
// leases, attributed orders, all-stations calls, the dock's inbox, and a closed net's room.
// =============================================================================
// Three tables, server-only.
//   - comms_voice_leases who is on which nets right now. The dock reports its set (radio:lease) every 30
//     s and on each change. Never a last-seen time, never exported, never read by an uplift step
//     (lib/db/uplift/context.ts).
//   - comms_moves one row per member an order names: moved / asked / invited, open until answered,
//     withdrawn by a newer order or lapsed by the sweep.
//   - comms_net_calls an all-stations call pinned on its net for two hours.
//
// What is ENFORCED is not here: the minter's floor (lib/radio.ts) authorises every room before anything in
// this file writes it, and decides who may order or call. This file writes only what it is handed,
// org-scoped, from explicit columns, and tells the members through notify(): an ask is owed work whose
// resolve paths are all here or in the sweep — the member's answer (answerMove), a newer order (createMoves,
// system:withdrawn) and the lapse (lib/db/sweeps/comms.ts, system:expired) — plus createMoves' re-read once
// its bell rows are written, for an ask any of those closed before its row existed (settleClosedAsks). Every
// bell row is generic and links `radio` (the dock); the dock's card names the actor, read when shown.
//
// Every export fails closed on a missing org. No realtime event: the bell's own `notification_update` is
// the dock's signal to re-read its inbox (no new event, realtimeChannelParity).
// =============================================================================

import { randomUUID } from 'node:crypto';
import { supabase } from './common.js';
import { notify, resolveNotifications } from './notifications.js';
import { toCommsMoveCard, toNetCallCard } from './mappers.js';
import type { Tables } from './rows.js';
import { chunksOf } from './exactReads.js';
import { RenderableDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import * as livekitRooms from '../livekitRooms.js';
import { assertPublicLiveKitUrl } from '../ssrfGuard.js';
import { readCarrierConfig, redactCarrierError } from '../carrierConfig.js';
import type { ResolvedBy } from '../notificationSpine.js';
import { readMembersInDiscordVoice } from './commsDiscord.js';
import { logComms } from './commsLog.js';
import { discordChannelOfRoom, roomForDiscord } from '../commsNets.js';
import {
    COMMS_FORMER_MEMBER, COMMS_VOICE_LIMITS, MOVE_INVITE_PUSH_TTL_S, MOVE_TTL_MS, NET_CALL_PIN_MS, RADIO_LINK,
    isCanonicalRoom, isMoveRoom, isCommsMoveAnswer, isCommsMoveOutcome, isCommsMoveState, moveOutcome, moveStateAfterAnswer,
    netNameSnapshot, type VoiceLeaseSet,
} from '../commsVoice.js';
import type {
    CommsAnswerMoveResult, CommsCallResult, CommsMoveOutcome, CommsMoveState, VoiceInbox, VoiceListen,
} from '../../types.js';

const log = baseLog.child({ module: 'db.commsVoice' });

/** The notification spine's subject words for an order and a call (module nouns, never free text). */
export const COMMS_MOVE_SOURCE = 'comms_move';
export const COMMS_CALL_SOURCE = 'comms_call';

/** Said when an order cannot be answered any more: answered, lapsed, withdrawn, someone else's or gone — ONE answer. */
export const MOVE_GONE_WORDS = 'That order isn\'t open any more.';
/** Said when an answer does not fit the order (an ask is never undone; a move is never declined). */
export const MOVE_ANSWER_UNFIT_WORDS = 'That answer doesn\'t fit this order.';
/** A read behind an order, a call or the inbox failed: said, never an empty answer. */
export const VOICE_UNREADABLE_WORDS = 'MyRSI couldn\'t read the radio just now. Try again.';

/** A lease row as the dock's set is rebuilt from it. */
type LeaseRow = Pick<Tables<'comms_voice_leases'>, 'room' | 'listen'>;

const MOVE_CARD_SELECT = 'id, outcome, room, net_name, actor_id, from_room, reason, created_at, expires_at';
const CALL_CARD_SELECT = 'id, room, net_name, sender_id, body, created_at, expires_at';
const NAME_SELECT = 'id, name, display_name, deleted_at';

/** A page of a net's members (keyset on user_id), and the most one call reaches (notify()'s own cap). */
const NET_PAGE = 500;
const NET_MEMBERS_MAX = 2_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
/** users.id is a Postgres integer: an id past it names nobody, and a read naming it is refused whole (22003). */
const USER_ID_MAX = 2_147_483_647;
const isUserId = (v: unknown): v is number => isPositiveInt(v) && v <= USER_ID_MAX;

function requireOrg(organizationId: string, fn: string): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
}

// ---------------------------------------------------------------------------
// Leases (radio:lease / radio:lease_end; lib/radio.ts leaseVoice authorises first)
// ---------------------------------------------------------------------------

/**
 * The member's LIVE lease (rows not yet past `expires_at`) as the dock's set, or null when they hold
 * none. A set that comes back after a gap is authorised again. Throws on a failed read.
 */
export async function readLiveLeaseSet(organizationId: string, userId: number, nowMs: number = Date.now()): Promise<VoiceLeaseSet | null> {
    requireOrg(organizationId, 'readLiveLeaseSet');
    const { data, error } = await supabase.from('comms_voice_leases')
        .select('room, listen')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .gt('expires_at', new Date(nowMs).toISOString())
        .order('room', { ascending: true })
        .limit(COMMS_VOICE_LIMITS.netsMax + 1);
    if (error) {
        log.warn('voice lease read failed', { organizationId, code: error.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    const rows = (data ?? []) as LeaseRow[];
    if (rows.length === 0) return null;
    const talk = rows.find(r => r.listen === 'talk')?.room ?? null;
    return { talk, monitors: rows.filter(r => r.listen === 'monitor').map(r => r.room) };
}

/**
 * A renewal: the member's live rows get `expiresAt`, only those on `rooms` when it is given (a room the renewal judged lost
 * is never renewed). How many rows it renewed (0 when they had lapsed).
 */
export async function renewLeases(organizationId: string, userId: number, expiresAt: string, nowMs: number = Date.now(), rooms?: readonly string[]): Promise<number> {
    requireOrg(organizationId, 'renewLeases');
    let write = supabase.from('comms_voice_leases')
        .update({ expires_at: expiresAt })
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .gt('expires_at', new Date(nowMs).toISOString());
    if (rooms) write = write.in('room', [...rooms]);
    const { data, error } = await write.select('room');
    if (error) {
        log.warn('voice lease renewal failed', { organizationId, code: error.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    return (data ?? []).length;
}

/**
 * A changed set, ALREADY AUTHORISED by the caller (lib/radio.ts): the member's rows in this org are
 * replaced by one row per room — one `talk` at most (016's comms_voice_leases_one_talk refuses a second)
 * and up to three `monitor`.
 */
export async function replaceLeases(organizationId: string, userId: number, set: VoiceLeaseSet, expiresAt: string): Promise<void> {
    requireOrg(organizationId, 'replaceLeases');
    const rows: Array<{ user_id: number; organization_id: string; room: string; listen: VoiceListen; expires_at: string }> = [
        ...(set.talk === null ? [] : [{ user_id: userId, organization_id: organizationId, room: set.talk, listen: 'talk' as const, expires_at: expiresAt }]),
        ...set.monitors.map(room => ({ user_id: userId, organization_id: organizationId, room, listen: 'monitor' as const, expires_at: expiresAt })),
    ];
    const { error: delError } = await supabase.from('comms_voice_leases')
        .delete()
        .eq('organization_id', organizationId)
        .eq('user_id', userId);
    if (delError) {
        log.warn('voice lease replace (delete) failed', { organizationId, code: delError.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    if (rows.length === 0) return;
    const { error } = await supabase.from('comms_voice_leases').insert(rows);
    if (error) {
        log.warn('voice lease replace (insert) failed', { organizationId, code: error.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
}

/** The member's lease ends: every row of theirs in this org goes. Idempotent. */
export async function endLeases(organizationId: string, userId: number): Promise<void> {
    requireOrg(organizationId, 'endLeases');
    const { error } = await supabase.from('comms_voice_leases')
        .delete()
        .eq('organization_id', organizationId)
        .eq('user_id', userId);
    if (error) {
        log.warn('voice lease end failed', { organizationId, code: error.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
}

/** The lease rows one member's cut reads, lapsed included: a dock holds four, and a set is replaced whole. */
const MEMBER_LEASE_ROWS_MAX = 20;

/**
 * The member's lease rows in this org, LAPSED ones too (a cut judges every row they hold), with each one's expiry (the platform
 * sign-out spares a member holding a row written after its watermark). Throws on a failed read.
 */
export async function readLeaseRowsOf(organizationId: string, userId: number): Promise<Array<{ room: string; listen: VoiceListen; expires_at: string }>> {
    requireOrg(organizationId, 'readLeaseRowsOf');
    const { data, error } = await supabase.from('comms_voice_leases')
        .select('room, listen, expires_at')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .order('room', { ascending: true })
        .limit(MEMBER_LEASE_ROWS_MAX);
    if (error) {
        log.warn('voice lease rows read failed', { organizationId, code: error.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    return (data ?? []) as Array<{ room: string; listen: VoiceListen; expires_at: string }>;
}

/**
 * The member's rows on these rooms go (and only those, so what they still hold keeps talking). Returns the rows that
 * went, so the caller can tell whether the talk net was among them. Throws on a failed write.
 */
export async function endLeasesOn(organizationId: string, userId: number, rooms: readonly string[]): Promise<Array<{ room: string; listen: VoiceListen }>> {
    requireOrg(organizationId, 'endLeasesOn');
    if (rooms.length === 0) return [];
    const { data, error } = await supabase.from('comms_voice_leases')
        .delete()
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .in('room', [...rooms])
        .select('room, listen');
    if (error) {
        log.warn('voice lease rows could not be ended', { organizationId, code: error.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    return (data ?? []) as Array<{ room: string; listen: VoiceListen }>;
}

/** The lease rows one page of leaseOrgsAfter reads. */
const LEASE_ORGS_PAGE = 500;

/**
 * The orgs holding a lease row (lapsed included) after `after`, in id order, from one read of up to LEASE_ORGS_PAGE rows: the one
 * deliberately cross-org read here, for the operator's acts that end every session on the platform (lib/commsCut.ts
 * endEveryVoice). It names orgs only. One org's rows can fill a page; the next page starts after the last org this one names, so
 * every read moves on by at least one org. Empty: none after `after`. Throws on a failed read.
 */
export async function leaseOrgsAfter(after: string | null): Promise<string[]> {
    let read = supabase.from('comms_voice_leases').select('organization_id');
    if (after !== null) read = read.gt('organization_id', after);
    const { data, error } = await read.order('organization_id', { ascending: true }).limit(LEASE_ORGS_PAGE);
    if (error) {
        log.warn('orgs holding voice leases read failed', { code: error.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    const orgs: string[] = [];
    for (const row of (data ?? []) as Array<Pick<Tables<'comms_voice_leases'>, 'organization_id'>>) {
        if (orgs[orgs.length - 1] !== row.organization_id) orgs.push(row.organization_id);
    }
    return orgs;
}

/** leaseHoldersIn stops once it has read this many holders: an answer this long or longer may have been cut short. */
export const LEASE_HOLDERS_MAX = NET_MEMBERS_MAX;

/**
 * Everyone with a lease row in this org, on one room when it is named, lapsed included, keyset-paged, until LEASE_HOLDERS_MAX are read.
 * Throws on a failed read.
 */
export async function leaseHoldersIn(organizationId: string, room?: string): Promise<number[]> {
    requireOrg(organizationId, 'leaseHoldersIn');
    const ids = new Set<number>();
    let after = 0;
    while (ids.size < NET_MEMBERS_MAX) {
        let read = supabase.from('comms_voice_leases')
            .select('user_id')
            .eq('organization_id', organizationId)
            .gt('user_id', after);
        if (room !== undefined) read = read.eq('room', room);
        const { data, error } = await read.order('user_id', { ascending: true }).limit(NET_PAGE);
        if (error) {
            log.warn('voice lease holders read failed', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        const rows = (data ?? []) as Array<Pick<Tables<'comms_voice_leases'>, 'user_id'>>;
        if (rows.length === 0) break;
        for (const r of rows) ids.add(r.user_id);
        after = rows[rows.length - 1].user_id;
    }
    // A read stopped at its bound says so: any holder after it was not read.
    if (ids.size >= NET_MEMBERS_MAX) log.warn('voice lease holders read stopped at its bound', { organizationId, holders: ids.size });
    return [...ids];
}

/** Of `userIds`, the rooms each holds a LIVE lease on in this org (`user id:room`). Throws on a failed read. */
export async function liveLeaseKeysOf(organizationId: string, userIds: readonly number[], nowMs: number): Promise<Set<string>> {
    requireOrg(organizationId, 'liveLeaseKeysOf');
    const out = new Set<string>();
    const nowIso = new Date(nowMs).toISOString();
    for (const chunk of chunksOf([...new Set(userIds)])) {
        const { data, error } = await supabase.from('comms_voice_leases')
            .select('user_id, room')
            .eq('organization_id', organizationId)
            .in('user_id', chunk)
            .gt('expires_at', nowIso)
            .order('user_id', { ascending: true })
            .limit(chunk.length * COMMS_VOICE_LIMITS.netsMax);
        if (error) {
            log.warn('voice live leases read failed', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        for (const r of (data ?? []) as Array<Pick<Tables<'comms_voice_leases'>, 'user_id' | 'room'>>) out.add(`${r.user_id}:${r.room}`);
    }
    return out;
}

/**
 * Of `userIds`, those with a row in this org, removed members too: the only ones a net check may judge. An id past users.id's range
 * is nobody and is never sent.
 */
export async function membersOfOrg(organizationId: string, userIds: readonly number[]): Promise<Set<number>> {
    requireOrg(organizationId, 'membersOfOrg');
    const out = new Set<number>();
    for (const chunk of chunksOf([...new Set(userIds.filter(isUserId))])) {
        const { data, error } = await supabase.from('users')
            .select('id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) {
            log.warn('comms: members read for a net check failed', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        for (const r of (data ?? []) as Array<Pick<Tables<'users'>, 'id'>>) out.add(r.id);
    }
    return out;
}

/**
 * When each of `userIds` (members of this org, removed ones too) last had every session ended (`users.tokens_valid_from`, stamped by a
 * sign-out, a revoke, a removal or a ban), as ms; a member with none is absent. The minute pass takes out a join LiveKit timed at or
 * before it (lib/commsCut.ts). Throws on a failed read.
 */
export async function sessionEndsOf(organizationId: string, userIds: readonly number[]): Promise<Map<number, number>> {
    requireOrg(organizationId, 'sessionEndsOf');
    const out = new Map<number, number>();
    for (const chunk of chunksOf([...new Set(userIds.filter(isUserId))])) {
        const { data, error } = await supabase.from('users')
            .select('id, tokens_valid_from')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) {
            log.warn('comms: session ends read for a net check failed', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        for (const r of (data ?? []) as Array<Pick<Tables<'users'>, 'id' | 'tokens_valid_from'>>) {
            const ms = typeof r.tokens_valid_from === 'string' ? Date.parse(r.tokens_valid_from) : Number.NaN;
            if (Number.isFinite(ms)) out.set(r.id, ms);
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Orders (comms:move; lib/radio.ts moveMembers decides who may be ordered)
// ---------------------------------------------------------------------------

/** The units of `userIds` in this org (removed members left out): member id → unit id or null. */
export async function unitsOfMembers(organizationId: string, userIds: readonly number[]): Promise<Map<number, number | null>> {
    requireOrg(organizationId, 'unitsOfMembers');
    const out = new Map<number, number | null>();
    const ids = [...new Set(userIds.filter(isPositiveInt))];
    for (const chunk of chunksOf(ids)) {
        const { data, error } = await supabase.from('users')
            .select('id, unit_id')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .is('deleted_at', null)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) {
            log.warn('comms: member units read failed', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        for (const r of (data ?? []) as Array<Pick<Tables<'users'>, 'id' | 'unit_id'>>) out.set(r.id, r.unit_id ?? null);
    }
    return out;
}

/** Who among `userIds` holds a live lease in this org, and their talk room (an order's `from_room`). */
async function liveVoiceOf(organizationId: string, userIds: readonly number[], nowIso: string): Promise<Map<number, string | null>> {
    const out = new Map<number, string | null>();
    for (const chunk of chunksOf(userIds)) {
        const { data, error } = await supabase.from('comms_voice_leases')
            .select('user_id, room, listen')
            .eq('organization_id', organizationId)
            .in('user_id', chunk)
            .gt('expires_at', nowIso)
            .order('user_id', { ascending: true })
            .limit(chunk.length * COMMS_VOICE_LIMITS.netsMax);
        if (error) {
            log.warn('comms: lease read for an order failed', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        for (const r of (data ?? []) as Array<Pick<Tables<'comms_voice_leases'>, 'user_id' | 'room' | 'listen'>>) {
            if (r.listen === 'talk') out.set(r.user_id, r.room);
            else if (!out.has(r.user_id)) out.set(r.user_id, null);
        }
    }
    return out;
}

/**
 * Who among `userIds` is on duty: a live shift (`ended_at IS NULL AND ends_at > now`) in an org whose duty
 * mode is not off (lib/duty.ts dutyModeOf — only `off` is off). A failed read throws: an order is never
 * sent on a guess about who is on duty.
 */
async function onDutyOf(organizationId: string, userIds: readonly number[], nowIso: string): Promise<Set<number>> {
    const { data: mode, error: modeError } = await supabase.from('settings')
        .select('value->>dutyMode')
        .eq('organization_id', organizationId)
        .eq('key', 'brandingConfig')
        .maybeSingle();
    if (modeError) {
        log.warn('comms: duty mode read failed', { organizationId, code: modeError.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    if ((mode as { dutyMode?: unknown } | null)?.dutyMode === 'off') return new Set();
    const out = new Set<number>();
    for (const chunk of chunksOf(userIds)) {
        const { data, error } = await supabase.from('duty_shifts')
            .select('user_id')
            .eq('organization_id', organizationId)
            .in('user_id', chunk)
            .is('ended_at', null)
            .gt('ends_at', nowIso)
            .order('user_id', { ascending: true })
            .limit(chunk.length * 2);
        if (error) {
            log.warn('comms: duty read for an order failed', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        for (const r of (data ?? []) as Array<Pick<Tables<'duty_shifts'>, 'user_id'>>) out.add(r.user_id);
    }
    return out;
}

/**
 * Who among `userIds` the Discord worker sees in a bound voice channel of this org: on voice there, and that channel's room as the
 * order's `from_room`. A failed read throws: an order is never sent on a guess about who is where.
 */
async function discordVoiceOf(organizationId: string, userIds: readonly number[]): Promise<Map<number, string | null>> {
    try {
        const seen = await readMembersInDiscordVoice(organizationId, userIds);
        return new Map([...seen].map(([userId, at]) => [userId, roomForDiscord(at.channelId)]));
    } catch (e) {
        log.warn('comms: the Discord voice read for an order failed', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        throw new Error(VOICE_UNREADABLE_WORDS, { cause: e });
    }
}

/** One member's order, as written. */
export interface CreatedMove {
    moveId: string;
    outcome: CommsMoveOutcome;
    expiresAt: string;
}

/** An order the caller has already authorised: every member passed the floor for `room`, as themselves. */
export interface MoveOrder {
    actorId: number;
    /** A canonical `radio-` room, server-derived. */
    room: string;
    /** The net's name now (snapshotted to 016's bound here). */
    netName: string;
    /** Already normalised (lib/commsVoice.ts normaliseMoveReason). */
    reason: string | null;
    targetUserIds: readonly number[];
    /** An order onto a Discord voice net (`room` a `discord-voice-` room). Who is "on voice" is the worker's reading. */
    carrier?: 'livekit' | 'discord';
    /**
     * Carries out the `moved` members at once (Discord's PATCH), after the rows are written and before anyone is told. Answers the
     * members it could not move, which become `invited`. A throw withdraws the whole order and stands as the order's answer.
     */
    deliver?: (movedUserIds: readonly number[]) => Promise<number[]>;
    /**
     * A Discord voice net's own address (`https://discord.com/channels/<guild>/<channel>`). An invite's private message (the member's
     * own switch) carries it, so the member joins in Discord; its bell row says so instead of pointing at the radio.
     */
    joinHref?: string;
}

/** A Discord net's invite: joined in Discord, never from the dock. */
export const DISCORD_INVITE_BODY = 'Join it in Discord.';

/** The bell row an order writes (generic, a link to the dock; the actor is named only on the dock's card). */
const MOVE_NOTICES: Readonly<Record<CommsMoveOutcome, { kind: 'fyi' | 'action'; title: (net: string) => string; body: string; push: boolean }>> = {
    moved: { kind: 'fyi', title: (net) => `You were moved to ${net}`, body: 'Open the radio to see it.', push: false },
    asked: { kind: 'action', title: (net) => `You're asked to join ${net}`, body: 'Answer it in the radio.', push: false },
    invited: { kind: 'fyi', title: (net) => `You're invited to ${net}`, body: 'Open the radio to join.', push: true },
};

/**
 * Write an order and tell each member. Per member, the honest outcome from what the server reads now
 * (lib/commsVoice.ts moveOutcome): a live lease and a live shift ⇒ `moved` (open 2 min, the dock switches
 * after its 3 s undo), a live lease off duty ⇒ `asked` (10 min, owed work), no live lease ⇒ `invited` (30
 * min, the only one that pushes). `from_room` is their talk room. A newer order WITHDRAWS an older open one
 * for the same member (an ask's bell row resolves `system:withdrawn`). A failed read or write throws before
 * anyone is told; a failed bell row is logged, never undoes the order.
 */
export async function createMoves(organizationId: string, order: MoveOrder, nowMs: number = Date.now()): Promise<Map<number, CreatedMove>> {
    requireOrg(organizationId, 'createMoves');
    const targets = [...new Set(order.targetUserIds.filter(isPositiveInt))];
    const created = new Map<number, CreatedMove>();
    if (targets.length === 0) return created;
    const discord = order.carrier === 'discord';
    const roomOk = discord ? discordChannelOfRoom(order.room) !== null : isCanonicalRoom(order.room);
    if (!roomOk || !isPositiveInt(order.actorId)) throw new Error('createMoves: an authorised room and actor are required');

    const nowIso = new Date(nowMs).toISOString();
    const [voice, onDuty] = await Promise.all([
        discord ? discordVoiceOf(organizationId, targets) : liveVoiceOf(organizationId, targets, nowIso),
        onDutyOf(organizationId, targets, nowIso),
    ]);
    const batchId = randomUUID();
    const netName = netNameSnapshot(order.netName);
    const rows = targets.map((targetUserId) => {
        // A Discord order asks as LiveKit's does (on Discord voice and off duty). The dock shows the ask (getVoiceInbox) and an accept
        // moves them in Discord (answerMove), so the owed work has its answer.
        const outcome = moveOutcome({ onVoice: voice.has(targetUserId), onDuty: onDuty.has(targetUserId) });
        return {
            organization_id: organizationId,
            batch_id: batchId,
            actor_id: order.actorId,
            target_user_id: targetUserId,
            room: order.room,
            net_name: netName,
            from_room: voice.get(targetUserId) ?? null,
            reason: order.reason,
            outcome,
            state: 'open',
            created_at: nowIso,
            expires_at: new Date(nowMs + MOVE_TTL_MS[outcome]).toISOString(),
        };
    });
    const { data, error } = await supabase.from('comms_moves').insert(rows).select('id, target_user_id, outcome, expires_at');
    if (error) {
        log.warn('comms: an order could not be written', { organizationId, code: error.code });
        throw new Error('The order couldn\'t be saved. Try again.');
    }
    for (const r of (data ?? []) as Array<Pick<Tables<'comms_moves'>, 'id' | 'target_user_id' | 'outcome' | 'expires_at'>>) {
        if (!isCommsMoveOutcome(r.outcome)) continue;
        created.set(r.target_user_id, { moveId: r.id, outcome: r.outcome, expiresAt: r.expires_at });
    }

    if (order.deliver) await deliverMoved(organizationId, batchId, created, order.deliver, nowMs);

    await withdrawOlderOrders(organizationId, targets, nowIso);

    // One line per member the order names, as it stands after Discord's delivery. Never fails the order.
    await logComms(organizationId, [...created].map(([targetUserId, m]) => ({
        kind: m.outcome, room: order.room, netName, actorId: order.actorId, subjectId: targetUserId, fromRoom: voice.get(targetUserId) ?? null,
    })), nowMs);

    for (const [targetUserId, move] of created) {
        const notice = MOVE_NOTICES[move.outcome];
        try {
            await notify({
                organizationId,
                to: { users: [targetUserId] },
                kind: notice.kind,
                category: 'ops_duty',
                source: COMMS_MOVE_SOURCE,
                sourceId: move.moveId,
                type: COMMS_MOVE_SOURCE,
                title: notice.title(netName),
                // A Discord net's invite is joined in Discord: the dock draws no Discord invite (getVoiceInbox shows an ask only).
                body: discord && move.outcome === 'invited' ? DISCORD_INVITE_BODY : notice.body,
                link: RADIO_LINK,
                push: notice.push ? { tag: `comms-move-${move.moveId}`, ttlSeconds: MOVE_INVITE_PUSH_TTL_S } : false,
                // ...so the DM carries the channel's address, and the bell row does too: opening it opens the channel
                // (lib/notificationSpine.ts discordJoinHrefOf), never a dock with nothing in it.
                ...(discord && move.outcome === 'invited' && order.joinHref !== undefined
                    ? { discordJoinHref: order.joinHref, metadata: { discordJoinHref: order.joinHref } }
                    : {}),
            });
        } catch (e) {
            log.warn('comms: an order\'s bell row was not written', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        }
    }

    // Each ask's bell row was written AFTER its order, member by member, which takes seconds for a large order.
    // Whatever closed an ask in that window (a newer order's withdrawal, the member's answer from an inbox read,
    // the lapse) ran its resolve before the row existed and found nothing. Re-read the asks now that every row is
    // written: those already closed are resolved here, by what closed them. Anything that closes one later runs
    // its own resolve after its row exists.
    await settleClosedAsks(organizationId, [...created.values()].filter(m => m.outcome === 'asked').map(m => m.moveId));
    return created;
}

/**
 * The `moved` members carried out by `deliver` before anyone is told. Those it could not move are `invited` instead (the bell and the
 * link, honestly: they were not moved). A throw (Discord refusing the bot the permission) withdraws the whole batch, so no order of it
 * stands and nobody is told, and the throw is the answer.
 */
async function deliverMoved(
    organizationId: string,
    batchId: string,
    created: Map<number, CreatedMove>,
    deliver: (movedUserIds: readonly number[]) => Promise<number[]>,
    nowMs: number,
): Promise<void> {
    const moved = [...created].filter(([, m]) => m.outcome === 'moved').map(([userId]) => userId);
    if (moved.length === 0) return;
    let missed: number[];
    try {
        missed = await deliver(moved);
    } catch (e) {
        const { error } = await supabase.from('comms_moves').update({ state: 'withdrawn', answered_at: new Date(nowMs).toISOString() })
            .eq('organization_id', organizationId).eq('batch_id', batchId).eq('state', 'open');
        if (error) log.warn('comms: a refused order could not be withdrawn', { organizationId, code: error.code });
        throw e;
    }
    const invitedUntil = new Date(nowMs + MOVE_TTL_MS.invited).toISOString();
    for (const userId of missed) {
        const m = created.get(userId);
        if (!m || m.outcome !== 'moved') continue;
        const { error } = await supabase.from('comms_moves').update({ outcome: 'invited', expires_at: invitedUntil })
            .eq('organization_id', organizationId).eq('id', m.moveId).eq('state', 'open');
        if (error) {
            log.warn('comms: an order Discord did not carry out stayed moved', { organizationId, code: error.code });
            continue;
        }
        created.set(userId, { moveId: m.moveId, outcome: 'invited', expiresAt: invitedUntil });
    }
}

/** How an ask's bell row resolves, by what closed its order: the member's answer, a newer order, the lapse. */
function askResolution(state: CommsMoveState, targetUserId: number):
    | { resolvedBy: ResolvedBy; scope: 'self'; userId: number }
    | { resolvedBy: ResolvedBy; scope: 'group' }
    | null {
    switch (state) {
        case 'accepted':
        case 'declined':
            return { resolvedBy: { by: 'user', userId: targetUserId }, scope: 'self', userId: targetUserId };
        case 'withdrawn':
            return { resolvedBy: { by: 'system', reason: 'withdrawn' }, scope: 'group' };
        case 'lapsed':
            return { resolvedBy: { by: 'system', reason: 'expired' }, scope: 'group' };
        default:
            return null;
    }
}

/**
 * Resolve one ask's bell row. A resolve that fails never fails or stops what closed the order (the answer, the
 * withdrawal or the lapse already happened): it is logged, and the caller goes on (the owed-work convention,
 * tests/owedWorkResolve.test.ts).
 */
async function resolveAsk(organizationId: string, moveId: string, state: CommsMoveState, targetUserId: number): Promise<void> {
    const how = askResolution(state, targetUserId);
    if (how === null) return;
    try {
        await resolveNotifications({ organizationId, source: COMMS_MOVE_SOURCE, sourceId: moveId, ...how });
    } catch (e) {
        log.warn('comms: an ask\'s bell row could not be resolved', { organizationId, state, kind: e instanceof Error ? e.name : typeof e });
    }
}

/** The asks among `askIds` that are no longer open, resolved by what closed them (see createMoves). Never throws. */
async function settleClosedAsks(organizationId: string, askIds: readonly string[]): Promise<void> {
    if (askIds.length === 0) return;
    try {
        for (const chunk of chunksOf(askIds)) {
            const { data, error } = await supabase.from('comms_moves')
                .select('id, target_user_id, state')
                .eq('organization_id', organizationId)
                .in('id', [...chunk])
                .neq('state', 'open')
                .order('id', { ascending: true })
                .limit(chunk.length);
            if (error) {
                log.warn('comms: closed asks could not be re-read', { organizationId, code: error.code });
                return;
            }
            for (const r of (data ?? []) as Array<Pick<Tables<'comms_moves'>, 'id' | 'target_user_id' | 'state'>>) {
                if (isCommsMoveState(r.state)) await resolveAsk(organizationId, r.id, r.state, r.target_user_id);
            }
        }
    } catch (e) {
        log.warn('comms: settling closed asks threw', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

/**
 * An order written at `nowIso` withdraws every OLDER open order for the same members (strictly older, so
 * two orders sent in the same instant both stand rather than each withdrawing the other). An ask withdrawn
 * this way is resolved `system:withdrawn` in its member's inbox, each on its own (one failed resolve never
 * leaves the rest open). Best-effort: the new order is already written, and a failure here leaves the
 * older one to lapse on its own.
 */
async function withdrawOlderOrders(organizationId: string, targets: readonly number[], nowIso: string): Promise<void> {
    try {
        const { data, error } = await supabase.from('comms_moves')
            .update({ state: 'withdrawn', answered_at: nowIso })
            .eq('organization_id', organizationId)
            .in('target_user_id', [...targets])
            .eq('state', 'open')
            .lt('created_at', nowIso)
            .select('id, outcome, target_user_id, room, net_name, actor_id');
        if (error) {
            log.warn('comms: older orders could not be withdrawn', { organizationId, code: error.code });
            return;
        }
        const withdrawn = (data ?? []) as Array<Pick<Tables<'comms_moves'>, 'id' | 'outcome' | 'target_user_id' | 'room' | 'net_name' | 'actor_id'>>;
        for (const r of withdrawn) {
            if (r.outcome === 'asked') await resolveAsk(organizationId, r.id, 'withdrawn', r.target_user_id);
        }
        // Each older order a newer one withdrew is a line.
        await logComms(organizationId, withdrawn.map((r) => ({
            kind: 'withdrawn' as const, room: r.room, netName: r.net_name, actorId: r.actor_id, subjectId: r.target_user_id,
        })), Date.parse(nowIso));
    } catch (e) {
        log.warn('comms: withdrawing older orders threw', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

/** The one refusal an answer gets for an order that is not the caller's to answer now (no oracle). */
function moveGone(organizationId: string, userId: number, reason: string): RenderableDenial {
    return new RenderableDenial(MOVE_GONE_WORDS, {
        auditEvent: 'authz.radio.answer.refused',
        outcome: 'refused',
        clientCode: 'MOVE_GONE',
        httpStatus: 404,
        fields: { organizationId, userId, reason },
    });
}

/**
 * radio:answer_move — the member answers THEIR OWN order (`userId` is dispatcher-forced): it must be
 * theirs, in this org, open and unexpired; anything else — another member's, another org's, missing,
 * answered, withdrawn, lapsed — is ONE refusal (404 MOVE_GONE). The answer must fit the outcome (016's
 * comms_moves_state_fits_outcome: only a move is undone, a move is never declined). An ask's bell row is
 * resolved for the member.
 */
export async function answerMove(
    organizationId: string, userId: number, moveId: unknown, answer: unknown, nowMs: number = Date.now(),
): Promise<CommsAnswerMoveResult> {
    requireOrg(organizationId, 'answerMove');
    if (!isPositiveInt(userId)) throw new Error('answerMove: a member id is required');
    if (typeof moveId !== 'string' || !UUID_RE.test(moveId) || !isCommsMoveAnswer(answer)) throw new Error(MOVE_ANSWER_UNFIT_WORDS);
    const id = moveId.toLowerCase();
    const nowIso = new Date(nowMs).toISOString();
    const { data: row, error } = await supabase.from('comms_moves')
        .select('id, outcome, state, expires_at, room, net_name, actor_id')
        .eq('organization_id', organizationId)
        .eq('id', id)
        .eq('target_user_id', userId)
        .maybeSingle();
    if (error) {
        log.warn('comms: an order could not be read for its answer', { organizationId, code: error.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    const r = row as Pick<Tables<'comms_moves'>, 'id' | 'outcome' | 'state' | 'expires_at' | 'room' | 'net_name' | 'actor_id'> | null;
    if (!r) throw moveGone(organizationId, userId, 'not_theirs');
    if (r.state !== 'open' || !(Date.parse(r.expires_at) > nowMs)) throw moveGone(organizationId, userId, 'closed');
    if (!isCommsMoveOutcome(r.outcome)) throw moveGone(organizationId, userId, 'unreadable');
    const next: CommsMoveState | null = moveStateAfterAnswer(r.outcome, answer);
    if (next === null) throw new Error(MOVE_ANSWER_UNFIT_WORDS);
    // Accepting an order onto a Discord net is judged again before anything is written, as the order was (lib/radio.ts
    // moveOntoDiscord); a standing net of this org, the member's own hear rule now, the worker seeing the guild.
    const discord = next === 'accepted' ? await discordAcceptOf(organizationId, userId, r.room) : null;
    // Security stage 3: accepting an order onto a LiveKit net is judged on the floor first, as the mint will judge it.
    if (next === 'accepted' && discord === null) await assertStillHolds(organizationId, userId, r.room);

    const { data: claimed, error: claimError } = await supabase.from('comms_moves')
        .update({ state: next, answered_at: nowIso })
        .eq('organization_id', organizationId)
        .eq('id', id)
        .eq('target_user_id', userId)
        .eq('state', 'open')
        .gt('expires_at', nowIso)
        .select('id, state');
    if (claimError) {
        log.warn('comms: an answer could not be written', { organizationId, code: claimError.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    if (!claimed || claimed.length !== 1) throw moveGone(organizationId, userId, 'raced');
    // The answer is written: a resolve that fails is logged, never the member's error (resolveAsk).
    if (r.outcome === 'asked') await resolveAsk(organizationId, id, next, userId);
    // The answer is a line (accepted, declined or undone). Never fails the answer.
    if (next !== 'open') await logComms(organizationId, { kind: next, room: r.room, netName: r.net_name, actorId: r.actor_id, subjectId: userId }, nowMs);
    const state = (claimed[0] as { state?: unknown }).state;
    const answered: CommsAnswerMoveResult = { state: isCommsMoveState(state) ? state : next };
    if (discord === null) return answered;
    // Accepted: still in Discord voice, the bot moves them now; anyone else (out of voice, or Discord would not) gets the link to join.
    let moved = false;
    try {
        moved = (await discord.deliver([userId])).length === 0;
    } catch (e) {
        log.warn('comms: Discord did not carry out an accepted order', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
    return moved ? { ...answered, movedInDiscord: true } : { ...answered, joinHref: discord.joinHref };
}

/**
 * An accepted LiveKit order's floor: the member must still hold the net, judged by lib/radio.ts judgeRoom (the floor a mint runs,
 * every read strict). A net they have lost since the order is the one refusal (MOVE_GONE) and nothing is written or logged; a floor
 * nobody could read is the voice's unreadable words, also with nothing written. Loaded on use (lib/radio.ts reads this module).
 */
async function assertStillHolds(organizationId: string, userId: number, room: string): Promise<void> {
    const { judgeRoom } = await import('../radio.js');
    const verdict = await judgeRoom(organizationId, userId, room);
    if (verdict === 'lost') throw moveGone(organizationId, userId, 'cannot_hear');
    if (verdict !== 'holds') throw new Error(VOICE_UNREADABLE_WORDS);
}

/**
 * An accepted order's Discord half, or null for a LiveKit order: the net must still be a standing Discord voice net of this org that the
 * member hears now (their own hearableNets), else the one refusal (MOVE_GONE, nothing written); the worker must see the guild, else
 * Discord's own words and nothing written. Loaded on use: the bot's half reaches lib/discord.ts.
 */
async function discordAcceptOf(organizationId: string, userId: number, room: string): Promise<{ deliver: (ids: readonly number[]) => Promise<number[]>; joinHref: string } | null> {
    const channel = discordChannelOfRoom(room);
    if (channel === null) return null;
    const bot = await import('../commsBot/moves.js');
    const net = await bot.resolveDiscordNet(organizationId, channel);
    if (net === null || net.scope !== 'standing' || !(await bot.hearsDiscordNet(organizationId, userId, net.key))) {
        throw moveGone(organizationId, userId, 'cannot_hear');
    }
    const sight = await bot.discordMoveSight(organizationId);
    if (!sight.seen || sight.guildId === null) throw new Error(bot.DISCORD_MOVE_WORDS.unseen);
    return { deliver: bot.discordDeliver(organizationId, sight.guildId, channel), joinHref: `https://discord.com/channels/${sight.guildId}/${channel}` };
}

// ---------------------------------------------------------------------------
// All-stations calls (comms:call_reach / comms:call; lib/radio.ts decides who may call)
// ---------------------------------------------------------------------------

/** How many of THIS org's members hold a live lease on `room` (talking or listening), `excludeUserId` left out. */
export async function countOnNet(organizationId: string, room: string, excludeUserId: number, nowMs: number = Date.now()): Promise<number> {
    requireOrg(organizationId, 'countOnNet');
    const { count, error } = await supabase.from('comms_voice_leases')
        .select('user_id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('room', room)
        .gt('expires_at', new Date(nowMs).toISOString())
        .neq('user_id', excludeUserId);
    if (error || typeof count !== 'number') {
        log.warn('comms: reach count failed', { organizationId, code: error?.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    return count;
}

/** THIS org's members on `room` now, `excludeUserId` left out: keyset pages to an empty page, at most NET_MEMBERS_MAX. */
async function membersOnNet(organizationId: string, room: string, excludeUserId: number, nowIso: string): Promise<number[]> {
    const ids: number[] = [];
    let after = 0;
    while (ids.length < NET_MEMBERS_MAX) {
        const { data, error } = await supabase.from('comms_voice_leases')
            .select('user_id')
            .eq('organization_id', organizationId)
            .eq('room', room)
            .gt('expires_at', nowIso)
            .neq('user_id', excludeUserId)
            .gt('user_id', after)
            .order('user_id', { ascending: true })
            .limit(NET_PAGE);
        if (error) {
            log.warn('comms: a call\'s recipients could not be read', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        const rows = (data ?? []) as Array<Pick<Tables<'comms_voice_leases'>, 'user_id'>>;
        if (rows.length === 0) break;
        for (const r of rows) ids.push(r.user_id);
        after = rows[rows.length - 1].user_id;
    }
    if (ids.length >= NET_MEMBERS_MAX) log.warn('comms: a call reached its recipient cap', { organizationId, cap: NET_MEMBERS_MAX });
    return [...new Set(ids)].slice(0, NET_MEMBERS_MAX);
}

/**
 * Write an all-stations call, pinned on `room` for two hours, and tell this org's members on the net (a
 * live lease) — the sender left out. `reached` is how many that was, frozen. The body is already
 * normalised (lib/commsVoice.ts normaliseCallBody). A failed bell row is logged; the call stands.
 */
export async function createNetCall(
    organizationId: string,
    call: { senderId: number; room: string; netName: string; body: string },
    nowMs: number = Date.now(),
): Promise<CommsCallResult> {
    requireOrg(organizationId, 'createNetCall');
    if (!isCanonicalRoom(call.room) || !isPositiveInt(call.senderId)) throw new Error('createNetCall: an authorised room and sender are required');
    const nowIso = new Date(nowMs).toISOString();
    const recipients = await membersOnNet(organizationId, call.room, call.senderId, nowIso);
    const netName = netNameSnapshot(call.netName);
    const { data, error } = await supabase.from('comms_net_calls')
        .insert({
            organization_id: organizationId,
            room: call.room,
            net_name: netName,
            sender_id: call.senderId,
            body: call.body,
            reached: recipients.length,
            created_at: nowIso,
            expires_at: new Date(nowMs + NET_CALL_PIN_MS).toISOString(),
        })
        .select('id')
        .single();
    if (error || !data) {
        log.warn('comms: a call could not be written', { organizationId, code: error?.code });
        throw new Error('The call couldn\'t be sent. Try again.');
    }
    const callId = String((data as { id: unknown }).id);
    if (recipients.length > 0) {
        try {
            await notify({
                organizationId,
                to: { users: recipients },
                kind: 'fyi',
                category: 'ops_duty',
                source: COMMS_CALL_SOURCE,
                sourceId: callId,
                type: COMMS_CALL_SOURCE,
                title: `All stations on ${netName}`,
                body: 'Open the radio to read it.',
                link: RADIO_LINK,
                push: false,
            });
        } catch (e) {
            log.warn('comms: a call\'s bell rows were not written', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        }
    }
    return { callId, reached: recipients.length };
}

// ---------------------------------------------------------------------------
// The dock's inbox (subset `voice_inbox`)
// ---------------------------------------------------------------------------

/** Members' names, read when shown: display name, else name; a removed member has none. */
async function namesOf(organizationId: string, ids: readonly (number | null)[]): Promise<Map<number, string>> {
    const wanted = [...new Set(ids.filter(isPositiveInt))].sort((a, b) => a - b);
    const out = new Map<number, string>();
    for (const chunk of chunksOf(wanted)) {
        const { data, error } = await supabase.from('users')
            .select(NAME_SELECT)
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) {
            log.warn('comms: names could not be read', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        for (const r of (data ?? []) as Array<Pick<Tables<'users'>, 'id' | 'name' | 'display_name' | 'deleted_at'>>) {
            if (r.deleted_at) continue;
            const shown = (typeof r.display_name === 'string' && r.display_name.trim()) || (typeof r.name === 'string' && r.name.trim()) || '';
            if (shown) out.set(r.id, shown);
        }
    }
    return out;
}

/**
 * subset `voice_inbox` — the viewer's OWN open orders (open, unexpired, newest first, at most 20) and the
 * live calls pinned on the rooms of their own live lease (at most 20). Self-scoped by the server: the
 * viewer is the authed caller and nothing in the request names anyone else. Names are read now; a
 * departed actor or sender reads COMMS_FORMER_MEMBER. Any failed read throws.
 */
export async function getVoiceInbox(organizationId: string, viewer: { id: number }, nowMs: number = Date.now()): Promise<VoiceInbox> {
    requireOrg(organizationId, 'getVoiceInbox');
    if (!viewer || !isPositiveInt(viewer.id)) throw new Error('getVoiceInbox: a viewer is required');
    const nowIso = new Date(nowMs).toISOString();
    const [movesRes, leasesRes] = await Promise.all([
        supabase.from('comms_moves')
            .select(MOVE_CARD_SELECT)
            .eq('organization_id', organizationId)
            .eq('target_user_id', viewer.id)
            .eq('state', 'open')
            .gt('expires_at', nowIso)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(COMMS_VOICE_LIMITS.inboxMax),
        supabase.from('comms_voice_leases')
            .select('room')
            .eq('organization_id', organizationId)
            .eq('user_id', viewer.id)
            .gt('expires_at', nowIso)
            .order('room', { ascending: true })
            .limit(COMMS_VOICE_LIMITS.netsMax),
    ]);
    if (movesRes.error || leasesRes.error) {
        log.warn('comms: the inbox could not be read', { organizationId, code: (movesRes.error ?? leasesRes.error)?.code });
        throw new Error(VOICE_UNREADABLE_WORDS);
    }
    type MoveRow = Pick<Tables<'comms_moves'>, 'id' | 'outcome' | 'room' | 'net_name' | 'actor_id' | 'from_room' | 'reason' | 'created_at' | 'expires_at'>;
    type CallRow = Pick<Tables<'comms_net_calls'>, 'id' | 'room' | 'net_name' | 'sender_id' | 'body' | 'created_at' | 'expires_at'>;
    // The dock's orders are LiveKit's, but for a Discord ask (below): any other Discord order (a move or an invite onto a discord-voice-
    // room) is told by its bell row alone and never shown here, so it cannot make the dock refuse the whole inbox (lib/commsVoice.ts
    // parseVoiceInbox). A member holds at most one open order (a newer one withdraws it), so this drop after the cap hides nothing else.
    // An ASK onto a Discord net is the one Discord order shown, because its answer is the member's (accepting moves them in Discord,
    // answerMove); lib/commsVoice.ts parseVoiceInbox takes exactly that shape.
    const moves = ((movesRes.data ?? []) as MoveRow[]).filter(m => isCommsMoveOutcome(m.outcome) && (
        (isMoveRoom(m.room) && (m.from_room === null || isCanonicalRoom(m.from_room)))
        || (m.outcome === 'asked' && discordChannelOfRoom(m.room) !== null && (m.from_room === null || discordChannelOfRoom(m.from_room) !== null))));
    const rooms = [...new Set(((leasesRes.data ?? []) as LeaseRow[]).map(l => l.room))];
    let calls: CallRow[] = [];
    if (rooms.length > 0) {
        const { data, error } = await supabase.from('comms_net_calls')
            .select(CALL_CARD_SELECT)
            .eq('organization_id', organizationId)
            .in('room', rooms)
            .gt('expires_at', nowIso)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(COMMS_VOICE_LIMITS.inboxMax);
        if (error) {
            log.warn('comms: the pinned calls could not be read', { organizationId, code: error.code });
            throw new Error(VOICE_UNREADABLE_WORDS);
        }
        calls = (data ?? []) as CallRow[];
    }
    const names = await namesOf(organizationId, [...moves.map(m => m.actor_id), ...calls.map(c => c.sender_id)]);
    const nameOf = (id: number | null) => (id !== null && names.get(id)) || COMMS_FORMER_MEMBER;
    return {
        moves: moves.map(m => toCommsMoveCard(m, nameOf(m.actor_id))),
        calls: calls.map(c => toNetCallCard(c, nameOf(c.sender_id))),
    };
}

// ---------------------------------------------------------------------------
// Eviction: a net closes with its subject
// ---------------------------------------------------------------------------

/**
 * A request's net closes when the request closes, an operation's when it concludes. Called AFTER the
 * org-scoped status write matched (lib/db/requests.ts updateRequestStatus, lib/db/ops.ts
 * onOperationConcluded), never awaited by them, and it NEVER throws: the leases on that room in this org
 * are deleted (a dock that reports the room again is authorised again, and refused), then LiveKit's
 * DeleteRoom (best-effort, logged) disconnects whoever is still in it. An allied guest's lease sits in
 * their own org and lapses when their dock drops the room.
 */
export async function closeNetRoom(organizationId: string, room: string): Promise<void> {
    try {
        if (!organizationId || !isCanonicalRoom(room)) {
            log.warn('comms: a room close was skipped', { organizationId: organizationId || null });
            return;
        }
        const { error } = await supabase.from('comms_voice_leases')
            .delete()
            .eq('organization_id', organizationId)
            .eq('room', room);
        if (error) log.warn('comms: the closed net\'s leases could not be deleted', { organizationId, code: error.code });
        const config = await readCarrierConfig(organizationId, 'livekit');
        if (config.state !== 'configured') return;
        const url = assertPublicLiveKitUrl(config.url);
        await livekitRooms.deleteRoom(url, config.apiKey, config.apiSecret, room, { hostOrgId: organizationId });
    } catch (e) {
        // A room already gone is the outcome we wanted.
        if ((e as { status?: unknown } | null)?.status === 404) return;
        log.warn('comms: closing a net\'s room failed', { organizationId: organizationId || null, err: redactCarrierError(e) });
    }
}
