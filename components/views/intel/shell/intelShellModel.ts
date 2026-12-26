import { sectionForAddress, type IntelAct, type ModulePageDef, type VisibleSection } from '../../../../lib/moduleNav';
import type { IntelPage } from '../../../../lib/addressable';
import { classificationPart, classificationString } from '../../../../lib/classificationString';
import type { User } from '../../../../types';
import { clearsForViewer, type ClearanceItem } from '../intelClearance';

/**
 * The Intelligence shell's rules (components/views/intel/shell/IntelView.tsx). The sections, pages and flows are
 * lib/moduleNav.ts INTEL_NAV (each on its gate there); this file holds what the shell adds: where an address lands, the
 * reader's marking, which flow leads and the words the shell says. Pure: no React.
 */

/** The page a section's address names (every Intelligence section's page carries an Intelligence address). */
export const intelPageOf = (p: ModulePageDef): IntelPage | null => ('intel' in p.address ? p.address.intel : null);

/**
 * Where an address lands: its own page when this viewer may open it, else their first page (the Index for anyone who may
 * open Intelligence); null with none. A page not built yet lands like a page the viewer may not open.
 */
export function resolveIntelPage(sections: readonly VisibleSection[], page: IntelPage): { section: VisibleSection; page: ModulePageDef } | null {
    const here = sectionForAddress(sections, { view: 'intel', intel: page });
    if (here) return here;
    const first = sections[0];
    return first ? { section: first, page: first.pages[0] } : null;
}

/**
 * The reader's marking above the header (a classification marking, never a header fact: the UX round-3 reading): the
 * level they read at and the markers they hold, as the canonical string ("CONFIDENTIAL (NOFORN/SEC)",
 * lib/classificationString.ts). A member with no level set, or a level whose name cleans to nothing ("/", "()"), reads at
 * the v15 word, Standard, with their markers kept.
 */
export function readingMarking(user: Pick<User, 'clearanceLevel' | 'limitingMarkers'> | null | undefined): string {
    const name = user?.clearanceLevel?.name;
    const level = classificationPart(name) || 'Standard';
    const markers = (user?.limitingMarkers ?? []).map((m) => (typeof m?.code === 'string' && m.code.trim() !== '' ? m.code : m?.name));
    return classificationString(level, markers);
}

/** "2952-09-14 02:41:08 UTC": the v15 band's clock, kept in UTC as it was drawn (the org flies on UTC). */
export function utcClock(d: Date): string {
    return `${d.toISOString().replace('T', ' ').slice(0, 19)} UTC`;
}

/**
 * The header's one primary flow among those this viewer may run: File report, except on the advisories (or for a viewer
 * who may not file), where Issue advisory leads, as File caution led the v15 board. Null when there is no flow.
 */
export function primaryAct(acts: readonly string[], onAdvisories: boolean): IntelAct | null {
    const has = (a: IntelAct) => acts.includes(a);
    if (onAdvisories && has('advisory')) return 'advisory';
    if (has('file')) return 'file';
    if (has('advisory')) return 'advisory';
    return has('bulletin') ? 'bulletin' : null;
}

/** The live bulletins this viewer clears (the v15 board's own filter); null while the bulletins have not been read. */
export function liveBulletinCount(bulletins: readonly ClearanceItem[] | null, user: Parameters<typeof clearsForViewer>[1]): number | null {
    if (bulletins === null) return null;
    return bulletins.filter((b) => clearsForViewer(b, user)).length;
}

/** The one switch between the Index's reports and its advisories: the pill's name and its two choices. */
export const SHOW_FACET = 'Show';
export const SHOW_REPORTS = 'Reports';
export const SHOW_ADVISORIES = 'advisories';

/**
 * Every Intelligence page's frame under its header (the one pattern, x6): its first line 20px under the header or the page
 * tabs and 56px of room under its last, as the Index section's own pages (the Index, the watch board, By place) draw it.
 */
export const INTEL_PAGE_FRAME = 'pb-14 pt-5';

/** "1,204": a count as the header writes it. */
export const grouped = (n: number): string => n.toLocaleString('en-GB');
