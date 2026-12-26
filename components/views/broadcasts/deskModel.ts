import type { EamLogEntry } from '../../../types';
import { BROADCASTS_EAM_PERMISSION, BROADCASTS_NOTICES_PERMISSION } from '../../../lib/navManifest';

/**
 * The Broadcasts desk's pure rules: which halves a viewer is drawn, and the words of the quiet emergency panel.
 * Pure, so the gate and the counts are pinned without a screen.
 */

export interface DeskHalves {
    /** The emergency message: the Now panel, Issue EAM and the log (`admin:broadcast:eam`). */
    eam: boolean;
    /** The org's notices: Notices up now, New notice and Past notices (`admin:config:notices`). */
    notices: boolean;
}

/**
 * Each half for its own permission and never for a Client, whatever they hold (the system Client role is decided by
 * the caller's gate context, never the role name). A viewer with neither has no desk.
 */
export function deskHalves(ctx: { hasPermission: (perm: string) => boolean; isClient: boolean }): DeskHalves {
    if (ctx.isClient) return { eam: false, notices: false };
    return { eam: ctx.hasPermission(BROADCASTS_EAM_PERMISSION), notices: ctx.hasPermission(BROADCASTS_NOTICES_PERMISSION) };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const plural = (n: number, one: string): string => `${n.toLocaleString('en-GB')} ${one}${n === 1 ? '' : 's'}`;

/** How long ago, in words: "just now", "12 minutes ago", "5 hours ago", "3 days ago". A time ahead reads "just now". */
export function agoWords(iso: string, nowMs: number): string {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const past = nowMs - t;
    if (past < MINUTE) return 'just now';
    if (past < HOUR) return `${plural(Math.floor(past / MINUTE), 'minute')} ago`;
    if (past < DAY) return `${plural(Math.floor(past / HOUR), 'hour')} ago`;
    return `${plural(Math.floor(past / DAY), 'day')} ago`;
}

/**
 * The quiet panel's three counts for one message: who it reached (`recipients`), who acknowledged it and who did
 * not. A count the server could not take (`acknowledged: null`) leaves both of its counts out, never a 0.
 */
export function quietCounts(e: Pick<EamLogEntry, 'recipients' | 'acknowledged'>): { reached: number; acknowledged: number | null; notAcknowledged: number | null } {
    if (e.acknowledged === null) return { reached: e.recipients, acknowledged: null, notAcknowledged: null };
    return { reached: e.recipients, acknowledged: e.acknowledged, notAcknowledged: Math.max(0, e.recipients - e.acknowledged) };
}

/** The quiet panel with no message to show: since the log began, or its 90 days. */
export const noEamWords = (sinceDay: string | null): string =>
    sinceDay ? `No emergency message has been sent since ${sinceDay}.` : 'No emergency message has been sent in the last 90 days.';
