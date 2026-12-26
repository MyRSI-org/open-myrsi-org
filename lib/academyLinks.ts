/**
 * The ONE builder of an Academy deep link (a notice's link, a row that opens a record elsewhere).
 *
 * Server-safe and pure: no React, no DOM, and nothing from lib/addressable.ts (the client's address module pulls the whole
 * console registry with it). It writes EXACTLY the address lib/addressable.ts reads (`parseAcademyAddress` /
 * `writeAcademyAddress`). No notice uses them yet.
 *
 * An id that is not a record id (a uuid.
 */

export const ACADEMY_VIEW_LINK = 'academy';

/** The seven pages (lib/addressable.ts ACADEMY_PAGES). */
export type AcademyLinkPage = 'learning' | 'catalogue' | 'instruction' | 'courses' | 'runs' | 'signoff' | 'records';
const PAGES: ReadonlySet<string> = new Set<AcademyLinkPage>(['learning', 'catalogue', 'instruction', 'courses', 'runs', 'signoff', 'records']);
export type AcademyLinkPhase = 'build' | 'run' | 'record';
const PHASES: ReadonlySet<string> = new Set<AcademyLinkPhase>(['build', 'run', 'record']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEMBER_RE = /^[1-9][0-9]{0,9}$/;

const uuidOf = (id: unknown): string | null => (typeof id === 'string' && UUID_RE.test(id) ? id.toLowerCase() : null);
const memberOf = (id: unknown): string | null => {
    const raw = typeof id === 'number' ? (Number.isSafeInteger(id) ? String(id) : '') : typeof id === 'string' ? id : '';
    return MEMBER_RE.test(raw) && Number.isSafeInteger(Number(raw)) ? raw : null;
};

/** A page of the Academy; anything else is the bare view (the viewer's landing). */
export function academyPageLink(page: AcademyLinkPage): string {
    return PAGES.has(page) ? `?view=academy&page=${page}` : ACADEMY_VIEW_LINK;
}

/** A course: its page in the Catalogue, or with a phase its workspace (Build, Run or Record), staff's. */
export function academyCourseLink(id: string, phase?: AcademyLinkPhase): string {
    const rid = uuidOf(id);
    if (rid === null) return ACADEMY_VIEW_LINK;
    return phase !== undefined && PHASES.has(phase) ? `?view=academy&course=${rid}&phase=${phase}` : `?view=academy&course=${rid}`;
}

/** A run, on its roster or (`grid`) its verdict grid. */
export function academyRunLink(id: string, tab?: 'roster' | 'grid'): string {
    const rid = uuidOf(id);
    if (rid === null) return ACADEMY_VIEW_LINK;
    return tab === 'grid' ? `?view=academy&run=${rid}&tab=grid` : `?view=academy&run=${rid}`;
}

/** An enrolment: the learner's player (its other readers open the same record). */
export function academyEnrolmentLink(id: string): string {
    const rid = uuidOf(id);
    return rid === null ? ACADEMY_VIEW_LINK : `?view=academy&enrolment=${rid}`;
}

/**
 * A member's record on its Manage tab, where a certificate is awarded (its Awards block, admin:award:certification): an
 * award owed to an awarder who cannot open Sign-off (academy:manage) opens here. Written exactly as lib/addressable.ts reads
 * a member record and its tab.
 */
export function memberAwardLink(memberId: number | string): string {
    const id = memberOf(memberId);
    return id === null ? ACADEMY_VIEW_LINK : `?view=member-record&member=${id}&tab=manage`;
}

/** Your own training record: the Learning tab of your own record. */
export const OWN_TRAINING_RECORD_LINK = '?view=me&tab=learning';

/** A member's training record; to the member themselves (`recipientId`), their own record's Learning tab. */
export function trainingRecordLink(memberId: number | string, recipientId?: number | null): string {
    const id = memberOf(memberId);
    if (id === null) return ACADEMY_VIEW_LINK;
    if (recipientId != null && String(recipientId) === id) return OWN_TRAINING_RECORD_LINK;
    return `?view=academy&member=${id}`;
}
