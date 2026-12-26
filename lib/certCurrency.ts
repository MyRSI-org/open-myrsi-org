// =============================================================================
// A certificate's currency
// =============================================================================
// A certificate may carry a refresh interval in months, set on the certificate (Admin › Structure › Credentials). A
// holding is due at the latest of when it was awarded, when it was last renewed or reviewed, and when the interval was
// set, plus the interval; it is stale at or after that moment. Staleness is read, never a timer: nothing is revoked,
// nothing is written, and nobody is told. Setting or changing the interval counts every holder from the change, so
// nobody wakes up stale because an officer typed a number.
//
// The months are calendar months counted in UTC, as 033's academy_cert_currency and academy_cert_due_page add them
// (`(t AT TIME ZONE 'UTC') + make_interval(months => n)`): the day of the month is kept where the month has it, else
// the month's last day (31 January plus a month is 28 or 29 February), and the time of day is kept.
// Pure: no I/O, no clock (the caller passes `now`). Works with the Academy off: the interval is Admin's.

/** certifications_refresh_months_check: 1 to 60 months, or no interval. */
export const REFRESH_MONTHS_MIN = 1;
export const REFRESH_MONTHS_MAX = 60;
/** A holding due within this many days (and not yet stale) is due soon: 033's `due_soon` and the due page's `due`. */
export const DUE_SOON_DAYS = 90;

/** admin:update_certification's refusal of an interval outside the bound (400). */
export const REFRESH_MONTHS_WORDS = `A refresh interval is ${REFRESH_MONTHS_MIN} to ${REFRESH_MONTHS_MAX} months, or none.`;
/** admin:review_certification's refusal when the member does not hold the certificate (409). */
export const CERT_NOT_HELD_WORDS = "They don't hold that certificate, so there is nothing to review.";
/** What a held, stale certificate reads wherever requirements are checked. */
export const NEEDS_REVIEW_WORDS = 'Needs review';

const DAY_MS = 24 * 60 * 60 * 1000;

/** True when `n` is an interval the CHECK takes: a whole number of months from 1 to 60. */
export function isRefreshMonths(n: unknown): n is number {
    return typeof n === 'number' && Number.isInteger(n) && n >= REFRESH_MONTHS_MIN && n <= REFRESH_MONTHS_MAX;
}

/** `t` plus `months` calendar months in UTC, the day clamped to the month's last (Postgres's month arithmetic). */
export function addMonthsUtc(t: Date, months: number): Date {
    const y = t.getUTCFullYear();
    const m = t.getUTCMonth() + months;
    const target = new Date(Date.UTC(y, m, 1));
    const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    target.setUTCDate(Math.min(t.getUTCDate(), last));
    target.setUTCHours(t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds(), t.getUTCMilliseconds());
    return target;
}

/** The certificate's interval: both set or both absent (certifications_refresh_pair). */
export interface RefreshInterval { refreshMonths: number | null; refreshSetAt: string | null }
/** One holding: when it was awarded and, if ever, renewed or reviewed. */
export interface Holding { awardedAt: string; reviewedAt: string | null }

const at = (iso: string | null): number | null => {
    if (iso === null) return null;
    const ms = Date.parse(iso);
    return Number.isNaN(ms) ? null : ms;
};

/** When this holding falls due, or null when the certificate has no interval (it never goes stale). */
export function certDueAt(h: Holding, c: RefreshInterval): Date | null {
    if (c.refreshMonths === null || c.refreshSetAt === null) return null;
    const from = [at(h.awardedAt), at(h.reviewedAt), at(c.refreshSetAt)].filter((v): v is number => v !== null);
    if (from.length === 0) return null;
    return addMonthsUtc(new Date(Math.max(...from)), c.refreshMonths);
}

export type CertCurrency = 'no_interval' | 'current' | 'due_soon' | 'stale';

/** Current, due soon (within 90 days), stale (at or after the due moment), or no interval at all. */
export function certCurrency(h: Holding, c: RefreshInterval, now: Date): CertCurrency {
    const due = certDueAt(h, c);
    if (due === null) return 'no_interval';
    if (due.getTime() <= now.getTime()) return 'stale';
    return due.getTime() <= now.getTime() + DUE_SOON_DAYS * DAY_MS ? 'due_soon' : 'current';
}

/** A held certificate that is stale is "needs review": a gap that advises, never a revocation. */
export const isStale = (h: Holding, c: RefreshInterval, now: Date): boolean => certCurrency(h, c, now) === 'stale';

/**
 * The interval after an edit of it. The same number keeps its set time (an unrelated save counts nobody again); a new
 * number is set now, so every holder counts from the change; none clears both. A number outside 1 to 60 is refused.
 */
export function nextRefreshInterval(prev: RefreshInterval, months: number | null, now: Date): RefreshInterval {
    if (months === null) return { refreshMonths: null, refreshSetAt: null };
    if (!isRefreshMonths(months)) throw new Error(`A refresh interval is ${REFRESH_MONTHS_MIN} to ${REFRESH_MONTHS_MAX} months.`);
    if (prev.refreshMonths === months && prev.refreshSetAt !== null) return prev;
    return { refreshMonths: months, refreshSetAt: now.toISOString() };
}
