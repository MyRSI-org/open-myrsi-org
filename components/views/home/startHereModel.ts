/**
 * The member home's Start here window: a member's first 14 days, run from when they joined (the tenure start an admin
 * set, else the member row's creation). Pure, so StartHereLine and its test read one rule.
 */
export const START_HERE_DAYS = 14;
const DAY_MS = 86_400_000;

/** Whether `nowMs` falls within the first `days` days from `sinceIso` (an unreadable date: no). */
export function inFirstDays(sinceIso: string | null | undefined, nowMs: number, days: number = START_HERE_DAYS): boolean {
    const t = sinceIso ? Date.parse(sinceIso) : Number.NaN;
    if (!Number.isFinite(t)) return false;
    return nowMs - t < days * DAY_MS;
}
