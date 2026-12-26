/**
 * The client's words for a service request. The org works the request on the ladder in
 * lib/requestStates.ts; the client reads the SAME row in their own vocabulary: four stops —
 * SENT · SEEN · COMING · DONE — a headline that says whether anyone is coming, and a thread
 * of movements plus whatever was said to them. Internals are absent from the row before it
 * reaches the browser (lib/db.ts projectRequestForViewer), so this module only phrases what
 * it is given.
 *
 * Plain module, no React: the home, the thread and the list all read it, and the tests pin
 * the words here once.
 */

import { ServiceRequestStatus as S, DEFAULT_PUBLIC_PAGE_PURPOSE, PUBLIC_PAGE_PURPOSES, publicPurposeAnswersWork } from '../types.js';
import type { ServiceRequestStatus, QueuedReason, RequestDoor, RequestHistoryEntry, PublicPagePurpose } from '../types.js';
import { COMPLETED_STATUSES, STOOD_DOWN_STATUSES, isTerminalStatus } from './requestStates.js';
import { detectSubdomain } from './subdomain.js';

// ── The four stops ──────────────────────────────────────────────────────────────

export type ClientStop = 'sent' | 'seen' | 'coming' | 'done';

export const CLIENT_STOPS: ReadonlyArray<{ stop: ClientStop; label: string }> = Object.freeze([
    { stop: 'sent', label: 'SENT' },
    { stop: 'seen', label: 'SEEN' },
    { stop: 'coming', label: 'COMING' },
    { stop: 'done', label: 'DONE' },
]);

/** The stop a status sits at. COMING covers both a crew taking it and a crew moving — to the client that is one promise. */
export function clientStop(status: ServiceRequestStatus): ClientStop {
    if (status === S.Submitted) return 'sent';
    if (status === S.Triaged) return 'seen';
    if (status === S.Accepted || status === S.InProgress) return 'coming';
    return 'done';
}

/** The stops the row has passed, in order — a stand-down before a crew moved lights SENT and DONE only. */
export function clientLitStops(r: { status: ServiceRequestStatus; triagedAt?: string | null; acceptedAt?: string | null; statusHistory?: ReadonlyArray<{ status: ServiceRequestStatus }> | null }): ClientStop[] {
    const seen = new Set<ServiceRequestStatus>([r.status, ...(r.statusHistory ?? []).map((h) => h.status)]);
    const completed = COMPLETED_STATUSES.includes(r.status);
    const lit: ClientStop[] = ['sent'];
    if (r.triagedAt || r.acceptedAt || completed || seen.has(S.Triaged) || seen.has(S.Accepted) || seen.has(S.InProgress)) lit.push('seen');
    if (r.acceptedAt || completed || seen.has(S.Accepted) || seen.has(S.InProgress)) lit.push('coming');
    if (isTerminalStatus(r.status)) lit.push('done');
    return lit;
}

type StopTimesRow = {
    status: ServiceRequestStatus;
    createdAt: string;
    triagedAt?: string | null;
    acceptedAt?: string | null;
    closedAt?: string | null;
    statusHistory?: ReadonlyArray<{ status: ServiceRequestStatus; updatedAt: string }> | null;
};

/**
 * When the row reached each stop it has passed (the front desk's stops carry their times). Read from the row's own
 * stamps first (created, triaged, accepted, closed), then the first history row that moved there. A stop the row has
 * not passed has no time, and a passed stop with no stamp and no row that says when has none either: never a guess.
 */
export function clientStopTimes(r: StopTimesRow): Partial<Record<ClientStop, string>> {
    const rows = [...(r.statusHistory ?? [])].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    const firstAt = (match: (s: ServiceRequestStatus) => boolean): string | null => rows.find((h) => match(h.status))?.updatedAt ?? null;
    const lit = new Set(clientLitStops(r));
    const out: Partial<Record<ClientStop, string>> = { sent: r.createdAt };
    const taking = (s: ServiceRequestStatus) => s === S.Accepted || s === S.InProgress;
    if (lit.has('seen')) {
        const at = r.triagedAt || firstAt((s) => s === S.Triaged) || r.acceptedAt || firstAt(taking);
        if (at) out.seen = at;
    }
    if (lit.has('coming')) {
        const at = r.acceptedAt || firstAt(taking);
        if (at) out.coming = at;
    }
    if (lit.has('done')) {
        const at = r.closedAt || firstAt(isTerminalStatus);
        if (at) out.done = at;
    }
    return out;
}

/**
 * Since when the crew has been moving: the first history row that went In-Progress, while the row is In-Progress.
 * Null for any other status and when no row says when (the card then names the crew and no time).
 */
export function onTheWaySince(r: Pick<StopTimesRow, 'status' | 'statusHistory'>): string | null {
    if (r.status !== S.InProgress) return null;
    const rows = [...(r.statusHistory ?? [])].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    return rows.find((h) => h.status === S.InProgress)?.updatedAt ?? null;
}

// ── The headline ────────────────────────────────────────────────────────────────

/** One sentence at the top of the thread: is anyone coming. Never an ETA the org did not type. */
export function clientHeadline(r: { status: ServiceRequestStatus; queuedReason?: QueuedReason | null }): string {
    switch (r.status) {
        case S.Submitted: return r.queuedReason ? 'Nobody is on shift yet. It will wait.' : 'Sent. Waiting for the org to look at it.';
        case S.Triaged: return 'Somebody has seen it.';
        case S.Accepted: return 'A crew has taken it.';
        case S.InProgress: return 'Somebody is on the way.';
        case S.Success: return 'Done.';
        case S.Failed:
        case S.GameError: return 'The crew could not complete it.';
        default: return 'Stood down.';
    }
}

// ── The thread ──────────────────────────────────────────────────────────────────

export type ThreadTone = 'ok' | 'info' | 'warn' | 'mute';

export interface ThreadEntry {
    key: string;
    /** Who did it — a name the projection allowed, the org for the filing, "You" for the client's own. */
    who: string;
    /** The verb, in the client's words. */
    verb: string;
    at: string;
    /** Words addressed to the client (a visible note), or null for a plain movement. */
    note: string | null;
    tone: ThreadTone;
    /** The client's own entry. */
    mine: boolean;
}

/**
 * The fixed notes the pre-v16 writer put on transition rows (they read as no note — the
 * movement says it).
 */
const SYSTEM_NOTES: ReadonlySet<string> = new Set([
    'Request created', 'Ad-hoc request logged', 'Request accepted', 'Mission started.',
    'Request cancelled by client.', 'Request cancelled by dispatch.',
]);

const movementVerb = (status: ServiceRequestStatus): { verb: string; tone: ThreadTone } => {
    switch (status) {
        case S.Submitted: return { verb: 'received it', tone: 'mute' };
        case S.Triaged: return { verb: 'looked at it', tone: 'info' };
        case S.Accepted: return { verb: 'accepted your request', tone: 'ok' };
        case S.InProgress: return { verb: 'is on the way', tone: 'info' };
        case S.Success: return { verb: 'completed it', tone: 'ok' };
        case S.Failed:
        case S.GameError: return { verb: 'could not complete it', tone: 'warn' };
        case S.Refused: return { verb: 'could not take it', tone: 'mute' };
        case S.Aborted: return { verb: 'turned around', tone: 'mute' };
        case S.Cancelled: return { verb: 'stood it down', tone: 'mute' };
        default: return { verb: 'updated it', tone: 'mute' };
    }
};

/**
 * The entries of the client's thread, NEWEST FIRST, from the history the projection let
 * through (visible rows only — the caller passes the row as it arrived). A row whose status
 * differs from the one before it is a movement; a row with words on it and the same status is
 * something said to the client (or by them). The filing is the org receiving it.
 */
export function threadEntries(
    r: { statusHistory?: ReadonlyArray<RequestHistoryEntry> | null; clientId?: number | null },
    orgName: string,
    viewerId: number | null | undefined,
): ThreadEntry[] {
    const rows = [...(r.statusHistory ?? [])].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
    const out: ThreadEntry[] = [];
    let prev: ServiceRequestStatus | null = null;
    rows.forEach((h, i) => {
        const note = typeof h.note === 'string' && h.note.trim() !== '' && !SYSTEM_NOTES.has(h.note) ? h.note : null;
        const actorId = h.updatedBy?.id;
        const mine = typeof viewerId === 'number' && actorId === viewerId;
        const isMovement = prev === null || h.status !== prev;
        const key = `${h.updatedAt}-${h.status}-${i}`;
        if (isMovement) {
            const { verb, tone } = movementVerb(h.status);
            // The filing is the org's receipt, whoever pressed send; every later movement names its actor.
            const who = h.status === S.Submitted && prev === null ? orgName : mine ? 'You' : (h.updatedBy?.name || orgName);
            out.push({ key, who, verb: h.status === S.Submitted && prev === null ? 'received it' : verb, at: h.updatedAt, note, tone, mine });
        } else if (note) {
            out.push({ key, who: mine ? 'You' : (h.updatedBy?.name || orgName), verb: mine ? 'said' : 'said to you', at: h.updatedAt, note, tone: 'mute', mine });
        }
        prev = h.status;
    });
    return out.reverse();
}

/** The newest words somebody at the org said to the client, from `threadEntries` (newest first); null when nobody has. */
export const lastCrewWords = (entries: ReadonlyArray<ThreadEntry>): ThreadEntry | null =>
    entries.find((e) => !e.mine && e.note !== null) ?? null;

// ── The home's on-duty copy ───────────────────────────────────────

/** Whether the org is answering: shifts run and somebody is on one. The one reading, read once. */
export const orgAnswering = (dutyMode: 'off' | 'availability' | string | undefined, onDutyCount: number): boolean =>
    dutyMode !== 'off' && onDutyCount > 0;

/**
 * The lede. It never carries the published number: the front desk's answering card says the median pickup beside it
 * (ClientHomeView's AnsweringCard, `medianPickupSentence`), so the lede says only what to do.
 */
export const homeLede = (answering: boolean, orgName: string, dutyUnread = false): string => {
    if (dutyUnread) return 'Pick what went wrong and say where you are. Read the notice before you send it.';
    if (!answering) return `Nobody is on shift at ${orgName} right now. You can still send this. Read the notice before you do.`;
    return 'Pick what went wrong and the nearest crew gets it.';
};

/** A reading that could not be taken is never "nobody". */
export const homeNotice = (dutyMode: 'off' | 'availability' | string | undefined, orgName: string, dutyUnread = false): string =>
    dutyUnread
        ? `Couldn't read who is on duty at ${orgName}. You can still send this. It will wait until a crew picks it up, and it is possible nobody will be able to respond.`
        : dutyMode === 'off'
            ? `${orgName} does not run duty shifts, so nobody is waiting for this. You can still send it. It will wait until somebody picks it up, and it is possible nobody will be able to respond.`
            : `No crews are on duty at ${orgName} right now. You can still send this. It will wait until a crew comes on shift, and it is possible nobody will be able to respond.`;

export const sendLabel = (answering: boolean, dutyUnread = false): string => (answering || dutyUnread ? 'Send the request' : 'Send it anyway');

export const sendHelp = (answering: boolean, dutyUnread = false): string =>
    answering
        ? 'Sent straight to the on-duty board. You will see it move in your requests.'
        : dutyUnread
            ? 'It will wait until a crew picks it up, and it is possible nobody will be able to respond.'
            : 'It will wait until a crew comes on shift, and it is possible nobody will be able to respond.';

/** The crew chip's words — the same reading, the same words, on every client surface. No chip for a reading not taken. */
export const crewChipLabel = (dutyMode: 'off' | 'availability' | string | undefined, onDutyCount: number, dutyUnread = false): string | null => {
    if (dutyMode === 'off' || dutyUnread) return null;
    if (onDutyCount === 0) return 'No crews on duty';
    return `${onDutyCount} ${onDutyCount === 1 ? 'crew' : 'crews'} on duty`;
};

// ── The published number ─────────────────────────────────────
//
// The org's median pickup: `accepted_at − created_at` over its completed requests of the
// last 90 days, computed on the server (lib/db/public.ts) and published through the same
// public read the org's front door shows (`/api/public?resource=stats`). The server sends
// null under five samples — an honest nothing beats a number from three jobs — and the
// storefront reads the SAME number, so the directory, the door and the client home can
// never disagree about it. No number means no line: never an average dressed as a
// guarantee.

/** A finite, non-negative number of minutes, or null — a missing field, an old server, a NaN all read as "no number". */
const validPickup = (v: unknown): number | null =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

/** Reads `medianPickupMinutes` off the public stats payload as it arrives; anything but a number is null. */
export function medianPickupFromStats(stats: unknown): number | null {
    if (!stats || typeof stats !== 'object') return null;
    return validPickup((stats as { medianPickupMinutes?: unknown }).medianPickupMinutes);
}

/** Whole minutes, split for the two spellings below. A median can arrive fractional; it is rounded once, here. */
const splitMinutes = (minutes: number): { total: number; h: number; m: number } => {
    const total = Math.round(minutes);
    return { total, h: Math.floor(total / 60), m: total % 60 };
};

/**
 * The ONE short spelling of a pickup median — `14 min` · `1 h` · `1 h 30 min` · `2 h 5 min` ·
 * `under 1 min` — or null with no honest number (a missing field, an old server, a NaN). The
 * client home's cards uppercase it through `pickupLine`; the org's front door draws it in AT
 * A GLANCE (components/public/doorCopy.ts). Both surfaces read this function, so a visitor sees
 * the same number before and after sign-in: never a rounded `2h` for 90 minutes on one side and
 * `1 H 30 MIN` on the other. The answering card's long form is `medianPickupSentence` below.
 */
export function formatPickupMinutes(medianPickupMinutes: number | null | undefined): string | null {
    const minutes = validPickup(medianPickupMinutes);
    if (minutes === null) return null;
    const { total, h, m } = splitMinutes(minutes);
    if (total === 0) return 'under 1 min';
    if (h === 0) return `${m} min`;
    return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** The service cards' line (canvas 4a: `TYPICALLY 14 MIN`), or null with no number. */
export function pickupLine(medianPickupMinutes: number | null | undefined): string | null {
    const short = formatPickupMinutes(medianPickupMinutes);
    return short === null ? null : `TYPICALLY ${short.toUpperCase()}`;
}

/** The lede's sentence (canvas 4a): "Median pickup over the last 90 days is 12 minutes." */
export function medianPickupSentence(medianPickupMinutes: number): string {
    const { total, h, m } = splitMinutes(medianPickupMinutes);
    const hours = `${h} ${h === 1 ? 'hour' : 'hours'}`;
    const mins = `${m} ${m === 1 ? 'minute' : 'minutes'}`;
    const span = total === 0 ? 'under a minute' : h === 0 ? mins : m === 0 ? hours : `${hours} ${mins}`;
    return `Median pickup over the last 90 days is ${span}.`;
}

/**
 * The org's public track record on the client home: jobs completed and the average rating, off the SAME public stats read
 * as the median, so the home never shows a number the front door would not. The server answers zeros when its own read
 * failed (lib/db/public.ts), so zero is "could not tell", never a figure: each half is null unless it is a positive number,
 * and the home draws nothing for a null.
 */
export interface TrackRecord {
    /** Jobs completed, all time. */
    completed: number | null;
    /** The average rating as the door spells it ("4.8"). */
    rating: string | null;
}

export function trackRecordFromStats(stats: unknown): TrackRecord {
    if (!stats || typeof stats !== 'object') return { completed: null, rating: null };
    const s = stats as { totalCompleted?: unknown; avgRatingTimes10?: unknown };
    const completed = typeof s.totalCompleted === 'number' && Number.isInteger(s.totalCompleted) && s.totalCompleted > 0 ? s.totalCompleted : null;
    const times10 = typeof s.avgRatingTimes10 === 'number' && Number.isFinite(s.avgRatingTimes10) && s.avgRatingTimes10 > 0 && s.avgRatingTimes10 <= 50
        ? s.avgRatingTimes10
        : null;
    return { completed, rating: times10 === null ? null : (times10 / 10).toFixed(1) };
}

// ── Referral ─────────────────────────────────────────────────────────────

export interface ReferralLine {
    /** The sentence, without its trailing arrow (the arrow is drawn, not read). */
    text: string;
    href: string;
}

/**
 * The platform's front door, from the host the page is on: a tenant host (`lyra.myrsi.org`,
 * `lyra.localhost:3000`) drops its first label; any other host is already the platform's. The
 * port rides along — the dev server serves both on one. There is no directory yet, so the
 * root is where the link points.
 */
export function platformLandingUrl(location: { protocol: string; host: string; hostname: string }): string {
    const { kind } = detectSubdomain(location.hostname);
    const host = kind === 'tenant' ? location.host.slice(location.host.indexOf('.') + 1) : location.host;
    return `${location.protocol}//${host}/`;
}

/**
 * "Find an org answering now" appears only where the org switched referral on AND nobody is
 * answering. Answering: there is nobody to refer away from. Never platform-inserted; the
 * org's call, always.
 */
export function referralLine(referral: boolean, answering: boolean, landingUrl: string | null = null): ReferralLine | null {
    if (!referral || answering || landingUrl === null) return null;
    return { text: 'Find an org answering now', href: landingUrl };
}

/**
 * The config's purpose as the client reads it. Absent ⇒ the default; a word this build does not know
 * ⇒ null, and nothing that hangs on the purpose is drawn — an older bundle meeting a newer server's
 * purpose withholds rather than guesses.
 */
const purposeOf = (raw: unknown): PublicPagePurpose | null => {
    if (raw === undefined || raw === null) return DEFAULT_PUBLIC_PAGE_PURPOSE;
    return typeof raw === 'string' && (PUBLIC_PAGE_PURPOSES as readonly string[]).includes(raw) ? raw as PublicPagePurpose : null;
};

/**
 * `publicPageConfig.referral`, read defensively off the boot config: a literal true AND a purpose
 * that answers work.
 */
export const referralOf = (config: { enabled?: unknown; purpose?: unknown; referral?: unknown } | null | undefined): boolean => {
    if (config?.referral !== true) return false;
    const purpose = purposeOf(config.purpose);
    return purpose !== null && publicPurposeAnswersWork(purpose);
};

// ── The arrival door ─────────────────────────────────────────────────────
//
// The org's public page stashes which door the visitor came through before it sends them
// to sign in (`public_page`, or `directory` for a visitor who arrived with ?from=directory);
// the first request the client files after that carries the word, once, and the server
// stores it on the row (attribution, not authorization — the server accepts only these two
// words from a client and writes `client_home` for anything else). The stash is cleared
// when the send SUCCEEDS: a request that was refused has not been filed through any door,
// so a retry still carries the word.

export const ARRIVAL_DOOR_KEY = 'arrival_door';

/** The two doors a client can arrive through before signing in. */
export type ArrivalDoor = Extract<RequestDoor, 'public_page' | 'directory'>;

export const isArrivalDoor = (v: unknown): v is ArrivalDoor => v === 'public_page' || v === 'directory';

const sessionStore = (): Pick<Storage, 'getItem' | 'removeItem'> | null => {
    try {
        return typeof window === 'undefined' ? null : window.sessionStorage;
    } catch {
        // A private window or blocked site data: the accessor itself can throw.
        return null;
    }
};

/** The stashed door, if it is one of the two words; anything else reads as no door. */
export function peekArrivalDoor(store: Pick<Storage, 'getItem' | 'removeItem'> | null = sessionStore()): ArrivalDoor | null {
    if (!store) return null;
    try {
        const v = store.getItem(ARRIVAL_DOOR_KEY);
        return isArrivalDoor(v) ? v : null;
    } catch {
        return null;
    }
}

/** Drops the stash — called once a request has actually been filed. */
export function clearArrivalDoor(store: Pick<Storage, 'getItem' | 'removeItem'> | null = sessionStore()): void {
    if (!store) return;
    try {
        store.removeItem(ARRIVAL_DOOR_KEY);
    } catch {
        // Nothing to clear, or nowhere to clear it from.
    }
}

// ── The reputation card ──────────────────────────────────────────

/** "Four requests, four completed." — the client's own history with THIS org, from their own rows. */
export function reputationSummary(rows: ReadonlyArray<{ status: ServiceRequestStatus }>): string {
    const total = rows.length;
    const completed = rows.filter((r) => COMPLETED_STATUSES.includes(r.status)).length;
    const stoodDown = rows.filter((r) => STOOD_DOWN_STATUSES.includes(r.status)).length;
    if (total === 0) return 'No requests yet.';
    const parts = [`${total} ${total === 1 ? 'request' : 'requests'}`, `${completed} completed`];
    if (stoodDown > 0) parts.push(`${stoodDown} stood down`);
    return parts.join(', ') + '.';
}

/** The client's number is theirs with this org; "standing" is the org's word and is not spoken here. */
export const REPUTATION_EXPLAINER =
    'This is your reputation with this org only. No other org can see it, and it follows you nowhere.';

// Nothing client-facing mentions plans. The canvases' WHAT THIS ACCOUNT COSTS card (the one
// sentence about money) is NOT built.
