// The numbers a partner's records are known by. A leaf: the import reads it too.
import { createHash } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A number as our servers give them. An advisory's is stored as one or not at all. */
export const isNumber = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** More of one kind than this is not listed: a list cut short would take back what still stands. */
export const CURRENT_MAX = 5000;

/**
 * The number a partner's bulletin is stored under here, made from theirs: the table keeps none of theirs, and without it nobody could
 * tell which one they ended. Version 8 of a UUID, so that it is never mistaken for one drawn at random.
 */
export function bulletinIdFor(partnerId: string, theirs: unknown): string | undefined {
    if (!isNumber(theirs)) return undefined;
    const h = createHash('sha256').update(`${partnerId}:${theirs.toLowerCase()}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
/** Whether a bulletin is stored under a number made here. */
export const madeHere = (id: string): boolean => id[14] === '8';

/** A list of numbers read whole, or null for one that says nothing. */
export function currentIds(raw: unknown): Set<string> | null {
    if (!Array.isArray(raw) || raw.length > CURRENT_MAX || !raw.every(isNumber)) return null;
    return new Set(raw.map((v) => v.toLowerCase()));
}
