/**
 * A member gone, from Fleet.
 *
 * fleetMemberGone, from every site marketplaceMemberGone is called from. Each site runs it after the member has left,
 * best-effort (logged; the leaving stands).
 *   1. A departing BORROWER: their open loans stay open (the hull is still out, its hold and marker stand) and each
 *      hull's owner is told once, of all their hulls that member holds (fleet staff for an org-owned hull, which they
 *      may name; an owner who is gone too is told nothing). The owed `fleet_loan_due` row, if the clock wrote one, stays
 *      with its owner: the return is still theirs to record.
 *   2. A departing OWNER: their loans, holds and Lent out markers stay (cancelHullBookings never ends a loan's hold), and
 *      each open `fleet_loan_due` row of theirs is closed (`system:member_left`) and owed again to fleet staff, never
 *      naming the hull, unless it is a Private hull staff cannot open: then it is owed to nobody (fleetNotices.ts
 *      reoweLoanDueToStaff). A second call re-owes nothing. `reowed` counts the rows owed to staff.
 *   3. A departing ASSIGNEE: each repair job in their hands goes back to open (nobody's; the hull from In repair to
 *      Needs work) and the staff row is owed again, the raiser left out, on a hull staff may open (fleetRepairs.ts
 *      returnGoneAssigneeRepairs). `repairsReowed` counts them.
 * Diagram presence joins here in its slice. Every step runs even if another failed; a failure is thrown at the end so
 * the caller logs it.
 */
import { supabase } from './common.js';
import { readExactly } from './exactReads.js';
import { readHullsByIds, readMemberHulls, readOpenLoansOf, clientRoleIdOf, ownerExcluded, FLEET_READ_MAX } from './fleetFilters.js';
import { notifyBorrowerGone, reoweLoanDueToStaff, hullLabelOf } from './fleetNotices.js';
import { returnGoneAssigneeRepairs } from './fleetRepairs.js';
import { log as baseLog } from '../log.js';

const log = baseLog.child({ module: 'db.fleetGone' });

export interface FleetGoneResult { ownersTold: number; reowed: number; repairsReowed: number }

/** Step 1: the owners of the hulls a departing member still holds on loan, each told once. Answers how many were told. */
async function tellOwnersOfBorrowedHulls(organizationId: string, memberId: number): Promise<number> {
    const loans = await readExactly<{ id: string; user_ship_id: number }>("the member's borrowed hulls", FLEET_READ_MAX,
        () => supabase.from('fleet_loans').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('borrower_user_id', memberId).is('returned_at', null),
        (from, to) => supabase.from('fleet_loans').select('id, user_ship_id')
            .eq('organization_id', organizationId).eq('borrower_user_id', memberId).is('returned_at', null)
            .order('id', { ascending: true }).range(from, to));
    if (loans.length === 0) return 0;
    const [hulls, clientRoleId] = await Promise.all([readHullsByIds(organizationId, loans.map((l) => l.user_ship_id)), clientRoleIdOf(organizationId)]);
    if (clientRoleId === null) throw new Error("the org's Client role could not be placed");
    const staff: Array<{ userShipId: number; hullLabel: string }> = [];
    const byOwner = new Map<number, Array<{ userShipId: number; hullLabel: string }>>();
    for (const row of hulls.values()) {
        const hull = { userShipId: row.id, hullLabel: hullLabelOf(row) };
        if (row.org_owned) { staff.push(hull); continue; }
        if (ownerExcluded(row, clientRoleId)) continue;
        byOwner.set(row.user_id, [...(byOwner.get(row.user_id) ?? []), hull]);
    }
    for (const [ownerId, owned] of byOwner) await notifyBorrowerGone(organizationId, { to: { users: [ownerId] }, hulls: owned });
    if (staff.length > 0) await notifyBorrowerGone(organizationId, { to: { permission: 'fleet:manage' }, hulls: staff });
    return byOwner.size + (staff.length > 0 ? 1 : 0);
}

/** Step 2: each open loan of a departing owner's hulls: their owed row closed and owed again to fleet staff. */
async function reoweOwnersLoanDue(organizationId: string, memberId: number): Promise<number> {
    const hulls = await readMemberHulls(organizationId, memberId);
    if (hulls.length === 0) return 0;
    const open = await readOpenLoansOf(organizationId, hulls.map((h) => h.id));
    let reowed = 0;
    for (const loan of open.values()) {
        if (await reoweLoanDueToStaff(organizationId, { loanId: loan.id, userShipId: loan.user_ship_id, ownerId: memberId })) reowed++;
    }
    return reowed;
}

export async function fleetMemberGone(organizationId: string, memberId: number): Promise<FleetGoneResult> {
    if (!organizationId) throw new Error('fleetMemberGone: organizationId is required');
    const result: FleetGoneResult = { ownersTold: 0, reowed: 0, repairsReowed: 0 };
    let failure: unknown = null;
    try { result.ownersTold = await tellOwnersOfBorrowedHulls(organizationId, memberId); } catch (e) {
        failure = e;
        log.warn('fleet: the owners of a gone borrower were not told', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
    try { result.reowed = await reoweOwnersLoanDue(organizationId, memberId); } catch (e) {
        failure ??= e;
        log.warn("fleet: a gone owner's loan work was not re-owed", { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
    // 3. the repair jobs in their hands go back to open, the staff row owed again (fleetRepairs.ts).
    try { result.repairsReowed = await returnGoneAssigneeRepairs(organizationId, memberId); } catch (e) {
        failure ??= e;
        log.warn("fleet: a gone assignee's repairs were not returned", { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
    if (failure) throw failure instanceof Error ? failure : new Error('fleetMemberGone failed');
    return result;
}

// ── A partner org leaving the platform ──────────────────────────────────────────────────────────────

export interface FleetOrgGoneResult { loans: number; lenders: number; ownersTold: number; lentToPartners: number }

const ORG_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORG_GONE_PAGE = 500;
const ORG_GONE_MAX_PAGES = 40;

/**
 * fleetOrgGone, from deleteOrganization (lib/db/system.ts) before the cascade, beside allianceOrgGone: every open loan any
 * org holds with the departing org as its borrower stays open, as a gone member's does (the hull is still out; its hold,
 * marker and the owner's owed return stand; a partner org is an id, never a key, so the loan survives the org), and each
 * lending org's owners are told once of all their hulls it held (fleet staff for org-owned hulls). The flyer goes with
 * the org's members (039's key, SET NULL). Never throws: the delete goes ahead (logged). A deliberate cross-tenant read,
 * keyed on the departing org's id alone; each lender's hulls are then read in that lender's own org.
 * First, the departing org's OWN open loans to an ally end with it (039: fleet_loans cascades with its lender): each
 * borrowing org is told before the cascade (alliance_hull_loan `ended`, tellPartnerLoan: its alliance officers and the
 * flyer they named, generic words, read in the departing org). A failed read tells nobody there (logged); the rest runs.
 */
export async function fleetOrgGone(departingOrgId: string): Promise<FleetOrgGoneResult> {
    const result: FleetOrgGoneResult = { loans: 0, lenders: 0, ownersTold: 0, lentToPartners: 0 };
    if (typeof departingOrgId !== 'string' || !ORG_ID_RE.test(departingOrgId)) {
        log.error('fleet org sweep: not an org id; nothing swept');
        return result;
    }
    const gone = departingOrgId.toLowerCase();
    try {
        const ended: string[] = [];
        let cursor: string | null = null;
        for (let page = 0; ; page++) {
            if (page >= ORG_GONE_MAX_PAGES) throw new Error('fleetOrgGone: the lent loan listing did not end');
            let q = supabase.from('fleet_loans').select('id, borrower_org_id').eq('organization_id', gone)
                .not('borrower_org_id', 'is', null).is('returned_at', null);
            if (cursor !== null) q = q.gt('id', cursor);
            const { data, error } = await q.order('id', { ascending: true }).limit(ORG_GONE_PAGE);
            if (error) throw error;
            const rows = (data ?? []) as Array<{ id: string; borrower_org_id: string | null }>;
            if (rows.length === 0) break;
            for (const r of rows) if (r.borrower_org_id !== null && r.borrower_org_id.toLowerCase() !== gone) ended.push(r.id);
            cursor = rows[rows.length - 1].id;
        }
        const { tellPartnerLoan } = await import('./fleetNotices.js');
        for (const loanId of ended) await tellPartnerLoan(gone, loanId, 'ended');
        result.lentToPartners = ended.length;
    } catch (e) {
        log.error('fleet org sweep: the loans it lent to allies could not be read; nobody there told', { organizationId: gone, kind: e instanceof Error ? e.name : typeof e });
    }
    const byLender = new Map<string, number[]>();
    try {
        let cursor: string | null = null;
        for (let page = 0; ; page++) {
            if (page >= ORG_GONE_MAX_PAGES) throw new Error('fleetOrgGone: the loan listing did not end');
            let q = supabase.from('fleet_loans').select('id, organization_id, user_ship_id').eq('borrower_org_id', gone).is('returned_at', null);
            if (cursor !== null) q = q.gt('id', cursor);
            const { data, error } = await q.order('id', { ascending: true }).limit(ORG_GONE_PAGE);
            if (error) throw error;
            const rows = (data ?? []) as Array<{ id: string; organization_id: string; user_ship_id: number }>;
            if (rows.length === 0) break;
            for (const r of rows) byLender.set(r.organization_id, [...(byLender.get(r.organization_id) ?? []), r.user_ship_id]);
            result.loans += rows.length;
            cursor = rows[rows.length - 1].id;
        }
    } catch (e) {
        log.error('fleet org sweep: the loans to the departing org could not be read', { organizationId: gone, kind: e instanceof Error ? e.name : typeof e });
        return result;
    }
    result.lenders = byLender.size;
    const { notifyBorrowerOrgGone } = await import('./fleetNotices.js');
    for (const [lender, shipIds] of byLender) {
        if (lender === gone) continue;
        try {
            const [hulls, clientRoleId] = await Promise.all([readHullsByIds(lender, shipIds), clientRoleIdOf(lender)]);
            if (clientRoleId === null) throw new Error("the lender's Client role could not be placed");
            const staff: Array<{ userShipId: number; hullLabel: string }> = [];
            const byOwner = new Map<number, Array<{ userShipId: number; hullLabel: string }>>();
            for (const row of hulls.values()) {
                const hull = { userShipId: row.id, hullLabel: hullLabelOf(row) };
                if (row.org_owned) { staff.push(hull); continue; }
                if (ownerExcluded(row, clientRoleId)) continue;
                byOwner.set(row.user_id, [...(byOwner.get(row.user_id) ?? []), hull]);
            }
            for (const [ownerId, owned] of byOwner) await notifyBorrowerOrgGone(lender, { to: { users: [ownerId] }, hulls: owned });
            if (staff.length > 0) await notifyBorrowerOrgGone(lender, { to: { permission: 'fleet:manage' }, hulls: staff });
            result.ownersTold += byOwner.size + (staff.length > 0 ? 1 : 0);
        } catch (e) {
            log.warn('fleet org sweep: a lender was not told its borrowing org left', { organizationId: lender, kind: e instanceof Error ? e.name : typeof e });
        }
    }
    return result;
}
