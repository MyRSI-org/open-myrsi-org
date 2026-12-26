// =============================================================================
// The comms log: what the server answers the screens. Import-free, so the browser program may read it. The writer and the readers
// are lib/db/commsLog.ts.
// =============================================================================

/** 049's comms_log_kind_check, in the drawn order. */
export const COMMS_LOG_KINDS = [
    'net_opened', 'joined', 'left', 'moved', 'asked', 'invited', 'accepted', 'declined', 'undone', 'withdrawn', 'lapsed',
    'all_stations', 'client_on', 'cut_off', 'hailed',
] as const;
export type CommsLogKind = typeof COMMS_LOG_KINDS[number];
export const isCommsLogKind = (v: unknown): v is CommsLogKind => typeof v === 'string' && (COMMS_LOG_KINDS as readonly string[]).includes(v);

/** The carriers a line can name (049's comms_log_carrier_check holds the full list; a voice event is one of these two). */
export type CommsLogCarrier = 'livekit' | 'discord_voice';

/**
 * One line as a reader gets it. Never a name: `actorId` and `subjectId` render through MemberChip as of today, so anonymising a
 * departed member reaches the log. `netName` is the snapshot taken when the line was written.
 *
 * What each kind carries:
 *   net_opened   the first presence on a quiet net (a session opens); actor = who opened it.
 *   joined/left  subject on or off the net; `listen` talk | monitor on a join.
 *   lapsed       WITH an actor: an order nobody answered (subject the member it named). WITHOUT: the subject's radio stopped
 *                reporting and its lease ran out ("shown off voice").
 *                moved/asked/invited/accepted/declined/undone/withdrawn an order and its answer; actor = who ordered,
 *                subject = whom. all_stations actor = the sender, `words` the call, `reached` how many it reached.
 *                client_on a request's client joined its net; no subject (no name), `requestId` set. cut_off subject
 *                lost the net. hailed actor wanted subject on this net ("get their attention").
 */
export interface CommsLogLineView {
    id: string;
    at: string;
    kind: CommsLogKind;
    netKey: string;
    netName: string;
    /** A moved or asked line: the net the member was taken from, as it read then (054). Null on every other line and when not known. */
    fromNetName: string | null;
    carrier: string | null;
    listen: 'talk' | 'monitor' | null;
    actorId: number | null;
    subjectId: number | null;
    reached: number | null;
    words: string | null;
    requestId: string | null;
    operationId: string | null;
}

/** Who the page was read as: everything (comms:manage or request:dispatch), a lead (their units' nets and their own lines), their own lines. */
export type CommsLogReader = 'all' | 'lead' | 'own';

/** The keyset cursor of the next (older) page: the last line's `at` and `id`. */
export interface CommsLogCursor { at: string; id: string }

/** subset `comms_log`: a page, newest first, 100 at most. `meta` vouches for the page because every filter ran in SQL. */
export interface CommsLogPage {
    reader: CommsLogReader;
    lines: CommsLogLineView[];
    meta: { cap: number; returned: number; saturated: boolean; oldestIncludedAt: string | null };
    /** Null when this page was the last. */
    next: CommsLogCursor | null;
}

/** The page size, and the most any page asks of PostgREST (under its 1,000-row cut). */
export const COMMS_LOG_PAGE = 100;

/** How long the log keeps a line; an operation's lines outlive it in its debrief (operation_comms_record). */
export const COMMS_LOG_RETENTION_DAYS = 90;

/** The most lines of an operation's record the debrief carries (oldest first); past it the debrief says the record was cut. */
export const ON_THE_NET_MAX = 2_000;

/** One line of an operation's record, as the debrief reads it (copied at conclude; never swept). */
export interface OpCommsRecordLine {
    at: string;
    kind: CommsLogKind;
    netName: string;
    fromNetName: string | null;
    actorId: number | null;
    subjectId: number | null;
    reached: number | null;
    words: string | null;
}

/** comms:hail's answer: its reach, stated. */
export interface CommsHailResult { reached: 1 }
