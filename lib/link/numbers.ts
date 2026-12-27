// The lists of numbers a partner says still stand. How a number is told and made is lib/bulletinIds.ts, which the import reads too.
import { isNumber } from '../bulletinIds.js';

/** More of one kind than this is not listed: a list cut short would take back what still stands. */
export const CURRENT_MAX = 5000;

/** A list of numbers read whole, or null for one that says nothing. */
export function currentIds(raw: unknown): Set<string> | null {
    if (!Array.isArray(raw) || raw.length > CURRENT_MAX || !raw.every(isNumber)) return null;
    return new Set(raw.map((v) => v.toLowerCase()));
}
