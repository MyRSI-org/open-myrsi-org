import type { FleetPage } from '../../../../lib/addressable';
import { pageBodyClass } from '../../../shared/ui/surface/pageFrame';

/**
 * Fleet's destinations. Each names the one permission that opens it; a destination the viewer cannot open is not
 * drawn (hidden, never greyed) and an address naming it lands on the viewer's landing. The server holds the same
 * gates on every read (api/query.ts SUBSET_REQUIRED_PERMISSION).
 *
 *   Overview    fleet:manage       the officer's landing: what needs them, ready to fly, operations coming up
 *   My hangar   fleet:manage_own   the member's landing
 *   Hulls       fleet:view         every hull the viewer may see, one paged list (fleet:manage satisfies it)
 *   Bookings    fleet:manage       the week, hull by hull
 *   Setup       fleet:manage       berths and command groups (page tabs); drawn as the header's action, never a section
 *   Maintenance fleet:manage       : loans and cover
 *   Diagrams    fleet:view         the drawn diagrams (1m); drawing them is fleet:manage's, every control hidden
 *                                  without it
 *   Register    fleet:manage_own   a page under My hangar, not a section
 *
 * The v16 pages All hulls, Readiness and Maintenance are folded in: Hulls carries the list, its window (Ready for) and
 * its states; the Overview carries what needs doing and the readiness figure. Their old addresses are aliases
 * (lib/addressable.ts).
 */
export interface FleetPageMeta {
    label: string;
    permission: 'fleet:manage_own' | 'fleet:view' | 'fleet:manage';
    /** A section of the module header. Setup and Register are not. */
    tab: boolean;
}

export const FLEET_PAGE_META: Readonly<Record<FleetPage, FleetPageMeta>> = Object.freeze({
    overview: { label: 'Overview', permission: 'fleet:manage', tab: true },
    hangar: { label: 'My hangar', permission: 'fleet:manage_own', tab: true },
    hulls: { label: 'Hulls', permission: 'fleet:view', tab: true },
    bookings: { label: 'Bookings', permission: 'fleet:manage', tab: true },
    setup: { label: 'Setup', permission: 'fleet:manage', tab: false },
    register: { label: 'Register a hull', permission: 'fleet:manage_own', tab: false },
    maintenance: { label: 'Maintenance', permission: 'fleet:manage', tab: true },
    diagrams: { label: 'Diagrams', permission: 'fleet:view', tab: true },
});

/** The header's sections, in their one order. */
export const FLEET_TABS: readonly FleetPage[] = ['overview', 'hangar', 'hulls', 'bookings', 'maintenance', 'diagrams'];

export const canOpenFleetPage = (page: FleetPage, has: (perm: string) => boolean): boolean => has(FLEET_PAGE_META[page].permission);

/**
 * Where a viewer lands: fleet staff on the Overview (what needs them), a member on My hangar, a viewer with
 * neither on Hulls. Null: nothing opens.
 */
export function fleetLanding(has: (perm: string) => boolean): FleetPage | null {
    for (const p of ['overview', 'hangar', 'hulls'] as const) if (canOpenFleetPage(p, has)) return p;
    return null;
}

/** The destination drawn for an address: the named one when the viewer may open it, else their landing. */
export function resolveFleetPage(page: FleetPage | null, has: (perm: string) => boolean): FleetPage | null {
    if (page !== null && canOpenFleetPage(page, has)) return page;
    return fleetLanding(has);
}

/**
 * The centred column every Fleet page sits in, the kit PageBody's 1480 cap: a destination, a hull's record, Register a
 * hull, Setup and the refusal. The header stays the full width; the rows keep their own inset.
 */
export const FLEET_BODY = pageBodyClass('default', false);
