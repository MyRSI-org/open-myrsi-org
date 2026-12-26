import { LOGISTICS_NAV, sectionForAddress, visibleSections, type ModulePageDef, type VisibleSection } from '../../../lib/moduleNav';
import type { ViewGateContext } from '../../../lib/navManifest';

/**
 * Logistics' navigation rules, plain (no React). The module header's section row is the store switch (Overview ·
 * Quartermaster · Warehouse · Blueprints | Places · Movements, from lib/moduleNav.ts LOGISTICS_NAV, each on its
 * existing gate); a store's pages are page tabs under it. One view key is one page, and the page you are on lights
 * its section and its tab.
 */

/** What waits on one page tab: a count (null or 0 draws nothing, never a 0 for "could not tell"), amber when it is the viewer's. */
export interface PageCount {
    readonly n: number | null | undefined;
    readonly urgent?: boolean;
    /** What it counts, drawn after the figure ("My record 1 overdue"); a warn count without it reads "waiting". */
    readonly word?: string;
    /** 'risk': something overdue, drawn red. */
    readonly tone?: 'risk';
    /** Counted from a list cut at its size: drawn "3+". */
    readonly floor?: boolean;
}
/** Counts by the page's VIEW KEY (`quartermaster-requests`), so a count is pinned to one address. */
export type PageCounts = Readonly<Record<string, PageCount | undefined>>;

export interface StoreHere {
    readonly sections: readonly VisibleSection[];
    /** The section and page holding `view`; null when the viewer's sections do not hold it (a refused or stray view). */
    readonly here: { section: VisibleSection; page: ModulePageDef } | null;
}

/** The viewer's sections and where `view` sits among them. */
export function storeHere(view: string, ctx: ViewGateContext): StoreHere {
    const sections = visibleSections(LOGISTICS_NAV, ctx);
    return { sections, here: sectionForAddress(sections, { view }) };
}

/**
 * A page tab chosen with the keyboard or the pointer leaves for a page with its own tabs: the new strip's current tab
 * takes the focus as it mounts (the old one is gone), so a keyboard reader stays on the strip. The mark is taken once
 * and lapses after a second (the page transition runs between the press and the new strip), so a strip mounted later
 * never takes the focus for it.
 */
const TAB_CHOICE_MS = 1000;
let tabChoiceAt: number | null = null;
export function markTabChoice(): void {
    tabChoiceAt = Date.now();
}
export function takeTabChoice(): boolean {
    const at = tabChoiceAt;
    tabChoiceAt = null;
    return at !== null && Date.now() - at <= TAB_CHOICE_MS;
}

/**
 * A figure on the Overview opens a page on one of its bands (the door's Overdue opens Quartermaster › Requests on the
 * overdue kit). The band is for that page alone and lapses after a few seconds (long enough for the page to load), so
 * a later visit lands where the page itself would. Reading it does not spend it, so a page mounted twice in a row
 * (React's development double mount) opens on the same band.
 */
const BAND_MS = 5000;
let bandFor: { view: string; band: string; at: number } | null = null;
export function stageBand(view: string, band: string): void {
    bandFor = { view, band, at: Date.now() };
}
export function takeBand(view: string): string | null {
    const b = bandFor;
    if (!b || b.view !== view || Date.now() - b.at > BAND_MS) return null;
    return b.band;
}
