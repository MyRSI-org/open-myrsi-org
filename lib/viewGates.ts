/**
 * Which tenant views a viewer may OPEN — the client-side half of "UI follows auth".
 *
 * A deep link (`/?view=admin`) is a second way in, so the same decisions have to
 * exist as data this module can ask.
 *
 * Since the v16 shell session this module is DERIVED: the gates live on the one
 * navigation manifest (lib/navManifest.ts), which the Sidebar renders from directly, so
 * the two cannot drift — the parity is structural, not a test. `canOpenView` looks the
 * view up as an item's own key or one of its `alsoActive` detail views and returns that
 * item's gate; a view no item names is open to any authenticated member (unchanged
 * contract: unknown/ungated views open — profile, search, tos, changelog, radio).
 *
 * What this is NOT: a security boundary. Every subset a view fetches is gated on the
 * server (api/query.ts SUBSET_REQUIRED_PERMISSION / SUBSET_REQUIRED_FEATURE / the Client
 * denials), so a wrong answer here shows chrome — headings, empty tables, buttons whose
 * RPCs 403 — never data. It exists so the chrome is not shown either.
 */

import { ALL_NAV_ITEMS, ALWAYS, CLIENT_EXTRA_VIEWS, OFF_SIDEBAR_PLACES, clientItemForView, itemForView } from './navManifest.js';
import type { ViewGateContext } from './navManifest.js';

export type { ViewGateContext } from './navManifest.js';

/**
 * True when the viewer may open `view`. Unknown and ungated views are open to a member. A
 * Client may open a client destination on its gate, or one of CLIENT_EXTRA_VIEWS
 * (Blueprints on its own member gate) — every other view, a member's, is refused even when
 * the permission gate alone would pass (there is no member shell to land in).
 */
export function canOpenView(view: string, ctx: ViewGateContext): boolean {
    if (ctx.isClient) {
        const clientItem = clientItemForView(view);
        if (clientItem) return clientItem.gate(ctx);
        if (!CLIENT_EXTRA_VIEWS.includes(view)) return false;
        const memberItem = itemForView(view);
        return memberItem ? memberItem.gate(ctx) : true;
    }
    const navItem = itemForView(view);
    return navItem ? navItem.gate(ctx) : true;
}

/**
 * The gated view keys — every item view and detail view whose gate can refuse (the
 * always-open destinations, Dashboard / Service requests / Help, are not "gated").
 * For tests that pin the gate table against its consumers.
 */
export const GATED_VIEWS: readonly string[] = Object.freeze(
    [...ALL_NAV_ITEMS, ...OFF_SIDEBAR_PLACES]
        .filter(navItem => navItem.gate !== ALWAYS)
        .flatMap(navItem => [navItem.view, ...(navItem.alsoActive ?? [])]),
);
