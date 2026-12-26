// What we call a partner: the name our own people gave it first, and its own beside it where the two differ. A name another server
// sends is cleaned like any name written here, so that none reads as somebody else's by a character nobody sees.
import { cleanDisplayName } from '../displayName.js';
import { stripHtmlSingleLine } from '../textSanitize.js';

/** A name from outside: no markup, nothing invisible, cut to `most`. '' when nothing is left to read. */
export const nameFrom = (raw: unknown, most = 120): string => cleanDisplayName(stripHtmlSingleLine(raw, most), most);

export interface NamedRow { label?: unknown; peer_org_name?: unknown }
export const nameOf = (r: NamedRow | null | undefined): string => nameFrom(r?.label) || nameFrom(r?.peer_org_name) || 'A partner';
/** What it calls itself, where that is not what we call it. */
export function theirNameOf(r: NamedRow | null | undefined): string | null {
    const theirs = nameFrom(r?.peer_org_name);
    return theirs && theirs !== nameOf(r) ? theirs : null;
}

/** Two names a reader may take for one: letters and digits alone, whatever their case or width. */
const reads = (name: string): string => { const bare = name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''); return bare || name; };

export type NameClash = 'ours' | 'partner' | null;
/** Of each partner, whether what it is called or calls itself is also our name, or another partner's. One we parted from counts for none. */
export function clashesOf(rows: ReadonlyArray<NamedRow & { id?: unknown; status?: unknown }>, ourNames: readonly string[]): Map<string, NameClash> {
    const ours = new Set(ourNames.map((n) => nameFrom(n)).filter(Boolean).map(reads));
    const live = rows.filter((r) => r.status !== 'Dissolved').map((r) => ({ id: String(r.id), names: [...new Set([nameOf(r), theirNameOf(r)].filter((n): n is string => n !== null).map(reads))] }));
    const holders = new Map<string, number>();
    for (const r of live) for (const n of r.names) holders.set(n, (holders.get(n) ?? 0) + 1);
    return new Map(live.map((r) => [r.id, r.names.some((n) => ours.has(n)) ? 'ours' : r.names.some((n) => (holders.get(n) ?? 0) > 1) ? 'partner' : null]));
}
