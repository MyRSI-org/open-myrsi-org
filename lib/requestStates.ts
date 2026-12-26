/**
 * Clients — the service-request ladder, in ONE place.
 *
 * The stored `status` is still the ten pre-v16 enum words: the Postgres enum is shared by two
 * tables, the repo has no ADD VALUE precedent, and README rule 2 forbids ALTER TYPE on a live
 * column.
 *
 *   It arrived with nobody on duty
 *                carries the reason — the org's fault, never the client's) TRIAGED = Triaged
 *                ACCEPTED = Accepted (its own tab on the canvas) EN ROUTE = In-Progress CLOSED =
 *                every terminal status, as one of the two closes: COMPLETED (Success — or Failed
 *                / GameError: a completion with a bad outcome, rendered "Failed") and STOOD
 *                DOWN.
 *
 * The seven surfaces that each carried their own active-status list read these sets instead.
 * Plain module: no React, no DB — the server's transition guard and the client's tabs are the
 * same table.
 */

import { ServiceRequestStatus, UrgencyLevel } from '../types.js';
import type { QueuedReason, RequestDoor } from '../types.js';

const S = ServiceRequestStatus;

export const ACTIVE_REQUEST_STATUSES: readonly ServiceRequestStatus[] = [S.Submitted, S.Triaged, S.Accepted, S.InProgress];
export const TERMINAL_REQUEST_STATUSES: readonly ServiceRequestStatus[] = [S.Success, S.Failed, S.Cancelled, S.Refused, S.Aborted, S.GameError];
/** A completion carries an outcome (3b: "Completing asks for an outcome"). */
export const COMPLETED_STATUSES: readonly ServiceRequestStatus[] = [S.Success, S.Failed, S.GameError];
/** A stand-down carries a reason the client reads. */
export const STOOD_DOWN_STATUSES: readonly ServiceRequestStatus[] = [S.Cancelled, S.Refused, S.Aborted];
/** 4b "Stand it down and the crew turns around": the client may stand down until the crew is on site. */
export const CLIENT_CANCELLABLE: readonly ServiceRequestStatus[] = [S.Submitted, S.Triaged, S.Accepted];

export const REQUEST_DOORS: readonly RequestDoor[] = ['public_page', 'directory', 'client_home', 'logged_by_member'];
export const QUEUED_REASONS: readonly QueuedReason[] = ['no_units', 'duty_off'];

/** Every one is registered in lib/statusVocabulary.ts. */
export type RequestWord = 'Needs triage' | 'Queued' | 'Triaged' | 'Accepted' | 'En route' | 'Completed' | 'Failed' | 'Stood down';

export function isActiveStatus(status: ServiceRequestStatus): boolean {
    return ACTIVE_REQUEST_STATUSES.includes(status);
}

export function isTerminalStatus(status: ServiceRequestStatus): boolean {
    return TERMINAL_REQUEST_STATUSES.includes(status);
}

export function requestWord(r: { status: ServiceRequestStatus; queuedReason?: QueuedReason | null }): RequestWord {
    switch (r.status) {
        case S.Submitted: return r.queuedReason ? 'Queued' : 'Needs triage';
        case S.Triaged: return 'Triaged';
        case S.Accepted: return 'Accepted';
        case S.InProgress: return 'En route';
        case S.Success: return 'Completed';
        case S.Failed:
        case S.GameError: return 'Failed';
        case S.Cancelled:
        case S.Refused:
        case S.Aborted: return 'Stood down';
    }
}

/** The four stops of the 3b rail. Accepted lights TRIAGED: a crew is named, nobody is moving yet. */
export type LadderStop = 'filed' | 'triaged' | 'en_route' | 'closed';

export function ladderStop(status: ServiceRequestStatus): LadderStop {
    if (status === S.Submitted) return 'filed';
    if (status === S.Triaged || status === S.Accepted) return 'triaged';
    if (status === S.InProgress) return 'en_route';
    return 'closed';
}

/**
 * The stops a row has actually PASSED — a lit stop means the row was there. CLOSED is
 * reachable from every active stop, so "everything up to the current stop" would light
 * EN ROUTE for a request refused at filing, implying a crew moved when none did. Read off
 * the stamps and the history the row carries: TRIAGED once it was triaged or taken (an
 * acceptance implies triage); EN ROUTE once it was launched — or completed, since the
 * crew that never pressed Launch still went (Accepted → Completed is a move); CLOSED once
 * terminal. FILED always.
 */
/**
 * The history rows that are MOVEMENTS — a status different from the row before it (in time
 * order) — as opposed to notes, which the writer files at the request's CURRENT status
 * (lib/db/requests.ts addRequestNote / addClientNote). The queue's LAST MOVEMENT line, the
 * detail's FACTS and the log all phrase a row by this rule, so a note written after an
 * acceptance is never read as "<note author> accepted it".
 */
export function movementEntries<T extends { status: ServiceRequestStatus; updatedAt: string }>(entries: ReadonlyArray<T> | null | undefined): T[] {
    const sorted = [...(entries ?? [])].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    const out: T[] = [];
    let prev: ServiceRequestStatus | null = null;
    for (const e of sorted) {
        if (prev === null || e.status !== prev) out.push(e);
        prev = e.status;
    }
    return out;
}

/** The newest movement (never a note), or null when the history is empty. */
export function lastMovementEntry<T extends { status: ServiceRequestStatus; updatedAt: string }>(entries: ReadonlyArray<T> | null | undefined): T | null {
    const moves = movementEntries(entries);
    return moves.length ? moves[moves.length - 1] : null;
}

export function litStops(r: {
    status: ServiceRequestStatus;
    triagedAt?: string | null;
    acceptedAt?: string | null;
    statusHistory?: ReadonlyArray<{ status: ServiceRequestStatus }> | null;
}): LadderStop[] {
    const seen = new Set<ServiceRequestStatus>([r.status, ...(r.statusHistory ?? []).map((h) => h.status)]);
    const completed = COMPLETED_STATUSES.includes(r.status);
    const lit: LadderStop[] = ['filed'];
    if (r.triagedAt || r.acceptedAt || completed || seen.has(S.Triaged) || seen.has(S.Accepted) || seen.has(S.InProgress)) lit.push('triaged');
    if (completed || seen.has(S.InProgress)) lit.push('en_route');
    if (isTerminalStatus(r.status)) lit.push('closed');
    return lit;
}

/**
 * The transition table — the server's guard and the modal's menu are this one function.
 * Nothing leaves a terminal status; a stand-down is reachable from every active stop.
 */
export function allowedTransitions(from: ServiceRequestStatus): readonly ServiceRequestStatus[] {
    switch (from) {
        case S.Submitted: return [S.Triaged, S.Accepted, S.Refused, S.Cancelled];
        case S.Triaged: return [S.Accepted, S.Refused, S.Cancelled];
        // A crew that never pressed Launch still did the job: the outcome outranks the stop.
        case S.Accepted: return [S.InProgress, S.Success, S.Failed, S.GameError, S.Cancelled, S.Aborted];
        case S.InProgress: return [S.Success, S.Failed, S.GameError, S.Aborted];
        default: return [];
    }
}

export function canTransition(from: ServiceRequestStatus, to: ServiceRequestStatus): boolean {
    // A re-triage (a new urgency or assignee on a Triaged row) is not a move; it is not offered
    // as one either — allowedTransitions is the menu, this is the guard.
    if (from === S.Triaged && to === S.Triaged) return true;
    return allowedTransitions(from).includes(to);
}

/** Stood down always carries a reason. */
export function needsReason(next: ServiceRequestStatus): boolean {
    return STOOD_DOWN_STATUSES.includes(next);
}

/** The client's own stand-down reason — fixed words, never their free text. */
export const CLIENT_STAND_DOWN_REASON = 'No longer needed';
export const STAND_DOWN_REASON_MAX = 500;

// ── The queue's six counted tabs (canvas 3a) + ALL ───────────────

export type RequestTab = 'open' | 'needs_triage' | 'accepted' | 'en_route' | 'queued' | 'closed_today' | 'all';

/**
 * ALL is the un-filter, added after the canvas's six. It is the one tab that reaches PAST the
 * newest-200 window — the queue pages older rows in under it (the kit's honest tail, "Rows 1–N
 * of total · Load more"), so `requestTabs` never lists it: every row is in ALL by definition,
 * and a row's tabs are the STATES it is in.
 */
export const ALL_TAB: RequestTab = 'all';

export const REQUEST_TABS: readonly { key: RequestTab; label: string }[] = [
    { key: 'open', label: 'All open' },
    { key: 'needs_triage', label: 'Needs triage' },
    { key: 'accepted', label: 'Accepted' },
    { key: 'en_route', label: 'En route' },
    { key: 'queued', label: 'Queued' },
    { key: 'closed_today', label: 'Closed today' },
    { key: ALL_TAB, label: 'All' },
];

/** Midnight UTC of the day `now` falls in — "today" means the same day for every member of an org. */
export function startOfTodayUtc(now: number): number {
    const d = new Date(now);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

export interface TabRow {
    status: ServiceRequestStatus;
    queuedReason?: QueuedReason | null;
    closedAt?: string | null;
}

/** Every STATE tab a row belongs to — the six are counted FILTERS over one list, never six queues. ALL is implicit (see ALL_TAB). */
export function requestTabs(r: TabRow, now: number): RequestTab[] {
    const out: RequestTab[] = [];
    if (isActiveStatus(r.status)) out.push('open');
    const word = requestWord(r);
    if (word === 'Needs triage') out.push('needs_triage');
    if (word === 'Queued') out.push('queued');
    if (r.status === S.Accepted) out.push('accepted');
    if (r.status === S.InProgress) out.push('en_route');
    if (isTerminalStatus(r.status) && r.closedAt) {
        const closed = Date.parse(r.closedAt);
        if (Number.isFinite(closed) && closed >= startOfTodayUtc(now) && closed <= now) out.push('closed_today');
    }
    return out;
}

export interface RequestCounts {
    open: number;
    needs_triage: number;
    accepted: number;
    en_route: number;
    queued: number;
    closed_today: number;
    /** Every row in the viewer's scope — the ALL tab's count, and the total the paged tail counts towards. */
    all: number;
}

export function countTabs(rows: readonly TabRow[], now: number): RequestCounts {
    const counts: RequestCounts = { open: 0, needs_triage: 0, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: rows.length };
    for (const r of rows) for (const t of requestTabs(r, now)) counts[t] += 1;
    return counts;
}

/** What the rows held and the server's head counts say of the tabs, together. */
export interface WindowCounts {
    /** The held rows' own counts. */
    rows: RequestCounts;
    /** The window said it was not cut: the rows are the viewer's whole scope, so a row that lands or leaves moves the count. */
    whole: boolean;
    /** The counts to believe: the rows' while they are whole, else the server's; null when neither vouches. */
    counts: RequestCounts | null;
}

/**
 * The tabs counted over a list that may be cut (honest under the cap): from the rows the tabs would show while the
 * window holds them all, from the server's head counts when it does not. The queue and Home's strip read this one rule.
 */
export function windowCounts(rows: readonly TabRow[], now: number, meta: { saturated: boolean } | null, server: RequestCounts | null): WindowCounts {
    const own = countTabs(rows, now);
    const whole = meta !== null && !meta.saturated;
    return { rows: own, whole, counts: whole ? own : server };
}

// ── Paging past the window (the ALL tab) ─────────────────────────────────────────

/** The oldest row shown so far, as the server stated it: the next page is everything strictly older. */
export interface RequestPageCursor {
    /** The row's `created_at` exactly as the server returned it — never re-parsed, or a microsecond tie skips a row. */
    before: string;
    /** The row's id, the tiebreak inside one timestamp (the same total order the window uses). */
    beforeId: string;
}

/** The queue's page size past the window, and the most a caller may ask for (the server clamps to this too). */
export const REQUEST_PAGE_SIZE = 50;
export const REQUEST_PAGE_MAX = 100;

/**
 * The ONE timestamp-cursor shape the server accepts: an ISO-8601 instant as PostgREST
 * states a timestamptz (`2026-09-20T10:11:12.123456+00:00`) — date-only through nine
 * fractional digits, `Z` or an offset (`+00:00`, `+0000`, a bare `+00`). Both places a
 * cursor meets a PostgREST filter read THIS const — `lib/db.ts` getRequestsPage (throws)
 * and `api/query.ts` (the requests page's `before` answers 400; the feed's `since` too) —
 * so the injection boundary cannot drift between the HTTP edge and the reader: the
 * alphabet admits no comma, paren or quote. SHAPE ONLY; the callers add `Date.parse` as
 * a rejection GATE (a calendar-impossible `2026-13-45` is refused, not sent to Postgres)
 * and never as a canonicaliser — the value travels verbatim, or a microsecond tie skips
 * a row.
 */
export const CURSOR_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

// ── The pickup clock ───────────────────────────────────────────────────

/** The urgency's pickup target — the pre-v16 "SLA" minutes, unchanged. */
export function pickupTargetMinutes(urgency: UrgencyLevel): number {
    switch (urgency) {
        case UrgencyLevel.Critical: return 60;
        case UrgencyLevel.High: return 240;
        case UrgencyLevel.Medium: return 720;
        case UrgencyLevel.Low: return 2880;
        default: return 720;
    }
}

export interface PickupRow {
    createdAt: string;
    acceptedAt?: string | null;
    urgency: UrgencyLevel;
}

const ms = (iso: string | null | undefined): number | null => {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : null;
};

/**
 * Pickup: from the moment the client pressed send to the moment a crew accepted — running
 * until then. Triage, reassignment and attaching never move `createdAt`, so nothing here can
 * restart it. Null when the filing time is unreadable.
 */
export function pickupMs(r: PickupRow, now: number): number | null {
    const filed = ms(r.createdAt);
    if (filed === null) return null;
    const accepted = ms(r.acceptedAt);
    return Math.max(0, (accepted ?? now) - filed);
}

export function pickupTargetMs(r: PickupRow): number {
    return pickupTargetMinutes(r.urgency) * 60_000;
}

/** Positive = time still inside the target; negative = over it. */
export function pickupRemainingMs(r: PickupRow, now: number): number | null {
    const elapsed = pickupMs(r, now);
    if (elapsed === null) return null;
    return pickupTargetMs(r) - elapsed;
}

export function isOverPickup(r: PickupRow, now: number): boolean {
    const remaining = pickupRemainingMs(r, now);
    return remaining !== null && remaining < 0;
}

export function formatDuration(msValue: number): string {
    const abs = Math.abs(msValue);
    const m = Math.floor(abs / 60_000);
    if (m < 60) return `${m}m`;
    const h = Math.floor(m / 60);
    if (h < 24) return `${h}h ${m % 60}m`;
    const d = Math.floor(h / 24);
    return `${d}d ${h % 24}h`;
}

/** The PICKUP cell's word: "14m left" while inside the target, "+6m over pickup" once past it, "—" when unreadable. */
export function pickupLabel(r: PickupRow, now: number): string {
    const remaining = pickupRemainingMs(r, now);
    if (remaining === null) return '·';
    if (remaining < 0) return `+${formatDuration(remaining)} over pickup`;
    return `${formatDuration(remaining)} left`;
}

// ── Doors ──────────────────────────────────────────────────────────────

/** The door as a clause for the log's filing entry ("… filed it from the public page"). */
export function requestDoorPhrase(door: RequestDoor | null | undefined): string | null {
    switch (door) {
        case 'public_page': return 'from the public page';
        case 'directory': return 'from the directory';
        case 'client_home': return 'from client home';
        case 'logged_by_member': return 'logged by a member';
        default: return null;
    }
}

export function requestDoorLabel(door: RequestDoor | null | undefined): string {
    switch (door) {
        case 'public_page': return 'Public page';
        case 'directory': return 'Directory';
        case 'client_home': return 'Client home';
        case 'logged_by_member': return 'Logged by a member';
        default: return '·';
    }
}

export function queuedReasonLabel(reason: QueuedReason | null | undefined): string | null {
    switch (reason) {
        case 'no_units': return 'Queued · no units were on duty when this arrived';
        case 'duty_off': return 'Queued · the org does not run shifts';
        default: return null;
    }
}

/**
 * The marks of the client's movement notice: the writer stamps these, and the open app (NotificationListener) toasts a
 * new unread row that carries them, once per row, as the client's one in-app tell. No other notice carries all four (a
 * responder's is type `responder`, the triage ask is an action).
 */
export const CLIENT_MOVEMENT_NOTICE = Object.freeze({ type: 'request', kind: 'fyi', category: 'about_me', source: 'request' } as const);

export const isClientMovementNotice = (row: { type?: unknown; kind?: unknown; category?: unknown; source?: unknown } | null | undefined): boolean =>
    !!row && row.type === CLIENT_MOVEMENT_NOTICE.type && row.kind === CLIENT_MOVEMENT_NOTICE.kind
    && row.category === CLIENT_MOVEMENT_NOTICE.category && row.source === CLIENT_MOVEMENT_NOTICE.source;
