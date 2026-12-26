/**
 * The Wiki's realtime, in ONE place, read by the server's emitters (lib/db/wiki.ts, lib/db/wikiMarks.ts) and by the
 * client's relay (DataCoreContext).
 *
 * `wiki_update` rides the STAFF channel (wiki:view joins) as `{ part }`, id-less (anyone holding the published key and
 * the org's id can listen).
 *   - `tree`: a page made, deleted, moved, renamed, reclassified, locked, reordered or imported;
 *   - `page`: a page's words saved (its row's updatedAt and excerpt move with them);
 *   - `home`: a page marked checked (its flags cleared).
 * Marks, drafts, path ticks and presence send nothing.
 *
 * Every part moves a field of the tree (its shape, a row's updatedAt and excerpt, the flagged dot), so the client re-reads
 * the tree on each (lazily: only once it has been read) and relays the part to the open page and the home as a window event
 * REBUILT from the part alone (never the payload), cooled on ONE key, with a part-less trailing relay ("re-read what you
 * show"), and only for a viewer holding wiki:view. Each re-reads its own subset through the gated read.
 *
 * Plain module: no React, no database.
 */

export const WIKI_UPDATE_EVENT = 'app:realtime:wiki-update';

export const WIKI_UPDATE_PARTS = ['tree', 'page', 'home'] as const;
export type WikiUpdatePart = typeof WIKI_UPDATE_PARTS[number];

export interface WikiUpdateDetail { readonly part?: WikiUpdatePart }

/** The cooldown key: one, whatever the part (a flood that rotates parts buys no extra relays). */
export const WIKI_RELAY_KEY = 'relay:wiki';

/** What a burst coalesces into: no part, so every open Wiki read re-reads what it shows. */
export const WIKI_COALESCED: WikiUpdateDetail = Object.freeze({});

const isPart = (v: unknown): v is WikiUpdatePart => typeof v === 'string' && (WIKI_UPDATE_PARTS as readonly string[]).includes(v);

/** The payload the server sends: the part alone. */
export const wikiUpdatePayload = (part: WikiUpdatePart): { part: WikiUpdatePart } => ({ part });

/** `wiki_update`'s detail: the part when it is one of the three words, else nothing (re-read everything shown). */
export function wikiUpdateDetail(payload: unknown): WikiUpdateDetail {
    if (!payload || typeof payload !== 'object') return {};
    const part = (payload as { part?: unknown }).part;
    return isPart(part) ? { part } : {};
}
