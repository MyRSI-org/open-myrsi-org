import type { MyListingsView, TraderRating, TraderRecordView } from '../../../../lib/marketplaceReads';

/**
 * The Trading record (Marketplace 1i, "two records, because there are two sellers"), the pure parts.
 *
 * One record at a time, never both: the viewer's own (their member side) or the org's (the org side); the two are never
 * summed or drawn together. The rating dial never without its count; cancellations a count, not a penalty. What buyers said
 * is each rating's words, marked, the rater named only where the read names them (a member of ours, inside our own org,
 * never to a Client: the server's rule). The viewer's own reports and their outcomes are drawn on their own record only.
 */

export type RecordSubject = 'mine' | 'org';
/**
 * Another trader, asked by what the viewer met them through: the seller of a listing they can see, or the other side of a
 * contract they stand on. Never a member id: a member of another org travels as the guest label only.
 */
export type TraderOf = { listingId: string } | { contractId: string };
export const SUBJECT_WORDS: Readonly<Record<RecordSubject, string>> = Object.freeze({ mine: 'Mine', org: "The org's" });

/** The one trader asked for: the viewer as a member, or our org. Never both in one ask. */
export function recordQuery(subject: RecordSubject, viewer: { id: number | null; organizationId: string | null }): Record<string, unknown> | null {
    if (subject === 'org') return viewer.organizationId ? { orgId: viewer.organizationId } : null;
    return viewer.id !== null ? { memberId: viewer.id } : null;
}

/** The read's answer checked before it is drawn. */
export function landRecord(raw: unknown): TraderRecordView | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const rec = r.record as Record<string, unknown> | undefined;
    const ok = !!r.trader && typeof r.trader === 'object' && !!rec && typeof rec === 'object' && !!rec.rating && Array.isArray(r.ratings);
    return ok ? raw as TraderRecordView : null;
}

/** my_listings' answer checked before it is drawn. */
export function landMyListings(raw: unknown): MyListingsView | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    return Array.isArray(r.rows) && typeof r.more === 'boolean' ? raw as MyListingsView : null;
}

/** "31 rated contracts", "1 rated contract", "Not rated yet". */
export const ratedWords = (n: number): string => (n === 0 ? 'Not rated yet' : `${n.toLocaleString('en-GB')} rated contract${n === 1 ? '' : 's'}`);

/** Who rated, as far as the read says it: a member of ours (MemberChip), "A member" to our Client, else the side they stood on. */
export function raterWords(r: TraderRating): { memberId: number } | { words: string } {
    if (typeof r.raterMemberId === 'number') return { memberId: r.raterMemberId };
    if (r.raterIsMember === true) return { words: 'A member' };
    return { words: r.raterSide === 'seller' ? 'A seller' : 'A buyer' };
}

export const stars = (n: number): string => `${'★'.repeat(Math.max(0, Math.min(5, n)))}${'☆'.repeat(Math.max(0, 5 - Math.max(0, Math.min(5, n))))}`;

// ── Your reports ────────────────────────────────────────────────────────────

/** The outcome words of a report the viewer filed (my_reports). */
export const REPORT_OUTCOME_WORDS: Readonly<Record<string, string>> = Object.freeze({
    waiting: 'Waiting', under_review: 'Under review', with_the_platform: 'Passed on', left_up: 'Left up', acted_on: 'Acted on',
});
export const reportOutcomeWord = (o: string): string => REPORT_OUTCOME_WORDS[o] ?? 'Waiting';

/** One of the viewer's reports as my_reports answers it (lib/db/marketplace/moderation.ts MyReport). */
export interface MyReportRow {
    reportId: number;
    listingId: string | null;
    contractId: string | null;
    reason: string;
    details: string | null;
    filedAt: string;
    outcome: string;
    words: string | null;
    decidedAt: string | null;
}

export function landReports(raw: unknown): { reports: MyReportRow[]; next: number | null } | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    if (!Array.isArray(r.reports)) return null;
    return { reports: r.reports as MyReportRow[], next: typeof r.next === 'number' ? r.next : null };
}
