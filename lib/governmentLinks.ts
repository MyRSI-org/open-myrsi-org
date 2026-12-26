/**
 * The ONE builder of a Government notice's deep link (every row links to the thing it is about).
 *
 * Server-safe and pure: no React, no DOM, and nothing from lib/addressable.ts (the client's address module pulls the whole
 * console registry with it). `?view=government&page=<page>&<kind>=<id>`, the page always written beside a record (the
 * Overview included, for an office). tests/governmentLinks.test.ts round-trips every kind through the parser and holds the
 * bytes equal to the writer's.
 *
 * An id that is not a record id (a positive integer.
 */

export const GOVERNMENT_VIEW_LINK = 'government';

// `case` and `judgment` (uuids, on Cases and Judgments), read by lib/addressable.ts since.
export type GovernmentLinkKind = 'election' | 'bill' | 'motion' | 'order' | 'office' | 'case' | 'judgment';

/** The page each kind opens on (lib/addressable.ts GOVERNMENT_RECORD_PAGE). */
const OWN_PAGE: Readonly<Record<GovernmentLinkKind, string>> = Object.freeze({
    election: 'elections', bill: 'bills', motion: 'motions', order: 'orders', office: 'overview', case: 'cases', judgment: 'judgments',
});
/** The other pages a record may sit on (lib/addressable.ts GOVERNMENT_RECORD_PAGES). */
const ALSO_ON: Readonly<Record<GovernmentLinkKind, readonly string[]>> = Object.freeze({
    election: [], bill: ['statute'], motion: [], order: ['all-orders', 'my-drafts'], office: [], case: [], judgment: [],
});
const UUID_KINDS: ReadonlySet<GovernmentLinkKind> = new Set(['order', 'case', 'judgment']);

const INT_RE = /^[1-9][0-9]{0,9}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function recordId(kind: GovernmentLinkKind, id: unknown): string | null {
    const raw = typeof id === 'number' ? (Number.isSafeInteger(id) ? String(id) : '') : typeof id === 'string' ? id : '';
    if (UUID_KINDS.has(kind)) return UUID_RE.test(raw) ? raw.toLowerCase() : null;
    return INT_RE.test(raw) && Number.isSafeInteger(Number(raw)) ? raw : null;
}

/**
 * The deep link to one record: an election, a bill (on Bills, or the Statute book for an act), a motion, an order (In
 * force, or All orders / My drafts) or an office (on the Overview). A page the kind may not sit on is its own page.
 */
export function governmentLink(kind: GovernmentLinkKind, id: number | string, page?: string): string {
    const rid = recordId(kind, id);
    if (rid === null) return GOVERNMENT_VIEW_LINK;
    const shown = page !== undefined && ALSO_ON[kind].includes(page) ? page : OWN_PAGE[kind];
    return `?view=government&page=${shown}&${kind}=${rid}`;
}

export const electionLink = (id: number): string => governmentLink('election', id);
export const billLink = (id: number, page?: 'bills' | 'statute'): string => governmentLink('bill', id, page);
export const motionLink = (id: number): string => governmentLink('motion', id);
export const orderLink = (id: string): string => governmentLink('order', id);
export const officeLink = (id: number): string => governmentLink('office', id);
export const caseLink = (id: string): string => governmentLink('case', id);
export const judgmentLink = (id: string): string => governmentLink('judgment', id);
