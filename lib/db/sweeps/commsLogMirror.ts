// =============================================================================
// The comms_log_mirror job, every minute (its closing half every five).
// =============================================================================
// Two halves, each independent, nothing here throws:
//   1. Sessions close. A session open with no line for 15 minutes closes once nobody is on its net (a live lease on a LiveKit
//      room, a worker row in a Discord channel); a read that fails keeps it open. Claim-first on `closed_at IS NULL`. A backstop:
//      run at most once per five-minute window, so a quiet session closes up to five minutes later than its 15 minutes.
//   2. The mirror, off until the org names `discordConfig.commsLogChannelId` and while its bot is on: an OPERATION's net session only
//      (a standing net, a unit's or a request's never, so `client_on` stays in the app), and never a classified operation (a clearance
//      or a marker, `operationIsRestricted`, which fails closed), a PIN operation (`is_special`), a draft, or a joint one (`is_joint`, or
//      an ally on it): only an operation a plain member reads in full, and only while the org's Operations is on (a switch that cannot
//      be read is off). Judged when a run picks the session and again right before each post or edit, so an operation made PIN,
//      classified or joint, or Operations switched off, while a run works is not posted by that run. One Discord message per
//      session, edited in place at most once a minute as the session grows; past 1,900 characters the next line starts a new message.
//      What is posted is never written again: a run reads only the lines after the last one posted and ADDS them to the message as
//      Discord shows it (read back, never re-drawn from the rows), so a line that lands late, a name that changes or a member who
//      departs never moves or replaces a posted line (the writer stamps every line after what its session has posted). Claim-first on
//      `mirror_claimed_until`; `mirrored_through` (at, id) is the last line posted and moves only after Discord took it, so an edit
//      that failed is the same edit next minute, never a second message. Every post mentions nobody (`allowed_mentions: { parse: [] }`,
//      lib/discord.ts) and a member's words go through `plainForDiscord`. The token is read per org through getOrgSecret; no log line
//      holds it, a Discord id or a name.
//   3. Taken back. Every message posted for a session is recorded in `mirror_posts` with the post. An edit that makes the
//      operation PIN or classified takes them all off Discord (takeBackOperationMirror, called by api/actions/operations.ts
//      mirrorOrderToDiscord): a PIN operation's name and who was on its net are its roster's, and the log channel is the
//      guild's. A run that worked a session asks again once it is done, and takes the session's posts back itself when the
//      operation now reads coded, so a post that crossed the edit is not left behind.
// =============================================================================

import { moduleSwitchOf, supabase } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { operationIsRestricted, readOperationCoded } from '../ops.js';
import { getOrgSecret } from '../../secrets.js';
import { postBotMessage, editBotMessage, readBotMessage, deleteBotMessage } from '../../discord.js';
import { plainForDiscord } from '../../commsBot/words.js';
import { discordChannelOfRoom, parseRoomRef, roomForOperation, OP_RADIO_ROOM_PREFIX } from '../../commsNets.js';
import { log as baseLog } from '../../log.js';
import { createBackstop, type Backstop } from '../../cronBackstop.js';
import { OperationStatus } from '../../../types.js';
import type { Tables } from '../rows.js';
import { applyMinuteDue, logMirrorDue, logQuietDue, type MinuteDueAnswer } from './minuteDue.js';

const log = baseLog.child({ module: 'db.sweeps.commsLogMirror' });

/** A session closes this long after its last line, once its net is empty. */
export const SESSION_QUIET_MS = 15 * 60_000;
/** A new message starts before a message would pass this (Discord's own cut is 2,000). */
export const MIRROR_SPLIT_AT = 1_900;
/** How long one run holds a session it mirrors (the job holds its lease 50 s). */
export const MIRROR_CLAIM_MS = 50_000;
/** Sessions acted on per half per run (read a page of this many at a time); the next minute takes the rest. */
const SESSIONS_PER_RUN = 100;
/** How many pages of SESSIONS_PER_RUN one take-back walks before it says it could not reach them all. */
const TAKE_BACK_PAGES = 10;
/** The most sessions one half looks at in a run, past the ones it skips (occupied, not due, an org with no mirror). */
const SESSIONS_SCAN_MAX = 1_000;
/** A name in the channel is at most this long. */
export const MIRROR_NAME_MAX = 40;
/** Lines read per page, and the most one session's mirror reads. */
const LINE_PAGE = 500;
const SESSION_LINES_MAX = 5_000;
/** Only a session with a line this recent is mirrored (a session long done was mirrored when it was live, or never will be). */
export const MIRROR_WINDOW_MS = 6 * 60 * 60_000;
const SNOWFLAKE = /^[0-9]{17,20}$/;

const kindOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

export interface CommsLogMirrorResult {
    closed: number;
    posted: number;
    edited: number;
    /** A half or a session could not run (logged); the next minute retries. */
    failed: boolean;
}

type SessionRow = Pick<Tables<'comms_log_sessions'>, 'id' | 'organization_id' | 'net_key' | 'last_line_at' | 'closed_at' | 'discord_channel_id'
    | 'discord_message_id' | 'mirrored_through_at' | 'mirrored_through_id' | 'mirror_claimed_until' | 'mirror_posts'>;
// 055's mirror_posts: a database without it answers 42703 here, and the mirror then posts nothing it could not take back.
const SESSION_SELECT = 'id, organization_id, net_key, last_line_at, closed_at, discord_channel_id, discord_message_id, mirrored_through_at, mirrored_through_id, mirror_claimed_until, mirror_posts';

type LineRow = Pick<Tables<'comms_log'>, 'id' | 'at' | 'kind' | 'net_name' | 'from_net_name' | 'listen' | 'actor_id' | 'subject_id' | 'reached' | 'words'>;
const LINE_SELECT = 'id, at, kind, net_name, from_net_name, listen, actor_id, subject_id, reached, words';

// ── 1. Sessions close ────────────────────────────────────────────────────────────────────────────

/** Is anyone on this net now? A failed read answers null (the session stays open). */
async function occupied(organizationId: string, netKey: string, nowIso: string): Promise<boolean | null> {
    const channel = discordChannelOfRoom(netKey);
    const read = channel !== null
        ? supabase.from('comms_discord_voice').select('discord_user_id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('channel_id', channel)
        : supabase.from('comms_voice_leases').select('user_id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('room', netKey).gt('expires_at', nowIso);
    const { count, error } = await read;
    if (error || typeof count !== 'number') return null;
    return count > 0;
}

/**
 * The quiet open sessions, oldest first, read a page at a time past the ones somebody still sits on (a member idling on a net all night
 * writes no line, so a page of such sessions must never stop the ones behind it from closing): until SESSIONS_PER_RUN are closed or
 * SESSIONS_SCAN_MAX were looked at.
 */
async function closeQuietSessions(nowMs: number): Promise<{ closed: number; failed: boolean; complete: boolean }> {
    const nowIso = new Date(nowMs).toISOString();
    let closed = 0;
    let failed = false;
    let after: { at: string; id: string } | null = null;
    for (let scanned = 0; scanned < SESSIONS_SCAN_MAX && closed < SESSIONS_PER_RUN;) {
        // logQuietDue: open, no line for the quiet time (the definition the minute's due question asks too, lib/db/sweeps/minuteDue.ts).
        let q = applyMinuteDue(supabase.from('comms_log_sessions')
            .select('id, organization_id, net_key, last_line_at'), logQuietDue(nowMs, SESSION_QUIET_MS));
        if (after !== null) q = q.or(`last_line_at.gt."${after.at}",and(last_line_at.eq."${after.at}",id.gt.${after.id})`);
        const { data, error } = await q.order('last_line_at', { ascending: true }).order('id', { ascending: true }).limit(SESSIONS_PER_RUN);
        if (error) {
            if (error.code !== '42P01') log.warn('comms log: quiet sessions could not be read', { code: error.code });
            return { closed, failed: failed || error.code !== '42P01', complete: error.code === '42P01' };
        }
        const page = (data ?? []) as Array<Pick<SessionRow, 'id' | 'organization_id' | 'net_key' | 'last_line_at'>>;
        scanned += page.length;
        let judged = 0;
        for (const s of page) {
            if (closed >= SESSIONS_PER_RUN) break;
            const did = await closeIfEmpty(s, nowIso);
            judged += 1;
            if (did === null) failed = true;
            else closed += did;
        }
        // A short page is the end of the quiet sessions: complete when every one on it was judged.
        if (page.length < SESSIONS_PER_RUN) return { closed, failed, complete: !failed && judged === page.length };
        const last = page[page.length - 1];
        after = { at: last.last_line_at, id: last.id };
    }
    // `complete`: every quiet session was read and judged. A run stopped at its cap (SESSIONS_PER_RUN closed, SESSIONS_SCAN_MAX
    // looked at) or one with a failed read or write is not, so the backstop runs again the next minute, as every minute did.
    return { closed, failed, complete: false };
}

/** Close one quiet session if nobody is on its net: 1 closed, 0 left open (occupied, or another run closed it), null failed. */
async function closeIfEmpty(s: Pick<SessionRow, 'id' | 'organization_id' | 'net_key'>, nowIso: string): Promise<number | null> {
    const busy = await occupied(s.organization_id, s.net_key, nowIso);
    if (busy !== false) return busy === null ? null : 0;
    const { data: done, error: closeError } = await supabase.from('comms_log_sessions')
        .update({ closed_at: nowIso })
        .eq('organization_id', s.organization_id)
        .eq('id', s.id)
        .is('closed_at', null)
        .select('id');
    if (closeError) {
        log.warn('comms log: a session could not be closed', { organizationId: s.organization_id, code: closeError.code });
        return null;
    }
    return (done ?? []).length;
}

// ── 2. The mirror ────────────────────────────────────────────────────────────────────────────────

/**
 * The org's log channel, or null when none is named. A failed read throws. It reads that one field of discordConfig, by `->` so a
 * number stored by hand stays a number (no channel), never the blob's credentials.
 */
export async function logChannelOf(organizationId: string): Promise<string | null> {
    const { data, error } = await supabase.from('settings').select('channel:value->commsLogChannelId').eq('organization_id', organizationId).eq('key', 'discordConfig').maybeSingle();
    if (error) throw new Error(`logChannelOf: ${error.code ?? 'read failed'}`);
    const id = (data as { channel?: unknown } | null)?.channel;
    return typeof id === 'string' && SNOWFLAKE.test(id) ? id : null;
}

/** Whether the org's bot is on. A failed read throws. */
async function botOn(organizationId: string): Promise<boolean> {
    const { data, error } = await supabase.from('comms_discord_links').select('enabled').eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error(`botOn: ${error.code ?? 'read failed'}`);
    return (data as { enabled?: unknown } | null)?.enabled === true;
}

/**
 * Whether an operation's session may be mirrored: this org's operation, one a plain member of it reads in full: never a PIN
 * operation (`is_special`, whose name and roster the stub withholds), a draft, a classified one or a joint one, and never while the
 * org's Operations is off (the in-app log then shows nobody an operation's line). Anything unread, or an `is_special` that is not a
 * plain false or null, is no (fail closed: nothing is posted that might be one of those).
 */
async function mirrorableOperation(organizationId: string, operationId: string): Promise<boolean> {
    if ((await moduleSwitchOf(organizationId, 'operations')) !== true) return false;
    const { data, error } = await supabase.from('operations').select('id, status, is_joint, is_special').eq('organization_id', organizationId).eq('id', operationId).maybeSingle();
    if (error || !data) return false;
    const op = data as { status?: unknown; is_joint?: unknown; is_special?: unknown };
    if (op.is_joint === true) return false;
    if (op.is_special !== false && op.is_special !== null) return false;
    if (op.status === OperationStatus.Planning) return false;
    if (await operationIsRestricted(operationId)) return false;
    const { count, error: allyError } = await supabase.from('operation_allied_orgs').select('id', { count: 'exact', head: true }).eq('operation_id', operationId);
    if (allyError || typeof count !== 'number') return false;
    return count === 0;
}

/** The session's lines after `from` (all of them for null), oldest first (keyset on at, id). A failed read throws. */
async function linesOf(organizationId: string, sessionId: string, from: { at: string; id: string } | null): Promise<LineRow[]> {
    const out: LineRow[] = [];
    let after: { at: string; id: string } | null = from;
    while (out.length < SESSION_LINES_MAX) {
        let q = supabase.from('comms_log').select(LINE_SELECT).eq('organization_id', organizationId).eq('session_id', sessionId);
        if (after !== null) q = q.or(`at.gt."${after.at}",and(at.eq."${after.at}",id.gt.${after.id})`);
        const { data, error } = await q.order('at', { ascending: true }).order('id', { ascending: true }).limit(LINE_PAGE);
        if (error) throw new Error(`linesOf: ${error.code}`);
        const rows = (data ?? []) as LineRow[];
        out.push(...rows);
        if (rows.length < LINE_PAGE) break;
        const last = rows[rows.length - 1];
        after = { at: last.at, id: last.id };
    }
    return out;
}

/** Members' names as the channel reads them now (a chip's rule: display name, else name; a departed member is nobody's). */
async function namesOf(organizationId: string, ids: readonly number[]): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    for (const chunk of chunksOf([...new Set(ids)].sort((a, b) => a - b))) {
        const { data, error } = await supabase.from('users').select('id, name, display_name, deleted_at')
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length);
        if (error) throw new Error(`namesOf: ${error.code}`);
        for (const r of (data ?? []) as Array<Pick<Tables<'users'>, 'id' | 'name' | 'display_name' | 'deleted_at'>>) {
            if (r.deleted_at) continue;
            const shown = (typeof r.display_name === 'string' && r.display_name.trim()) || (typeof r.name === 'string' && r.name.trim()) || '';
            if (shown) out.set(r.id, shown);
        }
    }
    return out;
}

/** One line in 1k's grammar, for the channel: Discord draws `<t:…:T>` in the reader's own zone. Never an id, never an em dash. */
export function mirrorLineText(line: LineRow, nameOf: (id: number | null) => string): string {
    const at = `<t:${Math.floor(Date.parse(line.at) / 1000)}:T>`;
    const net = plainForDiscord(line.net_name);
    // 054: the net a moved or asked member was taken from.
    const from = typeof line.from_net_name === 'string' && line.from_net_name.trim() !== '' ? plainForDiscord(line.from_net_name) : null;
    const who = nameOf(line.subject_id);
    const by = nameOf(line.actor_id);
    const said = (label: string, text: string) => `${at} ${label} ${text}`;
    switch (line.kind) {
        case 'net_opened': return said('NET OPENED', `${net} opened by ${by}`);
        case 'joined': return said('JOINED', `${who} joined ${net}${line.listen === 'monitor' ? ', listening' : ''}`);
        case 'left': return said('LEFT', `${who} left ${net}`);
        case 'moved': return said('MOVED', `${who} moved ${from ? `from ${from} ` : ''}to ${net}, ordered by ${by}`);
        case 'asked': return said('ASKED', `${who} asked to join ${net}${from ? ` from ${from}` : ''} by ${by}`);
        case 'invited': return said('INVITED', `${who} invited to ${net} by ${by}`);
        case 'accepted': return said('ACCEPTED', `${who} accepted the order to ${net}`);
        case 'declined': return said('DECLINED', `${who} declined the order to ${net}`);
        case 'undone': return said('UNDONE', `${who} went back from ${net}`);
        case 'withdrawn': return said('WITHDRAWN', `The order for ${who} to ${net} was withdrawn`);
        case 'lapsed': return line.actor_id !== null
            ? said('LAPSED', `The order for ${who} to ${net} lapsed`)
            : said('LAPSED', `${who}'s radio stopped reporting, shown off ${net}`);
        case 'all_stations': return said('ALL STATIONS', `"${plainForDiscord(line.words ?? '')}" ${by} to ${net} · ${line.reached ?? 0} reached`);
        case 'cut_off': return said('CUT OFF', `${who} was taken off ${net}`);
        case 'hailed': return said('CALLED', `${by} called ${who} to ${net}`);
        // client_on is a request net's; a request net is never mirrored. Anything else is not drawn.
        default: return '';
    }
}

/**
 * New lines packed into new messages, each under MIRROR_SPLIT_AT, every message under the heading; a line longer than a message is
 * clipped. Answers, per message, its text and last line. Only lines not yet posted are ever packed: a posted message is added to
 * as Discord shows it (mirrorSession), never packed again.
 */
export function packMirror(heading: string, texts: ReadonlyArray<{ text: string; lineIndex: number }>): Array<{ text: string; lastIndex: number }> {
    const out: Array<{ text: string; lastIndex: number }> = [];
    const fits = MIRROR_SPLIT_AT - heading.length - 1;
    let current = heading;
    let last = -1;
    for (const { text, lineIndex } of texts) {
        const piece = text.length > fits ? `${text.slice(0, fits - 1)}…` : text;
        if (last >= 0 && current.length + 1 + piece.length > MIRROR_SPLIT_AT) {
            out.push({ text: current, lastIndex: last });
            current = heading;
        }
        current = `${current}\n${piece}`;
        last = lineIndex;
    }
    if (last >= 0) out.push({ text: current, lastIndex: last });
    return out;
}

/** A member's name for the channel: plain (no mention, no markdown) and at most MIRROR_NAME_MAX characters. */
export function mirrorName(name: string): string {
    const plain = plainForDiscord(name);
    const chars = [...plain];
    return chars.length > MIRROR_NAME_MAX ? `${chars.slice(0, MIRROR_NAME_MAX - 1).join('')}…` : plain;
}

/** Give the session back (the next minute tries again). */
async function release(s: SessionRow): Promise<void> {
    const { error } = await supabase.from('comms_log_sessions').update({ mirror_claimed_until: null }).eq('organization_id', s.organization_id).eq('id', s.id);
    if (error) log.warn('comms log: a mirror claim could not be given back', { organizationId: s.organization_id, code: error.code });
}

/**
 * Mirror one claimed session: the lines after the last one posted are added to the posted message as Discord shows it (while they
 * fit), the rest start new messages. What is posted is never written again. A posted message Discord no longer has (404) or will not
 * show the bot (403) stays as it is and the new lines start a message of their own. Answers what it did; a failure gives the claim
 * back and leaves `mirrored_through` where Discord left it. `mayPost` is asked right before each edit and each post (the operation
 * still mirrorable): a no stops the session there, nothing more is posted and nothing is failed.
 */
async function mirrorSession(s: SessionRow, channelId: string, token: string, mayPost: () => Promise<boolean>): Promise<{ posted: number; edited: number; failed: boolean }> {
    const did = { posted: 0, edited: 0, failed: false };
    const sameChannel = s.discord_message_id !== null && s.discord_channel_id === channelId;
    const through = sameChannel && s.mirrored_through_at !== null && s.mirrored_through_id !== null
        ? { at: s.mirrored_through_at, id: s.mirrored_through_id }
        : null;
    const lines = await linesOf(s.organization_id, s.id, through);
    if (lines.length === 0) return did;
    const names = await namesOf(s.organization_id, lines.flatMap((l) => [l.actor_id, l.subject_id]).filter((v): v is number => typeof v === 'number'));
    const nameOf = (id: number | null) => mirrorName((id !== null && names.get(id)) || 'A former member');
    let rest = lines.map((l, i) => ({ text: mirrorLineText(l, nameOf), lineIndex: i })).filter((t) => t.text !== '');
    if (rest.length === 0) return did;
    // 055: every message this session has posted, wherever the log channel was, so an edit that codes the operation can take them all
    // back (takeBackSessionPosts). A new post is added with its stamp; an edit leaves the list as it is.
    let posts = [...(s.mirror_posts ?? [])];
    const stamp = async (lastIndex: number, messageId: string, isNew = false): Promise<boolean> => {
        const line = lines[lastIndex];
        if (isNew) posts = [...posts, postRef(channelId, messageId)];
        const { error } = await supabase.from('comms_log_sessions').update({
            discord_channel_id: channelId, discord_message_id: messageId, mirrored_through_at: line.at, mirrored_through_id: line.id,
            ...(isNew ? { mirror_posts: posts } : {}),
        }).eq('organization_id', s.organization_id).eq('id', s.id);
        if (error) log.warn('comms log: a mirrored message could not be recorded', { organizationId: s.organization_id, code: error.code });
        return !error;
    };
    if (through !== null) {
        const shown = await readBotMessage(token, channelId, s.discord_message_id!);
        if (shown.ok) {
            let text = shown.value.content;
            let taken = 0;
            while (taken < rest.length && text.length + 1 + rest[taken].text.length <= MIRROR_SPLIT_AT) {
                text = `${text}\n${rest[taken].text}`;
                taken += 1;
            }
            if (taken > 0) {
                if (!(await mayPost())) return did;
                const edited = await editBotMessage(token, channelId, s.discord_message_id!, text);
                if (!edited.ok) {
                    log.warn('comms log: Discord did not take an edit', { organizationId: s.organization_id, status: edited.status, code: edited.code });
                    return { ...did, failed: true };
                }
                did.edited += 1;
                if (!(await stamp(rest[taken - 1].lineIndex, s.discord_message_id!))) return { ...did, failed: true };
                rest = rest.slice(taken);
            }
        } else if (shown.status !== 404 && shown.status !== 403) {
            log.warn('comms log: Discord did not show the posted message', { organizationId: s.organization_id, status: shown.status, code: shown.code });
            return { ...did, failed: true };
        }
    }
    for (const m of packMirror(`Comms log · ${plainForDiscord(lines[0].net_name)}`, rest)) {
        if (!(await mayPost())) return did;
        const posted = await postBotMessage(token, channelId, m.text);
        if (!posted.ok) {
            log.warn('comms log: Discord did not take a post', { organizationId: s.organization_id, status: posted.status, code: posted.code });
            return { ...did, failed: true };
        }
        did.posted += 1;
        if (!(await stamp(m.lastIndex, posted.value.id, true))) return { ...did, failed: true };
    }
    return did;
}

/** A posted message as `mirror_posts` keeps it (055). */
const postRef = (channelId: string, messageId: string): string => `${channelId}:${messageId}`;
const POST_REF = /^([0-9]{17,20}):([0-9]{17,20})$/;
/** The list as Postgres writes a text[] (every entry is POST_REF's digits and a colon, so nothing needs quoting). */
const arrayLiteral = (refs: readonly string[]): string => `{${refs.join(',')}}`;

/**
 * Take a session's posted messages off Discord (055): each message in `mirror_posts` is deleted (one Discord no longer has is gone
 * already), then the session forgets what it posted (the list, the message, `mirrored_through`) on a compare-and-set on the list it
 * read, so a post the mirror recorded since is read again and taken back too. The message the session last posted is taken back with
 * the list. A message Discord would not delete stays in the list for the next take-back. Answers true when nothing posted is left,
 * false when one stayed or a read or write failed (logged). Throws only on a missing org.
 */
export async function takeBackSessionPosts(organizationId: string, sessionId: string, token: string): Promise<boolean> {
    if (!organizationId) throw new Error('takeBackSessionPosts: organizationId is required');
    try {
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const { data, error } = await supabase.from('comms_log_sessions').select('mirror_posts, discord_channel_id, discord_message_id, mirrored_through_id')
                .eq('organization_id', organizationId).eq('id', sessionId).maybeSingle();
            if (error) {
                log.warn('comms log: a session\'s posts could not be read to take them back', { organizationId, code: error.code });
                return false;
            }
            const row = data as Pick<SessionRow, 'mirror_posts' | 'discord_channel_id' | 'discord_message_id' | 'mirrored_through_id'> | null;
            if (!row) return true;
            const refs = row.mirror_posts ?? [];
            if (refs.length === 0 && row.discord_message_id === null && row.mirrored_through_id === null) return true;
            const last = row.discord_channel_id !== null && row.discord_message_id !== null ? postRef(row.discord_channel_id, row.discord_message_id) : null;
            const kept: string[] = [];
            for (const ref of last !== null && !refs.includes(last) ? [...refs, last] : refs) {
                const m = POST_REF.exec(ref);
                if (!m) continue;
                const gone = await deleteBotMessage(token, m[1], m[2]);
                if (!gone.ok) kept.push(ref);
            }
            let write = supabase.from('comms_log_sessions').update({
                mirror_posts: kept.length > 0 ? kept : null, discord_channel_id: null, discord_message_id: null, mirrored_through_at: null, mirrored_through_id: null,
            }).eq('organization_id', organizationId).eq('id', sessionId);
            write = row.mirror_posts === null ? write.is('mirror_posts', null) : write.eq('mirror_posts', arrayLiteral(refs));
            const { data: wrote, error: writeError } = await write.select('id');
            if (writeError) {
                log.warn('comms log: a session could not forget its posts', { organizationId, code: writeError.code });
                return false;
            }
            if ((wrote ?? []).length === 1) {
                if (kept.length > 0) log.warn('comms log: Discord kept a mirrored message', { organizationId, kept: kept.length });
                return kept.length === 0;
            }
        }
        log.warn('comms log: a session\'s posts kept moving while they were taken back', { organizationId });
        return false;
    } catch (e) {
        log.warn('comms log: a session\'s posts could not be taken back', { organizationId, kind: kindOf(e) });
        return false;
    }
}

/**
 * Take every comms log post of an operation's net off Discord (an edit made it PIN or classified: api/actions/operations.ts
 * mirrorOrderToDiscord). The sessions are the operation's net's (`op-radio-<id>`, the only nets the mirror posts) with something
 * recorded as posted; the org's bot token is read whether or not the bot is on now (what it posted stays posted). Answers null when
 * nothing posted is left, or the words for the answer when something could not be taken back. Never throws.
 */
export async function takeBackOperationMirror(organizationId: string, operationId: string): Promise<string | null> {
    if (!organizationId) throw new Error('takeBackOperationMirror: organizationId is required');
    const failed = 'MyRSI couldn\'t take this operation\'s comms log off Discord.';
    try {
        // A page at a time: a session taken back no longer matches, so the next read is the rest. A page that could not all be taken
        // back stops here (it would match again), and more than TAKE_BACK_PAGES pages is said, never a quiet "nothing left".
        let token: string | null = null;
        for (let page = 0; page < TAKE_BACK_PAGES; page += 1) {
            const { data, error } = await supabase.from('comms_log_sessions').select('id')
                .eq('organization_id', organizationId).eq('net_key', roomForOperation(operationId))
                .or('mirror_posts.not.is.null,discord_message_id.not.is.null')
                .order('opened_at', { ascending: true }).order('id', { ascending: true }).limit(SESSIONS_PER_RUN);
            if (error) {
                log.warn('comms log: an operation\'s sessions could not be read to take their posts back', { organizationId, code: error.code });
                return failed;
            }
            const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
            if (ids.length === 0) return null;
            token ??= await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN');
            if (typeof token !== 'string' || token === '') {
                log.warn('comms log: no bot token to take an operation\'s posts back', { organizationId });
                return failed;
            }
            let all = true;
            for (const id of ids) all = (await takeBackSessionPosts(organizationId, id, token)) && all;
            if (!all) return failed;
            if (ids.length < SESSIONS_PER_RUN) return null;
        }
        log.warn('comms log: an operation had more posted sessions than one take-back reaches', { organizationId });
        return failed;
    } catch (e) {
        log.warn('comms log: an operation\'s posts could not be taken back', { organizationId, kind: kindOf(e) });
        return failed;
    }
}

async function mirrorSessions(nowMs: number): Promise<{ posted: number; edited: number; failed: boolean }> {
    const out = { posted: 0, edited: 0, failed: false };
    // A claim is timed from when it is taken, never from the run's start: a run that has posted for a while still holds each session
    // it claims for the whole MIRROR_CLAIM_MS, so the next run never claims a session this one is still posting.
    const startedAt = Date.now();
    const claimMoment = (): number => nowMs + Math.max(0, Date.now() - startedAt);
    const orgs = new Map<string, { channelId: string; token: string } | null>();
    /** The org's mirror (its log channel and bot token), or null when it has none. Read once a run; a failed read throws. */
    const mirrorOf = async (organizationId: string): Promise<{ channelId: string; token: string } | null> => {
        if (!orgs.has(organizationId)) {
            const channelId = await logChannelOf(organizationId);
            const on = channelId !== null && await botOn(organizationId);
            const token = on ? await getOrgSecret(organizationId, 'DISCORD_BOT_TOKEN') : null;
            orgs.set(organizationId, channelId !== null && on && typeof token === 'string' && token !== '' ? { channelId, token } : null);
        }
        return orgs.get(organizationId) ?? null;
    };
    // The operation-net sessions in the window, newest first (a live night's first), a page at a time: a session already mirrored
    // through its last line, claimed by another run, of an org with no mirror, or of an operation never mirrored (classified, PIN,
    // draft, joint) is passed over before it can take a slot, so the SESSIONS_PER_RUN this run works on are all ones with something to
    // post.
    const due: SessionRow[] = [];
    let after: { at: string; id: string } | null = null;
    for (let scanned = 0; scanned < SESSIONS_SCAN_MAX && due.length < SESSIONS_PER_RUN;) {
        // logMirrorDue: an operation net's session with a line in the window, unclaimed (the definition the minute's due question
        // asks too).
        let q = applyMinuteDue(supabase.from('comms_log_sessions')
            .select(SESSION_SELECT), logMirrorDue(nowMs, OP_RADIO_ROOM_PREFIX, MIRROR_WINDOW_MS));
        if (after !== null) q = q.or(`last_line_at.lt."${after.at}",and(last_line_at.eq."${after.at}",id.lt.${after.id})`);
        const { data, error } = await q.order('last_line_at', { ascending: false }).order('id', { ascending: false }).limit(SESSIONS_PER_RUN);
        if (error) {
            if (error.code !== '42P01') log.warn('comms log: sessions to mirror could not be read', { code: error.code });
            if (due.length === 0) return { ...out, failed: error.code !== '42P01' };
            out.failed = out.failed || error.code !== '42P01';
            break;
        }
        const page = (data ?? []) as SessionRow[];
        scanned += page.length;
        for (const s of page) {
            if (due.length >= SESSIONS_PER_RUN) break;
            if (s.mirrored_through_at !== null && !(Date.parse(s.last_line_at) > Date.parse(s.mirrored_through_at))) continue;
            try {
                if (!(await mirrorOf(s.organization_id))) continue;
                const ref = parseRoomRef(s.net_key);
                if (ref?.kind !== 'operation' || !(await mirrorableOperation(s.organization_id, ref.id))) continue;
                due.push(s);
            } catch (e) {
                orgs.set(s.organization_id, null);
                out.failed = true;
                log.warn('comms log: an org\'s mirror could not be read', { organizationId: s.organization_id, kind: kindOf(e) });
            }
        }
        if (page.length < SESSIONS_PER_RUN) break;
        const last = page[page.length - 1];
        after = { at: last.last_line_at, id: last.id };
    }
    for (const s of due) {
        try {
            const org = await mirrorOf(s.organization_id);
            if (!org) continue;
            const claimAt = claimMoment();
            const { data: claimed, error: claimError } = await supabase.from('comms_log_sessions')
                .update({ mirror_claimed_until: new Date(claimAt + MIRROR_CLAIM_MS).toISOString() })
                .eq('organization_id', s.organization_id)
                .eq('id', s.id)
                .or(`mirror_claimed_until.is.null,mirror_claimed_until.lt."${new Date(claimAt).toISOString()}"`)
                .select('id');
            if (claimError || (claimed ?? []).length !== 1) continue;
            try {
                // Judged again after the claim, right before each post or edit (an operation made PIN, classified or joint, or
                // Operations switched off, since the scan picked it). A read that fails is no.
                const ref = parseRoomRef(s.net_key);
                const mayPost = async () => ref?.kind === 'operation' && await mirrorableOperation(s.organization_id, ref.id).catch(() => false);
                const did = await mirrorSession(s, org.channelId, org.token, mayPost);
                out.posted += did.posted;
                out.edited += did.edited;
                out.failed = out.failed || did.failed;
                // 055: asked again once the run is done. An operation that now reads coded (made PIN or classified while this run
                // posted) has the session's posts taken back here, so a post that crossed the edit's own take-back is not left behind.
                if (did.posted + did.edited > 0 && ref?.kind === 'operation'
                    && (await readOperationCoded(ref.id, s.organization_id).catch(() => null)) === true
                    && !(await takeBackSessionPosts(s.organization_id, s.id, org.token))) out.failed = true;
            } finally {
                await release(s);
            }
        } catch (e) {
            out.failed = true;
            log.warn('comms log: a session could not be mirrored', { organizationId: s.organization_id, kind: kindOf(e) });
        }
    }
    return out;
}

/** This process's quiet sessions backstop, the one server.ts hands the job. */
export const QUIET_SESSIONS_BACKSTOP: Backstop = createBackstop();

/**
 * The comms_log_mirror cron body (see the file comment). Never throws. `quietSessions`: the closing half's backstop: given, the
 * quiet sessions are read and closed only when it is due, at most once per five-minute window, marked run once the run answered
 * in full (a failed read or write, or a run stopped at its cap, is tried again the next minute); absent, every call. The mirror
 * runs every call. `due`: the minute's due answer (lib/db/sweeps/minuteDue.ts, read at `nowMs`, its comms_log_sessions check
 * holding both halves' definitions): answered idle, neither half reads (each would have found nothing; a due backstop is marked
 * run, as a run that read nothing is). Absent, or not answered, both read as before.
 */
export async function runCommsLogMirror(nowMs: number = Date.now(), quietSessions?: Backstop, due?: Pick<MinuteDueAnswer, 'mayHave'>): Promise<CommsLogMirrorResult> {
    const result: CommsLogMirrorResult = { closed: 0, posted: 0, edited: 0, failed: false };
    const idle = due !== undefined && !due.mayHave('comms_log_sessions');
    try {
        if (!idle) {
            const mirrored = await mirrorSessions(nowMs);
            Object.assign(result, { posted: mirrored.posted, edited: mirrored.edited, failed: mirrored.failed });
        }
    } catch (e) {
        result.failed = true;
        log.warn('comms log: the mirror half threw', { kind: kindOf(e) });
    }
    try {
        if (idle) {
            if (quietSessions?.due(nowMs)) quietSessions.ran(nowMs);
        } else if (!quietSessions || quietSessions.due(nowMs)) {
            const closing = await closeQuietSessions(nowMs);
            result.closed = closing.closed;
            result.failed = result.failed || closing.failed;
            if (closing.complete) quietSessions?.ran(nowMs);
        }
    } catch (e) {
        result.failed = true;
        log.warn('comms log: the closing half threw', { kind: kindOf(e) });
    }
    return result;
}
