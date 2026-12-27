// The number another server's bulletin is stored under here. The table keeps none of theirs, and without it nobody could tell which
// one they ended. A leaf: the import of every feed reads it (lib/db/intel.ts).

import { createHash } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A number as our servers give them. An advisory's is stored as one or not at all. */
export const isNumber = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);

/** Made from theirs and from their source's id. Version 8 of a UUID, so it is never mistaken for one drawn at random. Undefined: not a number of theirs. */
export function bulletinIdFor(sourceId: string, theirs: unknown): string | undefined {
    if (!isNumber(theirs)) return undefined;
    const h = createHash('sha256').update(`${sourceId}:${theirs.toLowerCase()}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
/** Whether a bulletin is stored under a number made here. */
export const madeHere = (id: string): boolean => id[14] === '8';
