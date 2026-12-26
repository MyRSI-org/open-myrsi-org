// =============================================================================
// The comms log, the record of a night with no audio in it (049's comms_log and comms_log_sessions).
// =============================================================================
// The writer, `logComms`, NEVER throws and never fails what called it: a voice event is the event, the line is its record. It is
// called where a voice event is decided (lib/radio.ts leaseVoice and endVoiceLease, lib/db/commsVoice.ts createMoves and
// answerMove and the newer order's withdrawal, lib/db/sweeps/comms.ts for a lapsed order and a lapsed lease, comms:call, comms:hail,
// lib/commsCut.ts for a cut). A lease RENEWAL writes nothing (sameLeaseSet in leaseVoice returns before any line).
//
// A session is a net's stretch of use: the first presence on a quiet net (`joined`, `client_on`) opens one and writes `net_opened`
// first; every later line on that net carries it; the mirror job closes it 15 quiet minutes after the net empties
// (lib/db/sweeps/commsLogMirror.ts), and the mirror posts one Discord message per operation net session.
//
// No names are stored: actor and subject are member ids a chip renders as of today. `net_name` is a snapshot. An operation's line
// carries its operation_id only when the operation is this org's: an ally's caller on a joint operation's net writes no line (the
// host's operation is not a row of theirs, and a line on an operation's net with no operation is withheld from every reader).
//
// The readers (`getCommsLog`, subset `comms_log`, Client-refused by role id): comms:manage or request:dispatch read everything; a
// unit's lead their led units' nets and their own lines; anyone else the lines naming them. An operation's line only to a reader the
// operations read itself admits (operations:view, Operations switched on) and only for an operation they open in FULL. Every rule is in
// SQL, the operations the page's lines name that the reader cannot open included (re-read until none is left), so `listMetaOf` vouches
// for the page. A failed read throws, never an empty day.
// =============================================================================

import { supabase, isClientCallerFailClosed, moduleSwitchOf } from './common.js';
import { chunksOf, IN_LIST_CHUNK } from './exactReads.js';
import { ledUnitIds, netNameOfRoom } from './commsHear.js';
import { operationsReaderOpens } from './opSorties.js';
import { toCommsLogLine, toOpCommsRecordLine } from './mappers.js';
import type { Tables } from './rows.js';
import { log as baseLog } from '../log.js';
import { listMetaOf } from '../listMeta.js';
import { permissionSatisfied } from '../permissionImplications.js';
import type { OpViewer } from '../opVisibility.js';
import { SecurityDenial } from '../errors.js';
import { discordChannelOfRoom, parseRoomRef, roomForDiscord, roomForUnit, OP_RADIO_ROOM_PREFIX } from '../commsNets.js';
import { COMMS_LOG_PAGE, ON_THE_NET_MAX, isCommsLogKind, type CommsLogCursor, type CommsLogKind, type CommsLogPage, type CommsLogReader, type OpCommsRecordLine } from '../commsLogShapes.js';
import type { VoiceListen } from '../../types.js';

const log = baseLog.child({ module: 'db.commsLog' });

/** Every column a reader's line is built from (the mapper reads exactly these). */
export const COMMS_LOG_SELECT = 'id, at, kind, net_key, net_name, from_net_name, carrier, listen, actor_id, subject_id, reached, words, request_id, operation_id';
/** What the debrief copies and reads (operation_comms_record). */
const OP_RECORD_COPY_SELECT = 'id, at, kind, net_name, from_net_name, actor_id, subject_id, reached, words';
/** A copy on a database without from_net_name goes on without it. */
const OP_RECORD_COPY_SELECT_049 = 'id, at, kind, net_name, actor_id, subject_id, reached, words';
export const OP_RECORD_SELECT = 'source_line_id, at, kind, net_name, from_net_name, actor_id, subject_id, reached, words';

/** Said when a log read fails: never an empty day. */
export const COMMS_LOG_UNREADABLE_WORDS = 'MyRSI couldn\'t read the comms log just now. Try again.';

/** 049's bounds. */
const NET_NAME_MAX = 80;
const WORDS_MAX = 140;
const NET_KEY_MAX = 250;
/** The kinds whose line says where the member was taken from (054's from_net_name: an order moving or asking them). */
const FROM_KINDS: ReadonlySet<CommsLogKind> = new Set<CommsLogKind>(['moved', 'asked']);
/** The kinds that put someone on a net: on a quiet net they open a session (and its `net_opened` line). */
const OPENS: ReadonlySet<CommsLogKind> = new Set<CommsLogKind>(['joined', 'client_on']);
/** An operation's lines copied a page at a time, and the most one record holds. */
const RECORD_PAGE = 500;
const RECORD_MAX = 10_000;
/**
 * The withheld operations are only those that would stand among a page's lines (judged a chunk at a time). They are found by reading
 * the operation of the next OPS_SCAN_WINDOW lines the page could show, newest first, and withholding each one the reader cannot see
 * that stands before the page's last visible line, until a window names none; the page is then read and checked again. Every round
 * withholds one more operation or ends, so WITHHELD_MAX (≈ 37 characters each in a query's URL, under the gateway's ~19 KB cut) is the
 * one bound: past it the read fails, never a page that might hold one.
 */
const OPS_JUDGE_CHUNK = IN_LIST_CHUNK;
const WITHHELD_MAX = 200;
const OPS_SCAN_WINDOW = 1_000;
/** The debrief reads an operation's record a page at a time. */
const ON_THE_NET_PAGE = 500;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isPositiveInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const kindOf = (e: unknown): string => (e instanceof Error ? e.name : typeof e);

/** Is this the database saying 054's `from_net_name` is not there yet? 42703 on a read, PGRST204 on a write (PostgREST's schema cache). */
export function isFromNetNameMissing(error: { code?: unknown; message?: unknown } | null | undefined): boolean {
    if (!error || (error.code !== '42703' && error.code !== 'PGRST204')) return false;
    return typeof error.message === 'string' && error.message.includes('from_net_name');
}

const withoutFrom = (row: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(row).filter(([k]) => k !== 'from_net_name'));

/** One voice event, as its call site knows it. `room` is the net's room (a LiveKit room or `discord-voice-<channel>`). */
export interface CommsLogEntry {
    kind: CommsLogKind;
    room: string;
    /** The net's name now, when the call site already has it; else read here. */
    netName?: string | null;
    listen?: VoiceListen | null;
    actorId?: number | null;
    subjectId?: number | null;
    reached?: number | null;
    /** An all-stations call's words only. */
    words?: string | null;
    /** A moved or asked line only: the room the member was on when the order was made (the order's `from_room`); its name is read here. */
    fromRoom?: string | null;
}

/** A room a line may name: a LiveKit room the minter makes, or a Discord voice net's. */
export const isLogRoom = (room: unknown): room is string =>
    typeof room === 'string' && room.length <= NET_KEY_MAX && (parseRoomRef(room) !== null || discordChannelOfRoom(room) !== null);

/** 049's net_name: folded, at most 80 characters, never blank. */
function netNameOf(name: unknown): string {
    // eslint-disable-next-line no-control-regex -- control characters are what this folds away
    const folded = (typeof name === 'string' ? name : '').replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ').trim();
    const clipped = [...folded].slice(0, NET_NAME_MAX).join('').trim();
    return clipped === '' ? 'Net' : clipped;
}

interface NetFacts {
    netName: string;
    carrier: 'livekit' | 'discord_voice';
    requestId: string | null;
    operationId: string | null;
    /** A request net's client: never named on any line of that net. */
    clientId: number | null;
}

/**
 * What a line says about its net: the name, the carrier, and the request or operation it belongs to. An operation's net names it only
 * when the operation is this org's; null (no line at all) for an allied operation's net, for a request's net whose request (and so its
 * client) cannot be found, and for a Discord channel no net of this org is bound to: nothing is written rather than a name. The last
 * is a channel whose row went (an op channel taken away or removed, an operation deleted with Keep op channels on, an unbind): a line
 * there could name no operation, so a classified operation's channel would be read by everyone, and its people did not leave a net. A
 * failed read throws (the caller's catch).
 */
async function netFactsOf(organizationId: string, room: string, hint: string | null | undefined): Promise<NetFacts | null> {
    const channel = discordChannelOfRoom(room);
    if (channel !== null) {
        const { data, error } = await supabase.from('comms_nets')
            .select('name, scope, operation_id')
            .eq('organization_id', organizationId)
            .eq('discord_channel_id', channel)
            .maybeSingle();
        if (error) throw new Error(`comms log: the Discord net could not be read (${error.code})`);
        const row = data as Pick<Tables<'comms_nets'>, 'name' | 'scope' | 'operation_id'> | null;
        if (row === null) return null;
        return {
            netName: netNameOf(hint ?? row.name),
            carrier: 'discord_voice',
            requestId: null,
            operationId: row.scope === 'operation' && typeof row.operation_id === 'string' ? row.operation_id : null,
            clientId: null,
        };
    }
    const ref = parseRoomRef(room);
    if (ref === null) return null;
    if (ref.kind === 'operation') {
        const { data, error } = await supabase.from('operations')
            .select('id, name')
            .eq('organization_id', organizationId)
            .eq('id', ref.id)
            .maybeSingle();
        if (error) throw new Error(`comms log: the operation could not be read (${error.code})`);
        if (!data) return null;
        return { netName: netNameOf(hint ?? (data as { name?: unknown }).name ?? 'Operation'), carrier: 'livekit', requestId: null, operationId: ref.id, clientId: null };
    }
    let clientId: number | null = null;
    if (ref.kind === 'request') {
        const { data, error } = await supabase.from('service_requests')
            .select('id, client_id')
            .eq('organization_id', organizationId)
            .eq('id', ref.id)
            .maybeSingle();
        if (error) throw new Error(`comms log: the request could not be read (${error.code})`);
        if (!data) return null;
        const client = (data as Pick<Tables<'service_requests'>, 'client_id'>).client_id;
        clientId = isPositiveInt(client) ? client : null;
    }
    return {
        netName: netNameOf(hint ?? await netNameOfRoom(organizationId, room)),
        carrier: 'livekit',
        requestId: ref.kind === 'request' ? ref.id : null,
        operationId: null,
        clientId,
    };
}

/** How long after an order or a cut a member's own presence change is its echo, not a line of its own. */
export const ECHO_MS = 2 * 60_000;
/** The longest an order stays open (an invite's 30 minutes): an accepted order may have been made that long before its answer. */
const ORDER_OPEN_MAX_MS = 30 * 60_000;
const ECHO_READ_MAX = 200;
/** A join this soon after a cut or an undo took the member off that net is the join it ended, not a way back on. */
const REJOIN_MIN_MS = 1_000;
const echoKey = (member: number, room: string): string => `${member}|${room}`;

/**
 * The presence lines among `entries` that an order or a cut already told: a `joined` onto the net a recent order put the member on
 * (a move, an accepted order, or the net an undo took them back to), the `left` written with such a join (the same change of
 * channel or lease), and a `left` off the net a recent cut or undo took them off. An order or a cut tells ONE change: once the
 * member's own line has gone the other way on that net after it (a LEFT, a lapse or a cut after a move; a JOINED after a cut), their
 * next change there is written. The orders are read from comms_moves, written before any delivery, so a Discord worker's report that
 * beats the order's own line is still its echo. A failed read drops nothing (a line twice beats a line missing). Never throws.
 */
async function echoesOf(organizationId: string, entries: readonly CommsLogEntry[], nowMs: number): Promise<Set<CommsLogEntry>> {
    const drop = new Set<CommsLogEntry>();
    try {
        const presence = entries.filter((e) => (e.kind === 'joined' || e.kind === 'left') && isPositiveInt(e.subjectId));
        if (presence.length === 0) return drop;
        const members = [...new Set(presence.map((e) => e.subjectId as number))].sort((a, b) => a - b);
        const since = nowMs - ECHO_MS;
        const [moves, cuts] = await Promise.all([
            supabase.from('comms_moves')
                .select('target_user_id, room, from_room, outcome, state, created_at, answered_at')
                .eq('organization_id', organizationId)
                .in('target_user_id', members)
                .gte('created_at', new Date(since - ORDER_OPEN_MAX_MS).toISOString())
                .order('created_at', { ascending: false })
                .limit(ECHO_READ_MAX),
            supabase.from('comms_log')
                .select('net_key, subject_id, at')
                .eq('organization_id', organizationId)
                .eq('kind', 'cut_off')
                .in('subject_id', members)
                .gte('at', new Date(since).toISOString())
                .order('at', { ascending: false })
                .limit(ECHO_READ_MAX),
        ]);
        if (moves.error || cuts.error) {
            log.warn('comms log: recent orders could not be read; presence lines are written as they are', { organizationId, code: moves.error?.code ?? cuts.error?.code });
            return drop;
        }
        // Each order or cut, by the member and net it moved, with its instant (the latest, when there are several).
        const onto = new Map<string, number>();
        const offOf = new Map<string, number>();
        const latest = (into: Map<string, number>, key: string, ms: number): void => {
            if (!((into.get(key) ?? -Infinity) >= ms)) into.set(key, ms);
        };
        type MoveRow = Pick<Tables<'comms_moves'>, 'target_user_id' | 'room' | 'from_room' | 'outcome' | 'state' | 'created_at' | 'answered_at'>;
        for (const r of (moves.data ?? []) as MoveRow[]) {
            const madeMs = Date.parse(r.created_at);
            const answeredMs = typeof r.answered_at === 'string' ? Date.parse(r.answered_at) : Number.NaN;
            const answered = answeredMs >= since;
            if (r.state === 'accepted' && answered) latest(onto, echoKey(r.target_user_id, r.room), answeredMs);
            else if (r.outcome === 'moved' && madeMs >= since && (r.state === 'open' || r.state === 'accepted')) latest(onto, echoKey(r.target_user_id, r.room), madeMs);
            if (r.state === 'undone' && answered) {
                latest(offOf, echoKey(r.target_user_id, r.room), answeredMs);
                if (typeof r.from_room === 'string') latest(onto, echoKey(r.target_user_id, r.from_room), answeredMs);
            }
        }
        for (const r of (cuts.data ?? []) as Array<{ net_key: string; subject_id: number | null; at: string }>) {
            if (isPositiveInt(r.subject_id)) latest(offOf, echoKey(r.subject_id, r.net_key), Date.parse(r.at));
        }
        // An order's echo is the one change it caused: once the member's own line has gone the other way on that net since the order
        // (a real LEFT, a lapse or a cut after a move; a real JOINED after a cut), their next change there is a line of its own.
        const joins = presence.filter((e) => e.kind === 'joined' && onto.has(echoKey(e.subjectId as number, e.room)));
        const lefts = presence.filter((e) => e.kind === 'left' && offOf.has(echoKey(e.subjectId as number, e.room)));
        const orderAt = (e: CommsLogEntry): number => (e.kind === 'joined' ? onto : offOf).get(echoKey(e.subjectId as number, e.room)) as number;
        const passed = new Set<string>();
        const asked = [...joins, ...lefts];
        if (asked.length > 0) {
            const { data, error } = await supabase.from('comms_log')
                .select('kind, net_key, subject_id, actor_id, at')
                .eq('organization_id', organizationId)
                .in('kind', ['joined', 'left', 'lapsed', 'cut_off'])
                .in('subject_id', [...new Set(asked.map((e) => e.subjectId as number))].sort((a, b) => a - b))
                .in('net_key', [...new Set(asked.map((e) => e.room))].sort())
                .gte('at', new Date(Math.min(...asked.map(orderAt))).toISOString())
                .order('at', { ascending: false })
                .limit(ECHO_READ_MAX);
            if (error) {
                log.warn('comms log: recent presence could not be read; presence lines are written as they are', { organizationId, code: error.code });
                return drop;
            }
            for (const r of (data ?? []) as Array<{ kind: string; net_key: string; subject_id: number | null; actor_id: number | null; at: string }>) {
                if (!isPositiveInt(r.subject_id)) continue;
                const key = echoKey(r.subject_id, r.net_key);
                const ms = Date.parse(r.at);
                const off = r.kind === 'left' || r.kind === 'cut_off' || (r.kind === 'lapsed' && r.actor_id === null);
                // A leave in the order's own millisecond is after it (they were not yet on the net it put them on). A join within a
                // second of a cut is the one the cut ended (one call's lines take a millisecond each): nobody is back on that fast.
                if (off && ms >= (onto.get(key) ?? Infinity)) passed.add(`joined|${key}`);
                if (r.kind === 'joined' && ms > (offOf.get(key) ?? Infinity) + REJOIN_MIN_MS) passed.add(`left|${key}`);
            }
        }
        const carried = new Set<number>();
        for (const e of joins) {
            if (passed.has(`joined|${echoKey(e.subjectId as number, e.room)}`)) continue;
            drop.add(e);
            carried.add(e.subjectId as number);
        }
        for (const e of presence) {
            if (e.kind !== 'left') continue;
            const told = offOf.has(echoKey(e.subjectId as number, e.room)) && !passed.has(`left|${echoKey(e.subjectId as number, e.room)}`);
            if (told || carried.has(e.subjectId as number)) drop.add(e);
        }
    } catch (e) {
        log.warn('comms log: recent orders could not be read; presence lines are written as they are', { organizationId, kind: kindOf(e) });
        drop.clear();
    }
    return drop;
}

/** A session as the writer needs it: its id, whether this call opened it, and the instant of the last line its mirror posted. */
interface OpenSession { id: string; opened: boolean; mirroredMs: number | null }

/** The open session of each net in `rooms`, opening one where `open` names the net and none is open. */
async function sessionsOf(
    organizationId: string, rooms: readonly string[], open: ReadonlySet<string>, nowIso: string,
): Promise<Map<string, OpenSession>> {
    const out = new Map<string, OpenSession>();
    const readOpen = async (keys: readonly string[]): Promise<void> => {
        const { data, error } = await supabase.from('comms_log_sessions')
            .select('id, net_key, mirrored_through_at')
            .eq('organization_id', organizationId)
            .in('net_key', [...keys])
            .is('closed_at', null)
            .order('net_key', { ascending: true })
            .limit(keys.length);
        if (error) throw new Error(`comms log: sessions could not be read (${error.code})`);
        for (const r of (data ?? []) as Array<Pick<Tables<'comms_log_sessions'>, 'id' | 'net_key' | 'mirrored_through_at'>>) {
            const mirrored = typeof r.mirrored_through_at === 'string' ? Date.parse(r.mirrored_through_at) : Number.NaN;
            out.set(r.net_key, { id: r.id, opened: false, mirroredMs: Number.isFinite(mirrored) ? mirrored : null });
        }
    };
    await readOpen(rooms);
    for (const room of rooms) {
        if (out.has(room) || !open.has(room)) continue;
        const { data, error } = await supabase.from('comms_log_sessions')
            .insert({ organization_id: organizationId, net_key: room, opened_at: nowIso, last_line_at: nowIso })
            .select('id')
            .single();
        if (!error && data) {
            out.set(room, { id: String((data as { id: unknown }).id), opened: true, mirroredMs: null });
            continue;
        }
        // Another writer opened it in between (049's one-open-session index): theirs is the session.
        if (error?.code === '23505') {
            await readOpen([room]);
            continue;
        }
        throw new Error(`comms log: a session could not be opened (${error?.code ?? 'none'})`);
    }
    return out;
}

/**
 * Write the lines of one voice event (or several). Never throws; answers how many lines were written (0 when nothing could be),
 * logging a failure by its code alone. Lines on one net share its open session; the first presence on a quiet net opens one.
 */
export async function logComms(organizationId: string, entries: CommsLogEntry | readonly CommsLogEntry[], nowMs: number = Date.now()): Promise<number> {
    try {
        if (!organizationId) {
            log.warn('comms log: a line was skipped with no org');
            return 0;
        }
        const list = (Array.isArray(entries) ? entries : [entries] as readonly CommsLogEntry[])
            .filter((e) => e && isCommsLogKind(e.kind) && isLogRoom(e.room));
        if (list.length === 0) return 0;
        const nowIso = new Date(nowMs).toISOString();
        const rooms = [...new Set(list.map((e) => e.room))];
        const facts = new Map<string, NetFacts>();
        for (const room of rooms) {
            const f = await netFactsOf(organizationId, room, list.find((e) => e.room === room && e.netName)?.netName);
            if (f !== null) facts.set(room, f);
        }
        // 054: where a moved or asked member was taken from, by that net's name as it reads now (a snapshot, like net_name). A room
        // this org cannot name (an allied operation's net, an unbound channel) names nothing, as its own lines would not.
        const fromFacts = new Map<string, NetFacts>();
        for (const room of new Set(list.filter((e) => FROM_KINDS.has(e.kind) && isLogRoom(e.fromRoom) && e.fromRoom !== e.room).map((e) => e.fromRoom as string))) {
            const f = facts.get(room) ?? await netFactsOf(organizationId, room, null);
            if (f !== null) fromFacts.set(room, f);
        }
        // A line is read by whoever may read ITS net: it names an operation's or a request's net it came from only when that is
        // its own operation or request, so a classified operation's net name never rides on a line of a net anyone may read.
        const fromNameOf = (e: CommsLogEntry, f: NetFacts): string | null => {
            const from = isLogRoom(e.fromRoom) ? fromFacts.get(e.fromRoom) : undefined;
            if (!from) return null;
            if (from.operationId !== null && from.operationId !== f.operationId) return null;
            if (from.requestId !== null && from.requestId !== f.requestId) return null;
            return from.netName;
        };
        const known = list.filter((e) => facts.has(e.room));
        const echoes = await echoesOf(organizationId, known, nowMs);
        const kept = known.filter((e) => !echoes.has(e));
        // A join that is an order's echo writes no line of its own, but it still opens a quiet net's session (and its NET OPENED).
        const openers = known.filter((e) => OPENS.has(e.kind));
        const opening = new Set(openers.map((e) => e.room));
        if (kept.length === 0 && opening.size === 0) return 0;
        const sessions = await sessionsOf(organizationId, [...facts.keys()].filter((room) => opening.has(room) || kept.some((e) => e.room === room)), opening, nowIso);
        const rows: Array<Record<string, unknown>> = [];
        // Each line its own instant in the order written ON ITS NET (a millisecond apart), so every reader's (at, id) order of a net is
        // the written one: a net's NET OPENED always before the JOINED that opened it. Numbered per net, never across the write, so a
        // line withheld from a reader (an operation it may not open) never widens the gap between the lines it does read. And never
        // at or before the last line that net's session's mirror has posted: what lands late goes after what is posted.
        const perNet = new Map<string, number>();
        const atOf = (room: string): string => {
            const n = perNet.get(room) ?? 0;
            perNet.set(room, n + 1);
            const mirrored = sessions.get(room)?.mirroredMs ?? null;
            return new Date(Math.max(nowMs, mirrored === null ? -Infinity : mirrored + 1) + n).toISOString();
        };
        const lineOf = (e: CommsLogEntry, f: NetFacts, kind: CommsLogKind): Record<string, unknown> => ({
            organization_id: organizationId,
            at: atOf(e.room),
            kind,
            net_key: e.room,
            net_name: f.netName,
            carrier: f.carrier,
            listen: kind === 'joined' && (e.listen === 'talk' || e.listen === 'monitor') ? e.listen : null,
            // A request's client is never named on its net, by any line.
            actor_id: isPositiveInt(e.actorId) && e.actorId !== f.clientId ? e.actorId : null,
            subject_id: kind === 'client_on' || !isPositiveInt(e.subjectId) || e.subjectId === f.clientId ? null : e.subjectId,
            reached: kind === 'all_stations' && typeof e.reached === 'number' && Number.isSafeInteger(e.reached) && e.reached >= 0 ? e.reached : null,
            words: kind === 'all_stations' && typeof e.words === 'string' && e.words.trim() !== '' ? [...e.words].slice(0, WORDS_MAX).join('') : null,
            request_id: f.requestId,
            operation_id: f.operationId,
            session_id: sessions.get(e.room)?.id ?? null,
            ...(FROM_KINDS.has(kind) ? { from_net_name: fromNameOf(e, f) } : {}),
        });
        for (const room of facts.keys()) {
            const s = sessions.get(room);
            if (!s?.opened) continue;
            const first = openers.find((e) => e.room === room)!;
            // Who opened it: the member who came on (a client is not named: their request is).
            rows.push(lineOf({ ...first, actorId: first.kind === 'client_on' ? null : first.subjectId ?? first.actorId, subjectId: null }, facts.get(room)!, 'net_opened'));
        }
        for (const e of kept) rows.push(lineOf(e, facts.get(e.room)!, e.kind));
        if (rows.length === 0) return 0;
        let { error } = await supabase.from('comms_log').insert(rows);
        // One insert carries every line of an order, and PostgREST names a column for all its rows when one row has it. The lines go
        // again without where a member was taken from, never lost.
        if (isFromNetNameMissing(error)) {
            log.warn('comms log: v16-upgrade.sql has not run, lines written without their from net', { organizationId });
            ({ error } = await supabase.from('comms_log').insert(rows.map(withoutFrom)));
        }
        if (error) {
            log.warn('comms log: lines could not be written', { organizationId, code: error.code });
            // A session this write opened holds none of its lines (one insert, all or none): it is closed, so the next presence on that
            // net opens one with its NET OPENED, never an open session that never said it opened. Closed, not deleted: a writer that
            // read it in that moment keeps its lines in it.
            const openedIds = [...sessions.values()].filter((s) => s.opened).map((s) => s.id);
            if (openedIds.length > 0) {
                const { error: closeError } = await supabase.from('comms_log_sessions').update({ closed_at: nowIso })
                    .eq('organization_id', organizationId).in('id', openedIds).is('closed_at', null);
                if (closeError) log.warn('comms log: an empty session could not be closed', { organizationId, code: closeError.code });
            }
            return 0;
        }
        const ids = [...new Set([...sessions.values()].map((s) => s.id))];
        if (ids.length > 0) {
            const { error: touchError } = await supabase.from('comms_log_sessions')
                .update({ last_line_at: rows.map((r) => String(r.at)).reduce((a, b) => (b > a ? b : a)) })
                .eq('organization_id', organizationId)
                .in('id', ids)
                .is('closed_at', null);
            if (touchError) log.warn('comms log: a session\'s last line could not be stamped', { organizationId, code: touchError.code });
        }
        return rows.length;
    } catch (e) {
        log.warn('comms log: a line could not be written', { organizationId: organizationId || null, kind: kindOf(e) });
        return 0;
    }
}

/** A member's rooms with how they listen, from a lease set or its rows. */
type Presence = ReadonlyMap<string, VoiceListen>;

export function presenceOfSet(set: { talk: string | null; monitors: readonly string[] } | null): Map<string, VoiceListen> {
    const out = new Map<string, VoiceListen>();
    if (set === null) return out;
    if (set.talk !== null) out.set(set.talk, 'talk');
    for (const room of set.monitors) if (!out.has(room)) out.set(room, 'monitor');
    return out;
}

/**
 * A member's lease set changed from `before` to `after` (a changed set, the dock's disconnect, a lapse): one `joined` per room they came
 * on and one `left` (or `lapsed`) per room they went off. A room they keep, whatever the listen, writes nothing: a renewal is never a
 * line. On a request's net its client comes on as `client_on`, never named; when who the client is cannot be read, nothing is written
 * for that net rather than a name. Never throws.
 */
export async function logPresence(
    organizationId: string, member: number, before: Presence, after: Presence, gone: 'left' | 'lapsed' = 'left', nowMs: number = Date.now(),
): Promise<number> {
    try {
        if (!organizationId || !isPositiveInt(member)) return 0;
        const entries: CommsLogEntry[] = [];
        const joinedRequests: string[] = [];
        for (const [room] of after) {
            if (before.has(room)) continue;
            const ref = parseRoomRef(room);
            if (ref?.kind === 'request') joinedRequests.push(ref.id);
        }
        let clientOf = new Set<string>();
        let clientsRead = true;
        if (joinedRequests.length > 0) {
            const { data, error } = await supabase.from('service_requests')
                .select('id, client_id')
                .eq('organization_id', organizationId)
                .in('id', joinedRequests)
                .order('id', { ascending: true })
                .limit(joinedRequests.length);
            if (error) {
                clientsRead = false;
                log.warn('comms log: a request\'s client could not be read', { organizationId, code: error.code });
            } else {
                clientOf = new Set(((data ?? []) as Array<Pick<Tables<'service_requests'>, 'id' | 'client_id'>>)
                    .filter((r) => r.client_id === member).map((r) => r.id));
            }
        }
        for (const [room, listen] of after) {
            if (before.has(room)) continue;
            const ref = parseRoomRef(room);
            if (ref?.kind === 'request') {
                if (!clientsRead) continue;
                if (clientOf.has(ref.id)) {
                    entries.push({ kind: 'client_on', room });
                    continue;
                }
            }
            entries.push({ kind: 'joined', room, subjectId: member, listen });
        }
        for (const [room] of before) {
            if (!after.has(room)) entries.push({ kind: gone, room, subjectId: member });
        }
        return entries.length === 0 ? 0 : await logComms(organizationId, entries, nowMs);
    } catch (e) {
        log.warn('comms log: presence lines could not be written', { organizationId: organizationId || null, kind: kindOf(e) });
        return 0;
    }
}

// ---------------------------------------------------------------------------
// The readers (subset `comms_log`)
// ---------------------------------------------------------------------------

/** A reader as the log needs them: the resolved viewer the dispatcher hands a subset. */
export interface CommsLogViewer extends OpViewer {
    id: number;
    roleId?: number | null;
    permissions?: string[] | null;
}

/** The page's filters, shape-checked by the caller (api/query.ts). */
export interface CommsLogQuery {
    net?: string;
    member?: number;
    since?: string;
    until?: string;
    before?: CommsLogCursor;
}

function unreadable(organizationId: string, what: string, code: string | undefined): never {
    log.warn('comms log: a read failed', { organizationId, what, code });
    throw new Error(COMMS_LOG_UNREADABLE_WORDS);
}

/** Who this viewer reads as. */
export function commsLogReaderOf(viewer: Pick<CommsLogViewer, 'permissions'>, leads: boolean): CommsLogReader {
    if (permissionSatisfied(viewer.permissions, 'comms:manage') || permissionSatisfied(viewer.permissions, 'request:dispatch')) return 'all';
    return leads ? 'lead' : 'own';
}

/**
 * Judge these operations for this viewer, `id → opens in full`. Clearance and markers with the host-org manage and owner bypass; a draft
 * only to its staff, deputies and roster; a PIN operation (is_special) only to the same (the stub names nobody and nothing). The
 * reader's roster rows and live RUN grants are read for the drafts and PIN operations they clear. Read a chunk at a time (an in-list
 * stays under the gateway's URL cut). An operation not found is not opened. A failed read throws: never a page that might hold one.
 */
async function judgeOperations(organizationId: string, viewer: CommsLogViewer, ids: readonly string[], into: Map<string, boolean>): Promise<void> {
    for (const chunk of chunksOf([...ids].sort(), OPS_JUDGE_CHUNK)) {
        let opens: Set<string>;
        try {
            opens = await operationsReaderOpens(organizationId, { ...viewer, organizationId }, chunk);
        } catch (e) {
            unreadable(organizationId, `operations (${kindOf(e)})`, undefined);
        }
        for (const id of chunk) into.set(id, false);
        for (const id of opens) into.set(String(id).toLowerCase(), true);
    }
}

/** The nets a lead reads: each led unit's LiveKit net and any Discord voice net bound for that unit. */
async function leadRooms(organizationId: string, led: readonly number[]): Promise<string[]> {
    const rooms = led.map(roomForUnit);
    if (led.length === 0) return rooms;
    const { data, error } = await supabase.from('comms_nets')
        .select('discord_channel_id')
        .eq('organization_id', organizationId)
        .eq('scope', 'unit')
        .eq('carrier', 'discord_voice')
        .in('unit_id', [...led])
        .not('discord_channel_id', 'is', null)
        .order('discord_channel_id', { ascending: true })
        .limit(led.length);
    if (error) unreadable(organizationId, 'lead nets', error.code);
    for (const r of (data ?? []) as Array<{ discord_channel_id: string | null }>) {
        if (typeof r.discord_channel_id === 'string') rooms.push(roomForDiscord(r.discord_channel_id));
    }
    return rooms;
}

const quoted = (v: string): string => `"${v}"`;

/**
 * A read of the lines as the page's rules need it (the page's read and the withheld scan share them): one door, written once. Each read
 * puts its own order and limit in its own chain, before the rules (PostgREST's builder takes a filter after either), so the cap is in
 * the chain the list-cap guard reads.
 */
interface LineQuery extends PromiseLike<{ data: unknown; error: { code?: string } | null }> {
    eq(column: string, value: string): LineQuery;
    is(column: string, value: null): LineQuery;
    or(filters: string): LineQuery;
    gte(column: string, value: string): LineQuery;
    lt(column: string, value: string): LineQuery;
}

/**
 * subset `comms_log`: a page of lines, newest first (keyset on at, id), 100 at most, as THIS viewer may read them. A Client is refused
 * by role id here too (the subset is Client-denied). A failed read throws.
 */
export async function getCommsLog(organizationId: string, viewer: CommsLogViewer, query: CommsLogQuery = {}): Promise<CommsLogPage> {
    if (!organizationId) throw new Error('getCommsLog: organizationId is required');
    if (!viewer || !isPositiveInt(viewer.id)) throw new Error('getCommsLog: a viewer is required');
    if (await isClientCallerFailClosed(organizationId, viewer)) {
        throw new SecurityDenial('You do not have access to this.', { auditEvent: 'authz.client.denied', fields: { organizationId, userId: viewer.id } });
    }
    let led: number[] = [];
    try {
        led = commsLogReaderOf(viewer, false) === 'all' ? [] : await ledUnitIds(organizationId, viewer.id);
    } catch (e) {
        unreadable(organizationId, `led units (${kindOf(e)})`, undefined);
    }
    const reader = commsLogReaderOf(viewer, led.length > 0);
    // An operation's lines only to a reader the operations read admits: operations:view (SUBSET_REQUIRED_PERMISSION.operations) and
    // the org's Operations switched on (SUBSET_REQUIRED_FEATURE.operations), as the comms board and the op net's floor ask. No bypass
    // while it is off: neither of those gates has one. A switch that cannot be read fails the page, never a page short of lines.
    let readsOperations = false;
    if (permissionSatisfied(viewer.permissions, 'operations:view')) {
        const on = await moduleSwitchOf(organizationId, 'operations');
        if (on === null) unreadable(organizationId, 'the Operations switch', undefined);
        readsOperations = on;
    }
    // operations:manage opens every operation of its own org in full (operationVerdict's bypass and staff line): nothing to judge.
    const seesEveryOperation = readsOperations && permissionSatisfied(viewer.permissions, 'operations:manage');
    const judgesOperations = readsOperations && !seesEveryOperation;
    const me = viewer.id;
    const rooms = reader === 'lead' ? await leadRooms(organizationId, led) : [];

    /** The page's rules on any read of the lines: the reader's reach, a deleted operation's net, the withheld operations, the filters. */
    const scoped = (q: LineQuery, hidden: readonly string[]): LineQuery => {
        let out = q.eq('organization_id', organizationId);
        if (reader === 'lead') {
            out = out.or(`net_key.in.(${rooms.map(quoted).join(',')}),subject_id.eq.${me},actor_id.eq.${me}`);
        } else if (reader === 'own') {
            out = out.or(`subject_id.eq.${me},actor_id.eq.${me}`);
        }
        // An operation's net with no operation behind it (deleted since) is withheld from everyone: its clearance can no longer be read.
        out = out.or(`operation_id.not.is.null,net_key.not.like.${OP_RADIO_ROOM_PREFIX}*`);
        // A reader the operations read does not admit reads no operation's line at all.
        if (!readsOperations) out = out.is('operation_id', null);
        if (hidden.length > 0) out = out.or(`operation_id.is.null,operation_id.not.in.(${hidden.join(',')})`);
        if (query.net !== undefined) out = out.eq('net_key', query.net);
        if (query.member !== undefined) out = out.or(`subject_id.eq.${query.member},actor_id.eq.${query.member}`);
        if (query.since !== undefined) out = out.gte('at', query.since);
        if (query.until !== undefined) out = out.lt('at', query.until);
        if (query.before !== undefined) {
            out = out.or(`at.lt.${quoted(query.before.at)},and(at.eq.${quoted(query.before.at)},id.lt.${query.before.id})`);
        }
        return out;
    };
    const readPage = async (hidden: readonly string[]): Promise<Array<Tables<'comms_log'>>> => {
        const { data, error } = await scoped(supabase.from('comms_log').select(COMMS_LOG_SELECT)
            .order('at', { ascending: false }).order('id', { ascending: false }).limit(COMMS_LOG_PAGE) as unknown as LineQuery, hidden);
        if (error) unreadable(organizationId, 'lines', error.code);
        return (data ?? []) as Array<Tables<'comms_log'>>;
    };

    // Every operation a line can belong to is withheld when the reader cannot open it in full, whatever its status (a Scheduled operation's
    // Discord channel has lines before it goes live). The scan reads the operation of the next OPS_SCAN_WINDOW lines the page could show
    // and withholds each one the reader cannot see that stands before the page's last visible line, until a window names none; then the
    // page is read, and checked again (a line written since names an operation the scan did not judge). The last read's filter held every
    // withheld operation, so the page is SQL's own answer.
    const judged = new Map<string, boolean>();
    const hidden: string[] = [];
    const withhold = (ids: readonly string[]): void => {
        hidden.push(...ids);
        if (hidden.length > WITHHELD_MAX) unreadable(organizationId, 'operations past the cap', undefined);
    };
    const opsOf = async (ids: ReadonlyArray<string | null>): Promise<void> => {
        const unjudged = [...new Set(ids.filter((id): id is string => id !== null && !judged.has(id)))];
        if (unjudged.length > 0) await judgeOperations(organizationId, viewer, unjudged, judged);
    };
    const scan = async (): Promise<void> => {
        for (;;) {
            const { data, error } = await scoped(supabase.from('comms_log').select('operation_id')
                .order('at', { ascending: false }).order('id', { ascending: false }).limit(OPS_SCAN_WINDOW) as unknown as LineQuery, hidden);
            if (error) unreadable(organizationId, 'lines', error.code);
            const ops = ((data ?? []) as Array<{ operation_id: string | null }>)
                .map((r) => (typeof r.operation_id === 'string' ? r.operation_id.toLowerCase() : null));
            await opsOf(ops);
            const newly = new Set<string>();
            let visible = 0;
            for (const id of ops) {
                if (id !== null && judged.get(id) !== true) newly.add(id);
                else if (++visible >= COMMS_LOG_PAGE) break;
            }
            if (newly.size === 0) return;
            withhold([...newly]);
        }
    };
    let rows: Array<Tables<'comms_log'>>;
    for (;;) {
        if (judgesOperations) await scan();
        rows = await readPage(hidden);
        if (!judgesOperations) break;
        const named = [...new Set(rows.map((r) => r.operation_id).filter((v): v is string => typeof v === 'string').map((v) => v.toLowerCase()))];
        await opsOf(named);
        const newlyHidden = named.filter((id) => judged.get(id) !== true && !hidden.includes(id));
        if (newlyHidden.length === 0) break;
        withhold(newlyHidden);
    }
    const lines = rows.map(toCommsLogLine).filter((l) => l !== null);
    const last = lines[lines.length - 1];
    return {
        reader,
        lines,
        meta: listMetaOf(lines, COMMS_LOG_PAGE, (l) => l.at),
        next: lines.length >= COMMS_LOG_PAGE && last ? { at: last.at, id: last.id } : null,
    };
}

/** A cursor a client sent back, shape-checked (null for anything malformed). */
export function parseCommsLogCursor(at: unknown, id: unknown): CommsLogCursor | null {
    if (typeof at !== 'string' || typeof id !== 'string' || !UUID_RE.test(id)) return null;
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) return null;
    return { at: new Date(ms).toISOString(), id: id.toLowerCase() };
}

// ---------------------------------------------------------------------------
// An operation's record (the debrief; never swept)
// ---------------------------------------------------------------------------

/**
 * Copy this operation's lines into operation_comms_record (onOperationConcluded's own try/catch). Idempotent on source_line_id, so a
 * reopen and a second conclude add only the lines written since. Writes no attendance: voice is never a mark. Throws on a failed
 * read or write (the caller logs it; the conclude stands). Answers how many lines it holds now from this copy.
 */
export async function copyOperationCommsRecord(organizationId: string, operationId: string): Promise<number> {
    if (!organizationId) throw new Error('copyOperationCommsRecord: organizationId is required');
    if (typeof operationId !== 'string' || !UUID_RE.test(operationId)) throw new Error('copyOperationCommsRecord: an operation id is required');
    const opId = operationId.toLowerCase();
    let copied = 0;
    let after: { at: string; id: string } | null = null;
    // 054's column, until the database says it is not there (then every page and write goes on without it).
    let withFrom = true;
    type CopiedLine = Pick<Tables<'comms_log'>, 'id' | 'at' | 'kind' | 'net_name' | 'actor_id' | 'subject_id' | 'reached' | 'words'> & { from_net_name?: string | null };
    const readPage = (cursor: { at: string; id: string } | null) => {
        let q = supabase.from('comms_log')
            .select(withFrom ? OP_RECORD_COPY_SELECT : OP_RECORD_COPY_SELECT_049)
            .eq('organization_id', organizationId)
            .eq('operation_id', opId);
        if (cursor !== null) q = q.or(`at.gt.${quoted(cursor.at)},and(at.eq.${quoted(cursor.at)},id.gt.${cursor.id})`);
        return q.order('at', { ascending: true }).order('id', { ascending: true }).limit(RECORD_PAGE);
    };
    const writeChunk = (chunk: readonly CopiedLine[]) => supabase.from('operation_comms_record')
        .upsert(chunk.map((r) => ({
            source_line_id: r.id,
            organization_id: organizationId,
            operation_id: opId,
            at: r.at,
            kind: r.kind,
            net_name: r.net_name,
            ...(withFrom ? { from_net_name: r.from_net_name ?? null } : {}),
            actor_id: r.actor_id,
            subject_id: r.subject_id,
            reached: r.reached,
            words: r.words,
        })), { onConflict: 'source_line_id', ignoreDuplicates: true });
    const goWithoutFrom = () => {
        withFrom = false;
        log.warn('comms record: v16-upgrade.sql has not run, copied without the from net', { organizationId });
    };
    while (copied < RECORD_MAX) {
        let { data, error } = await readPage(after);
        if (withFrom && isFromNetNameMissing(error)) {
            goWithoutFrom();
            ({ data, error } = await readPage(after));
        }
        if (error) throw new Error(`copyOperationCommsRecord: the lines could not be read (${error.code})`);
        // Either column list (the select string is a union, so its row type is not inferred): a line with or without its from.
        const rows = (data ?? []) as unknown as CopiedLine[];
        if (rows.length === 0) break;
        for (const chunk of chunksOf(rows)) {
            let { error: writeError } = await writeChunk(chunk);
            if (withFrom && isFromNetNameMissing(writeError)) {
                goWithoutFrom();
                ({ error: writeError } = await writeChunk(chunk));
            }
            if (writeError) throw new Error(`copyOperationCommsRecord: the record could not be written (${writeError.code})`);
        }
        copied += rows.length;
        if (rows.length < RECORD_PAGE) break;
        const last = rows[rows.length - 1];
        after = { at: last.at, id: last.id };
    }
    // Never a silent cut: the debrief draws its own cut line at ON_THE_NET_MAX, but a record stopped here is said in the log.
    if (copied >= RECORD_MAX) log.warn('comms record: the copy stopped at its cap, later lines were not copied', { organizationId, operationId: opId, cap: RECORD_MAX });
    return copied;
}

/**
 * The debrief's "On the net": this operation's record, oldest first, read a page at a time (keyset on at, source_line_id) up to
 * ON_THE_NET_MAX lines; `cut` says the record holds more than were read (never a short record drawn as the whole night). Throws
 * on a failed read.
 */
export async function readOperationCommsRecord(organizationId: string, operationId: string): Promise<{ lines: OpCommsRecordLine[]; cut: boolean }> {
    if (!organizationId) throw new Error('readOperationCommsRecord: organizationId is required');
    if (typeof operationId !== 'string' || !UUID_RE.test(operationId)) return { lines: [], cut: false };
    const rows: Array<Tables<'operation_comms_record'>> = [];
    let after: { at: string; id: string } | null = null;
    for (;;) {
        let q = supabase.from('operation_comms_record')
            .select(OP_RECORD_SELECT)
            .eq('organization_id', organizationId)
            .eq('operation_id', operationId.toLowerCase());
        if (after !== null) q = q.or(`at.gt.${quoted(after.at)},and(at.eq.${quoted(after.at)},source_line_id.gt.${after.id})`);
        // One past the most it carries, so a longer record says it was cut; never more than a page a read.
        const wanted = ON_THE_NET_MAX + 1 - rows.length;
        const { data, error } = await q.order('at', { ascending: true }).order('source_line_id', { ascending: true })
            .limit(Math.min(wanted, ON_THE_NET_PAGE));
        if (error) unreadable(organizationId, 'operation record', error.code);
        const page = (data ?? []) as Array<Tables<'operation_comms_record'>>;
        rows.push(...page);
        if (rows.length > ON_THE_NET_MAX || page.length < ON_THE_NET_PAGE || page.length === 0) break;
        const last = page[page.length - 1];
        after = { at: last.at, id: last.source_line_id };
    }
    const cut = rows.length > ON_THE_NET_MAX;
    return { lines: rows.slice(0, ON_THE_NET_MAX).map(toOpCommsRecordLine).filter((l) => l !== null), cut };
}

/**
 * Operations are being deleted (deleteOperation, operation:create's undo, the console's purge): their Discord channels' lines go
 * first. 049 keeps a deleted operation's lines with operation_id NULL, and the readers withhold an `op-radio-` net's such lines from
 * everyone, but a Discord channel's key (`discord-voice-<channel>`) does not say it was an operation's: left behind, who was on a
 * classified operation's channel (and the name it was made under) would reach every reader. Throws on a failed write, so the caller
 * refuses the delete rather than leave them. Answers how many went.
 */
export async function forgetOperationsDiscordLines(organizationId: string, operationIds: readonly string[]): Promise<number> {
    if (!organizationId) throw new Error('forgetOperationsDiscordLines: organizationId is required');
    const ids = [...new Set(operationIds.filter((id) => typeof id === 'string' && UUID_RE.test(id)).map((id) => id.toLowerCase()))].sort();
    let gone = 0;
    for (const chunk of chunksOf(ids)) {
        const { count, error } = await supabase.from('comms_log')
            .delete({ count: 'exact' })
            .eq('organization_id', organizationId)
            .in('operation_id', chunk)
            .eq('carrier', 'discord_voice');
        if (error) {
            log.warn('comms log: a deleted operation\'s Discord lines could not be removed', { organizationId, code: error.code });
            throw new Error('The operation\'s comms log could not be cleared. Try again.');
        }
        gone += count ?? 0;
    }
    return gone;
}

/** One operation's Discord channel lines (forgetOperationsDiscordLines). */
export async function forgetOperationDiscordLines(organizationId: string, operationId: string): Promise<number> {
    if (!organizationId) throw new Error('forgetOperationDiscordLines: organizationId is required');
    return forgetOperationsDiscordLines(organizationId, [operationId]);
}
