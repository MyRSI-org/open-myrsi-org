/**
 * A 0–100 score with four bands and NEW until there is history with THIS org. The org reads
 * the band beside the handle; the client reads the same number about themselves; a band is a
 * reading about a person's dealings, not a status of a record, so it renders as a mono label
 * with a tone, never as a StatusChip.
 *
 * v16.0 inputs are the stored score and the ±5 completion nudge. Six divergent threshold
 * schemes lived in the components before this file; this is the one that stands.
 */

export type ReputationBand = 'NEW' | 'POOR' | 'NEUTRAL' | 'GOOD' | 'TRUSTED';

export const REPUTATION_MIN = 0;
export const REPUTATION_MAX = 100;

/** The bands, by the lowest score that earns them. POOR is everything below NEUTRAL. */
export const BAND_FLOORS = { NEUTRAL: 25, GOOD: 60, TRUSTED: 85 } as const;
/** users.reputation DEFAULT 50 — a score still at it is one the org has never moved. */
export const DEFAULT_REPUTATION = 50;

/** A client at or below this cannot have a request raised (lib/db/requests.ts assertClientMayRaiseRequest). */
export const REQUEST_LOCK_FLOOR = 10;
/** What a Client at or below the floor is told, by the request form and by the server's refusal alike. */
export const REQUEST_LOCK_WORDS = 'Your reputation with this org is too low to send a request.';
/** What the audited lift leaves a locked client at: one over the floor, so the lock opens and the band stays POOR. */
export const LOCK_LIFT_SCORE = REQUEST_LOCK_FLOOR + 1;
/** The lift's reason, refused (never cut) past this. */
export const LOCK_LIFT_REASON_MAX = 500;

/**
 * Is there a score to read at all? The server sends a request's client score only for a filer on
 * the org's Client role, so its absence means "not a Client", never "a score of 0". A band, the
 * conduct control and anything else that reads the score render only when this holds;
 * reputationBand itself would call an absent score POOR.
 */
export function hasReputation(score: unknown): score is number {
    return typeof score === 'number' && Number.isFinite(score);
}

export function reputationBand(score: number | null | undefined, hasHistory: boolean): ReputationBand {
    if (!hasHistory) return 'NEW';
    const n = typeof score === 'number' && Number.isFinite(score) ? score : REPUTATION_MIN;
    if (n >= BAND_FLOORS.TRUSTED) return 'TRUSTED';
    if (n >= BAND_FLOORS.GOOD) return 'GOOD';
    if (n >= BAND_FLOORS.NEUTRAL) return 'NEUTRAL';
    return 'POOR';
}

export type BandTone = 'risk' | 'neutral' | 'ok' | 'info';

/**
 * The hue a band wears, as canvas 3a draws the chip beside the handle: POOR risk, NEUTRAL info
 * ("NEUTRAL · 58" in the info blue), GOOD and TRUSTED ok, and NEW neutral — the dim,
 * border-only "NEW": no reading yet is not a reading, so it carries no hue.
 */
export function bandTone(band: ReputationBand): BandTone {
    switch (band) {
        case 'POOR': return 'risk';
        case 'NEUTRAL': return 'info';
        case 'GOOD':
        case 'TRUSTED': return 'ok';
        case 'NEW': return 'neutral';
    }
}

/** "NEUTRAL · 58" for the org's chip; "NEW" until there is history (no score is drawn). */
export function bandLabel(score: number | null | undefined, hasHistory: boolean): string {
    const band = reputationBand(score, hasHistory);
    if (band === 'NEW') return 'NEW';
    const n = typeof score === 'number' && Number.isFinite(score) ? Math.round(score) : REPUTATION_MIN;
    return `${band} · ${n}`;
}

/**
 * A client's rating is a whole star, one to five. Anything else is refused (null) — the average
 * feeds the org's public standing, so an out-of-range value is a standing-inflation primitive,
 * not a rounding question.
 */
export function clampRating(raw: unknown): number | null {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    if (!Number.isInteger(n)) return null;
    return n >= 1 && n <= 5 ? n : null;
}
