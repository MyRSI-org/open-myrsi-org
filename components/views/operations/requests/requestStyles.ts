import { ServiceRequestStatus, UrgencyLevel, ThreatLevel, IntelThreatLevel } from '../../../../types';
import type { HydratedServiceRequest, QueuedReason } from '../../../../types';
import { formatUserDateTime, type FormatPrefs } from '../../../../lib/time';
import { requestWord } from '../../../../lib/requestStates';
import type { StatusTone } from '../../../../lib/statusVocabulary';

type RequestClient = Pick<HydratedServiceRequest, 'client' | 'unregisteredClientRsiHandle'>;

/**
 * The client's handle as the board shows it. A request linked to an account shows THAT account's handle,
 * and none once the account is deleted (its handle is emptied; the label is then its name, "Former
 * member N"), even where a walk-in handle was typed when it was logged. The typed handle shows only on a
 * request with no account behind it. (The warrant caution still keys on the typed handle: a crew meeting
 * that person is warned whatever became of the account.)
 */
export const clientShownHandle = (r: RequestClient): string | null =>
    (r.client ? r.client.rsiHandle : r.unregisteredClientRsiHandle) || null;

/** Who filed, in words, the queue and the detail alike: the shown handle, else the account's name, else a walk-in. */
export const clientShownLabel = (r: RequestClient): string => {
    const handle = clientShownHandle(r);
    if (handle) return `@${handle}`;
    return r.client ? r.client.name || 'Unknown client' : 'Ad-hoc client';
};

/**
 * The status WORDS come from one place, and their hue is the registry's (`resolveStatus`).
 * Urgency and threat are not registry words — they are readings the row carries — so their hue
 * is decided here, once, as a token TONE the kit's `Chip` / `MonoLabel` accept. The pre-v16
 * `ACCENTS` bridge (a Tailwind hue per reading) is gone: no colour literal enters a request
 * surface (Foundation 00). `urgencyTone` is the ONE urgency ladder — the queue's chip, the
 * detail's FACTS cell and the mission log's "triaged it HIGH" all read it, so one fact wears
 * one hue on every canvas.
 */

/** The registry word for a status (a queued FILED row reads "Queued" — pass the row's reason). */
export const statusLabel = (s: ServiceRequestStatus, queuedReason?: QueuedReason | null): string =>
    requestWord({ status: s, queuedReason });

/** The tones a reading may wear — the kit's status hues (`alert` and `info` included), minus `accent`. */
export type ReadingTone = Exclude<StatusTone, 'accent'>;

/** The four-tone urgency ladder — Critical risk · High alert · Medium warn · Low info — one rung per level, every level painted. */
export const urgencyTone = (u: UrgencyLevel): ReadingTone => {
    switch (u) {
        case UrgencyLevel.Critical: return 'risk';
        case UrgencyLevel.High: return 'alert';
        case UrgencyLevel.Medium: return 'warn';
        case UrgencyLevel.Low: return 'info';
        default: return 'neutral';
    }
};

export const urgencyIcon = (u: UrgencyLevel): string => {
    switch (u) {
        case UrgencyLevel.Critical: return 'fa-bolt';
        case UrgencyLevel.High: return 'fa-triangle-exclamation';
        case UrgencyLevel.Medium: return 'fa-clock';
        case UrgencyLevel.Low: return 'fa-circle-dot';
        default: return 'fa-minus';
    }
};

export const threatTone = (t: ThreatLevel | IntelThreatLevel): ReadingTone => {
    switch (t) {
        case ThreatLevel.PVP:
        case ThreatLevel.Critical:
        case IntelThreatLevel.Critical:
        case ThreatLevel.High:
        case IntelThreatLevel.High:
            return 'risk';
        case ThreatLevel.Medium:
        case IntelThreatLevel.Medium:
            return 'warn';
        case ThreatLevel.Low:
        case IntelThreatLevel.Low:
            return 'ok';
        default: return 'neutral';
    }
};

export const threatIcon = (t: ThreatLevel): string => {
    return t === ThreatLevel.PVP ? 'fa-crosshairs' : 'fa-skull-crossbones';
};

/* ── Time formatting ────────────────────────────────────────────────────────── */

/**
 * Relative times take the surface's `now` (Appearance: timed things take `now`) so one frame
 * reads one clock — a surface that keeps a ticking `now` state for the pickup chip passes the
 * same tick here, and the eslint-disabled "tick re-eval" memos become honest deps. The wall
 * clock is only the default for a caller with no tick of its own.
 */
export const timeAgo = (iso: string, now: number = Date.now()): string => {
    const d = new Date(iso);
    const diffMs = now - d.getTime();
    const mins = Math.round(diffMs / 60_000);
    const hours = Math.round(diffMs / 3_600_000);
    const days = Math.round(diffMs / 86_400_000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    if (hours < 24) return `${hours}h ago`;
    return `${days}d ago`;
};

export const timeAgoShort = (iso: string, now: number = Date.now()): string => {
    const d = new Date(iso);
    const diffMs = now - d.getTime();
    const mins = Math.round(diffMs / 60_000);
    const hours = Math.round(diffMs / 3_600_000);
    const days = Math.round(diffMs / 86_400_000);
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins}m`;
    if (hours < 24) return `${hours}h`;
    return `${days}d`;
};

/**
 * Full request timestamp using the viewer's preferred preset + zone. Pass
 * `fmt.prefs` from `useFormatDate()` at the call site for per-user formatting.
 */
export const formatDateFull = (iso: string, prefs?: FormatPrefs): string => {
    return formatUserDateTime(iso, prefs);
};

/*
 * The pre-v16 "SLA" block (slaMinutes / slaDeadline / slaState) and the one-click
 * `nextValidStatuses` table are gone: the pickup clock is `pickupMs` / `pickupLabel` /
 * `pickupTargetMinutes` and the transition table is `allowedTransitions`, both in
 * lib/requestStates.ts — the server's guard and the popover's menu are one function. The
 * `reputationAccent` cut-points went with them: the band a client wears is lib/reputation.ts, and
 * a second scheme here was read as one.
 */
