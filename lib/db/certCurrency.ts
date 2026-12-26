// =============================================================================
// A certificate's currency on the server, and what every award path does to a holding
// =============================================================================
// The rules are lib/certCurrency.ts (pure). Here, the reads and the two writes around them:
//   - the intervals and the holdings the requirement checkers read (lib/db/structureMeets.ts and
//     lib/db/vacancies.ts), so a held certificate past its interval is a gap that reads "needs review": advice only,
//     the member keeps the certificate, and nobody is told.
//   - renewHoldings: any award of a certificate to a member who already holds it, and an awarder's "Still holds it"
//     (admin:review_certification), stamp reviewed_at / reviewed_by, the date the interval counts from again;
//   - settleOwedAwards: an award of a certificate resolves the academy_award_owed rows of the member's enrolments of
//     the courses awarding it that were completed NOT AWARDED, then stamps those that resolved (awarded_at /
//     awarded_by).
// Works with the Academy off: the interval is Admin's. Nothing here revokes, and nothing is a timer: staleness is read.
// Every read is org-scoped through the certificate (user_certifications has no organization_id: the caller names this
// org's certificate ids and members) and strict: a failed read throws, never a smaller answer.

import { supabase, handleSupabaseError } from './common.js';
import { chunksOf, readExactly } from './exactReads.js';
import { owedAwards, resolveAwardOwedEach } from './academy/notices.js';
import { isStale, type RefreshInterval } from '../certCurrency.js';

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** One holding as the checkers read it (user_certifications' columns). */
export interface HoldingRow { user_id: number; certification_id: number; awarded_at: string; reviewed_at: string | null }

/** The intervals of this org's certificates named here, by id (a certificate with no interval reads both null). */
export async function readCertIntervals(organizationId: string, certificationIds: readonly number[]): Promise<Map<number, RefreshInterval>> {
    if (!organizationId) throw new Error('readCertIntervals: organizationId is required');
    const out = new Map<number, RefreshInterval>();
    for (const chunk of chunksOf([...new Set(certificationIds.filter(isId))])) {
        const { data, error } = await supabase.from('certifications').select('id, refresh_months, refresh_set_at')
            .eq('organization_id', organizationId).in('id', chunk).order('id', { ascending: true }).limit(chunk.length);
        handleSupabaseError({ error, message: "Couldn't read the certificates' refresh intervals" });
        for (const r of (data ?? []) as Array<{ id: number; refresh_months: number | null; refresh_set_at: string | null }>) {
            out.set(r.id, { refreshMonths: r.refresh_months ?? null, refreshSetAt: r.refresh_set_at ?? null });
        }
    }
    return out;
}

/** Each member's held certificates and, of those, the stale ones (past the interval at `nowMs`). Pure. */
export function currencyByMember(
    rows: readonly HoldingRow[],
    intervals: ReadonlyMap<number, RefreshInterval>,
    nowMs: number,
): { held: Map<number, Set<number>>; stale: Map<number, Set<number>> } {
    const held = new Map<number, Set<number>>();
    const stale = new Map<number, Set<number>>();
    const add = (m: Map<number, Set<number>>, userId: number, certId: number) => {
        const set = m.get(userId);
        if (set) set.add(certId); else m.set(userId, new Set([certId]));
    };
    const now = new Date(nowMs);
    for (const r of rows) {
        add(held, r.user_id, r.certification_id);
        const interval = intervals.get(r.certification_id);
        if (interval && isStale({ awardedAt: r.awarded_at, reviewedAt: r.reviewed_at ?? null }, interval, now)) add(stale, r.user_id, r.certification_id);
    }
    return { held, stale };
}

/** The most rows a seat's holdings read holds (each row is one member's holding of one certificate). */
const SEAT_HOLDINGS_MAX = 20_000;

/**
 * Operation seats and Fleet's crew test read it. Only this org's certificates count (the intervals' read names them), and
 * the read is by member as well as by certificate, so asking about a seat never reads every holder. Exact: a failed or cut
 * read throws, never a smaller answer.
 */
export async function readSeatHoldings(
    organizationId: string,
    certificationIds: readonly number[],
    memberIds: readonly number[],
    nowMs: number = Date.now(),
): Promise<{ held: Map<number, Set<number>>; stale: Map<number, Set<number>> }> {
    if (!organizationId) throw new Error('readSeatHoldings: organizationId is required');
    const members = [...new Set(memberIds.filter(isId))];
    const intervals = await readCertIntervals(organizationId, certificationIds);
    const ours = [...intervals.keys()];
    const rows: HoldingRow[] = [];
    if (ours.length > 0) {
        for (const chunk of chunksOf(members)) {
            const page = await readExactly<HoldingRow>("the seat's holdings", SEAT_HOLDINGS_MAX,
                () => supabase.from('user_certifications').select('user_id', { count: 'exact', head: true }).in('certification_id', ours).in('user_id', chunk),
                (from, to) => supabase.from('user_certifications').select('user_id, certification_id, awarded_at, reviewed_at').in('certification_id', ours).in('user_id', chunk)
                    .order('user_id', { ascending: true }).order('certification_id', { ascending: true }).range(from, to));
            rows.push(...page);
        }
    }
    return currencyByMember(rows, intervals, nowMs);
}

/**
 * Renew `userIds`' holdings of `certificationId`: reviewed_at now, reviewed_by the actor. Returns the members whose
 * holding was renewed (one who does not hold it renews nothing). The caller has asserted the certificate and every member
 * in its org. A failed write throws.
 */
export async function renewHoldings(certificationId: number, userIds: readonly number[], actorId: number, nowIso: string = new Date().toISOString()): Promise<number[]> {
    const renewed: number[] = [];
    for (const chunk of chunksOf([...new Set(userIds.filter(isId))])) {
        const { data, error } = await supabase.from('user_certifications').update({ reviewed_at: nowIso, reviewed_by: actorId })
            .eq('certification_id', certificationId).in('user_id', chunk).select('user_id');
        handleSupabaseError({ error, message: "The certificate's review date was not saved" });
        renewed.push(...((data ?? []) as Array<{ user_id: number }>).map((r) => r.user_id));
    }
    return renewed;
}

/**
 * An award of `certificationId` to `memberIds` settles what they were owed: each of their enrolments, on a course
 * awarding it, completed NOT AWARDED has its academy_award_owed rows resolved, named to the actor, and is then stamped
 * (awarded_at, awarded_by the actor). Resolve FIRST: every finder of this type reads awarded_at NULL, so a stamp over a
 * row still open would hide it from every later award, the certificate delete and the member gone for good. An enrolment
 * whose resolve failed is left unstamped, NOT AWARDED with its row open, for the next award of it (or the member gone)
 * to find; the failure throws once the rest are stamped. A racing award resolves the same rows (the first names the
 * resolver) and one stamp wins. The caller has asserted the certificate and the members in its org. A failed read or
 * write throws.
 */
export async function settleOwedAwards(organizationId: string, certificationId: number, memberIds: readonly number[], actorId: number): Promise<{ stamped: number; resolved: number }> {
    if (!organizationId) throw new Error('settleOwedAwards: organizationId is required');
    const owed = await owedAwards(organizationId, { memberIds, certificationId });
    if (owed.length === 0) return { stamped: 0, resolved: 0 };
    const { settled, failed, resolved } = await resolveAwardOwedEach(organizationId, owed.map((o) => o.id), { by: 'user', userId: actorId });
    const at = new Date().toISOString();
    const stamped: string[] = [];
    for (const chunk of chunksOf(settled)) {
        const { data, error } = await supabase.from('academy_enrollments').update({ awarded_at: at, awarded_by: actorId })
            .eq('organization_id', organizationId).eq('status', 'completed').is('awarded_at', null).in('id', chunk)
            .select('id');
        handleSupabaseError({ error, message: 'The completed enrolments were not marked awarded' });
        stamped.push(...((data ?? []) as Array<{ id: string }>).map((r) => r.id));
    }
    if (failed.length > 0) throw new Error(`settleOwedAwards: ${failed.length} owed award(s) not resolved, left NOT AWARDED`);
    return { stamped: stamped.length, resolved };
}
