import { isSeatLive } from '../../../../lib/governmentReadTime';
import { GOVERNMENT_NAV, sectionForAddress, type VisibleSection, type ModulePageDef } from '../../../../lib/moduleNav';
import { GOVERNMENT_RECORD_PAGES, type GovernmentPage, type GovernmentRecordKind } from '../../../../lib/addressable';
import type { ViewGateContext } from '../../../../lib/navManifest';
import type { GovernmentPosition, GovernmentPositionHolder } from '../../../../types';
import { pageBodyClass } from '../../../shared/ui/surface/pageFrame';

/**
 * The Government shell's page rules (components/views/government/GovernmentView.tsx). The sections and pages are
 * lib/moduleNav.ts GOVERNMENT_NAV (each on its gate there); this file holds what the shell adds: who is an issuer,
 * where an address lands, and each record's words. Pure: no React.
 */

/** One column on every Government page, the kit PageBody's 1480 cap as Finances. */
export const GOVERNMENT_BODY = pageBodyClass('default', false);

/**
 * An issuer sits in a LIVE seat (not ended, its recorded term not passed: lib/governmentReadTime.ts isSeatLive) of an
 * office that can issue orders (seats carry their powers). Read from the government bundle's offices and holders, never
 * from `user.role`. My drafts is theirs; anyone else reaches their own drafts under All orders.
 */
export function isOrderIssuer(
    meId: number | null | undefined,
    positions: readonly Pick<GovernmentPosition, 'id' | 'canIssueOrders'>[],
    holders: readonly (Pick<GovernmentPositionHolder, 'userId' | 'positionId' | 'endedAt' | 'termEndsAt'>)[],
    nowMs: number,
): boolean {
    if (meId == null) return false;
    const issuing = new Set(positions.filter((p) => p.canIssueOrders === true).map((p) => p.id));
    return holders.some((h) => h.userId === meId && issuing.has(h.positionId) && isSeatLive(h, nowMs));
}

/**
 * Where the address lands: its own page when this viewer may open it; else the first page of its section when they may
 * open that section (My drafts for a member who is not an issuer lands on In force); else their first section's first
 * page (a section the government's stored set leaves out); null with none.
 */
export function resolveGovernmentPage(sections: readonly VisibleSection[], page: GovernmentPage): { section: VisibleSection; page: ModulePageDef } | null {
    const here = sectionForAddress(sections, { view: 'government', government: page });
    if (here) return here;
    const owner = GOVERNMENT_NAV.sections.find((s) => s.pages.some((p) => governmentPageOf(p) === page));
    const sameSection = owner ? sections.find((s) => s.key === owner.key) : undefined;
    if (sameSection) return { section: sameSection, page: sameSection.pages[0] };
    const first = sections[0];
    return first ? { section: first, page: first.pages[0] } : null;
}

/**
 * The gate context with the government's stored section set lifted: every section the viewer may open on their own gates.
 * The stored set is the MENU's (the header and ⌘K); it is never a reason a record cannot be opened.
 */
export const withEverySection = (ctx: ViewGateContext): ViewGateContext => ({ ...ctx, government: { ...(ctx.government ?? {}), tabs: null } });

/**
 * Where an address lands, record and all. A page alone lands as `resolveGovernmentPage` says over the MENU (`menu`: the
 * sections the stored set shows). A RECORD (an election, a bill, a motion, an order) opens on its own page whenever the
 * viewer may open that page on their own gates (`reachable`: `withEverySection`), whatever the stored set shows: an
 * owed vote, a count to certify and a bill to conclude are reached from the bell, the home strip and the Overview by
 * their address, and a hidden section must not strand them.
 */
export function resolveGovernmentAddress(
    menu: readonly VisibleSection[],
    reachable: readonly VisibleSection[],
    page: GovernmentPage,
    record: { kind: GovernmentRecordKind } | null | undefined,
): { section: VisibleSection; page: ModulePageDef } | null {
    if (record) {
        // The page named when the record may sit there and the viewer may open it, else the first of its kind's pages they
        // may (an order addressed on My drafts, for a member who is not an issuer, opens on In force).
        const pages = GOVERNMENT_RECORD_PAGES[record.kind];
        for (const p of [page, ...pages]) {
            if (!pages.includes(p)) continue;
            const here = sectionForAddress(reachable, { view: 'government', government: p });
            if (here) return here;
        }
    }
    return resolveGovernmentPage(menu, page);
}

/** The page a section's address names (every Government section's pages carry a Government address). */
export const governmentPageOf = (p: ModulePageDef): GovernmentPage | null =>
    'government' in p.address ? p.address.government : null;

/** A record the address named that is not there (gone, never there, or outside what the viewer can see): its notice. */
export const RECORD_NOTICE: Readonly<Record<GovernmentRecordKind, string>> = Object.freeze({
    election: 'That election could not be opened',
    bill: 'That bill could not be opened',
    motion: 'That motion could not be opened',
    order: 'That order could not be opened',
    office: 'That office could not be opened',
    case: 'That case could not be opened',
    judgment: 'That judgment could not be opened',
});
