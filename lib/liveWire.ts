// The live relay's wire: what GET /api/live speaks, shared by the server (api/live.ts, lib/live/hub.ts), the
// browser's reader and the tests. It imports only the permission ladder, which itself imports nothing, so the
// browser program can hold it without dragging any server code in.
//
// Server-Sent Events, one JSON line per message: `data: {"event":"request_update","payload":{...}}` for an org signal,
// the same line with `"control"` for one of the five control events, and a `: hb` comment as the heartbeat. No `id:`
// and no replay: a reconnect refetches the hot subsets.

import { permissionSatisfied } from './permissionImplications.js';

/** The header every open must carry. A cross-origin page cannot add it without a preflight, and the door answers none. */
export const LIVE_HEADER = 'x-myrsi-live';
export const LIVE_HEADER_VALUE = '1';

/** The org stream's path. */
export const LIVE_PATH = '/api/live';
/** The board stream's prefix: `/api/live/board/<operationId>`. */
export const LIVE_BOARD_PATH = '/api/live/board';
/** The door's own bare 404 (a host that is no tenant, a board id that is no id): never words for a screen. */
export const LIVE_NOT_FOUND_WORDS = 'Not found';
/**
 * What the board door answers when the dispatcher refuses operation:board_admit, and the board's client stops on: 401 and
 * 403, the ONE 404 for an operation it will not name (none, another org's, a PIN stub, hidden), and 409. Anything else (a
 * 429, a 503 hold, a 500 fault) is retried with backoff.
 */
export const LIVE_BOARD_REFUSALS: readonly number[] = [401, 403, 404, 409];

/** The board stream's one signal: a delta of the tactical board, as the old capability channel carried it. */
export const BOARD_EVENT = 'board_element_update';
/** A board message over this goes as a `resync` instead: the board re-reads. */
export const LIVE_BOARD_MAX_BYTES = 16 * 1024;

/** Re-judging (lib/live/recheck.ts): a board stream's admission is run again this often (today's rotation window). */
export const LIVE_BOARD_RECHECK_MS = 30_000;
/** The minute pass: every org with streams re-judged in one batched read, for whatever a signal missed. */
export const LIVE_MINUTE_PASS_MS = 60_000;
/** The phase tick: a clock-driven close is seen within this, on the cached settings read. */
export const LIVE_PHASE_TICK_MS = 15_000;

/** A comment line every 25 s, inside Cloudflare's 100 s idle cut. */
export const LIVE_HEARTBEAT_MS = 25_000;

/** The five control events. */
export const LIVE_CONTROL_EVENTS = ['ready', 'resync', 'reconnect', 'closed', 'end'] as const;
export type LiveControlEvent = (typeof LIVE_CONTROL_EVENTS)[number];

/**
 * Why a stream was ended. `signed_out`, `revoked`, `expired` and `access`: do not reconnect until the session says so.
 * `replaced`: the member opened more streams than a cap allows and this, the oldest, made way.
 */
export const LIVE_END_REASONS = ['signed_out', 'revoked', 'expired', 'access', 'replaced'] as const;
export type LiveEndReason = (typeof LIVE_END_REASONS)[number];

/**
 * The caps. Per session, per member and per Discord identity (one person across every org they joined) end the opener's own
 * oldest. A Client's streams have a share of the org and of the process, past which a Client is refused. At the address, org
 * and process caps a member's open ends the oldest Client stream that cap counts, and is refused only when there is none; a
 * Client is refused.
 */
export const LIVE_CAPS = {
    perSession: 6,
    perMember: 12,
    perIdentity: 12,
    perAddress: 24,
    perOrg: 1_000,
    perProcess: 5_000,
    clientsPerOrg: 100,
    clientsPerProcess: 1_000,
} as const;

/** A stream whose socket buffer passes this stops receiving signals until it drains. */
export const LIVE_BACKPRESSURE_BYTES = 64 * 1024;
/** Still blocked after this, the stream is closed (the browser reconnects and resyncs). */
export const LIVE_BLOCKED_CLOSE_MS = 30_000;
/** More signals than this to one stream in one second collapse into one `resync` at the end of that second. */
export const LIVE_BURST_PER_SECOND = 20;
/** The door's own limiter: opens a minute per address. */
export const LIVE_OPENS_PER_MINUTE = 30;
/** What a refused open (a cap, the drain) asks the caller to wait, in seconds. */
export const LIVE_RETRY_AFTER_S = 5;

export interface LiveSignalFrame {
    event: string;
    payload: Record<string, unknown>;
}

export interface LiveControlFrame {
    control: LiveControlEvent;
    data?: Record<string, unknown>;
}

export type LiveFrame = LiveSignalFrame | LiveControlFrame;

/** One SSE message carrying an org signal. */
export function encodeSignal(event: string, payload: Record<string, unknown>): string {
    return `data: ${JSON.stringify({ event, payload } satisfies LiveSignalFrame)}\n\n`;
}

/** One SSE message carrying a control event. */
export function encodeControl(control: LiveControlEvent, data?: Record<string, unknown>): string {
    const frame: LiveControlFrame = data ? { control, data } : { control };
    return `data: ${JSON.stringify(frame)}\n\n`;
}

/** The heartbeat: a comment line, which every SSE reader skips. */
export const HEARTBEAT_LINE = ': hb\n\n';

/** Parse one `data:` line's JSON back into a frame; null when it is neither shape. */
export function parseFrame(json: string): LiveFrame | null {
    let v: unknown;
    try { v = JSON.parse(json); } catch { return null; }
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    if (typeof o.control === 'string' && (LIVE_CONTROL_EVENTS as readonly string[]).includes(o.control)) {
        return o.data && typeof o.data === 'object' ? { control: o.control as LiveControlEvent, data: o.data as Record<string, unknown> } : { control: o.control as LiveControlEvent };
    }
    if (typeof o.event === 'string' && o.payload && typeof o.payload === 'object') {
        return { event: o.event, payload: o.payload as Record<string, unknown> };
    }
    return null;
}

// The staff verdict. Moved here from contexts/DataCoreContext.tsx so the server and the tests share it: the server now
// decides who receives staff signals. Academy's staff reads sit on academy:instruct (academy:view is every member's), so
// the join follows the read permission, not the namespace; the clearance synonym satisfies intel:view through the ladder.
export const STAFF_JOIN_PERMS = [
    'operations:view', 'intel:view',
    'hr:view', 'fleet:view', 'wiki:view', 'gov:view', 'alliance:view',
    'finance:view', 'qm:view', 'warehouse:view', 'academy:instruct',
] as const;

/** The viewer's role against the org's system Client role. Null or absent on either side means it cannot be placed. */
export interface StaffJoinRole {
    roleId: number | null | undefined;
    clientRoleId: number | null | undefined;
}

/**
 * Whether a member's stream carries staff signals: a staff join permission (through permissionSatisfied, so an implied
 * one counts), never a member on the system Client role id, and nobody while the role cannot be placed (no Client role
 * id, or no role id on the member). The role is REQUIRED: there is no call that makes no Client claim. The derived tier
 * plays no part.
 */
export function joinsStaffChannel(perms: readonly string[] | null | undefined, role: StaffJoinRole): boolean {
    if (!role || typeof role.clientRoleId !== 'number' || typeof role.roleId !== 'number') return false;
    if (role.roleId === role.clientRoleId) return false;
    return STAFF_JOIN_PERMS.some(p => permissionSatisfied(perms ?? [], p));
}

/** The event only its addressees receive, each seeing only themselves named. */
export const ADDRESSED_EVENT = 'notification_update';

/**
 * Staff events that also reach the one member they name, whatever that member's staff verdict: the event and the payload
 * field holding the member's id. `responder_change` goes to the staff streams and to the named responder's own streams,
 * so a responder holding request:accept alone keeps their own toast and the dock's own-net read, and no other off-staff
 * stream (a Client's included) hears it.
 */
export const STAFF_NAMED_EVENTS: Readonly<Record<string, string>> = Object.freeze({ responder_change: 'userId' });

/**
 * The request board's news: heard by exactly the streams whose member reads the whole request board (the admission's
 * `requestBoard` verdict, lib/db/requestScope.ts canReadRequestBoard: a board permission, never the Client role and never while
 * it cannot be placed), whatever their staff verdict and whatever topic carries it. A responder holding `request:accept` alone
 * hears it; a staff member who cannot read the board, and every Client, does not.
 */
export const REQUEST_BOARD_EVENTS: ReadonlySet<string> = new Set(['new_request']);

/**
 * A request's own news: heard, on whichever topic it came, by exactly the streams whose member reads the request it names
 * (lib/db/requestScope.ts readsRequest: the request board's readers, its requester, and a responder crewing it unless the member
 * is on the Client role), judged in the hub from each stream's own verdicts and the request's rows read on the server, never from
 * the payload. When those rows could not be read, a stream off the board hears it naming no request (`{}`: its list re-reads); a
 * signal naming no request (a purge) reaches every stream so.
 */
export const REQUEST_ADDRESSED_EVENTS: ReadonlySet<string> = new Set(['request_update', 'request_delete']);

/** The member a STAFF_NAMED_EVENTS signal names; null for any other event or a payload naming no member id. */
export function namedMemberOf(event: string, payload: Record<string, unknown>): number | null {
    const field = Object.prototype.hasOwnProperty.call(STAFF_NAMED_EVENTS, event) ? STAFF_NAMED_EVENTS[event] : undefined;
    if (!field) return null;
    const id = payload[field];
    return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;
}

/** The member ids a `notification_update` names (`targetUserIds`, or the older scalar `targetUserId`). */
export function addresseesOf(payload: Record<string, unknown>): number[] {
    const many = payload.targetUserIds;
    if (Array.isArray(many)) return many.filter((v): v is number => typeof v === 'number' && Number.isInteger(v));
    const one = payload.targetUserId;
    return typeof one === 'number' && Number.isInteger(one) ? [one] : [];
}
