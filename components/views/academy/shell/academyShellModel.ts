import { LEGACY_ACADEMY_TABS, academyPageOfWord, type AcademyPage, type AcademyRecord, type AcademyRecordKind } from '../../../../lib/addressable';
import { academyLanding, academyPageOfDef, type VisibleSection } from '../../../../lib/moduleNav';

/**
 * The Academy shell's pure parts: where the viewer lands, where an address puts them, and which body each page mounts until
 * its screen lands. No React, so each rule is tested on its own.
 *
 * The vision rule: no v15 tab loses its place before its v16 page exists. A page whose screen has not landed mounts the
 * v15 hub's body its tab id now reads as (the legacy map read backwards). The resume line and the dates band) and the
 * Catalogue (Course catalog), so no page holds two bodies and the hub's inner strip is gone; a page draws one strip, its
 * own.
 */

/** The v15 hub's eight tab ids, each read as its page (a body mounted there until that page's screen lands). */
export const ACADEMY_V15_TABS = ['my-learning', 'catalog', 'my-schedule', 'courses', 'schedule', 'requests', 'signoff', 'reporting'] as const;
export type AcademyV15Tab = typeof ACADEMY_V15_TABS[number];

/** The relay DataCoreContext dispatches on each `academy_update` (id-only, never row content); the shell's count re-reads on it. */
export const ACADEMY_UPDATE_EVENT = 'app:realtime:academy-update';

/**
 * The relay DataCoreContext dispatches on each base `academy_catalogue_update` (naming nothing): a member's Learning,
 * Catalogue and course page read again, academy:view alone being enough (the staff stream carries academy_update).
 */
export const ACADEMY_CATALOGUE_EVENT = 'app:realtime:academy-catalogue';

/** The pages whose v16 screen has landed; every other page mounts its v15 bodies. */
export const ACADEMY_PAGES_BUILT: ReadonlySet<AcademyPage> = new Set<AcademyPage>(['learning', 'catalogue', 'instruction', 'courses', 'runs', 'signoff', 'records']);
/** The records whose page has landed; any other record opens its kind's page instead, and the address says so. */
export const ACADEMY_RECORDS_BUILT: ReadonlySet<AcademyRecordKind> = new Set<AcademyRecordKind>(['course', 'enrolment', 'run', 'member']);
/** The course workspace (a course record with a phase, staff's) has landed. */
export const ACADEMY_WORKSPACE_BUILT = true;

/** Whether this record's own screen has landed (a course's page and its workspace are two screens). */
export function academyRecordBuilt(record: AcademyRecord): boolean {
    if (record.kind === 'course' && record.phase !== undefined) return ACADEMY_WORKSPACE_BUILT;
    return ACADEMY_RECORDS_BUILT.has(record.kind);
}

/** The v15 bodies a page mounts until its screen lands, in the hub's order; none once it has. */
export function interimTabsOf(page: AcademyPage): AcademyV15Tab[] {
    if (ACADEMY_PAGES_BUILT.has(page)) return [];
    return ACADEMY_V15_TABS.filter((t) => LEGACY_ACADEMY_TABS[t] === page);
}

export const isAcademyV15Tab = (v: unknown): v is AcademyV15Tab => typeof v === 'string' && (ACADEMY_V15_TABS as readonly string[]).includes(v);

/** The v15 hub's stored tab (`academy_active_tab`) as a place: its page, and the body it named there. Null for anything else. */
export function storedAcademyPlace(raw: unknown): { readonly page: AcademyPage; readonly tab: AcademyV15Tab | null } | null {
    const page = academyPageOfWord(raw);
    if (page === null) return null;
    return { page, tab: isAcademyV15Tab(raw) && LEGACY_ACADEMY_TABS[raw] === page ? raw : null };
}

export interface AcademyPlace {
    readonly page: AcademyPage;
    readonly section: VisibleSection;
}

/** Where the shell is: the page named when the viewer may open it, else their landing. Null when nothing is drawn. */
export function resolveAcademyPlace(sections: readonly VisibleSection[], page: AcademyPage | null): AcademyPlace | null {
    const holds = (s: VisibleSection, p: AcademyPage) => s.pages.some((d) => academyPageOfDef(d) === p);
    const named = page !== null ? sections.find((s) => holds(s, page)) : undefined;
    if (named && page !== null) return { page, section: named };
    const landing = academyLanding(sections);
    const section = landing !== null ? sections.find((s) => holds(s, landing)) : undefined;
    return landing !== null && section ? { page: landing, section } : null;
}
