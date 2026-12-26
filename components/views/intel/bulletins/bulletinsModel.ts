import type { IntelBulletinRow } from '../../../../lib/intelReads';
import { timeLeftWords } from '../../../shared/ui/surface/intelMeasure';
import { bulletinIndefinite } from '../flowsModel';

/**
 * Bulletins in force (x6, the owner's 1 Dec reading of the Bulletins board): the live bulletins on one time scale ahead of
 * now, each bar running to when it goes dark. Pure, so a test can pin the order, the windows and the scale.
 */

/** The longest window a bulletin runs: the scale's far end. */
export const HORIZON_MINUTES = 7 * 1440;
/** The log scale's knee: the first quarter hour reads as wide as the next hour, so 15m and 7d are both legible. */
const KNEE_MINUTES = 15;

/** Where `minutes` ahead of now falls on the scale, 0 (now) to 1 (seven days): logarithmic, clamped. */
export function horizonAt(minutes: number): number {
    if (!Number.isFinite(minutes) || minutes <= 0) return 0;
    return Math.min(1, Math.log1p(minutes / KNEE_MINUTES) / Math.log1p(HORIZON_MINUTES / KNEE_MINUTES));
}

export const HORIZON_TICKS: ReadonlyArray<{ label: string; at: number }> = Object.freeze(
    [{ label: 'Now', m: 0 }, { label: '1h', m: 60 }, { label: '6h', m: 360 }, { label: '1d', m: 1440 }, { label: '7d', m: HORIZON_MINUTES }]
        .map((t) => ({ label: t.label, at: horizonAt(t.m) })),
);

export interface InForceRow {
    b: IntelBulletinRow;
    /** When it goes dark (ms). */
    endsAt: number;
    left: string | null;
    /** Its bar's length on the scale, 0 to 1. */
    at: number;
}

/**
 * The live bulletins on the scale, the soonest to go dark first (then by title, then id, so the order never shuffles on a
 * tie), and the live ones with no window set (v15's indefinite, window 0), which have no end to draw. Only live rows; a
 * row whose end is unreadable has no bar and is left with the open ones (it says so, never a guessed end).
 */
export function inForce(rows: readonly IntelBulletinRow[], now: number): { timed: InForceRow[]; open: IntelBulletinRow[] } {
    const timed: InForceRow[] = [];
    const open: IntelBulletinRow[] = [];
    for (const b of rows) {
        if (!b.live) continue;
        const endsAt = Date.parse(b.expiresAt);
        if (bulletinIndefinite(b) || !Number.isFinite(endsAt)) { open.push(b); continue; }
        timed.push({ b, endsAt, left: timeLeftWords(endsAt, now), at: horizonAt((endsAt - now) / 60_000) });
    }
    timed.sort((x, y) => x.endsAt - y.endsAt || x.b.title.localeCompare(y.b.title) || x.b.id.localeCompare(y.b.id));
    return { timed, open };
}

/** "2 bulletins live", "1 bulletin live"; "100+ bulletins live" when the read was cut, so the count is never drawn whole. */
export const liveWords = (n: number, cut = false): string =>
    `${n.toLocaleString('en-GB')}${cut ? '+' : ''} ${n === 1 && !cut ? 'bulletin' : 'bulletins'} live`;
