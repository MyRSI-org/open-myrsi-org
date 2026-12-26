import { peopleOpsTabOf, type PeopleOpsPage } from '../../../../lib/addressable';
import type { ModulePageDef, VisibleSection } from '../../../../lib/moduleNav';
import { ApplicationStatus } from '../../../../types';

/**
 * The People Ops shell's pure parts: where the viewer lands, where an address puts them (and the correction when it
 * names a page or tab they may not open), and the header's facts. No React, so each rule is tested on its own.
 */

export const pageOfSection = (s: VisibleSection): PeopleOpsPage | null => ('peopleOps' in s.address ? s.address.peopleOps : null);
export const tabOfPage = (p: ModulePageDef): string | null => ('peopleOps' in p.address ? p.address.tab ?? null : null);

/**
 * The viewer's landing: Needs you for an HR reader, else Openings; a viewer with neither (a module with Openings hidden cannot
 * happen, but a narrowed set could) lands on the first section drawn. Null: none.
 */
export function peopleOpsLanding(sections: readonly VisibleSection[], hrReader = true): PeopleOpsPage | null {
    if (hrReader && sections.some((s) => s.key === 'needs-you')) return 'needs-you';
    if (sections.some((s) => s.key === 'openings')) return 'openings';
    const first = sections[0];
    return first ? pageOfSection(first) : null;
}

export interface PeopleOpsPlace {
    readonly page: PeopleOpsPage;
    /** The tab drawn (its key), always one the viewer may open. */
    readonly tab: string;
    readonly section: VisibleSection;
}

/**
 * Where the shell is for an address: the page named when the viewer may open it, else their landing; on that page the tab
 * named when they may open it, else the first they may. Null when nothing at all is drawn.
 */
export function resolvePeopleOpsPlace(
    sections: readonly VisibleSection[], page: PeopleOpsPage | null, tab: string | null, hrReader = true,
): PeopleOpsPlace | null {
    const named = page !== null ? sections.find((s) => pageOfSection(s) === page) : undefined;
    const landing = peopleOpsLanding(sections, hrReader);
    const section = named ?? (landing !== null ? sections.find((s) => pageOfSection(s) === landing) : undefined);
    if (!section) return null;
    const shownPage = pageOfSection(section);
    if (shownPage === null) return null;
    // A tab is honoured only on the page it was named with; a landing reached by correction opens on its first tab.
    const wanted = named ? tab : null;
    const def = (wanted !== null ? section.pages.find((p) => tabOfPage(p) === wanted) : undefined) ?? section.pages[0];
    const shownTab = tabOfPage(def);
    return shownTab === null ? null : { page: shownPage, tab: shownTab, section };
}

/** Whether the address must be corrected to the place drawn (a replace): the page or the tab differs from what it names. */
export function needsPeopleOpsCorrection(place: PeopleOpsPlace, page: PeopleOpsPage | null, tab: string | null): boolean {
    return place.page !== page || peopleOpsTabOf(place.page, place.tab) !== peopleOpsTabOf(page, tab);
}

// -------------------------------------------------------------------------------------------------
// The header's facts: facts about the page, never who is looking, and none claimed that the viewer's reads cannot
// vouch for.
// -------------------------------------------------------------------------------------------------

const IN_FLIGHT: ReadonlySet<string> = new Set<string>([
    ApplicationStatus.Applied, ApplicationStatus.Screening, ApplicationStatus.Interviewing, ApplicationStatus.OnHold, ApplicationStatus.Offered,
]);
/** v15's case kinds (ATSTab's own filter): the three that are casework; an internal job is an Opening's application. */
const CASEWORK_SOURCES: ReadonlySet<string> = new Set(['SECURITY_VETTING', 'INTERNAL_CASE', 'INTERNAL_TRANSFER']);
const isInternalJob = (source: string): boolean => source === 'INTERNAL_JOB' || source.includes('Internal Application:');
export type CaseKindGroup = 'recruitment' | 'casework' | 'opening';
export function caseKindGroup(referralSource: string | null | undefined): CaseKindGroup {
    const source = referralSource ?? '';
    if (CASEWORK_SOURCES.has(source)) return 'casework';
    if (isInternalJob(source)) return 'opening';
    return 'recruitment';
}

export interface FactsApplication {
    readonly status: string;
    readonly referralSource?: string | null;
    readonly createdAt?: string | null;
    readonly assignedRecruiterId?: number | null;
}
export interface FactsInput {
    readonly applications: readonly FactsApplication[];
    /** The viewer reads HR's caseload (HR_CASE_FILE_PERMS): without it the application counts are not theirs to see. */
    readonly caseload: boolean;
    readonly selfId: number | null;
    readonly now: number;
}
export type Fact = string | { readonly text: string; readonly tone: 'risk' | 'warn' | 'ok' };

const DAY_MS = 86_400_000;
const STALE_DAYS = 7;
const grouped = (n: number): string => n.toLocaleString('en-GB');

/** How many in-flight applications of a kind, and how many of them have waited longer than a week. */
function openAndStale(input: FactsInput, group: CaseKindGroup): { open: number; stale: number } {
    let open = 0;
    let stale = 0;
    for (const a of input.applications) {
        if (!IN_FLIGHT.has(a.status) || caseKindGroup(a.referralSource) !== group) continue;
        open += 1;
        const at = a.createdAt ? Date.parse(a.createdAt) : NaN;
        if (Number.isFinite(at) && input.now - at > STALE_DAYS * DAY_MS) stale += 1;
    }
    return { open, stale };
}

/** Openings' header fact, from the rows `people_openings` returned: a floor ("100+ open") when the page may be cut. */
export function openingsFacts(returned: number, complete: boolean): Fact[] {
    return [`${grouped(returned)}${complete ? '' : '+'} open`];
}

/** The open applications assigned to the viewer: their own owed work (Needs you's count). */
export function yoursCount(input: FactsInput): number {
    if (!input.caseload || input.selfId === null) return 0;
    return input.applications.filter((a) => IN_FLIGHT.has(a.status) && a.assignedRecruiterId === input.selfId).length;
}

/**
 * The header's facts for a page, by worth. Nothing for a count the viewer may not read; a zero stale count is left out.
 * Openings says none here: its count is the page's own read (`openingsFacts`), never the v15 bundle's vacancies.
 */
export function peopleOpsFacts(page: PeopleOpsPage, input: FactsInput): Fact[] {
    // Manage › People's counts are its quick row's, said once there.
    if (page === 'openings' || page === 'manage' || !input.caseload) return [];
    // Onboarding's facts are its page's own read (onboardingModel.ts onboardingFacts: open started tracks), never the roster.
    if (page === 'onboarding') return [];
    if (page === 'needs-you') {
        const unclaimed = input.applications.filter((a) => a.status === ApplicationStatus.Applied && !a.assignedRecruiterId).length;
        return [`${grouped(yoursCount(input))} yours`, ...(unclaimed > 0 ? [`${grouped(unclaimed)} unclaimed`] : [])];
    }
    const { open, stale } = openAndStale(input, page === 'casework' ? 'casework' : 'recruitment');
    return [`${grouped(open)} open`, ...(stale > 0 ? [`${grouped(stale)} over ${STALE_DAYS} days`] : [])];
}
