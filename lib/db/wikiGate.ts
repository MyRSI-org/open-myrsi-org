// The Wiki's read predicate in SQL: a page reads when its level is within the reader's clearance AS IT READS and the reader
// holds every one of its caveats. No permission bypasses it, for anyone.
//
// Every wiki read that lists, counts or pages runs the rule IN the query (the caveat half as markerGate.ts's anti-join),
// so a cap, a cursor or a count never rests on a page the reader may not read. A select gated here MUST carry
// WIKI_UNHELD_EMBED (PostgREST refuses a filter on an embed the select does not carry).
import { applyMarkerGate, markerGateOf, unheldMarkerEmbed, type MarkerGateable } from './markerGate.js';

/** The reader as the gate reads them: the acting member (api/query.ts currentUser, the dispatcher's user). */
export type WikiViewerCtx = {
    id?: number | null;
    organizationId?: string | null;
    roleId?: number | null;
    permissions?: readonly string[] | null;
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: ReadonlyArray<{ id: number }> | null;
};

/** The reader's level: a whole number, 0 without a clearance (fail closed). */
export function wikiViewerLevel(viewer?: WikiViewerCtx | null): number {
    return Math.max(0, Math.floor(Number(viewer?.clearanceLevel?.level) || 0));
}

/** The caveat anti-join's embed on wiki_pages. */
export const WIKI_UNHELD_EMBED = unheldMarkerEmbed('wiki_page_limiting_markers');

interface WikiGateable<Q> extends MarkerGateable<Q> {
    or(filter: string): Q;
}

/** Narrow a wiki_pages query (whose select carries WIKI_UNHELD_EMBED) to the pages this reader may read. */
export function gateWikiPages<Q extends WikiGateable<Q>>(query: Q, viewer?: WikiViewerCtx | null): Q {
    const level = wikiViewerLevel(viewer);
    return applyMarkerGate(query.or(`classification_level.is.null,classification_level.lte.${level}`), markerGateOf(false, viewer?.limitingMarkers));
}

/** The one 404's words for a page that is missing, another org's or unreadable (they read the same). */
export const WIKI_GONE_WORDS = 'That page is not available.';
/** The words a writer gets for a page that is missing, another org's or one they may not read. */
export const WIKI_WRITE_GONE_WORDS = 'Wiki page does not belong to this organization.';

/** A page id as the address and the link node carry it: a lower-case uuid, else null. */
export function wikiPageIdOf(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const id = raw.trim().toLowerCase();
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id) ? id : null;
}
