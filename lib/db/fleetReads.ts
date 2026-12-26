/**
 * The register's reads (the fleet_hangar, fleet_register, fleet_hull, fleet_groups and fleet_catalog subsets).
 *
 * Strict, never safeFetch: every block is `ok` or `unavailable`, and a block that could not be read is never a zero or
 * an empty list. Every hull passes projectHull (lib/db/fleetFilters.ts) for THIS viewer — no read names a private hull
 * that is not theirs, anywhere. Counts are exact (the org read is complete or it fails) and state their exclusions.
 * Operations are named through the viewer's own gate, else "Another operation".
 */
import { supabase } from './common.js';
import { listMetaOf } from '../listMeta.js';
import { readExactly, readExactlyAfter, chunksOf, countExactly, ExactReadError } from './exactReads.js';
import { quoteFilterValue, requireUuid } from '../pgrest.js';
import {
    readOrgHulls, readMemberHulls, readHull, projectHull, fleetManages, requireClientRoleId, ownerExcluded, hullFactsOf,
    operationRefsFor, FLEET_READ_MAX, readOpenLoan, readOpenLoansOf, readHullsByIds, borrowerFactsOf, mayOpenHull, LOAN_COLS,
    type HullRow, type FleetOpViewer, type OpRef, type LoanRow,
} from './fleetFilters.js';
import { readHullHistory } from './fleetHistory.js';
import { readHullAboard } from './storesHeld.js';
import { BERTH_SITE_EMBED, berthSiteOf } from './fleetBerths.js';
import { FLEET_GROUP_COLS } from './fleet.js';
import { claimOf, maySetClaim, mayEditAsOwner, mayReportOrMove, mayLend, mayTendLoan, isHullBorrower, mayRaiseRepair, mayWithdrawRepair, REQUESTABLE_LEVELS, type HullFacts } from '../fleet/claim.js';
import { capabilityOf, type CapabilityGroup } from '../fleet/capability.js';
import { conditionOf, lentOf } from '../fleet/condition.js';
import { LENDABLE_CONDITIONS, LOAN_EXTENSIONS_MAX, loanStateOf } from '../fleet/loans.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { isHullEventKind as isHullEventKindSafe } from '../fleet/history.js';
import { readAccountNames } from './fleetMoney.js';
import { notClientFilter } from './structureMeets.js';
import { readHeldRepair, seesRepairMoney } from './fleetRepairReads.js';
import { liveRepairHullIds, REPAIR_COLS, type RepairRow } from './fleetRepairs.js';
import type {
    FleetBookingView, FleetHangarCan, FleetHangarView, FleetRegisterView, FleetHullRecordView, FleetHull, FleetGroupsView, FleetGroupView, FleetBlock,
    FleetHullModel, ListMeta, FleetBookingState, FleetBookingHolderKind, FleetHullCan, FleetLoanView, FleetLoanListRow, FleetLoansView, FleetRepairBrief,
} from '../../types.js';
import type { LoanPartners } from './alliances/hullLoans.js';
import { PARTNER_WITHHELD_LABEL } from '../guestLabel.js';
import { SEQUENCED, type ReadPace } from './readPace.js';
import { resolveUnitAccess } from './system.js';
import { SecurityDenial } from '../errors.js';
import { startRead } from '../startRead.js';

/**
 * How a lender-side reader draws a partner withheld from it: no label of theirs, no flyer (the one constant,
 * lib/guestLabel.ts).
 */
export { PARTNER_WITHHELD_LABEL };

/** What this viewer may draw of these loans' partners, loaded at the call: never throws. */
const partnersOf = async (organizationId: string, viewer: FleetOpViewer, loans: readonly LoanRow[]): Promise<LoanPartners | undefined> =>
    (loans.some((l) => l.borrower_org_id !== null)
        ? (await import('./alliances/hullLoans.js')).loanPartnersOf(organizationId, viewer, loans)
        : undefined);

/** Bookings read for one view (an open-or-ahead window on a set of hulls): exact, to this many. */
export const BOOKING_READ_MAX = 5000;

interface BookingRow {
    id: string; user_ship_id: number | null; holder_kind: string; holder_id: string; starts_at: string; ends_at: string;
    state: string; requested_until: string | null; created_by: number | null;
}
const BOOKING_VIEW_COLS = 'id, user_ship_id, holder_kind, holder_id, starts_at, ends_at, state, requested_until, created_by';

/**
 * A loan's hold is the loan, never a booking of the hull's. My hangar's and the record's bookings leave it out: the
 * loan's own block draws it (in full to the owner, the borrower and staff; "On loan" to anyone else), so its window and
 * its creator (the lender) never reach a viewer the loan block withholds them from, nor read as "Another operation".
 */
const notLoanHold = (b: BookingRow): boolean => b.holder_kind !== 'loan';

/**
 * The org's bookings in `states` on these hulls (null = every hull) whose window ends after `endsAfter` and (when
 * given) starts before `startsBefore`. Exact; throws on a failed or over-cap read.
 */
export async function readBookings(organizationId: string, opts: { hullIds: readonly number[] | null; states: readonly string[]; endsAfter: string; startsBefore?: string }): Promise<BookingRow[]> {
    if (!organizationId) throw new Error('readBookings: organizationId is required');
    const groups = opts.hullIds === null ? [null] : chunksOf([...opts.hullIds]);
    const out: BookingRow[] = [];
    for (const chunk of groups) {
        if (chunk !== null && chunk.length === 0) continue;
        const startsBefore = opts.startsBefore ?? '9999-12-31T00:00:00.000Z';
        const hullIds = chunk ?? [];
        const count = () => {
            const q = supabase.from('fleet_bookings').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('state', [...opts.states]).gt('ends_at', opts.endsAfter).lt('starts_at', startsBefore);
            return chunk === null ? q : q.in('user_ship_id', hullIds);
        };
        if (chunk === null) {
            // The org's, one statement when one page holds them: keyset on (starts_at, id), the count riding the first page;
            // the same rows in the same order as the count-then-offset read it replaces.
            const after = (last: BookingRow | null, take: number) => pastBooking(
                supabase.from('fleet_bookings').select(BOOKING_VIEW_COLS, last === null ? { count: 'exact' } : undefined)
                    .eq('organization_id', organizationId).in('state', [...opts.states]).gt('ends_at', opts.endsAfter).lt('starts_at', startsBefore)
                    .order('starts_at', { ascending: true }).order('id', { ascending: true }).limit(take), 'starts_at', last);
            out.push(...await readExactlyAfter<BookingRow>('the fleet bookings', BOOKING_READ_MAX, (b) => b.id, after, count));
            continue;
        }
        const page = (from: number, to: number) => supabase.from('fleet_bookings').select(BOOKING_VIEW_COLS)
            .eq('organization_id', organizationId).in('state', [...opts.states]).gt('ends_at', opts.endsAfter).lt('starts_at', startsBefore)
            .in('user_ship_id', hullIds).order('starts_at', { ascending: true }).order('id', { ascending: true }).range(from, to);
        out.push(...await readExactly<BookingRow>('the fleet bookings', BOOKING_READ_MAX, count, page));
    }
    return out;
}

/** The booking's hull, inner: the read keeps only bookings on a live shared hull (the calendar's rule, in SQL). */
const LIVE_SHARED_HULL = 'hull:user_ships!fleet_bookings_user_ship_id_fkey!inner(id)';

/** Strictly past `after` in (`col`, id) order, earliest first; the bound on `col` alone is where the index walk starts. */
function pastBooking<Q extends { gte(c: string, v: string): Q; or(f: string): Q }>(q: Q, col: 'starts_at' | 'ends_at', after: BookingRow | null): Q {
    if (after === null) return q;
    const t = quoteFilterValue(after[col]);
    return q.gte(col, after[col]).or(`${col}.gt.${t},and(${col}.eq.${t},id.gt.${requireUuid(after.id)})`);
}

/**
 * The org's bookings read once, kept on `hullIds`: never one statement per hundred hulls. Past BOOKING_READ_MAX across the
 * org it is read a hundred hulls at a time instead (`chunked`: each chunk its own cap), so an org whose week holds more than
 * one read carries still gets its calendar. Anything else that fails, fails.
 */
async function onHulls(hullIds: readonly number[], once: () => Promise<BookingRow[]>, chunked: () => Promise<BookingRow[]>): Promise<BookingRow[]> {
    if (hullIds.length === 0) return [];
    const on = new Set(hullIds);
    try {
        return (await once()).filter((b) => b.user_ship_id !== null && on.has(b.user_ship_id));
    } catch (err) {
        if (err instanceof ExactReadError && err.problem === 'over_cap') return chunked();
        throw err;
    }
}

/**
 * The calendar's window: the held and requested bookings (a loan's hold included) on these hulls that end after `startsAt`
 * and start before `endsAt`, the earliest first, in ONE statement (readExactlyAfter: the count rides it). `hullIds` are the
 * live shared hulls the caller projected for its viewer, and the SQL asks the same rule of the hull (not archived, not
 * v15-Sold, the org's own or not private), so a booking on any other hull is never read and never counted toward the cap
 * (readWeekWindowBookings' shape). Exact; throws on a failed read.
 */
export async function readWindowBookings(organizationId: string, hullIds: readonly number[], window: { startsAt: string; endsAt: string }): Promise<BookingRow[]> {
    if (!organizationId) throw new Error('readWindowBookings: organizationId is required');
    const states = ['held', 'requested'];
    const page = (after: BookingRow | null, take: number) => pastBooking(
        supabase.from('fleet_bookings').select(`${BOOKING_VIEW_COLS}, ${LIVE_SHARED_HULL}`, after === null ? { count: 'exact' } : undefined)
            .eq('organization_id', organizationId).in('state', states).gt('ends_at', window.startsAt).lt('starts_at', window.endsAt)
            .is('hull.archived_at', null).neq('hull.status', 'Sold').or('org_owned.is.true,claim_level.neq.private', { referencedTable: 'hull' })
            .order('starts_at', { ascending: true }).order('id', { ascending: true }).limit(take), 'starts_at', after);
    const recount = () => supabase.from('fleet_bookings').select(`id, ${LIVE_SHARED_HULL}`, { count: 'exact', head: true })
        .eq('organization_id', organizationId).in('state', states).gt('ends_at', window.startsAt).lt('starts_at', window.endsAt)
        .is('hull.archived_at', null).neq('hull.status', 'Sold').or('org_owned.is.true,claim_level.neq.private', { referencedTable: 'hull' });
    return onHulls(hullIds,
        () => readExactlyAfter<BookingRow>('the fleet bookings', BOOKING_READ_MAX, (b) => b.id, page, recount),
        () => readBookings(organizationId, { hullIds, states, endsAfter: window.startsAt, startsBefore: window.endsAt }));
}

/**
 * The live loan holds on these hulls that ended by `endedBy` (the loan still out past its due date: 039 releases the hold
 * only on the return). The calendar sends them beside its window's bookings, so a week after the due date draws the hull
 * Overdue, never On loan. One statement for the org's (readWindowBookings' rule and its fallback). Exact; throws on a
 * failed read.
 */
export async function readEndedLoanHolds(organizationId: string, hullIds: readonly number[], endedBy: string): Promise<BookingRow[]> {
    if (!organizationId) throw new Error('readEndedLoanHolds: organizationId is required');
    const page = (after: BookingRow | null, take: number) => pastBooking(
        supabase.from('fleet_bookings').select(`${BOOKING_VIEW_COLS}, ${LIVE_SHARED_HULL}`, after === null ? { count: 'exact' } : undefined)
            .eq('organization_id', organizationId).eq('state', 'held').eq('holder_kind', 'loan').lte('ends_at', endedBy)
            .is('hull.archived_at', null).neq('hull.status', 'Sold').or('org_owned.is.true,claim_level.neq.private', { referencedTable: 'hull' })
            .order('ends_at', { ascending: true }).order('id', { ascending: true }).limit(take), 'ends_at', after);
    const recount = () => supabase.from('fleet_bookings').select(`id, ${LIVE_SHARED_HULL}`, { count: 'exact', head: true })
        .eq('organization_id', organizationId).eq('state', 'held').eq('holder_kind', 'loan').lte('ends_at', endedBy)
        .is('hull.archived_at', null).neq('hull.status', 'Sold').or('org_owned.is.true,claim_level.neq.private', { referencedTable: 'hull' });
    return onHulls(hullIds,
        () => readExactlyAfter<BookingRow>('the overdue loan holds', BOOKING_READ_MAX, (b) => b.id, page, recount),
        () => readEndedLoanHoldsInChunks(organizationId, hullIds, endedBy));
}

/** readEndedLoanHolds a hundred hulls at a time, each chunk exact to its own cap (onHulls' fallback). */
async function readEndedLoanHoldsInChunks(organizationId: string, hullIds: readonly number[], endedBy: string): Promise<BookingRow[]> {
    if (!organizationId) throw new Error('readEndedLoanHoldsInChunks: organizationId is required');
    const out: BookingRow[] = [];
    for (const chunk of chunksOf([...hullIds])) {
        if (chunk.length === 0) continue;
        const count = () => supabase.from('fleet_bookings').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('state', 'held').eq('holder_kind', 'loan').lte('ends_at', endedBy).in('user_ship_id', chunk);
        const page = (from: number, to: number) => supabase.from('fleet_bookings').select(BOOKING_VIEW_COLS)
            .eq('organization_id', organizationId).eq('state', 'held').eq('holder_kind', 'loan').lte('ends_at', endedBy).in('user_ship_id', chunk)
            .order('ends_at', { ascending: true }).order('id', { ascending: true }).range(from, to);
        out.push(...await readExactly<BookingRow>('the overdue loan holds', BOOKING_READ_MAX, count, page));
    }
    return out;
}

/** Bookings as this viewer may read them: the operation named only through their gate (`pace`: the week's, SEQUENCED). */
export async function bookingViews(organizationId: string, rows: readonly BookingRow[], viewer: FleetOpViewer, ownHullIds: ReadonlySet<number>, pace?: ReadPace): Promise<FleetBookingView[]> {
    const refs = await operationRefsFor(organizationId, rows.filter((r) => r.holder_kind === 'operation').map((r) => r.holder_id), viewer, pace);
    return rows.map((r) => ({
        id: r.id,
        userShipId: r.user_ship_id,
        state: r.state as FleetBookingState,
        holderKind: r.holder_kind as FleetBookingHolderKind,
        startsAt: r.starts_at,
        endsAt: r.ends_at,
        requestedUntil: r.requested_until ?? null,
        operation: r.holder_kind === 'operation' ? (refs.get(r.holder_id) ?? { visible: false }) : null,
        mineToAnswer: r.state === 'requested' && r.user_ship_id !== null && ownHullIds.has(r.user_ship_id),
        createdBy: r.created_by,
    }));
}

const byName = (a: FleetHull, b: FleetHull) => (a.name ?? a.ship?.name ?? '').localeCompare(b.name ?? b.ship?.name ?? '') || a.id - b.id;

// ── fleet_hangar: the member's own hulls, what is committed, the summary ────────────────────────────────────

export async function readHangar(organizationId: string, viewer: FleetOpViewer, nowMs = Date.now()): Promise<FleetHangarView> {
    if (!organizationId) throw new Error('readHangar: organizationId is required');
    const out: FleetHangarView = { hulls: { status: 'unavailable' }, ahead: { status: 'unavailable' }, summary: { status: 'unavailable' } };
    let rows: HullRow[];
    try {
        rows = await readMemberHulls(organizationId, viewer.id);
    } catch { return out; }
    const clientRoleId = await requireClientRoleId(organizationId).catch(() => null);
    if (clientRoleId === null) return out;
    const opts = { manage: fleetManages(viewer), clientRoleId };
    const projected = rows.map((r) => ({ row: r, hull: projectHull(r, viewer, { ...opts, allowExcludedForManage: false }) }))
        .filter((x): x is { row: HullRow; hull: FleetHull } => x.hull !== null).sort((a, b) => byName(a.hull, b.hull));
    const hulls = projected.map((x) => x.hull);
    // Each row's controls on My hangar, by the record's own rule (hullCan), so a row never offers what the record
    // would not, and the dispatcher never answers a drawn control with a 403.
    const can: Record<string, FleetHangarCan> = {};
    // The live repairs of these hulls, so a row never offers Flyable or Private over one (unread: neither).
    const repairing = await liveRepairHullIds(organizationId, projected.map((x) => x.hull.id)).catch(() => null);
    for (const { row, hull } of projected) {
        const c = hullCan(row, hull, viewer, opts.manage, clientRoleId, null, nowMs, { repair: repairing === null ? 'unread' : repairing.has(hull.id) ? 'live' : 'none' });
        can[String(hull.id)] = { setClaim: c.setClaim, edit: c.edit, reportOrMove: c.reportOrMove, retire: c.retire, markFlyable: c.markFlyable, setPrivate: c.setPrivate };
    }
    out.hulls = { status: 'ok', rows: hulls, can };
    const live = hulls.filter((h) => !h.archived);
    const today = new Date(nowMs).toISOString().slice(0, 10);
    const soonest = live.filter((h) => !h.coverLti && h.coverUntil && h.coverUntil >= today).sort((a, b) => (a.coverUntil as string).localeCompare(b.coverUntil as string))[0];
    out.summary = {
        status: 'ok',
        registered: live.length,
        flyable: live.filter((h) => h.condition === 'flyable').length,
        needsWork: live.filter((h) => h.condition === 'needs_work' || h.condition === 'in_repair').length,
        private: live.filter((h) => h.claimLevel === 'private').length,
        retired: hulls.length - live.length,
        soonestCoverLapse: soonest ? { userShipId: soonest.id, coverUntil: soonest.coverUntil as string } : null,
    };
    try {
        const own = new Set(live.map((h) => h.id));
        const bookings = await readBookings(organizationId, { hullIds: [...own], states: ['held', 'requested'], endsAfter: new Date(nowMs).toISOString() });
        out.ahead = { status: 'ok', rows: await bookingViews(organizationId, bookings.filter(notLoanHold), viewer, own) };
    } catch { /* unavailable */ }
    // "Out on loan" (the viewer's own hulls with an open loan, overdue flagged) and "Lent to you". Each of the owner's
    // rows carries the loan's own acts for this viewer (loanCan, the record's and fleet_loans' rule).
    try {
        const loans = await readOpenLoansOf(organizationId, live.map((h) => h.id));
        const partners = await partnersOf(organizationId, viewer, [...loans.values()]);
        const rowOf = new Map(projected.map((x) => [x.hull.id, x.row] as const));
        // The row's Org may control by the record's rule: never on a hull out on an issued loan (RUNG_ON_LOAN).
        for (const [id, loan] of loans) if (loan.source === 'issued' && can[String(id)]) { can[String(id)].setClaim = false; can[String(id)].setPrivate = false; }
        out.outOnLoan = {
            status: 'ok',
            rows: live.filter((h) => loans.has(h.id)).map((h) => {
                const loan = loans.get(h.id) as LoanRow;
                return { userShipId: h.id, loan: loanViewOf(loan, nowMs, partners), can: loanCan(rowOf.get(h.id) as HullRow, viewer, opts.manage, loan, nowMs) };
            }),
        };
    } catch {
        out.outOnLoan = { status: 'unavailable' };
        for (const { row, hull } of projected) if (atLoanOut(row) && can[String(hull.id)]) { can[String(hull.id)].setClaim = false; can[String(hull.id)].setPrivate = false; }
    }
    out.lentToYou = await readLentToYou(organizationId, viewer, clientRoleId, opts.manage, nowMs);
    // The hulls an ally lent us that this viewer is named to fly (lib/db/alliances/hullLoans.ts, loaded at the call).
    try {
        out.lentByAllies = { status: 'ok', rows: await (await import('./alliances/hullLoans.js')).hullsLentToFlyer(organizationId, viewer.id, nowMs) };
    } catch { out.lentByAllies = { status: 'unavailable' }; }
    return out;
}

/** Hulls one member borrows at once that one read holds (past it: unavailable, never a part). */
export const LENT_TO_YOU_MAX = 200;

/**
 * The hulls lent to this viewer: their open ISSUED loans, each hull projected as its borrower may see it (the ladder's
 * borrower: Loan out or org-owned, live, never as a Client by role id). A loan the ladder does not admit (a hull lowered
 * to Private under a carried loan cannot be issued; a departed owner's) is left out.
 */
async function readLentToYou(organizationId: string, viewer: FleetOpViewer, clientRoleId: number, manage: boolean, nowMs: number): Promise<NonNullable<FleetHangarView['lentToYou']>> {
    try {
        return { status: 'ok', rows: await lentToYouRows(organizationId, viewer, clientRoleId, manage, nowMs) };
    } catch { return { status: 'unavailable' }; }
}

/** Lent to you's rows, due soonest first; a failed read, or more than LENT_TO_YOU_MAX open, throws (the week's part). */
export async function lentToYouRows(organizationId: string, viewer: FleetOpViewer, clientRoleId: number, manage: boolean, nowMs: number): Promise<Array<{ hull: FleetHull; loan: FleetLoanView }>> {
    if (!organizationId) throw new Error('lentToYouRows: organizationId is required');
    const loans = await readExactly<LoanRow>('the hulls lent to you', LENT_TO_YOU_MAX,
        () => supabase.from('fleet_loans').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
            .eq('borrower_user_id', viewer.id).eq('source', 'issued').is('returned_at', null),
        (from, to) => supabase.from('fleet_loans').select(LOAN_COLS).eq('organization_id', organizationId)
            .eq('borrower_user_id', viewer.id).eq('source', 'issued').is('returned_at', null)
            .order('id', { ascending: true }).range(from, to));
    if (loans.length === 0) return [];
    const borrower = await borrowerFactsOf(organizationId, { source: 'issued', borrower_user_id: viewer.id }, clientRoleId);
    const hulls = await readHullsByIds(organizationId, loans.map((l) => l.user_ship_id));
    const rows: Array<{ hull: FleetHull; loan: FleetLoanView }> = [];
    for (const loan of loans) {
        const row = hulls.get(loan.user_ship_id);
        if (!row || !isHullBorrower({ ...hullFactsOf(row), borrower }, viewer)) continue;
        const hull = projectHull(row, viewer, { manage, clientRoleId, borrower });
        if (hull) rows.push({ hull, loan: loanViewOf(loan, nowMs) });
    }
    rows.sort((a, b) => (a.loan.dueAt ?? '').localeCompare(b.loan.dueAt ?? '') || a.hull.id - b.hull.id);
    return rows;
}

// ── The week: one week's bookings and loans ───────────

/** A booking in the week as this viewer may read it, its hull projected for them. */
export interface WeekBooking { booking: FleetBookingView; hull: FleetHull }
/** An open issued loan as this viewer may read it, its hull projected for them. */
export interface WeekLoan { loan: FleetLoanView; hull: FleetHull }

const weekInstant = (v: unknown, what: string): string => {
    const ms = typeof v === 'string' ? Date.parse(v) : NaN;
    if (!Number.isFinite(ms)) throw new Error(`the week's ${what} is not an instant`);
    return new Date(ms).toISOString();
};

/**
 * The held and requested bookings overlapping the week on these hulls, as `readHangar`'s and `readCalendar`'s own path reads
 * them (`readBookings`, exact: past BOOKING_READ_MAX it throws), never a loan's hold, each operation named only through the
 * viewer's gate (`bookingViews`, one statement at a time). A booking on a hull not in `hulls` is never sent.
 */
export async function weekBookingsOn(organizationId: string, viewer: FleetOpViewer, hulls: readonly FleetHull[], ask: { from: string; to: string }): Promise<WeekBooking[]> {
    if (!organizationId) throw new Error('weekBookingsOn: organizationId is required');
    if (hulls.length === 0) return [];
    const rows = await readBookings(organizationId, {
        hullIds: hulls.map((h) => h.id), states: ['held', 'requested'], endsAfter: weekInstant(ask.from, 'start'), startsBefore: weekInstant(ask.to, 'end'),
    });
    return weekBookingsAmong(organizationId, viewer, hulls, rows);
}

/** A booking read for the week, as `readWeekWindowBookings` gives it (BOOKING_VIEW_COLS). */
export type WeekBookingRow = BookingRow;

/**
 * The org: every held and requested booking overlapping the week on a live shared hull (not archived, not v15-Sold, the
 * org's own or not private: the calendar's rule), never a loan's hold, all in SQL in the count and the page alike, so a
 * booking on a hull no officer may see is never read and never counted toward the cap; exact (past BOOKING_READ_MAX it
 * throws, so the kind is `failed`), the earliest first. Nothing here is sent: `weekBookingsAmong` keeps only the bookings
 * on hulls the caller projected for this viewer (a departed owner's and a Client's hull are left out there).
 */
export async function readWeekWindowBookings(organizationId: string, ask: { from: string; to: string }): Promise<WeekBookingRow[]> {
    if (!organizationId) throw new Error('readWeekWindowBookings: organizationId is required');
    const endsAfter = weekInstant(ask.from, 'start');
    const startsBefore = weekInstant(ask.to, 'end');
    return readExactly<BookingRow>("the week's bookings", BOOKING_READ_MAX,
        () => supabase.from('fleet_bookings').select(`id, ${LIVE_SHARED_HULL}`, { count: 'exact', head: true })
            .eq('organization_id', organizationId).in('state', ['held', 'requested']).neq('holder_kind', 'loan').not('user_ship_id', 'is', null)
            .gt('ends_at', endsAfter).lt('starts_at', startsBefore)
            .is('hull.archived_at', null).neq('hull.status', 'Sold').or('org_owned.is.true,claim_level.neq.private', { referencedTable: 'hull' }),
        (from, to) => supabase.from('fleet_bookings').select(`${BOOKING_VIEW_COLS}, ${LIVE_SHARED_HULL}`)
            .eq('organization_id', organizationId).in('state', ['held', 'requested']).neq('holder_kind', 'loan').not('user_ship_id', 'is', null)
            .gt('ends_at', endsAfter).lt('starts_at', startsBefore)
            .is('hull.archived_at', null).neq('hull.status', 'Sold').or('org_owned.is.true,claim_level.neq.private', { referencedTable: 'hull' })
            .order('starts_at', { ascending: true }).order('id', { ascending: true }).range(from, to));
}

/**
 * These bookings as the week sends them: only those on a hull in `hulls` (projected for this viewer), never a loan's hold,
 * each operation named only through the viewer's gate (`bookingViews`, one statement at a time). A booking on any other hull
 * takes no place and is never counted: its operation is not even looked up.
 */
export async function weekBookingsAmong(organizationId: string, viewer: FleetOpViewer, hulls: readonly FleetHull[], rows: readonly WeekBookingRow[]): Promise<WeekBooking[]> {
    if (!organizationId) throw new Error('weekBookingsAmong: organizationId is required');
    const byId = new Map(hulls.map((h) => [h.id, h] as const));
    const own = new Set(hulls.filter((h) => h.mine).map((h) => h.id));
    const kept = rows.filter((r) => notLoanHold(r) && r.user_ship_id !== null && byId.has(r.user_ship_id));
    if (kept.length === 0) return [];
    const views = await bookingViews(organizationId, kept, viewer, own, SEQUENCED);
    return views.flatMap((booking) => {
        const hull = booking.userShipId === null ? undefined : byId.get(booking.userShipId);
        return hull ? [{ booking, hull }] : [];
    });
}

/**
 * The viewer's own live hulls as My hangar projects them (readMemberHulls, projectHull for their owner), less a private
 * one. `clientRoleId`: the org's, placed by the caller.
 */
async function weekOwnHulls(organizationId: string, viewer: FleetOpViewer, clientRoleId: number, opts: { privateToo: boolean }): Promise<FleetHull[]> {
    const rows = await readMemberHulls(organizationId, viewer.id);
    const manage = fleetManages(viewer);
    return rows.map((r) => projectHull(r, viewer, { manage, clientRoleId, allowExcludedForManage: false }))
        .filter((h): h is FleetHull => h !== null && h.mine && !h.archived && (opts.privateToo || h.claimLevel !== 'private'));
}

/** Mine: the bookings on the viewer's own live hulls overlapping the week (My hangar's ahead, windowed). */
export async function readWeekHangarBookings(organizationId: string, viewer: FleetOpViewer, ask: { from: string; to: string; clientRoleId: number }): Promise<WeekBooking[]> {
    if (!organizationId) throw new Error('readWeekHangarBookings: organizationId is required');
    return weekBookingsOn(organizationId, viewer, await weekOwnHulls(organizationId, viewer, ask.clientRoleId, { privateToo: false }), ask);
}

/** Mine, the owner's side: the open ISSUED loans on the viewer's own live hulls (My hangar's Out on loan). */
export async function readWeekLoansOut(organizationId: string, viewer: FleetOpViewer, ask: { clientRoleId: number; nowMs: number }): Promise<WeekLoan[]> {
    if (!organizationId) throw new Error('readWeekLoansOut: organizationId is required');
    const hulls = await weekOwnHulls(organizationId, viewer, ask.clientRoleId, { privateToo: true });
    if (hulls.length === 0) return [];
    const loans = await readOpenLoansOf(organizationId, hulls.map((h) => h.id));
    return hulls.flatMap((hull) => {
        const loan = loans.get(hull.id);
        return loan && loan.source === 'issued' && loan.returned_at === null ? [{ hull, loan: loanViewOf(loan, ask.nowMs) }] : [];
    });
}

/** Mine, the borrower's side: the hulls lent to the viewer (My hangar's Lent to you, the same read). */
export async function readWeekLentToYou(organizationId: string, viewer: FleetOpViewer, ask: { clientRoleId: number; nowMs: number }): Promise<WeekLoan[]> {
    if (!organizationId) throw new Error('readWeekLentToYou: organizationId is required');
    return lentToYouRows(organizationId, viewer, ask.clientRoleId, fleetManages(viewer), ask.nowMs);
}

/**
 * The org: the open ISSUED loans due inside the week, and on the current week (`carry`) every one already overdue, read
 * exactly (LOANS_READ_MAX: past it the read throws, never a short list), each hull through projectHull for this viewer as the
 * officers' list does: a loan on a hull they may not see takes no place and is never counted.
 */
export async function readWeekLoans(organizationId: string, viewer: FleetOpViewer, ask: { from: string; to: string; carry: boolean; clientRoleId: number; nowMs: number }): Promise<WeekLoan[]> {
    if (!organizationId) throw new Error('readWeekLoans: organizationId is required');
    const from = weekInstant(ask.from, 'start');
    const to = weekInstant(ask.to, 'end');
    // Due before the week's end; outside the current week, not before its start either (a carried overdue loan is the
    // current week's alone).
    const loans = await readExactly<LoanRow>("the week's loans", LOANS_READ_MAX,
        () => {
            const q = supabase.from('fleet_loans').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId)
                .eq('source', 'issued').is('returned_at', null).lt('due_at', to);
            return ask.carry ? q : q.gte('due_at', from);
        },
        (first, last) => (ask.carry
            ? supabase.from('fleet_loans').select(LOAN_COLS).eq('organization_id', organizationId)
                .eq('source', 'issued').is('returned_at', null).lt('due_at', to)
                .order('due_at', { ascending: true }).order('id', { ascending: true }).range(first, last)
            : supabase.from('fleet_loans').select(LOAN_COLS).eq('organization_id', organizationId)
                .eq('source', 'issued').is('returned_at', null).lt('due_at', to).gte('due_at', from)
                .order('due_at', { ascending: true }).order('id', { ascending: true }).range(first, last)));
    if (loans.length === 0) return [];
    const hulls = await readHullsByIds(organizationId, loans.map((l) => l.user_ship_id));
    const manage = fleetManages(viewer);
    const out: WeekLoan[] = [];
    for (const loan of loans) {
        const row = hulls.get(loan.user_ship_id);
        const hull = row ? projectHull(row, viewer, { manage, clientRoleId: ask.clientRoleId }) : null;
        if (hull && loan.source === 'issued' && loan.returned_at === null) out.push({ hull, loan: loanViewOf(loan, ask.nowMs) });
    }
    return out;
}

// ── fleet_register: the shared register, the funnel and its exclusions ─────────────────────────────────────

export async function readRegister(organizationId: string, viewer: FleetOpViewer, nowMs = Date.now()): Promise<FleetRegisterView> {
    if (!organizationId) throw new Error('readRegister: organizationId is required');
    return registerView(organizationId, viewer, nowMs, null);
}

/** The unit filter's answer: the unit is not this org's (or none; ONE 404), restricted to its members, or the narrowed register. */
export type UnitRegisterAnswer = { kind: 'gone' } | { kind: 'restricted' } | { kind: 'ok'; view: FleetRegisterView };

/** The most members one unit filter reads (an exact read: past it the list is `unavailable`, never a part). */
export const UNIT_FILTER_MEMBERS_MAX = FLEET_READ_MAX;

/**
 * The register's list narrowed to the hulls of one unit's members, the set the unit page's Fleet tab summarises (a hull counts
 * by the member who holds it, as readMembersHulls reads it). The unit is asserted in the caller's org before anything is read
 * for it, and read only by who may read who is in it (the unit page's own rule, resolveUnitAccess: an outsider of a restricted
 * unit is refused). Every row still goes through projectHull for this viewer, and only the LIST narrows: the funnel and the
 * private counts stay the org's, so a private hull is never counted per unit (a unit of one would be per owner). The members are
 * read exactly; a read that fails leaves the list `unavailable`.
 */
export async function readUnitRegister(organizationId: string, viewer: FleetOpViewer, unitId: number, nowMs = Date.now()): Promise<UnitRegisterAnswer> {
    if (!organizationId) throw new Error('readUnitRegister: organizationId is required');
    if (!Number.isInteger(unitId) || unitId <= 0) return { kind: 'gone' };
    const { data: unit, error } = await supabase.from('units').select('id, name').eq('id', unitId).eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error("readUnitRegister: the unit couldn't be read");
    if (!unit) return { kind: 'gone' };
    try {
        const { access } = await resolveUnitAccess(unitId, viewer.id, organizationId);
        if (access === 'outsider') return { kind: 'restricted' };
    } catch (e) {
        if (e instanceof SecurityDenial) return { kind: 'gone' };
        throw e;
    }
    let owners: ReadonlySet<number> | 'unread';
    try {
        // Clients aside, by the system Client ROLE ID (one that cannot be placed fails closed): an org-owned hull a Client
        // registered passes ownerExcluded, so it is never listed under the unit by its registrant.
        const notClient = notClientFilter(await requireClientRoleId(organizationId));
        const members = await readExactly<{ id: number }>("the unit's members", UNIT_FILTER_MEMBERS_MAX,
            () => supabase.from('users').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('unit_id', unitId).is('deleted_at', null).or(notClient),
            (from, to) => supabase.from('users').select('id').eq('organization_id', organizationId).eq('unit_id', unitId).is('deleted_at', null).or(notClient)
                .order('id', { ascending: true }).range(from, to));
        owners = new Set(members.map((m) => m.id));
    } catch { owners = 'unread'; }
    const view = await registerView(organizationId, viewer, nowMs, owners);
    const named = unit as { id: number; name: string | null };
    view.unit = { id: named.id, name: named.name ?? '' };
    return { kind: 'ok', view };
}

/** The register; with `listOwners`, its list (and the ids booked now it carries) only the hulls those members hold. */
async function registerView(organizationId: string, viewer: FleetOpViewer, nowMs: number, listOwners: ReadonlySet<number> | 'unread' | null): Promise<FleetRegisterView> {
    const out: FleetRegisterView = { hulls: { status: 'unavailable' }, funnel: { status: 'unavailable' }, privateByCapability: { status: 'unavailable' } };
    const hullsRead = startRead(() => Promise.all([readOrgHulls(organizationId), requireClientRoleId(organizationId)]));
    // The funnel's held bookings and retired count are started beside the hulls and judged after them; when the hulls or the
    // Client role fail, what they sent is spent (the answer is the same: everything unavailable).
    const nowIso = new Date(nowMs).toISOString();
    const funnelReads = startRead(() => Promise.all([
        readBookings(organizationId, { hullIds: null, states: ['held'], endsAfter: nowIso, startsBefore: nowIso }),
        countExactly('the retired hulls', () => supabase.from('user_ships').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).or('archived_at.not.is.null,status.eq.Sold')),
    ]));
    let rows: HullRow[];
    let clientRoleId: number;
    try {
        [rows, clientRoleId] = await hullsRead;
    } catch { return out; }
    const manage = fleetManages(viewer);
    const counted = rows.filter((r) => !ownerExcluded(r, clientRoleId));
    const isPrivate = (r: HullRow) => !r.org_owned && hullFactsOf(r).claimLevel === 'private';
    const shared = counted.filter((r) => !isPrivate(r));
    const privates = counted.filter(isPrivate);
    const listed = listOwners === null ? counted : listOwners === 'unread' ? [] : counted.filter((r) => listOwners.has(r.user_id));
    const visible = listed.map((r) => projectHull(r, viewer, { manage, clientRoleId })).filter((h): h is FleetHull => h !== null).sort(byName);
    const meta: ListMeta = listMetaOf(visible, FLEET_READ_MAX);
    // The unit's members unread, the list is unavailable (never the org's list under the unit's name, never an empty one).
    out.hulls = listOwners === 'unread' ? { status: 'unavailable' } : { status: 'ok', rows: visible, hullsMeta: meta };
    const caps: Partial<Record<CapabilityGroup, number>> = {};
    for (const r of privates) { const c = capabilityOf(r.ship); caps[c] = (caps[c] ?? 0) + 1; }
    out.privateByCapability = { status: 'ok', counts: caps };
    try {
        const [held, archived] = await funnelReads;
        const bookedNow = new Set(held.map((b) => b.user_ship_id).filter((id): id is number => id !== null));
        const sound = (r: HullRow) => conditionOf(r) === 'flyable';
        const lent = lentOf;
        out.funnel = {
            status: 'ok',
            onPaper: counted.length,
            shared: shared.length,
            keptPrivate: privates.length,
            flyableNow: shared.filter((r) => sound(r) && !lent(r) && !bookedNow.has(r.id)).length,
            needWork: shared.filter((r) => !sound(r)).length,
            bookedNow: shared.filter((r) => bookedNow.has(r.id)).length,
            lent: shared.filter(lent).length,
            crewableTonight: 'not_assessed',
            exclusions: { archived, departedOrClient: rows.length - counted.length },
            // Only ids this viewer's list carries; a private hull's booking never leaves the server.
            bookedNowIds: visible.filter((h) => bookedNow.has(h.id)).map((h) => h.id),
        };
    } catch { /* the funnel is unavailable; the list still stands */ }
    return out;
}

// ── fleet_hull?id=: one hull's record ─────────────────────────────────────────────────────────────────────

/**
 * The record, or null for ONE 404: missing, another org's, private and not yours, archived and not yours (fleet staff
 * excepted), a departed member's hull for anyone but fleet staff, and any hull not the viewer's own for a viewer without
 * fleet:view.
 */
export async function readHullRecord(organizationId: string, viewer: FleetOpViewer, userShipId: number, cursor: { before: string; beforeId: number } | null, nowMs = Date.now()): Promise<FleetHullRecordView | null> {
    if (!organizationId) throw new Error('readHullRecord: organizationId is required');
    const row = await readHull(organizationId, userShipId);
    if (!row) return null;
    const manage = fleetManages(viewer);
    const clientRoleId = await requireClientRoleId(organizationId);
    // The open loan, and its borrower as the ladder admits one. A loan that could not be read admits no borrower (fail
    // closed: they get the ONE 404 unless they may open the hull anyway) and reads `unavailable`, never "none".
    let loan: LoanRow | null = null;
    let loanRead = true;
    try { loan = await readOpenLoan(organizationId, row.id); } catch { loanRead = false; }
    const borrower = loanRead ? await borrowerFactsOf(organizationId, loan, clientRoleId).catch(() => null) : null;
    const hull = projectHull(row, viewer, { manage, clientRoleId, allowExcludedForManage: true, borrower });
    if (!hull) return null;
    const borrowing = isHullBorrower({ ...hullFactsOf(row), borrower }, viewer);
    // The owner, a fleet viewer, or the open issued loan's borrower; a returned borrower is just a viewer again.
    if (!mayOpenHull(row, viewer, { clientRoleId, borrower })) return null;
    // A berth that could not be read is `unavailable`, never the null that means "Somewhere else".
    let berth: FleetHullRecordView['berth'] = { status: 'ok', berth: null };
    if (row.berth_id) {
        const { data, error } = await supabase.from('fleet_berths').select(`id, name, ${BERTH_SITE_EMBED}`).eq('id', row.berth_id).eq('organization_id', organizationId).maybeSingle();
        const b = data as { id: number; name: string; site?: unknown } | null;
        berth = error ? { status: 'unavailable' } : { status: 'ok', berth: b ? { id: b.id, name: b.name, site: berthSiteOf(b.site) } : null };
    }
    const own = new Set(hull.mine ? [row.id] : []);
    const committed: FleetBlock<{ rows: FleetBookingView[] }> = await readBookings(organizationId, { hullIds: [row.id], states: ['held', 'requested'], endsAfter: new Date(nowMs).toISOString() })
        .then(async (b) => ({ status: 'ok' as const, rows: await bookingViews(organizationId, b.filter(notLoanHold), viewer, own) }))
        .catch(() => ({ status: 'unavailable' as const }));
    const history: FleetHullRecordView['history'] = await readHullHistory(organizationId, row.id, cursor)
        .then(async (page) => {
            const refs = await operationRefsFor(organizationId, page.rows.map((r) => r.operation_id).filter((id): id is string => !!id), viewer);
            return {
                status: 'ok' as const,
                rows: page.rows.filter((r) => isHullEventKindSafe(r.kind)).map((r) => ({
                    id: r.id, kind: r.kind as never, fromLabel: r.from_label, toLabel: r.to_label, actorId: r.actor_id,
                    operation: r.operation_id ? (refs.get(r.operation_id) ?? { visible: false }) as OpRef : null, createdAt: r.created_at,
                })),
                next: page.next,
            };
        })
        .catch(() => ({ status: 'unavailable' as const }));
    const flownOn: FleetBlock<{ count: number }> = await countExactly('the operations a hull flew', () => supabase.from('fleet_hull_events')
        .select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).eq('user_ship_id', row.id).eq('kind', 'flown'))
        .then((count) => ({ status: 'ok' as const, count }))
        .catch(() => ({ status: 'unavailable' as const }));
    // In full to the owner, the borrower and fleet staff; "On loan" to anyone else who may open it.
    const full = hull.mine || borrowing || manage;
    const loanBlock: NonNullable<FleetHullRecordView['loan']> = !loanRead
        ? { status: 'unavailable' }
        : { status: 'ok', loan: loan === null ? null : (full ? loanViewOf(loan, nowMs, await partnersOf(organizationId, viewer, [loan])) : { onLoan: true }) };
    const [{ block: repair, row: repairRow }, claim] = await Promise.all([readOpenRepair(organizationId, row.id, viewer), readClaim(organizationId, row.id)]);
    // The repair as read decides Flyable, Private and Report damage (unread: none of them); the borrower as read.
    const more: HullCanMore = { repair: repair.status !== 'ok' ? 'unread' : repair.repair ? 'live' : 'none', borrower, raisedBy: repairRow?.raised_by ?? null };
    const can: FleetHullCan = loanRead
        ? hullCan(row, hull, viewer, manage, clientRoleId, loan, nowMs, more)
        // The loan unread: no loan act is offered (hidden, never a control the server would refuse), nor a claim change
        // on a hull at Loan out (the rung an issued loan locks).
        : unreadLoanCan(row, hullCan(row, hull, viewer, manage, clientRoleId, null, nowMs, more));
    // Behind every gate above; absent without qm:view or with Quartermaster off.
    const aboard = await readHullAboard(organizationId, row.id, viewer);
    // The holder's own job, by fleet_repairs' rule: absent for anyone else, who reads the band.
    const repairJob = await readHeldRepair(organizationId, viewer, { ...hullFactsOf(row), borrower }, repairRow, nowMs);
    return { hull, berth, committed, history, flownOn, loan: loanBlock, repair, claim, can, ...(repairJob ? { repairJob } : {}), ...(aboard ? { aboard } : {}) };
}

/**
 * The hull's live repair (one at most), as anyone who may open the hull reads it: the cost to all of them; the account
 * only to fleet:manage and finance:view (seesRepairMoney), its name read in this org (null: could not be read). `row` is
 * the repair as read, for the server's own rules (who raised it, who holds it); it is never sent.
 */
async function readOpenRepair(organizationId: string, userShipId: number, viewer: FleetOpViewer): Promise<{ block: NonNullable<FleetHullRecordView['repair']>; row: RepairRow | null }> {
    try {
        const { data, error } = await supabase.from('fleet_repairs').select(REPAIR_COLS)
            .eq('organization_id', organizationId).eq('user_ship_id', userShipId).in('state', ['open', 'in_hand']).maybeSingle();
        if (error) throw error;
        const r = data as unknown as RepairRow | null;
        if (!r) return { block: { status: 'ok', repair: null }, row: null };
        const repair: FleetRepairBrief = {
            id: r.id, state: r.state as FleetRepairBrief['state'], raisedAt: r.raised_at, report: r.report, fault: r.fault, estimate: r.estimate, cost: r.cost, readyBy: r.ready_by, version: r.version,
        };
        if (seesRepairMoney(viewer)) {
            const names = r.account_id === null ? null : await readAccountNames(organizationId, [r.account_id]).catch(() => null);
            repair.account = r.account_id === null ? null : { id: r.account_id, name: names?.get(r.account_id)?.name ?? null };
        }
        return { block: { status: 'ok', repair }, row: r };
    } catch { return { block: { status: 'unavailable' }, row: null }; }
}

/** A destroyed hull's open claim (user_ships' claim columns), read on its own so the hull read carries no new column. */
async function readClaim(organizationId: string, userShipId: number): Promise<NonNullable<FleetHullRecordView['claim']>> {
    try {
        const { data, error } = await supabase.from('user_ships').select('insurance_opened_at, insurance_due_at')
            .eq('organization_id', organizationId).eq('id', userShipId).maybeSingle();
        if (error) throw error;
        const c = data as { insurance_opened_at: string | null; insurance_due_at: string | null } | null;
        return { status: 'ok', claim: c?.insurance_opened_at ? { openedAt: c.insurance_opened_at, dueAt: c.insurance_due_at } : null };
    } catch { return { status: 'unavailable' }; }
}

/**
 * What this viewer may do to one hull: the record's `can`, and (four of its flags) each My hangar row's. The dispatcher
 * gates the owner's writes (set_claim_level, update_hull, set_condition, move_berth, set_cover, set_markers, retire_hull,
 * book) on fleet:manage_own (api/services.ts). A flag never offers a control the dispatcher would answer with a 403: a
 * role holding fleet:manage without fleet:manage_own sees none of them.
 */
export function hullCan(row: HullRow, hull: FleetHull, viewer: FleetOpViewer, manage: boolean, clientRoleId: number, loan: LoanRow | null = null, nowMs = Date.now(), more: HullCanMore = {}): FleetHullRecordView['can'] {
    const facts = hullFactsOf(row);
    const live = !facts.archived;
    const memberHull = !facts.orgOwned;
    const ownGate = permissionSatisfied(viewer.permissions ?? [], 'fleet:manage_own');
    // Reading 18: an open issued loan locks every rung below Loan out, where a lent hull already sits (RUNG_ON_LOAN).
    const setClaim = live && ownGate && maySetClaim(facts, viewer) && loan?.source !== 'issued';
    const reportOrMove = live && ownGate && mayReportOrMove(facts, viewer, manage);
    // Only with the live repair read and none standing (setCondition's and setClaimLevel's REPAIR_OPEN, the raise's
    // one live job a hull); a Destroyed hull is not raised on (HULL_DESTROYED).
    const noRepair = (more.repair ?? 'unread') === 'none';
    return {
        setClaim,
        edit: live && ownGate && mayEditAsOwner(facts, viewer, manage),
        reportOrMove,
        markFlyable: reportOrMove && noRepair,
        setPrivate: setClaim && noRepair,
        raiseRepair: live && ownGate && noRepair && conditionOf(row) !== 'destroyed' && mayRaiseRepair({ ...facts, borrower: more.borrower ?? null }, viewer, manage),
        // withdrawRepair's own rule, over the repair as read (unread or none: hidden).
        withdrawRepair: live && ownGate && more.repair === 'live' && mayWithdrawRepair({ ...facts, borrower: more.borrower ?? null }, viewer, manage, more.raisedBy ?? null),
        retire: live && ownGate && (mayEditAsOwner(facts, viewer, manage) || (manage && memberHull && ownerExcluded(row, clientRoleId))),
        requestBooking: live && manage && memberHull && !hull.mine && REQUESTABLE_LEVELS.includes(facts.claimLevel),
        askClaim: live && manage && memberHull && !hull.mine && facts.claimLevel === 'visible',
        book: live && ownGate && (hull.mine || (facts.orgOwned && manage)),
        // The both-permissions rule. Every loan act is mapped to fleet:manage_own, so the owner (who holds it) or a
        // fleet:manage holder who ALSO holds manage_own; a borrower tends nothing.
        lend: live && ownGate && loan === null && !lentOf(row) && mayLend(facts, viewer, manage) === 'ok'
            && (LENDABLE_CONDITIONS as readonly string[]).includes(conditionOf(row)),
        ...loanCan(row, viewer, manage, loan, nowMs),
    };
}

/**
 * What hullCan reads beyond the hull and its loan. `repair`: the hull's live repair, as read ('unread', the default,
 * withholds every flag that turns on it); `borrower`: the open issued loan's borrower, as the record read it;
 * `raisedBy`: who raised that repair (never sent).
 */
export interface HullCanMore { repair?: 'none' | 'live' | 'unread'; borrower?: HullFacts['borrower']; raisedBy?: number | null }

/** With its loan unread, a hull at Loan out may be on an issued loan, which locks every rung: no claim change is offered. */
const atLoanOut = (row: HullRow): boolean => hullFactsOf(row).claimLevel === 'loanable';
const unreadLoanCan = (row: HullRow, can: FleetHullCan): FleetHullCan => ({ ...can, lend: false, setClaim: can.setClaim && !atLoanOut(row), setPrivate: !!can.setPrivate && !atLoanOut(row) });

/** The open loan's own acts for this viewer (the record's `can` and each row of fleet_loans): the owner or staff, manage_own held. */
export function loanCan(row: HullRow, viewer: FleetOpViewer, manage: boolean, loan: LoanRow | null, nowMs = Date.now()): Pick<FleetHullCan, 'returnLoan' | 'extendLoan' | 'nudgeLoan' | 'nameBorrower'> {
    const facts = hullFactsOf(row);
    const tend = !facts.archived && loan !== null && loan.returned_at === null
        && permissionSatisfied(viewer.permissions ?? [], 'fleet:manage_own') && mayTendLoan(facts, viewer, manage);
    if (!tend || loan === null) return { returnLoan: false, extendLoan: false, nudgeLoan: false, nameBorrower: false };
    return {
        returnLoan: true,
        extendLoan: loan.due_at !== null && loan.extended_count < LOAN_EXTENSIONS_MAX,
        nudgeLoan: loan.borrower_user_id !== null && (loan.nudged_at === null || nowMs - Date.parse(loan.nudged_at) >= DAY_MS),
        nameBorrower: loan.source === 'unrecorded' && loan.borrower_user_id === null && loan.borrower_org_id === null,
    };
}

const DAY_MS = 86_400_000;

/**
 * A loan as its owner, its borrower and fleet staff read it. `partners` (lib/db/alliances/hullLoans.ts loanPartnersOf):
 * a partner withheld from the reader is PARTNER_WITHHELD_LABEL with no flyer, as is any partner loan read without
 * asking; else its label, and its named flyer as the guest label only, never their id or name.
 */
export function loanViewOf(l: LoanRow, nowMs: number, partners?: LoanPartners): FleetLoanView {
    const overdue = loanStateOf(l, nowMs) === 'overdue';
    const shown = l.borrower_org_id !== null && partners !== undefined && !partners.withheld.has(l.borrower_org_id.toLowerCase());
    return {
        id: l.id,
        userShipId: l.user_ship_id,
        source: l.source,
        borrowerId: l.borrower_user_id,
        borrowerLabel: l.borrower_org_id === null ? null : shown ? l.borrower_label : PARTNER_WITHHELD_LABEL,
        guest: shown ? (partners?.guests.get(l.id) ?? null) : null,
        lentById: l.issued_by,
        issuedAt: l.issued_at,
        dueAt: l.due_at,
        conditionOut: l.condition_out,
        note: l.handover_note,
        extendedCount: l.extended_count,
        nudgedAt: l.nudged_at,
        state: overdue ? 'overdue' : 'out',
        daysOverdue: overdue && l.due_at !== null ? Math.max(0, Math.floor((nowMs - Date.parse(l.due_at)) / DAY_MS)) : 0,
    };
}

// ── fleet_loans: the officers' list ─────────────────────────────────────────────────

/** Loans one read of fleet_loans holds (open, or returned in the last 30 days); past it the block is unavailable. */
export const LOANS_READ_MAX = 1000;
export const LOANS_RETURNED_DAYS = 30;

/**
 * Open loans, overdue first then due soonest (a carried loan with no due date last), with exact counts of every open loan
 * and of the overdue; the loans returned in the last 30 days, newest first. Each hull through projectHull for THIS viewer:
 * a loan on a hull they may not see (a carried loan on a private hull, a departed member's) is counted in `withheld`,
 * never named. No ListMeta: the projection is not SQL. Strict reads: a block that fails is `unavailable`.
 */
export async function readLoans(organizationId: string, viewer: FleetOpViewer, nowMs = Date.now()): Promise<FleetLoansView> {
    if (!organizationId) throw new Error('readLoans: organizationId is required');
    const out: FleetLoansView = { open: { status: 'unavailable' }, returned: { status: 'unavailable' } };
    let clientRoleId: number;
    try { clientRoleId = await requireClientRoleId(organizationId); } catch { return out; }
    const manage = fleetManages(viewer);
    try {
        const open = await readExactly<LoanRow>('the open loans', LOANS_READ_MAX,
            () => supabase.from('fleet_loans').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).is('returned_at', null),
            (from, to) => supabase.from('fleet_loans').select(LOAN_COLS).eq('organization_id', organizationId).is('returned_at', null)
                .order('id', { ascending: true }).range(from, to));
        const hulls = await readHullsByIds(organizationId, open.map((l) => l.user_ship_id));
        const partners = await partnersOf(organizationId, viewer, open);
        const rows: FleetLoanListRow[] = [];
        let withheld = 0;
        for (const loan of open) {
            const row = hulls.get(loan.user_ship_id);
            const hull = row ? projectHull(row, viewer, { manage, clientRoleId }) : null;
            if (!row || !hull) { withheld++; continue; }
            rows.push({ hull, loan: loanViewOf(loan, nowMs, partners), can: loanCan(row, viewer, manage, loan, nowMs) });
        }
        const due = (r: FleetLoanListRow) => (r.loan.dueAt === null ? Number.POSITIVE_INFINITY : Date.parse(r.loan.dueAt));
        rows.sort((a, b) => Number(b.loan.state === 'overdue') - Number(a.loan.state === 'overdue') || due(a) - due(b) || a.hull.id - b.hull.id);
        out.open = {
            status: 'ok', rows, withheld,
            counts: { out: open.length, overdue: open.filter((l) => loanStateOf(l, nowMs) === 'overdue').length },
        };
    } catch { /* unavailable */ }
    try {
        const since = new Date(nowMs - LOANS_RETURNED_DAYS * DAY_MS).toISOString();
        const back = await readExactly<LoanRow>('the returned loans', LOANS_READ_MAX,
            () => supabase.from('fleet_loans').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).gte('returned_at', since),
            (from, to) => supabase.from('fleet_loans').select(LOAN_COLS).eq('organization_id', organizationId).gte('returned_at', since)
                .order('returned_at', { ascending: false }).order('id', { ascending: true }).range(from, to));
        const hulls = await readHullsByIds(organizationId, back.map((l) => l.user_ship_id));
        const partners = await partnersOf(organizationId, viewer, back);
        const rows: Extract<FleetLoansView['returned'], { status: 'ok' }>['rows'] = [];
        let withheld = 0;
        for (const loan of back) {
            const row = hulls.get(loan.user_ship_id);
            const hull = row ? projectHull(row, viewer, { manage, clientRoleId }) : null;
            if (!row || !hull) { withheld++; continue; }
            rows.push({ hull, loan: { ...loanViewOf(loan, nowMs, partners), returnedAt: loan.returned_at as string, returnedById: loan.returned_by, outcome: loan.return_outcome ?? 'as_left' } });
        }
        out.returned = { status: 'ok', rows, withheld };
    } catch { /* unavailable */ }
    return out;
}

// ── fleet_groups: the tree, placements projected ──────────────────────────────────────────────────────────

const GROUP_READ_MAX = 1000;
const PLACEMENT_READ_MAX = 10_000;

export async function readGroups(organizationId: string, viewer: FleetOpViewer): Promise<FleetGroupsView> {
    if (!organizationId) throw new Error('readGroups: organizationId is required');
    const out: FleetGroupsView = { groups: { status: 'unavailable' }, unplaced: { status: 'unavailable' } };
    try {
        const [groupRes, rows, clientRoleId] = await Promise.all([
            supabase.from('fleet_groups').select(FLEET_GROUP_COLS).eq('organization_id', organizationId)
                .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(GROUP_READ_MAX),
            readOrgHulls(organizationId),
            requireClientRoleId(organizationId),
        ]);
        if (groupRes.error) throw groupRes.error;
        const groupRows = (groupRes.data ?? []) as unknown as Array<{ id: number; name: string; type: string | null; parent_id: number | null; commander_id: number | null; description: string | null; icon: string | null; sort_order: number | null }>;
        if (groupRows.length >= GROUP_READ_MAX) throw new Error('more fleet groups than one read holds');
        const placements: Array<{ id: number; fleet_group_id: number; user_ship_id: number }> = [];
        for (const chunk of chunksOf(groupRows.map((g) => g.id))) {
            placements.push(...await readExactly<{ id: number; fleet_group_id: number; user_ship_id: number }>('the fleet group placements', PLACEMENT_READ_MAX,
                () => supabase.from('fleet_group_ships').select('id', { count: 'exact', head: true }).in('fleet_group_id', chunk),
                (from, to) => supabase.from('fleet_group_ships').select('id, fleet_group_id, user_ship_id').in('fleet_group_id', chunk)
                    .order('fleet_group_id', { ascending: true }).order('sort_order', { ascending: true }).order('id', { ascending: true }).range(from, to)));
        }
        const manage = fleetManages(viewer);
        const hulls = new Map(rows.filter((r) => !ownerExcluded(r, clientRoleId)).map((r) => [r.id, r] as const));
        const placed = new Set<number>();
        const views: FleetGroupView[] = groupRows.map((g) => {
            const mine = placements.filter((p) => p.fleet_group_id === g.id);
            const shown: FleetGroupView['hulls'] = [];
            let withheld = 0;
            for (const p of mine) {
                const row = hulls.get(p.user_ship_id);
                if (!row) continue; // retired, gone, or a departed member's: out of every count
                placed.add(row.id);
                // A private hull is a withheld line for EVERY viewer, its owner too: never a named row in the org's
                // structure (the register's rule, listedHulls), so a group's "x of y clear" and FLYABLE NOW agree.
                if (!row.org_owned && claimOf(row.claim_level) === 'private') { withheld++; continue; }
                const hull = projectHull(row, viewer, { manage, clientRoleId });
                if (hull) shown.push({ assignmentId: p.id, hull }); else withheld++;
            }
            return {
                id: g.id, name: g.name, type: g.type ?? 'Custom', parentId: g.parent_id ?? null, commanderId: g.commander_id ?? null,
                description: g.description ?? null, icon: g.icon ?? null, sortOrder: g.sort_order ?? 0, hulls: shown, withheld,
            };
        });
        out.groups = { status: 'ok', rows: views };
        out.unplaced = { status: 'ok', count: [...hulls.values()].filter((r) => (r.org_owned || r.claim_level !== 'private') && !placed.has(r.id)).length };
    } catch { /* both unavailable */ }
    return out;
}

// ── fleet_catalog: MyRSI's catalogue ──────────────────────────────────────────────────────────────

export const CATALOG_READ_MAX = 1000;

export async function readCatalog(): Promise<FleetBlock<{ rows: FleetHullModel[]; catalogMeta: ListMeta }>> {
    try {
        const { data, error } = await supabase.from('platform_ships')
            .select('id, name, manufacturer, role, career, size, crew_min, crew_max, cargo_capacity, image_url')
            .order('manufacturer', { ascending: true }).order('name', { ascending: true }).order('id', { ascending: true })
            .limit(CATALOG_READ_MAX);
        if (error) throw error;
        const rows = ((data ?? []) as Array<{ id: number; name: string; manufacturer: string; role: string | null; career: string | null; size: string | null; crew_min: number | null; crew_max: number | null; cargo_capacity: number | null; image_url: string | null }>)
            .map((s) => ({ id: s.id, name: s.name, manufacturer: s.manufacturer, role: s.role, career: s.career, size: s.size, crewMin: s.crew_min, crewMax: s.crew_max, cargoCapacity: s.cargo_capacity, imageUrl: s.image_url }));
        return { status: 'ok', rows, catalogMeta: listMetaOf(rows, CATALOG_READ_MAX) };
    } catch {
        return { status: 'unavailable' };
    }
}
