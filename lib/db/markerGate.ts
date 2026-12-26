// =============================================================================
// The limiting-marker rule, in the QUERY.
// =============================================================================
// A record carrying limiting markers is visible only to a viewer who holds ALL of them. Applied
// after the rows are cut, that rule is an oracle: a cap, a count or a cursor built from rows the
// viewer may not see proves the hidden rows exist. So the rule runs in SQL, as a PostgREST
// anti-join.
//
//   `unheld:<link table>(marker_id)` is a SECOND, aliased embed of the record's marker links.
//   `unheld.marker_id=not.in.(<held>)` filters that embed down to the links to markers the
//   viewer does NOT hold, and `unheld=is.null` keeps a record only when the filtered embed is
//   EMPTY: it carries no marker outside the held set (AND-all, as the JS gates). With nothing
//   held there is no not.in leg, so every link is unheld and every marked record drops. The
//   alias filter scopes only the aliased embed; a plain embed of the same links beside it still
//   lists every marker.
//
// Readers: intel's list and search (lib/db/intel.ts) and the member record's operations section
// (lib/db/memberRecord.ts). The select MUST carry the embed (unheldMarkerEmbed) whenever the gate
// applies: PostgREST refuses a filter on an embed the select does not carry.

/** A bypass viewer gets no gate; anyone else is gated on the marker ids they hold. */
export type MarkerGate = { readonly bypass: true } | { readonly bypass: false; readonly held: readonly number[] };

/** The alias the anti-join filters on. Never reaches the wire: every reader maps rows field by field. */
export const UNHELD_MARKER_ALIAS = 'unheld';

/** The link tables the anti-join is used on today (each has a `marker_id` column). */
export type MarkerLinkTable = 'intel_report_limiting_markers' | 'operation_limiting_markers'
    // An advisory's caveats and a bulletin's (lib/db/intel/reads/**).
    | 'warrant_limiting_markers' | 'intel_bulletin_limiting_markers'
    // A wiki page's caveats.
    | 'wiki_page_limiting_markers';

/**
 * The gate for a viewer. Held ids are interpolated into the filter string, so only safe integers
 * survive; anything else is dropped, which can only make the gate stricter.
 */
export function markerGateOf(bypass: boolean, limitingMarkers: ReadonlyArray<{ id?: unknown } | null | undefined> | null | undefined): MarkerGate {
    if (bypass) return { bypass: true };
    const held = (limitingMarkers || [])
        .map((m) => m?.id)
        .filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id));
    return { bypass: false, held: [...new Set(held)] };
}

/** The aliased anti-join embed for a link table. */
export function unheldMarkerEmbed(linkTable: MarkerLinkTable): string {
    return `${UNHELD_MARKER_ALIAS}:${linkTable}(marker_id)`;
}

export interface MarkerGateable<Q> {
    not(column: string, operator: string, value: unknown): Q;
    is(column: string, value: boolean | null): Q;
}

/** Apply the anti-join to a query whose select carries the SAME gate's embed. */
export function applyMarkerGate<Q extends MarkerGateable<Q>>(query: Q, gate: MarkerGate): Q {
    if (gate.bypass) return query;
    const scoped = gate.held.length > 0 ? query.not(`${UNHELD_MARKER_ALIAS}.marker_id`, 'in', `(${gate.held.join(',')})`) : query;
    return scoped.is(UNHELD_MARKER_ALIAS, null);
}
