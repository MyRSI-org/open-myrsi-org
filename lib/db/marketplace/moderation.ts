// =============================================================================
// moderation, split by scope
// =============================================================================
// WHERE A REPORT GOES. The reporter's scope, never the listing's visibility: a reporter in the listing's own org goes to
// that org's desk (queue `org`; a contract report only when both sides are in it too); anything that crosses tenants goes
// to the platform (queue `platform`, the operator) and never reaches an org desk. Only a report on the org's own desk is
// owed there (notices.ts oweReport: the listing org's marketplace:admin holders less the reporter).
//
// THE DESK (marketplace:admin, never a Client's: CLIENT_DENIED_ACTIONS, and the system Client ROLE ID refused again here;
// live while Marketplace is off: MARKETPLACE_LIVE_WORK_ACTIONS). Every desk act reads the report in the caller's org's queue
// first: a report of another org, a cross-tenant one, or a missing one is the ONE 404; one the desk sent to the platform
// answers WITH_THE_PLATFORM; one already decided answers REPORT_DECIDED.
//   put_under_review  the report is under review and the listing is hidden (review_hidden_at): off every shelf, nothing
//                     new starts on it (an offer is the ONE 404, an accept UNDER_REVIEW), its open offers stop being owed
//                     (`system:hidden`); its live contracts continue. A decision landing before the hide: the report read
//                     again after it, the listing shown again and REPORT_DECIDED (never hidden with no report waiting).
//                     decide_report leave_up (dismissed), take_down (actioned: the listing closed by a moderator and
//                     hidden, its offers resolved `system:taken_down`) or fix (actioned: the category corrected when one
//                     is named), always with words (1 to 1,000 once trimmed, asked before anything is read; 036's CHECK
//                     holds them). A leave up or a fix shows the listing again (when no other report holds it under
//                     review) and owes its offers again. The desk's owed rows close (named to the decider) and the
//                     reporter is told in their own org; they read the words on their reports. escalate_report to the
//                     platform, once, with words, never back (036's stamps CHECK: an escalation only with the platform's
//                     queue); the desk's owed rows close (named to the escalator). The words wait in `decision_words`
//                     until the platform decides. report_desk the strict reader: the org queue only, keyset pages of at
//                     most 50, never the reporter (no reporter column is read). report_contract_view a reported
//                     contract's page and thread, read-only and without a money state, only while the report naming it
//                     waits in this desk's queue; one audit record per read (ids only); the ONE 404 otherwise. A reported
//                     listing is never deleted (lib/db/marketplace.ts deleteMarketplaceListing, LISTING_IN_USE).
//
// THE PLATFORM: its queue is `queue = platform` only; it decides in words, tells the reporter, and reads a reported
// contract across tenants under the desk's rules (see "The platform's half" below).

import { supabase, handleSupabaseError, isClientCallerFailClosed } from '../common.js';
import { securityAudit } from '../../audit.js';
import { PlatformRefusal, RenderableDenial } from '../../errors.js';
import { log as baseLog } from '../../log.js';
import { requireUuid } from '../../pgrest.js';
import {
    DECISION_WORDS_MAX, MARKETPLACE_WORDS, REPORT_DESK_FILTERS, REPORT_PAGE_MAX, REPORT_WAITING_STATUSES, contractRef, isReportDecision,
    isReportDeskFilter, type MarketplaceWordCode, type ReportDecision, type ReportDeskFilter,
} from '../../marketplace.js';
import { createMarketplaceReport } from '../marketplace.js';
import { marketplaceRefusal, recordGone, standingOn } from './sides.js';
import { isStage } from './stages.js';
import { oweListingOffersAgain, oweReport, resolveListingOffers, resolveReportOwed, settleListingOffers, tellReportDecided } from './notices.js';
import { emitPlatformAlert } from '../../platformAlertBus.js';

const log = baseLog.child({ module: 'db.marketplace.moderation' });

/** The member acting, from the dispatcher (never the payload). */
export interface ModerationActor {
    organizationId: string;
    userId: number;
    /** lib/ownRecord.ts mayActOnOwnRecord: may decide a report on their own listing. Absent, they may not. */
    ownRecord?: boolean;
}

const WAITING: readonly string[] = REPORT_WAITING_STATUSES;
const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
/** The most stages and milestones, and acts, one contract read returns (a contract has at most 12 stages). */
const MILESTONES_MAX = 100;
const ACTS_MAX = 200;

/** A report id as a client sends it: a positive whole number, else the ONE 404. */
function reportIdOf(organizationId: string, raw: unknown): number {
    const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
    if (!isId(n)) throw recordGone(organizationId, { reportId: null });
    return n;
}

/** A keyset cursor: a positive whole number, or none. */
const cursorOf = (raw: unknown): number | null => (isId(raw) ? raw : null);

/** The desk's words (a decision's, an escalation's): 1 to 1,000 once trimmed, refused (never cut) before anything is read. */
function wordsOf(organizationId: string, raw: unknown, fields: Record<string, string | number | null>): string {
    const words = typeof raw === 'string' ? raw.trim() : '';
    if (words.length === 0) throw marketplaceRefusal(organizationId, 'DECISION_NEEDS_WORDS', fields);
    if (words.length > DECISION_WORDS_MAX) throw marketplaceRefusal(organizationId, 'DECISION_TOO_LONG', fields);
    return words;
}

/**
 * The desk is never a Client's: the caller read from the org's own users row (never the payload), refused as the ONE 404
 * when they are not a live member of the org or are on the system Client ROLE ID (an org whose Client role cannot be
 * placed fails closed), whatever a custom grant says. The dispatcher refuses the Client role first (CLIENT_DENIED_ACTIONS).
 */
async function assertDeskMember(organizationId: string, userId: number): Promise<void> {
    if (!isId(userId)) throw recordGone(organizationId, { userId: null });
    const { data, error } = await supabase.from('users')
        .select('id, role_id, deleted_at')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the desk' });
    const member = data as { role_id: number | null; deleted_at: string | null } | null;
    if (!member || member.deleted_at) throw recordGone(organizationId, { userId });
    if (await isClientCallerFailClosed(organizationId, { roleId: member.role_id })) throw recordGone(organizationId, { userId });
}

// ── Filing a report ──────────────────────────────────────────────────────────

export interface FiledReport { reportId: number; desk: 'org' | 'platform' }

/**
 * A report written: the org's own desk owes it (never the reporter); the platform's is the operator's, and alerts its Discord
 * channel (lib/platformAlertBus.ts: the report's id and the reporter's org, never the details, the listing or the parties).
 */
async function filed(row: { id: number; queue: string; listingOrgId: string | null }, reporterId: number, reporterOrgId: string): Promise<FiledReport> {
    const desk = row.queue === 'org' ? 'org' : 'platform';
    if (desk === 'org' && row.listingOrgId) await oweReport({ reportId: row.id, listingOrgId: row.listingOrgId, reporterId });
    if (desk === 'platform') emitPlatformAlert({ kind: 'marketplace_report', organizationId: reporterOrgId, reportId: row.id, route: 'filed' });
    return { reportId: row.id, desk };
}

/** report_listing (marketplace:view): anyone who sees the listing; routed by the reporter's scope. */
export async function reportListing(input: { listingId: unknown; reasonCategory: unknown; details?: unknown }, actor: ModerationActor): Promise<FiledReport> {
    const org = requireUuid(actor.organizationId, 'organizationId');
    if (typeof input.listingId !== 'string' || input.listingId.length === 0) throw recordGone(org, { listingId: null });
    const row = await createMarketplaceReport({
        listingId: input.listingId,
        reasonCategory: String(input.reasonCategory ?? ''),
        details: typeof input.details === 'string' ? input.details : null,
    }, actor.userId, org);
    return filed(row, actor.userId, org);
}

/**
 * report_contract (marketplace:contract): a party reports a contract (a member side is that member; an org side any of its
 * holders, sides.ts standingOn). Anyone else, a member of either org included, gets the ONE 404. It reaches the org's desk
 * only when both sides are in the reporter's org, else the platform's.
 */
export async function reportContract(input: { contractId: unknown; reasonCategory: unknown; details?: unknown }, actor: ModerationActor): Promise<FiledReport> {
    const org = requireUuid(actor.organizationId, 'organizationId');
    const raw = input.contractId;
    let contractId: string;
    try {
        contractId = requireUuid(raw, 'contractId');
    } catch {
        throw recordGone(org, { contractId: null });
    }
    const { data, error } = await supabase.from('marketplace_contracts')
        .select('id, seller_id, seller_org_id, seller_is_org, buyer_id, buyer_org_id, buyer_is_org')
        .eq('id', contractId)
        .or(`seller_org_id.eq.${org},buyer_org_id.eq.${org}`)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the contract' });
    const row = data as Parameters<typeof standingOn>[0] | null;
    if (!row || !(await standingOn(row, actor.userId, org))) throw recordGone(org, { contractId });
    const created = await createMarketplaceReport({
        contractId,
        reasonCategory: String(input.reasonCategory ?? ''),
        details: typeof input.details === 'string' ? input.details : null,
    }, actor.userId, org);
    return filed(created, actor.userId, org);
}

// ── The reporter's own reports ───────────────────────────────────────────────

/** What a reporter reads of where their report stands. */
export type ReportOutcome = 'waiting' | 'under_review' | 'with_the_platform' | 'left_up' | 'acted_on';

export interface MyReport {
    reportId: number;
    listingId: string | null;
    contractId: string | null;
    reason: string;
    details: string | null;
    filedAt: string;
    outcome: ReportOutcome;
    /** The decider's words (or the desk's, when it sent the report to the platform). */
    words: string | null;
    decidedAt: string | null;
}

interface MyReportRow {
    id: number; listing_id: string | null; contract_id: string | null; reason_category: string; details: string | null;
    status: string; queue: string; created_at: string; decided_at: string | null; decision_words: string | null;
}

function outcomeOf(r: Pick<MyReportRow, 'status' | 'queue'>): ReportOutcome {
    if (r.status === 'dismissed') return 'left_up';
    if (r.status === 'actioned') return 'acted_on';
    if (r.queue === 'platform') return 'with_the_platform';
    return r.status === 'reviewing' ? 'under_review' : 'waiting';
}

/**
 * my_reports (marketplace:view): the caller's own reports, newest first, keyset by id (at most 50 a page), each with its
 * outcome in the decider's words. Strict: a read that fails throws.
 */
export async function myReports(input: { after?: unknown }, actor: ModerationActor): Promise<{ reports: MyReport[]; next: number | null }> {
    const org = requireUuid(actor.organizationId, 'organizationId');
    if (!isId(actor.userId)) throw recordGone(org, { userId: null });
    let q = supabase.from('marketplace_reports')
        .select('id, listing_id, contract_id, reason_category, details, status, queue, created_at, decided_at, decision_words')
        .eq('reporter_id', actor.userId)
        .eq('reporter_org_id', org);
    const after = cursorOf(input.after);
    if (after) q = q.lt('id', after);
    const { data, error } = await q.order('id', { ascending: false }).limit(REPORT_PAGE_MAX);
    handleSupabaseError({ error, message: 'Failed to read your reports' });
    const rows = (data ?? []) as MyReportRow[];
    return {
        reports: rows.map((r) => ({
            reportId: r.id, listingId: r.listing_id ?? null, contractId: r.contract_id ?? null, reason: r.reason_category,
            details: r.details ?? null, filedAt: r.created_at, outcome: outcomeOf(r), words: r.decision_words ?? null,
            decidedAt: r.decided_at ?? null,
        })),
        next: rows.length === REPORT_PAGE_MAX ? rows[rows.length - 1].id : null,
    };
}

// ── The desk ─────────────────────────────────────────────────────────────────

/** A report as the desk acts on it. The reporter's columns are read only to tell them; no desk read returns them. */
interface DeskReport {
    id: number;
    listing_id: string | null;
    contract_id: string | null;
    status: string;
    queue: string;
    escalated_at: string | null;
    reporter_id: number | null;
    reporter_org_id: string | null;
    decision_words: string | null;
    decided_by_user_id: number | null;
}
const DESK_REPORT_COLS = 'id, listing_id, contract_id, status, queue, escalated_at, reporter_id, reporter_org_id, decision_words, decided_by_user_id';

/**
 * The report a desk act names, in the caller's org's queue, waiting or decided. Another org's, a cross-tenant one and a
 * missing one are the ONE 404; one this desk sent to the platform is WITH_THE_PLATFORM.
 */
async function deskReport(organizationId: string, reportId: number): Promise<DeskReport> {
    const { data, error } = await supabase.from('marketplace_reports')
        .select(DESK_REPORT_COLS)
        .eq('id', reportId)
        .eq('listing_org_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the report' });
    const row = data as DeskReport | null;
    if (!row) throw recordGone(organizationId, { reportId });
    if (row.queue !== 'org') {
        // Sent there by this desk (an escalation is only ever from the org's queue), or never this desk's at all.
        throw row.escalated_at ? marketplaceRefusal(organizationId, 'WITH_THE_PLATFORM', { reportId }) : recordGone(organizationId, { reportId });
    }
    return row;
}

/** The same report while it still waits; one decided is REPORT_DECIDED. */
async function waitingDeskReport(organizationId: string, reportId: number): Promise<DeskReport> {
    const row = await deskReport(organizationId, reportId);
    if (!WAITING.includes(row.status)) throw marketplaceRefusal(organizationId, 'REPORT_DECIDED', { reportId });
    return row;
}

/** A conditional write that matched nothing: the report moved under it. Read it again for its words, else REPORT_DECIDED. */
async function movedUnder(organizationId: string, reportId: number): Promise<never> {
    await waitingDeskReport(organizationId, reportId);
    throw marketplaceRefusal(organizationId, 'REPORT_DECIDED', { reportId });
}

/** lib/ownRecord.ts: refused where the listing is the decider's own (never the org's). A failed read throws. */
async function assertNotOwnListing(organizationId: string, listingId: string, userId: number, reportId: number): Promise<void> {
    const { data, error } = await supabase.from('marketplace_listings')
        .select('by_org, seller_id')
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the listing' });
    const listing = data as { by_org: boolean | null; seller_id: number | null } | null;
    if (listing && listing.by_org !== true && listing.seller_id === userId) throw marketplaceRefusal(organizationId, 'REPORT_OWN_LISTING', { reportId });
}

/** Hide a listing a moderator is reviewing: off every shelf, its open offers no longer owed. True when this call hid it. */
async function hideListing(organizationId: string, listingId: string): Promise<boolean> {
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('marketplace_listings')
        .update({ review_hidden_at: now, updated_at: now })
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .is('review_hidden_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to hide the listing' });
    if (((data ?? []) as unknown[]).length === 0) return false;
    await resolveListingOffers(organizationId, listingId, 'hidden');
    return true;
}

/** What a decision left of a listing: its category, and whether it is hidden or taken down. Null where it is gone. A failed read throws. */
async function listingStands(organizationId: string, listingId: string): Promise<{ hidden: boolean; takenDown: boolean; categoryId: number | null } | null> {
    const { data, error } = await supabase.from('marketplace_listings')
        .select('review_hidden_at, moderation_closed_at, category_id')
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to load the listing' });
    const row = data as { review_hidden_at: string | null; moderation_closed_at: string | null; category_id: number | null } | null;
    return row && { hidden: row.review_hidden_at != null, takenDown: row.moderation_closed_at != null, categoryId: row.category_id ?? null };
}

/** `held`: another report keeps it under review. `as_was`: it was not hidden, or a moderator took it down. */
type ListingShown = 'shown' | 'held' | 'as_was';

/**
 * Show a hidden listing again (left up, or fixed), unless another report still holds it under review or a moderator took it
 * down; its offers still proposed are owed again.
 */
async function showListing(organizationId: string, listingId: string): Promise<ListingShown> {
    const { count, error: countErr } = await supabase.from('marketplace_reports')
        .select('id', { count: 'exact', head: true })
        .eq('listing_id', listingId)
        .eq('listing_org_id', organizationId)
        .eq('status', 'reviewing');
    handleSupabaseError({ error: countErr, message: 'Failed to read the listing\'s reports' });
    if (count == null) throw new Error('Could not tell whether another report holds the listing under review.');
    if (count > 0) return 'held';
    const { data, error } = await supabase.from('marketplace_listings')
        .update({ review_hidden_at: null, updated_at: new Date().toISOString() })
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .not('review_hidden_at', 'is', null)
        .is('moderation_closed_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to show the listing' });
    if (((data ?? []) as unknown[]).length === 0) return 'as_was';
    // Count then show is two statements: a report put under review between them (its hide found the listing still hidden
    // and wrote nothing) hides it again here, and its offers stay unowed.
    const { count: again, error: againErr } = await supabase.from('marketplace_reports')
        .select('id', { count: 'exact', head: true })
        .eq('listing_id', listingId)
        .eq('listing_org_id', organizationId)
        .eq('status', 'reviewing');
    if (!againErr && again != null && again > 0) {
        const now = new Date().toISOString();
        const { error: hideErr } = await supabase.from('marketplace_listings')
            .update({ review_hidden_at: now, updated_at: now })
            .eq('id', listingId)
            .eq('organization_id', organizationId)
            .is('review_hidden_at', null);
        handleSupabaseError({ error: hideErr, message: 'Failed to hide the listing again' });
        return 'held';
    }
    await oweListingOffersAgain(organizationId, listingId);
    return 'shown';
}

/** How a listing stands once it was taken down: `offers_left` is closed with offers still owed, `gone` is no such listing. */
export type ListingTakenDown = 'closed' | 'offers_left' | 'gone';

/** Take a listing down: closed by a moderator (its owner never reopens it) and hidden; its open offers stop being owed. */
async function takeListingDown(organizationId: string, listingId: string): Promise<ListingTakenDown> {
    const now = new Date().toISOString();
    const { data, error } = await supabase.from('marketplace_listings')
        .update({ status: 'closed', moderation_closed_at: now, review_hidden_at: now, updated_at: now })
        .eq('id', listingId)
        .eq('organization_id', organizationId)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to take the listing down' });
    if (((data ?? []) as unknown[]).length === 0) return 'gone';
    return (await settleListingOffers(organizationId, listingId, 'taken_down')).whole ? 'closed' : 'offers_left';
}

/** A category the fix names: a live one of the platform's tree (categories are the platform's, read-only to orgs). */
async function liveCategoryId(organizationId: string, raw: unknown): Promise<number | null> {
    if (raw === undefined || raw === null) return null;
    if (!isId(raw)) throw recordGone(organizationId, { categoryId: null });
    const { data, error } = await supabase.from('marketplace_categories')
        .select('id, active')
        .eq('id', raw)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the category' });
    const row = data as { id: number; active: boolean | null } | null;
    if (!row || row.active === false) throw recordGone(organizationId, { categoryId: raw });
    return raw;
}

/** put_under_review { reportId }: the report under review, the listing hidden (its live contracts continue). */
export async function putUnderReview(input: { reportId: unknown }, actor: ModerationActor): Promise<{ reportId: number; status: 'reviewing' }> {
    const org = requireUuid(actor.organizationId, 'organizationId');
    const reportId = reportIdOf(org, input.reportId);
    await assertDeskMember(org, actor.userId);
    const report = await waitingDeskReport(org, reportId);
    if (report.status === 'open') {
        const { data, error } = await supabase.from('marketplace_reports')
            .update({ status: 'reviewing', reviewed_at: new Date().toISOString() })
            .eq('id', reportId)
            .eq('listing_org_id', org)
            .eq('queue', 'org')
            .eq('status', 'open')
            .select('id');
        handleSupabaseError({ error, message: 'Failed to put the report under review' });
        // Another desk member got there first: under review already is the same answer; decided or sent on is said in words.
        if (((data ?? []) as unknown[]).length === 0 && (await waitingDeskReport(org, reportId)).status !== 'reviewing') {
            throw marketplaceRefusal(org, 'REPORT_DECIDED', { reportId });
        }
    }
    if (report.listing_id && (await hideListing(org, report.listing_id))) {
        // A decision that landed before this hide found nothing hidden to show. Read the report again after the hide: when it
        // no longer waits, show the listing (unless another report holds it) and say it was decided. Sent to the platform, it
        // stays hidden for the platform to decide.
        const { data: again, error: againErr } = await supabase.from('marketplace_reports')
            .select('status')
            .eq('id', reportId)
            .eq('listing_org_id', org)
            .maybeSingle();
        handleSupabaseError({ error: againErr, message: 'Failed to load the report' });
        const stands = (again as { status: string } | null)?.status;
        if (!stands || !WAITING.includes(stands)) {
            await showListing(org, report.listing_id);
            throw marketplaceRefusal(org, 'REPORT_DECIDED', { reportId });
        }
    }
    return { reportId, status: 'reviewing' };
}

/**
 * decide_report { reportId, decision, words, categoryId? }: leave_up, take_down or fix, in words (the reporter reads them).
 * Claim-first on the report (two deciders: one wins, the other is told it is decided); then the listing; then the desk's
 * rows close and the reporter is told, even when the listing's write failed. On the decider's own member listing only a take
 * down is theirs to decide (REPORT_OWN_LISTING, an admin excepted); it can still go to the platform.
 * The same decision sent again (same member, same words) while its listing's half is not done does that half alone, and
 * nobody is told twice; any other second decision is REPORT_DECIDED.
 */
export async function decideReport(
    input: { reportId: unknown; decision: unknown; words: unknown; categoryId?: unknown },
    actor: ModerationActor,
): Promise<{ reportId: number; status: 'dismissed' | 'actioned'; decision: ReportDecision }> {
    const org = requireUuid(actor.organizationId, 'organizationId');
    const reportId = reportIdOf(org, input.reportId);
    if (!isReportDecision(input.decision)) throw new Error('decideReport: decision must be leave_up, take_down or fix');
    const decision = input.decision;
    const words = wordsOf(org, input.words, { reportId });
    await assertDeskMember(org, actor.userId);
    const categoryId = decision === 'fix' ? await liveCategoryId(org, input.categoryId) : null;
    const status = decision === 'leave_up' ? 'dismissed' : 'actioned';
    const report = await deskReport(org, reportId);
    const waits = WAITING.includes(report.status);
    if (!waits) {
        const same = report.status === status && report.decision_words === words && report.decided_by_user_id === actor.userId;
        const listing = same && report.listing_id ? await listingStands(org, report.listing_id) : null;
        const left = listing && !listing.takenDown && (decision === 'take_down' || listing.hidden || (categoryId != null && listing.categoryId !== categoryId));
        if (!left) throw marketplaceRefusal(org, 'REPORT_DECIDED', { reportId });
    }
    if (decision !== 'take_down' && actor.ownRecord !== true && report.listing_id) await assertNotOwnListing(org, report.listing_id, actor.userId, reportId);

    const now = new Date().toISOString();
    const settleListing = async () => {
        if (!report.listing_id) return;
        if (decision === 'take_down') { await takeListingDown(org, report.listing_id); return; }
        if (categoryId != null) {
            const { error: catErr } = await supabase.from('marketplace_listings')
                .update({ category_id: categoryId, updated_at: now })
                .eq('id', report.listing_id)
                .eq('organization_id', org);
            handleSupabaseError({ error: catErr, message: 'Failed to fix the listing' });
        }
        await showListing(org, report.listing_id);
    };
    if (!waits) {
        await settleListing();
        return { reportId, status, decision };
    }

    const { data, error } = await supabase.from('marketplace_reports')
        .update({ status, decision_words: words, decided_by_user_id: actor.userId, decided_at: now, reviewed_at: now })
        .eq('id', reportId)
        .eq('listing_org_id', org)
        .eq('queue', 'org')
        .in('status', [...WAITING])
        .select('id');
    handleSupabaseError({ error, message: 'Failed to decide the report' });
    if (((data ?? []) as unknown[]).length === 0) await movedUnder(org, reportId);

    try {
        await settleListing();
    } finally {
        await resolveReportOwed(org, reportId, actor, 'decided');
        await tellReportDecided({ reportId, reporterOrgId: report.reporter_org_id, reporterId: report.reporter_id, actorUserId: actor.userId });
    }
    return { reportId, status, decision };
}

// ── The desk's reads ─────────────────────────────────────────────────────────

export interface DeskRow {
    reportId: number;
    status: string;
    reason: string;
    /** The reporter's own words (never who they are). */
    details: string | null;
    filedAt: string;
    decidedAt: string | null;
    decisionWords: string | null;
    listing: {
        id: string; title: string; kind: string; listingType: string; byOrg: boolean;
        /** The member owner (a MemberChip), or null for the org's own listing. */
        ownerId: number | null;
        status: string; hidden: boolean; takenDown: boolean;
        /** How many reports wait on this desk naming the listing (this one included). */
        waitingReports: number;
    } | null;
    contract: { id: string; title: string; status: string; reference: string } | null;
}

interface DeskReadRow {
    id: number; listing_id: string | null; contract_id: string | null; reason_category: string; details: string | null;
    status: string; created_at: string; decided_at: string | null; decision_words: string | null;
}
interface DeskListingRow {
    id: string; title: string; kind: string; listing_type: string; by_org: boolean | null; seller_id: number | null;
    status: string; review_hidden_at: string | null; moderation_closed_at: string | null;
}

/**
 * report_desk { status, after }: the org's queue, oldest first, keyset by id, at most 50 a page. Only `queue = org` in the
 * caller's org: a cross-tenant report never reaches it, one sent to the platform leaves it. No reporter column is read.
 * Strict: every read is org-scoped and a read that fails throws.
 */
export async function reportDesk(input: { status?: unknown; after?: unknown }, actor: ModerationActor): Promise<{ reports: DeskRow[]; next: number | null }> {
    const org = requireUuid(actor.organizationId, 'organizationId');
    await assertDeskMember(org, actor.userId);
    let filter: ReportDeskFilter = 'waiting';
    if (input.status !== undefined && input.status !== null) {
        if (!isReportDeskFilter(input.status)) throw new Error('reportDesk: an unknown status filter');
        filter = input.status;
    }
    let q = supabase.from('marketplace_reports')
        .select('id, listing_id, contract_id, reason_category, details, status, created_at, decided_at, decision_words')
        .eq('listing_org_id', org)
        .eq('queue', 'org')
        .in('status', [...REPORT_DESK_FILTERS[filter]]);
    const after = cursorOf(input.after);
    if (after) q = q.gt('id', after);
    const { data, error } = await q.order('id', { ascending: true }).limit(REPORT_PAGE_MAX);
    handleSupabaseError({ error, message: 'Failed to read the reports desk' });
    const rows = (data ?? []) as DeskReadRow[];

    const listingIds = [...new Set(rows.map((r) => r.listing_id).filter((id): id is string => typeof id === 'string'))];
    const contractIds = [...new Set(rows.map((r) => r.contract_id).filter((id): id is string => typeof id === 'string'))];
    const [listings, contracts, counts] = await Promise.all([
        listingIds.length === 0 ? Promise.resolve(new Map<string, DeskListingRow>()) : (async () => {
            const { data: l, error: lErr } = await supabase.from('marketplace_listings')
                .select('id, title, kind, listing_type, by_org, seller_id, status, review_hidden_at, moderation_closed_at')
                .eq('organization_id', org)
                .in('id', listingIds)
                .limit(listingIds.length);
            handleSupabaseError({ error: lErr, message: 'Failed to read the reported listings' });
            return new Map(((l ?? []) as DeskListingRow[]).map((x) => [x.id, x]));
        })(),
        contractIds.length === 0 ? Promise.resolve(new Map<string, { id: string; title: string; status: string }>()) : (async () => {
            const { data: c, error: cErr } = await supabase.from('marketplace_contracts')
                .select('id, title, status')
                .eq('listing_org_id', org)
                .in('id', contractIds)
                .limit(contractIds.length);
            handleSupabaseError({ error: cErr, message: 'Failed to read the reported contracts' });
            return new Map(((c ?? []) as Array<{ id: string; title: string; status: string }>).map((x) => [x.id, x]));
        })(),
        // One exact head count per listing on the page (at most 50): a row list could be cut at the response ceiling.
        Promise.all(listingIds.map(async (id) => {
            const { count, error: nErr } = await supabase.from('marketplace_reports')
                .select('id', { count: 'exact', head: true })
                .eq('listing_org_id', org)
                .eq('queue', 'org')
                .eq('listing_id', id)
                .in('status', [...WAITING]);
            handleSupabaseError({ error: nErr, message: 'Failed to count the listing\'s reports' });
            if (count == null) throw new Error('Could not count the listing\'s reports.');
            return [id, count] as const;
        })).then((pairs) => new Map(pairs)),
    ]);

    return {
        reports: rows.map((r) => {
            const l = r.listing_id ? listings.get(r.listing_id) : undefined;
            const c = r.contract_id ? contracts.get(r.contract_id) : undefined;
            return {
                reportId: r.id, status: r.status, reason: r.reason_category, details: r.details ?? null, filedAt: r.created_at,
                decidedAt: r.decided_at ?? null, decisionWords: r.decision_words ?? null,
                listing: l ? {
                    id: l.id, title: l.title, kind: l.kind, listingType: l.listing_type, byOrg: l.by_org === true,
                    ownerId: l.by_org === true ? null : l.seller_id, status: l.status,
                    hidden: l.review_hidden_at != null, takenDown: l.moderation_closed_at != null,
                    waitingReports: counts.get(l.id) ?? 0,
                } : null,
                contract: c ? { id: c.id, title: c.title, status: c.status, reference: contractRef(c.id) } : null,
            };
        }),
        next: rows.length === REPORT_PAGE_MAX ? rows[rows.length - 1].id : null,
    };
}

/** A reported contract as the desk reads it: its terms and movement, never a money state (no account, ledger or desk stamp). */
export interface ReportedContractView {
    reportId: number;
    contract: {
        id: string; reference: string; title: string; kind: string; status: string; quantity: number | null;
        agreedPriceUec: number | null; termsNote: string | null; listingId: string | null;
        /** Each side: its member (null for an org side) and its org (a member id is read in its own org). */
        seller: { memberId: number | null; isOrg: boolean; orgId: string | null }; buyer: { memberId: number | null; isOrg: boolean; orgId: string | null };
        proposedById: number | null; proposedAt: string; acceptedAt: string | null; deliveredAt: string | null;
        completedAt: string | null; cancelledAt: string | null; cancelReason: string | null;
    };
    stages: Array<{ id: number; sortOrder: number; quantity: number | null; amountUec: number | null; deliveredAt: string | null; receivedAt: string | null }>;
    milestones: Array<{ id: number; sortOrder: number; title: string; description: string | null; completedAt: string | null }>;
    acts: Array<{ id: number; orgId: string; actorId: number | null; side: string; asOrg: boolean; act: string; stageId: number | null; at: string }>;
    messages: Array<{ id: number; orgId: string; authorId: number | null; body: string; at: string }>;
    nextMessage: number | null;
}

interface ViewContractRow {
    id: string; title: string; kind: string; status: string; quantity: number | null; agreed_price_uec: number | null;
    terms_note: string | null; listing_id: string | null; seller_id: number | null; seller_is_org: boolean | null;
    seller_org_id: string | null; buyer_id: number | null; buyer_is_org: boolean | null; buyer_org_id: string | null;
    proposed_by_id: number | null; proposed_at: string; accepted_at: string | null; delivered_at: string | null;
    completed_at: string | null; cancelled_at: string | null; cancel_reason: string | null;
}
// No account, stock link, frozen name or desk stamp: the page a moderator reads carries no money state.
const VIEW_CONTRACT_COLS = 'id, title, kind, status, quantity, agreed_price_uec, terms_note, listing_id, seller_id, seller_is_org, seller_org_id, buyer_id, buyer_is_org, buyer_org_id, proposed_by_id, proposed_at, accepted_at, delivered_at, completed_at, cancelled_at, cancel_reason';

/**
 * report_contract_view { reportId, after? }: the contract a report on this desk names, read-only and without its money,
 * only while that report waits in this desk's queue (a contract report reaches it only when both sides are in the org).
 * Every read that answers writes one audit record (ids only); anything else is the ONE 404, which the dispatcher audits.
 */
export async function reportContractView(input: { reportId: unknown; after?: unknown }, actor: ModerationActor): Promise<ReportedContractView> {
    const org = requireUuid(actor.organizationId, 'organizationId');
    const reportId = reportIdOf(org, input.reportId);
    await assertDeskMember(org, actor.userId);
    const { data: r, error: rErr } = await supabase.from('marketplace_reports')
        .select('id, contract_id, status, queue')
        .eq('id', reportId)
        .eq('listing_org_id', org)
        .eq('queue', 'org')
        .in('status', [...WAITING])
        .maybeSingle();
    handleSupabaseError({ error: rErr, message: 'Failed to load the report' });
    const report = r as { id: number; contract_id: string | null } | null;
    if (!report || !report.contract_id) throw recordGone(org, { reportId });

    const { data: c, error: cErr } = await supabase.from('marketplace_contracts')
        .select(VIEW_CONTRACT_COLS)
        .eq('id', report.contract_id)
        .eq('listing_org_id', org)
        .eq('seller_org_id', org)
        .eq('buyer_org_id', org)
        .maybeSingle();
    handleSupabaseError({ error: cErr, message: 'Failed to load the contract' });
    const contract = c as ViewContractRow | null;
    if (!contract) throw recordGone(org, { reportId });

    const view = await contractPage(reportId, contract, [org], input.after);
    securityAudit({ event: 'marketplace.report_contract.read', outcome: 'allowed', organizationId: org, actorUserId: actor.userId, reportId, contractId: contract.id });
    return view;
}

/**
 * The page a moderator reads, once the report and its contract are proven: the terms, the stages (movement only), the
 * milestones, the acts and the thread written in the given orgs (the desk's own; on the platform, the contract's two
 * sides). Never a money state: no column of one is selected. Strict: a read that fails throws.
 */
async function contractPage(reportId: number, contract: ViewContractRow, orgIds: readonly string[], rawAfter: unknown): Promise<ReportedContractView> {
    if (orgIds.length === 0) throw new Error('contractPage: the contract names no org');
    let thread = supabase.from('marketplace_contract_messages')
        .select('id, organization_id, author_id, body, created_at')
        .eq('contract_id', contract.id)
        .in('organization_id', [...orgIds]);
    const after = cursorOf(rawAfter);
    if (after) thread = thread.gt('id', after);
    const [milestones, acts, messages] = await Promise.all([
        // The milestones table has no org column: guarded by its contract, proven by the caller.
        supabase.from('marketplace_contract_milestones')
            .select('id, sort_order, title, description, quantity, amount_uec, delivered_at, received_at, completed_at')
            .eq('contract_id', contract.id)
            .order('sort_order', { ascending: true })
            .limit(MILESTONES_MAX),
        supabase.from('marketplace_contract_acts')
            .select('id, organization_id, actor_id, side, as_org, act, stage_id, created_at')
            .eq('contract_id', contract.id)
            .in('organization_id', [...orgIds])
            .order('id', { ascending: true })
            .limit(ACTS_MAX),
        thread.order('id', { ascending: true }).limit(REPORT_PAGE_MAX),
    ]);
    handleSupabaseError({ error: milestones.error, message: 'Failed to load the contract\'s stages' });
    handleSupabaseError({ error: acts.error, message: 'Failed to load the contract\'s acts' });
    handleSupabaseError({ error: messages.error, message: 'Failed to load the contract\'s thread' });
    type MilestoneRow = { id: number; sort_order: number; title: string; description: string | null; quantity: number | null; amount_uec: number | null; delivered_at: string | null; received_at: string | null; completed_at: string | null };
    const ms = (milestones.data ?? []) as MilestoneRow[];
    const msgs = (messages.data ?? []) as Array<{ id: number; organization_id: string; author_id: number | null; body: string; created_at: string }>;

    const side = (memberId: number | null, isOrg: boolean | null, orgId: string | null) => ({ memberId: isOrg === true ? null : memberId, isOrg: isOrg === true, orgId });
    return {
        reportId,
        contract: {
            id: contract.id, reference: contractRef(contract.id), title: contract.title, kind: contract.kind, status: contract.status,
            quantity: contract.quantity, agreedPriceUec: contract.agreed_price_uec, termsNote: contract.terms_note,
            listingId: contract.listing_id,
            seller: side(contract.seller_id, contract.seller_is_org, contract.seller_org_id),
            buyer: side(contract.buyer_id, contract.buyer_is_org, contract.buyer_org_id),
            proposedById: contract.proposed_by_id, proposedAt: contract.proposed_at, acceptedAt: contract.accepted_at,
            deliveredAt: contract.delivered_at, completedAt: contract.completed_at, cancelledAt: contract.cancelled_at,
            cancelReason: contract.cancel_reason,
        },
        stages: ms.filter(isStage).map((m) => ({ id: m.id, sortOrder: m.sort_order, quantity: m.quantity, amountUec: m.amount_uec, deliveredAt: m.delivered_at, receivedAt: m.received_at })),
        milestones: ms.filter((m) => !isStage(m)).map((m) => ({ id: m.id, sortOrder: m.sort_order, title: m.title, description: m.description, completedAt: m.completed_at })),
        acts: ((acts.data ?? []) as Array<{ id: number; organization_id: string; actor_id: number | null; side: string; as_org: boolean | null; act: string; stage_id: number | null; created_at: string }>)
            .map((a) => ({ id: a.id, orgId: a.organization_id, actorId: a.actor_id, side: a.side, asOrg: a.as_org === true, act: a.act, stageId: a.stage_id, at: a.created_at })),
        messages: msgs.map((m) => ({ id: m.id, orgId: m.organization_id, authorId: m.author_id, body: m.body, at: m.created_at })),
        nextMessage: msgs.length === REPORT_PAGE_MAX ? msgs[msgs.length - 1].id : null,
    };
}

// ── The platform's half ──────────
// The platform's queue is `queue = platform` only: a report filed across tenants, or one an org's desk sent on. A report on
// an org's own desk is member data that stays in the org: it is never listed, decided or read here (the ONE 404). The
// platform decides in words like the desk (1 to 1,000 once trimmed, asked before anything is read); they replace the
// escalating desk's in `decision_words`; the reporter is told in their own org. The platform's operator is no member of any
// org: the decision is stamped `reviewed_by_id` (their platform uid), never `decided_by_user_id`.

/** The platform's refusal in the marketplace's words; no org is named (the platform acts in none). */
function platformRefusal(code: MarketplaceWordCode, fields: Record<string, string | number | null>): RenderableDenial {
    const spec = MARKETPLACE_WORDS[code];
    return new RenderableDenial(spec.words, {
        auditEvent: code === 'RECORD_GONE' ? 'marketplace.record.not_found' : 'marketplace.write.refused',
        outcome: code === 'RECORD_GONE' ? 'denied' : 'refused',
        clientCode: code,
        httpStatus: spec.status,
        fields: { scope: 'platform', ...fields },
    });
}

const platformReportIdOf = (raw: unknown): number => {
    const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
    if (!isId(n)) throw platformRefusal('RECORD_GONE', { reportId: null });
    return n;
};

/** The platform's words on a decision: 1 to 1,000 once trimmed, refused (never cut) before anything is read. */
export function platformDecisionWords(raw: unknown): string {
    const words = typeof raw === 'string' ? raw.trim() : '';
    if (words.length === 0) throw platformRefusal('DECISION_NEEDS_WORDS', {});
    if (words.length > DECISION_WORDS_MAX) throw platformRefusal('DECISION_TOO_LONG', {});
    return words;
}

export const PLATFORM_REPORT_FILTERS = ['open', 'reviewing', 'actioned', 'dismissed', 'all'] as const;
export type PlatformReportFilter = typeof PLATFORM_REPORT_FILTERS[number];
/** The most reports one queue read returns (the screen says "200+" at the cap). */
export const PLATFORM_QUEUE_MAX = 200;

export interface PlatformReportRow {
    id: number; listing_id: string | null; contract_id: string | null; reporter_id: number | null; reporter_org_id: string | null;
    reason_category: string; details: string | null; status: string; created_at: string;
    /** Set when an org's desk sent the report on; while it waits, `decision_words` are that desk's. */
    escalated_at: string | null; decided_at: string | null; decision_words: string | null;
    /** The operator who asks decided it: its listing's half is theirs to send again. Who else did is never said. */
    decided_by_me: boolean;
    listing?: { id: string; title: string; kind: string; listing_type: string; organization_id: string; review_hidden_at: string | null; moderation_closed_at: string | null } | null;
    /** The reporter's name only; the operator never reads their handle or avatar. */
    reporter?: { id: number; name: string } | null;
    reporter_org?: { id: string; slug: string } | null;
}

/** platform:marketplace_list_reports { status }: the platform's queue, newest first, at most 200. A read that fails throws. */
export async function platformReportQueue(rawStatus: unknown, adminUid: string): Promise<PlatformReportRow[]> {
    if (typeof adminUid !== 'string' || adminUid.length === 0) throw new Error('platformReportQueue: adminUid is required');
    const status: PlatformReportFilter = rawStatus === undefined || rawStatus === null || rawStatus === '' ? 'open'
        : (PLATFORM_REPORT_FILTERS as readonly unknown[]).includes(rawStatus) ? rawStatus as PlatformReportFilter
            : (() => { throw new Error('platformReportQueue: an unknown status filter'); })();
    let q = supabase.from('marketplace_reports')
        .select(`
            id, listing_id, contract_id, reporter_id, reporter_org_id, reason_category, details, status, created_at,
            escalated_at, decided_at, decision_words, reviewed_by_id,
            listing:marketplace_listings(id, title, kind, listing_type, organization_id, review_hidden_at, moderation_closed_at),
            reporter:users!marketplace_reports_reporter_id_fkey(id, name),
            reporter_org:organizations!marketplace_reports_reporter_org_id_fkey(id, slug)
        `)
        .eq('queue', 'platform');
    if (status !== 'all') q = q.eq('status', status);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(PLATFORM_QUEUE_MAX);
    handleSupabaseError({ error, message: 'Failed to list reports' });
    return ((data ?? []) as unknown as Array<Omit<PlatformReportRow, 'decided_by_me'> & { reviewed_by_id: string | null }>)
        .map(({ reviewed_by_id, ...row }) => ({ ...row, decided_by_me: !WAITING.includes(row.status) && reviewed_by_id === adminUid }));
}

export type PlatformReviewAction = 'dismissed' | 'actioned';
export const isPlatformReviewAction = (v: unknown): v is PlatformReviewAction => v === 'dismissed' || v === 'actioned';

/**
 * platform:marketplace_review_report { reportId, action, closeListing, words }: one report of the platform's queue decided in
 * words, claim-first. Dismissed leaves the listing up and actioned without closeListing keeps it: either shows it again when
 * a desk hid it (unless another report holds it under review). Actioned with closeListing takes it down as a moderator's
 * (closed, hidden, its offers resolved `system:taken_down`). Then the reporter is told, even when the listing's write failed.
 * The answer says how the listing stands (`listing`) after a take down, and where another report keeps it hidden; a listing that
 * was not closed, or may still be hidden, is a 503 in words. The same decision sent again (same operator, same words) does the
 * listing's half alone, and nobody is told twice: a take down always, any other while the listing is hidden. Any other second
 * decision is refused.
 */
export async function platformDecideReport(
    input: { reportId: unknown; action: unknown; closeListing?: unknown; words: unknown },
    adminUid: string,
): Promise<{ reportId: number; status: PlatformReviewAction; listing?: ListingTakenDown | 'held' }> {
    if (!isPlatformReviewAction(input.action)) throw new Error('Invalid action');
    const action = input.action;
    const words = platformDecisionWords(input.words);
    if (typeof adminUid !== 'string' || adminUid.length === 0) throw new Error('platformDecideReport: adminUid is required');
    const reportId = platformReportIdOf(input.reportId);

    const { data: r, error: rErr } = await supabase.from('marketplace_reports')
        .select('id, listing_id, listing_org_id, status, queue, reporter_id, reporter_org_id, decision_words, reviewed_by_id')
        .eq('id', reportId)
        .maybeSingle();
    handleSupabaseError({ error: rErr, message: 'Failed to load the report' });
    const report = r as { listing_id: string | null; listing_org_id: string | null; status: string; queue: string; reporter_id: number | null; reporter_org_id: string | null; decision_words: string | null; reviewed_by_id: string | null } | null;
    // An org's own desk report is the org's: to the platform it is not there at all.
    if (!report || report.queue !== 'platform') throw platformRefusal('RECORD_GONE', { reportId });
    const takesDown = action === 'actioned' && input.closeListing === true;
    const { listing_id: listingId, listing_org_id: listingOrg } = report;
    const settleListing = async (): Promise<ListingTakenDown | 'held' | undefined> => {
        if (!listingId || !listingOrg) return undefined;
        if (takesDown) return takeListingDown(listingOrg, listingId).catch((e) => notTakenDown(reportId, e));
        return (await showListing(listingOrg, listingId).catch((e) => notShown(reportId, action, e))) === 'held' ? 'held' : undefined;
    };
    if (!WAITING.includes(report.status)) {
        const same = report.status === action && report.decision_words === words && report.reviewed_by_id === adminUid;
        const left = same && !!listingId && !!listingOrg && (takesDown || await stillHidden(listingOrg, listingId));
        if (!left) throw platformRefusal('REPORT_DECIDED', { reportId });
        const again = await settleListing();
        return { reportId, status: action, ...(again ? { listing: again } : {}) };
    }

    const now = new Date().toISOString();
    const { data, error } = await supabase.from('marketplace_reports')
        .update({ status: action, decision_words: words, decided_at: now, reviewed_at: now, reviewed_by_id: adminUid })
        .eq('id', reportId)
        .eq('queue', 'platform')
        .in('status', [...WAITING])
        .select('id');
    handleSupabaseError({ error, message: 'Failed to decide the report' });
    if (((data ?? []) as unknown[]).length === 0) throw platformRefusal('REPORT_DECIDED', { reportId });

    let listing: ListingTakenDown | 'held' | undefined;
    try {
        listing = await settleListing();
    } finally {
        // A desk's escalation resolves its own rows best-effort: once the platform decides, none is owed whatever was left.
        if (report.listing_org_id) await resolveReportOwed(report.listing_org_id, reportId, null, 'decided');
        await tellReportDecided({ reportId, reporterOrgId: report.reporter_org_id, reporterId: report.reporter_id, actorUserId: null });
    }
    return { reportId, status: action, ...(listing ? { listing } : {}) };
}

/** The report is decided and its listing was not closed: said in words, filed as a failure, and the same press may be made again. */
function notTakenDown(reportId: number, err: unknown): never {
    log.error('marketplace: a decided report\'s listing was not taken down', { reportId, err });
    throw new PlatformRefusal('Upheld. Listing not taken down and may still be live. Take it down again.', { httpStatus: 503, clientCode: 'LISTING_NOT_CLOSED', attempted: true });
}

const stillHidden = async (organizationId: string, listingId: string): Promise<boolean> => {
    const listing = await listingStands(organizationId, listingId);
    return listing !== null && listing.hidden && !listing.takenDown;
};

/** The report is decided and its listing may still be hidden: said and filed the same way. */
function notShown(reportId: number, action: PlatformReviewAction, err: unknown): never {
    log.error('marketplace: a decided report\'s listing was not shown again', { reportId, err });
    throw new PlatformRefusal(`${action === 'dismissed' ? 'Dismissed' : 'Upheld'}. The listing may still be hidden from buyers. Show it again.`, { httpStatus: 503, clientCode: 'LISTING_NOT_SHOWN', attempted: true });
}

/** At most this many reports in one bulk decision. */
export const PLATFORM_BULK_MAX = 100;

/**
 * platform:marketplace_bulk_review { reportIds, action, words }: the same words on each report, asked once before anything is
 * read; each decided as one (a report not in the platform's queue, or already decided, is counted failed). Listings are
 * never taken down in bulk: a takedown is one report's decision.
 */
export async function platformBulkDecide(
    input: { reportIds: unknown; action: unknown; words: unknown },
    adminUid: string,
): Promise<{ ok: number; total: number; failed: number[] }> {
    if (!isPlatformReviewAction(input.action)) throw new Error('Invalid action');
    const words = platformDecisionWords(input.words);
    const ids = Array.from(new Set((Array.isArray(input.reportIds) ? input.reportIds : []).map(Number).filter((n) => isId(n))));
    if (!ids.length) throw new Error('No reports selected.');
    if (ids.length > PLATFORM_BULK_MAX) throw new Error(`Cannot review more than ${PLATFORM_BULK_MAX} reports at once.`);
    let ok = 0;
    const failed: number[] = [];
    for (const id of ids) {
        try {
            await platformDecideReport({ reportId: id, action: input.action, closeListing: false, words }, adminUid);
            ok++;
        } catch (e: unknown) {
            failed.push(id);
            log.warn('marketplace: one report of a bulk decision failed', { reportId: id, code: e instanceof RenderableDenial ? e.clientCode : 'error' });
        }
    }
    return { ok, total: ids.length, failed };
}

/**
 * platform:marketplace_report_contract { reportId, after? }: the contract a report in the platform's queue names, read-only
 * and without its money, only while that report waits there; both sides' acts and thread (the contract crosses tenants).
 * Every read that answers writes one audit record (ids only); anything else is the ONE 404, which the portal audits.
 */
export async function platformReportContractView(input: { reportId: unknown; after?: unknown }, adminUid: string): Promise<ReportedContractView> {
    if (typeof adminUid !== 'string' || adminUid.length === 0) throw new Error('platformReportContractView: adminUid is required');
    const reportId = platformReportIdOf(input.reportId);
    const { data: r, error: rErr } = await supabase.from('marketplace_reports')
        .select('id, contract_id, listing_org_id, status, queue')
        .eq('id', reportId)
        .eq('queue', 'platform')
        .in('status', [...WAITING])
        .maybeSingle();
    handleSupabaseError({ error: rErr, message: 'Failed to load the report' });
    const report = r as { contract_id: string | null; listing_org_id: string | null } | null;
    if (!report || !report.contract_id) throw platformRefusal('RECORD_GONE', { reportId });

    let cq = supabase.from('marketplace_contracts')
        .select(VIEW_CONTRACT_COLS)
        .eq('id', report.contract_id);
    if (report.listing_org_id) cq = cq.eq('listing_org_id', report.listing_org_id);
    const { data: c, error: cErr } = await cq.maybeSingle();
    handleSupabaseError({ error: cErr, message: 'Failed to load the contract' });
    const contract = c as ViewContractRow | null;
    if (!contract) throw platformRefusal('RECORD_GONE', { reportId });
    const sides = [...new Set([contract.seller_org_id, contract.buyer_org_id].filter((o): o is string => typeof o === 'string' && o.length > 0))];
    if (sides.length === 0) throw platformRefusal('RECORD_GONE', { reportId });

    const view = await contractPage(reportId, contract, sides, input.after);
    securityAudit({ event: 'marketplace.report_contract.read', outcome: 'allowed', actorUserId: adminUid, reportId, contractId: contract.id });
    return view;
}
