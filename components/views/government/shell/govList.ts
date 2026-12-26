/**
 * The Government lists' pure half (bills, the statute book, motions, standing orders): a quick row is a PARTITION of
 * the page's statuses (each status in exactly one pill, filtered by the server in SQL so the page's meta still
 * holds), the subset query a filter becomes, and a page landed only in its own shape (anything else is a failed read,
 * never an empty list). No React. The elections list keeps its own model (./elections/electionsListModel.ts).
 */
import type { ListMeta } from '../../../../types';
import {
    GOV_ORDER_SCOPES, GOV_SEARCH_MAX, parseGovSearch, quickCountOf, type GovOrderCounts, type GovOrderCursor, type GovStatusCounts,
} from '../../../../lib/governmentReads';
import { isSeatLive } from '../../../../lib/governmentReadTime';
import type { GovernmentPosition, GovernmentPositionHolder } from '../../../../types';

export interface QuickOption { key: string; label: string; statuses: readonly string[] | null }

/** Bills: a bill in passage, or one that did not pass (the statute book holds the acts). Drafts are the viewer's own. */
export const BILL_QUICK: readonly QuickOption[] = [
    { key: 'all', label: 'All', statuses: null },
    { key: 'drafts', label: 'Your drafts', statuses: ['Draft'] },
    { key: 'floor', label: 'On the floor', statuses: ['Proposed', 'Debate'] },
    { key: 'voting', label: 'Voting', statuses: ['Voting'] },
    { key: 'fell', label: 'Did not pass', statuses: ['Failed', 'Vetoed', 'Withdrawn'] },
];

/** The statute book: acts in force (passed, or amended since) and those repealed, struck through. */
export const STATUTE_QUICK: readonly QuickOption[] = [
    { key: 'all', label: 'All', statuses: null },
    { key: 'in_force', label: 'In force', statuses: ['Passed', 'Amended'] },
    { key: 'repealed', label: 'Repealed', statuses: ['Repealed'] },
];

/** Motions: open (raised, not yet at the vote), voting, decided, cancelled by an officer, withdrawn by its mover. */
export const MOTION_QUICK: readonly QuickOption[] = [
    { key: 'all', label: 'All', statuses: null },
    { key: 'open', label: 'Raised', statuses: ['Open'] },
    { key: 'voting', label: 'Voting', statuses: ['Voting'] },
    { key: 'decided', label: 'Decided', statuses: ['Passed', 'Failed'] },
    { key: 'cancelled', label: 'Cancelled', statuses: ['Cancelled'] },
    { key: 'withdrawn', label: 'Withdrawn', statuses: ['Withdrawn'] },
];

export const GOV_LIST_SEARCH_MAX = GOV_SEARCH_MAX;

export interface ListFilter { quick: string; search: string }
export const NO_LIST_FILTER: ListFilter = Object.freeze({ quick: 'all', search: '' });
export const isListFiltered = (f: ListFilter): boolean => f.quick !== 'all' || f.search.trim() !== '';

/** The search as the server takes it, or the refusal in words (said under the field, never sent). */
export function searchProblem(typed: string): string | null {
    const r = parseGovSearch(typed);
    return 'problem' in r ? r.problem : null;
}

/** `gov_bills&limit=…&before=…&status=…&q=…` (and the statute book's and the motions' the same way). */
export function idListQuery(subset: 'gov_bills' | 'gov_statutes' | 'gov_motions', quick: readonly QuickOption[], f: ListFilter, limit: number, before: number | null): string {
    const q = new URLSearchParams();
    q.set('limit', String(limit));
    if (before !== null) q.set('before', String(before));
    const statuses = quick.find((o) => o.key === f.quick)?.statuses ?? null;
    if (statuses) q.set('status', statuses.join(','));
    const search = f.search.trim();
    if (search) q.set('q', search.slice(0, GOV_LIST_SEARCH_MAX));
    return `${subset}&${q.toString()}`;
}

/** `gov_orders&scope=…&limit=…&before=…&beforeId=…&q=…`. */
export function ordersQuery(scope: 'in_force' | 'all' | 'mine', search: string, limit: number, cursor: GovOrderCursor | null): string {
    const q = new URLSearchParams();
    q.set('scope', scope);
    q.set('limit', String(limit));
    if (cursor) { q.set('before', cursor.before); q.set('beforeId', cursor.beforeId); }
    const s = search.trim();
    if (s) q.set('q', s.slice(0, GOV_LIST_SEARCH_MAX));
    return `gov_orders&${q.toString()}`;
}

export interface LandedPage<T, C> { rows: T[]; meta: ListMeta; next: C | null }

const isMeta = (m: unknown): m is ListMeta => {
    const x = m as Partial<ListMeta> | null;
    return !!x && typeof x.cap === 'number' && typeof x.returned === 'number' && typeof x.saturated === 'boolean';
};

/** A page `{ [key], [key]Meta, [key]Next }`, landed only in its shape; every row must pass `isRow`. */
export function landPage<T, C>(raw: unknown, key: string, isRow: (r: unknown) => r is T, isCursor: (c: unknown) => c is C): LandedPage<T, C> | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const rows = r[key];
    if (!Array.isArray(rows) || !isMeta(r[`${key}Meta`])) return null;
    const next = r[`${key}Next`];
    if (next !== null && !isCursor(next)) return null;
    if (!rows.every(isRow)) return null;
    return { rows: rows as T[], meta: r[`${key}Meta`] as ListMeta, next: next as C | null };
}

// ── The drawn counts: the server's exact head counts, riding a FIRST page only ────────────────────

/** A count as the server sends it: an exact whole number, or null (could not be read). */
const isCount = (n: unknown): n is number | null => n === null || (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0);

/** A list's quick-row counts (`gov{Elections,Bills,Statutes,Motions}Counts`) in their shape, else null (none drawn, never a 0). */
export function landStatusCounts(raw: unknown, key: string): GovStatusCounts | null {
    const c = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)[key] : undefined;
    if (!c || typeof c !== 'object') return null;
    const { all, byStatus } = c as { all?: unknown; byStatus?: unknown };
    if (!isCount(all) || !byStatus || typeof byStatus !== 'object' || Array.isArray(byStatus)) return null;
    const out: Record<string, number | null> = {};
    for (const [status, n] of Object.entries(byStatus as Record<string, unknown>)) {
        if (!isCount(n)) return null;
        out[status] = n;
    }
    return { all, byStatus: out };
}

/** `govOrdersCounts` (each tab's and the header's two) in its shape, else null. */
export function landOrderCounts(raw: unknown): GovOrderCounts | null {
    const c = raw && typeof raw === 'object' ? (raw as { govOrdersCounts?: unknown }).govOrdersCounts : undefined;
    if (!c || typeof c !== 'object') return null;
    const { scopes, inForce, revokedThisYear } = c as { scopes?: unknown; inForce?: unknown; revokedThisYear?: unknown };
    if (!scopes || typeof scopes !== 'object' || !isCount(inForce) || !isCount(revokedThisYear)) return null;
    const s = scopes as Record<string, unknown>;
    if (!GOV_ORDER_SCOPES.every((k) => isCount(s[k]))) return null;
    return { scopes: { in_force: s.in_force as number | null, all: s.all as number | null, mine: s.mine as number | null }, inForce, revokedThisYear };
}

/** The quick row's pills with their counts: a pill sums its statuses; one that could not be read draws no number. */
export function countedQuick(options: readonly { key: string; label: string; statuses: readonly string[] | null }[], counts: GovStatusCounts | null) {
    return options.map((o) => ({ key: o.key, label: o.label, count: quickCountOf(counts, o.statuses) }));
}

/** The Orders header (1k): "7 in force · 3 revoked this year", each figure said Unavailable in words when it could not be read. */
export function orderTotalsWords(c: GovOrderCounts | null): { text: string; unread: boolean } {
    const n = (v: number | null | undefined) => (typeof v === 'number' ? v.toLocaleString('en-GB') : null);
    const inForce = n(c?.inForce);
    const revoked = n(c?.revokedThisYear);
    return {
        text: `${inForce === null ? 'In force: unavailable' : `${inForce} in force`} · ${revoked === null ? 'revoked this year: unavailable' : `${revoked} revoked this year`}`,
        unread: inForce === null || revoked === null,
    };
}

export const isIdCursor = (c: unknown): c is number => typeof c === 'number' && Number.isSafeInteger(c) && c > 0;
export const isOrderCursor = (c: unknown): c is GovOrderCursor => !!c && typeof c === 'object'
    && typeof (c as GovOrderCursor).before === 'string' && typeof (c as GovOrderCursor).beforeId === 'string';
export const hasIdTitleStatus = (r: unknown): r is { id: number; title: string; status: string } => !!r && typeof r === 'object'
    && typeof (r as { id?: unknown }).id === 'number' && typeof (r as { title?: unknown }).title === 'string' && typeof (r as { status?: unknown }).status === 'string';

// ── Who may start what, from the government bundle's offices and LIVE seats (never `user.role`; the server decides again) ──

type SeatFields = Pick<GovernmentPosition, 'id' | 'name' | 'canProposeLegislation' | 'canVoteLegislation' | 'canVetoLegislation' | 'canIssueOrders'>;
type HolderFields = Pick<GovernmentPositionHolder, 'userId' | 'positionId' | 'endedAt' | 'termEndsAt'>;

/** The offices the member sits in now (a live seat: not ended, its recorded term not passed). */
export function liveOfficesOf<P extends SeatFields>(meId: number | null | undefined, positions: readonly P[], holders: readonly HolderFields[], nowMs: number): P[] {
    if (meId == null) return [];
    const mine = new Set(holders.filter((h) => h.userId === meId && isSeatLive(h, nowMs)).map((h) => h.positionId));
    return positions.filter((p) => mine.has(p.id));
}

/** What the member may start: a bill from a proposing seat; a motion as gov:manage or from one; an order from an issuing seat. */
export function instrumentsFor(offices: readonly SeatFields[], canManage: boolean): { bill: boolean; motion: boolean; order: boolean } {
    const proposes = offices.some((p) => p.canProposeLegislation === true);
    return { bill: proposes, motion: canManage || proposes, order: offices.some((p) => p.canIssueOrders === true) };
}
