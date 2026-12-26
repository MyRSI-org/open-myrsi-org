// The fleet_clock job: booking requests nobody answered, and cover running out.
//
// Every five minutes (lib/cronJobs.ts `fleet_clock`, run under the scheduler's lease in server.ts). The lease FAILS OPEN, so two
// replicas can run one tick: every transition is a claim-first conditional UPDATE, and only the rows THIS run flipped
// are resolved, told and logged — a second replica's identical UPDATE matches nothing and tells nobody.
//
//   1. Requests: up to FLEET_CLOCK_BATCH open requests past their `requested_until`, oldest first, are claimed
//      `lapsed` (WHERE state = 'requested' AND requested_until <= now). Each one's owed answer resolves
//      `system:expired` and the officer who asked is told. Lapsing decides nothing for an org, so it runs for
//      every org (the comms_lapse reasoning).
//   2. Cover: a hull's cover is told TWICE, then never — at COVER_WARN_DAYS out (cover_told 0 → 1) and on the day
//      (→ 2). The claim is the conditional UPDATE on cover_told; any cover change resets it (fleetRegister setCover).
//      Only for orgs with Fleet ON (read uncached), not suspended, not locked over their member cap (the Government
//      clock's gate, sweeps/orgGate.ts gateVerdict) — an org whose facts cannot be read is not told (fail closed), and
//      nothing of its is claimed, so its notices wait for a tick that can. Only those orgs' rows are read (an org that
//      may not be told never crowds the batch), and an org whose Client role cannot be placed is not claimed either.
//      A lapse long past (more than a day) is
//      claimed silently: the day it lapsed has gone, and a late "lapses today" would be untrue.
//      The owner is told; for an org-owned hull, fleet staff (fleet:manage). A departed member's or a Client's hull is
//      claimed and told to nobody.
//   4. Loans due: open loans past their due date with nobody told (overdue_told 0 → 1). The borrower is told
//      (fleet_loan_overdue, pushed) while a live member off the Client role; the owner is OWED the return
//      (fleet_loan_due, fleetNotices.ts oweLoanDueToOwner, with every resolve path; the owner read again after the
//      write, so one who left meanwhile has it moved to staff), fleet staff instead for an org-owned hull or an owner
//      gone (never naming a member's hull to them), and nobody for a gone owner's Private hull (the ONE 404 to
//      staff).
//   5. Day three: overdue_told 1 → 2 once the due date is three days gone: fleet staff told once, the owner left out;
//      a member's Private hull is claimed and told to nobody. Only rows something was sent for count as told.
//   6. Claims: a live destroyed hull whose claim timer has run out goes back Flyable, the claim columns NULL, its status
//      mirrored from its markers (the ids grouped by lent_out and in_storage, each group claimed under the same guard,
//      fleetInsurance.ts settleClaimsBy), a "Claim settled" line, the owner told (fleet staff for an org-owned hull; an
//      owner gone, nobody), one fleet_update { userShipId } each.
//      Halves 4 to 6 run only for the orgs the cover may tell (Fleet on, not suspended, not locked: gateVerdict), read
//      only those orgs' rows, oldest first, FLEET_CLOCK_BATCH at a time (a tick that meets more leaves the rest to the
//      next, so a backlog past PostgREST's 1,000 is told across ticks, each row once), and an org whose Client role or
//      hulls cannot be read has nothing of its claimed. Every transition is claim-first by the id list under the
//      state guard; only the rows that come back are told.
//   Half 7, diagrams: a live diagram attached to an operation of a gated org starting within 7 days, not told in the last
//   day, is assessed on the true facts (fleetDiagramReads.ts assessDiagram); one that can no longer be flown as drawn is
//   claimed by stamping unachievable_told_at under the same guard, and only the claims that come back are told: its author
//   and each affected group's commander, each a live member off the Client role, holding fleet:view and admitted by the
//   operation's projection (fleet_diagram_unachievable, bell). The operations are read by keyset pages under 1,000, so a
//   horizon past PostgREST's cut is read whole. Presence claims a day old go, pruned on the first tick of each UTC hour
//   (DIAGRAM_PRESENCE_PRUNE_BACKSTOP, marked run only once the delete answered).
//   7. One sweep-log count line per org and outcome — never a hull id or a name.
// The idle halves: one user_ships probe ORs the due predicates of the two cover stages and the claims (coverDueTerm,
// claimDueTerm), one fleet_loans probe the two loan stages (loanDueTerm), each `limit 1`. A probe that finds nothing skips
// its halves (each would have found nothing and claimed nothing); a hit or an error runs every half as before, each with its
// own read. tests/fleetClockProbeParity.test.ts holds each term to the read of the half it stands for. Nothing here throws;
// each half is independent.

import { supabase, broadcastToOrg } from '../common.js';
import { chunksOf } from '../exactReads.js';
import { listModuleOrgs } from './orgGate.js';
import { recordSweepActions } from './log.js';
import {
    resolveBookingRequest, notifyRequestOutcome, notifyCoverLapse, hullLabelOf, notifyBorrower, oweLoanDue, oweLoanDueToOwner,
    notifyLoanOverdueStaff, notifyClaimSettled,
} from '../fleetNotices.js';
import { settleClaimsBy, recordClaimLine } from '../fleetInsurance.js';
import { notifyDiagramUnachievable } from '../fleetNotices.js';
import { assessDiagram, windowOf } from '../fleetDiagramReads.js';
import { memberSeesOperation } from '../opPhase.js';
import { userHoldsPermission } from '../permissionHolders.js';
import { isModuleOn } from '../common.js';
import { DIAGRAM_NOTICE_EVERY_MS, DIAGRAM_NOTICE_HORIZON_DAYS, DIAGRAM_PRESENCE_PRUNE_MS } from '../../fleet/diagrams.js';
import type { HydratedOperation } from '../../../types.js';
import { clientRoleIdOf, readHullsByIds, ownerExcluded, reachableByOthers, borrowerMayOpen, type HullRow } from '../fleetFilters.js';
import { COVER_WARN_DAYS } from '../../fleet/condition.js';
import { LOAN_STAFF_STAGE_DAYS } from '../../fleet/loans.js';
import { applyMinuteDue, minuteDueLogic, unknownMinuteDue, type MinuteDueAnswer } from './minuteDue.js';
import { fleetRequestLapseDue, fleetCoverDue, fleetClaimDue, fleetLoanDue, operationsAheadDue } from './fiveMinuteDue.js';
import { log as baseLog } from '../../log.js';
import { createBackstop, type Backstop } from '../../cronBackstop.js';
import type { SweepLogEntry, SweepOutcome } from '../../sweeps.js';

const log = baseLog.child({ module: 'db.sweeps.fleet' });

/** Rows claimed per half per tick (the next tick takes the rest). */
export const FLEET_CLOCK_BATCH = 500;
const JOB = 'fleet_clock';

export interface FleetClockResult {
    lapsed: number;
    resolved: number;
    coverTold: number;
    coverClaimedSilently: number;
    /** Loans told overdue (half 4), told to staff on day three (half 5), claims settled by their timer (half 6). */
    loansOverdue: number;
    loansStaffTold: number;
    claimsSettled: number;
    /** Diagrams told they can no longer be flown as drawn (half 7), and presence claims pruned. */
    diagramsTold?: number;
    presencePruned?: number;
    logged: number;
    failed: boolean;
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The cover stage's due rows (coverPass's read), as one logic-tree member for the idle probe (fiveMinuteDue.ts fleetCoverDue). */
export function coverDueTerm(stage: 'soon' | 'today', nowMs: number): string {
    return minuteDueLogic([fleetCoverDue(stage, nowMs)]);
}

/** The claims whose timer ran out (claimHalf's read), as one logic-tree member for the idle probe (fiveMinuteDue.ts fleetClaimDue). */
export function claimDueTerm(nowMs: number): string {
    return minuteDueLogic([fleetClaimDue(nowMs)]);
}

/** The loan stage's due rows (loanStage's read), as one logic-tree member for the idle probe (fiveMinuteDue.ts fleetLoanDue). */
export function loanDueTerm(stage: 'due' | 'staff', nowMs: number): string {
    return minuteDueLogic([fleetLoanDue(stage, nowMs)]);
}

/**
 * Whether any of a table's halves may have work: one `limit 1` read of the OR of their terms. False only when the read
 * answered and found nothing; a hit or an error is true (every half runs and reads for itself, as before).
 */
async function anyDue(table: 'user_ships' | 'fleet_loans', terms: readonly string[]): Promise<boolean> {
    try {
        const { data, error } = await supabase.from(table).select('id').or(terms.join(',')).limit(1);
        if (!error) return ((data ?? []) as unknown[]).length > 0;
        log.warn('fleet clock: the idle probe could not be read; every half reads for itself', { code: error.code, table });
    } catch (e) {
        log.warn('fleet clock: the idle probe threw; every half reads for itself', { table, kind: e instanceof Error ? e.name : typeof e });
    }
    return true;
}

/** Claim the open requests past their lapse time; the rows THIS run flipped. */
async function lapseRequests(nowMs: number): Promise<{ claimed: Array<{ id: string; organization_id: string; created_by: number | null }>; failed: boolean }> {
    const nowIso = new Date(nowMs).toISOString();
    const { data, error } = await applyMinuteDue(supabase.from('fleet_bookings').select('id'), fleetRequestLapseDue(nowMs))
        .order('requested_until', { ascending: true })
        .order('id', { ascending: true })
        .limit(FLEET_CLOCK_BATCH);
    if (error) {
        log.warn('fleet clock: lapsed requests could not be read', { code: error.code });
        return { claimed: [], failed: true };
    }
    const ids = ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
    const claimed: Array<{ id: string; organization_id: string; created_by: number | null }> = [];
    let failed = false;
    for (const chunk of chunksOf(ids)) {
        const { data: flipped, error: claimError } = await supabase.from('fleet_bookings')
            .update({ state: 'lapsed', ended_at: nowIso, ended_reason: 'lapsed', ended_by: null })
            .in('id', chunk)
            .eq('state', 'requested')
            .lte('requested_until', nowIso)
            .select('id, organization_id, created_by');
        if (claimError) { log.warn('fleet clock: a lapse claim failed', { code: claimError.code }); failed = true; continue; }
        claimed.push(...((flipped ?? []) as Array<{ id: string; organization_id: string; created_by: number | null }>));
    }
    return { claimed, failed };
}

/**
 * Every org whose cover may be told now (Fleet on, not suspended, not locked): listModuleOrgs('fleet'), the org gate's own listing
 * (orgGate.ts: one read of the orgs shared by the sweeps that start together, keyset to its end, never a short page taken for the
 * end). The cover reads then ask for THESE orgs' rows only: rows of an org that may not be told are never read, so however many of
 * them sit at the head of the cover_until order they cannot crowd an eligible org's cover out of a tick (500 of them used to stall
 * every org's notices for good). Throws on any read error (nothing is claimed).
 */
async function listCoverOrgs(nowMs: number): Promise<string[]> {
    return listModuleOrgs('fleet', nowMs);
}

interface CoverRow {
    id: number; organization_id: string; user_id: number; cover_until: string; cover_told: number; org_owned: boolean | null;
    custom_name: string | null; ship?: { name?: string | null } | null; owner?: { role_id: number | null; deleted_at: string | null } | null;
}
const COVER_SELECT = 'id, organization_id, user_id, cover_until, cover_told, org_owned, custom_name, ship:platform_ships!user_ships_ship_id_fkey(name), owner:users!user_ships_user_id_fkey(role_id, deleted_at)';

/**
 * One cover pass: read the due rows of the orgs that may be told (`orgsOf`, listed at most once a tick and only when
 * some cover is due at all), leave out an org whose Client role cannot be placed (nothing of its claimed: its notices
 * wait for a tick that can judge them), claim the rest (cover_told to `to`), tell the winners'.
 */
async function coverPass(stage: 'soon' | 'today', nowMs: number, orgsOf: () => Promise<string[]>): Promise<{ told: Map<string, number>; silent: number; failed: boolean }> {
    const today = dayOf(nowMs);
    const warnDay = dayOf(nowMs + COVER_WARN_DAYS * 86_400_000);
    const yesterday = dayOf(nowMs - 86_400_000);
    const to = stage === 'soon' ? 1 : 2;
    // Due rows, oldest cover first, at most `limit`; of `orgIds` only when given.
    const dueRows = (limit: number, orgIds: readonly string[] | null) => {
        let q = supabase.from('user_ships').select(COVER_SELECT).is('archived_at', null).neq('status', 'Sold').eq('cover_lti', false);
        if (orgIds) q = q.in('organization_id', [...orgIds]);
        q = stage === 'soon'
            ? q.eq('cover_told', 0).gt('cover_until', today).lte('cover_until', warnDay)
            : q.lt('cover_told', 2).lte('cover_until', today);
        return q.order('cover_until', { ascending: true }).order('id', { ascending: true }).limit(limit);
    };
    // Anything due at all? The org listing is only paid for when it is.
    const { data: some, error: someErr } = await dueRows(1, null);
    if (someErr) { log.warn('fleet clock: cover could not be read', { code: someErr.code, stage }); return { told: new Map(), silent: 0, failed: true }; }
    if (((some ?? []) as unknown[]).length === 0) return { told: new Map(), silent: 0, failed: false };
    let orgs: string[];
    try { orgs = await orgsOf(); } catch (e) {
        log.warn('fleet clock: the orgs could not be judged; no cover claimed', { kind: e instanceof Error ? e.name : typeof e });
        return { told: new Map(), silent: 0, failed: true };
    }
    let failed = false;
    const due: CoverRow[] = [];
    // Client roles, per org, placed BEFORE anything is claimed: an org whose role cannot be placed is not claimed at all.
    const clientRole = new Map<string, number>();
    const unplaced = new Set<string>();
    for (const chunk of chunksOf(orgs)) {
        if (due.length >= FLEET_CLOCK_BATCH) break;
        let ids = chunk.filter((o) => !unplaced.has(o));
        // Each round either takes the chunk's rows or drops at least one org from it, so it ends.
        while (ids.length > 0) {
            const { data, error } = await dueRows(FLEET_CLOCK_BATCH - due.length, ids);
            if (error) { log.warn('fleet clock: cover could not be read', { code: error.code, stage }); failed = true; break; }
            const rows = (data ?? []) as unknown as CoverRow[];
            let dropped = false;
            for (const org of new Set(rows.map((r) => r.organization_id))) {
                if (clientRole.has(org) || unplaced.has(org)) continue;
                const id = await clientRoleIdOf(org).catch(() => null);
                if (id === null) { unplaced.add(org); dropped = true; } else clientRole.set(org, id);
            }
            // Only rows whose org's Client role is placed are ever claimed.
            if (!dropped) { due.push(...rows.filter((r) => clientRole.has(r.organization_id))); break; }
            ids = ids.filter((o) => !unplaced.has(o));
        }
    }
    if (unplaced.size > 0) {
        log.warn('fleet clock: a Client role could not be placed; that org waits', { orgs: unplaced.size, stage });
        failed = true;
    }
    const told = new Map<string, number>();
    let silent = 0;
    for (const chunk of chunksOf(due.map((r) => r.id))) {
        let claim = supabase.from('user_ships').update({ cover_told: to }).in('id', chunk).is('archived_at', null).eq('cover_lti', false);
        claim = stage === 'soon'
            ? claim.eq('cover_told', 0).gt('cover_until', today).lte('cover_until', warnDay)
            : claim.lt('cover_told', 2).lte('cover_until', today);
        const { data: flipped, error: claimErr } = await claim.select('id');
        if (claimErr) { log.warn('fleet clock: a cover claim failed', { code: claimErr.code, stage }); failed = true; continue; }
        const won = new Set(((flipped ?? []) as Array<{ id: number }>).map((r) => r.id));
        for (const r of due.filter((x) => won.has(x.id))) {
            // Only the winner tells; a lapse more than a day old is claimed and told to nobody.
            if (stage === 'today' && r.cover_until < yesterday) { silent++; continue; }
            const clientRoleId = clientRole.get(r.organization_id);
            const ownerGone = !r.org_owned && (!r.owner || r.owner.deleted_at != null || clientRoleId === undefined || r.owner.role_id === clientRoleId);
            if (ownerGone) { silent++; continue; }
            await notifyCoverLapse(r.organization_id, {
                to: r.org_owned ? { permission: 'fleet:manage' } : { users: [r.user_id] },
                userShipId: r.id, hullLabel: hullLabelOf(r), stage, coverUntil: r.cover_until,
            });
            told.set(r.organization_id, (told.get(r.organization_id) ?? 0) + 1);
        }
    }
    return { told, silent, failed };
}

// ── Halves 4 to 6 (loans due, day three, claims) ───────────────────────────────────────────────────

type DueRead = (limit: number, orgIds: readonly string[] | null) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;

/**
 * The due rows of the orgs that may be told, oldest first, at most FLEET_CLOCK_BATCH, read only for orgs whose Client role
 * is placed: an org whose role cannot be placed is dropped and the read taken again, so it never crowds the batch, and
 * nothing of its is claimed (its rows wait for a tick that can judge them). `null` when nothing is due at all.
 */
async function dueOfPlacedOrgs<T extends { organization_id: string }>(
    what: string, read: DueRead, orgsOf: () => Promise<string[]>,
): Promise<{ rows: T[]; clientRole: Map<string, number>; failed: boolean }> {
    const none = { rows: [] as T[], clientRole: new Map<string, number>(), failed: false };
    const { data: some, error: someErr } = await read(1, null);
    if (someErr) { log.warn(`fleet clock: ${what} could not be read`, { code: someErr.code }); return { ...none, failed: true }; }
    if (((some ?? []) as unknown[]).length === 0) return none;
    let orgs: string[];
    try { orgs = await orgsOf(); } catch (e) {
        log.warn(`fleet clock: the orgs could not be judged; no ${what} claimed`, { kind: e instanceof Error ? e.name : typeof e });
        return { ...none, failed: true };
    }
    const rows: T[] = [];
    const clientRole = new Map<string, number>();
    const unplaced = new Set<string>();
    let failed = false;
    for (const chunk of chunksOf(orgs)) {
        if (rows.length >= FLEET_CLOCK_BATCH) break;
        let ids = chunk.filter((o) => !unplaced.has(o));
        // Each round either takes the chunk's rows or drops at least one org from it, so it ends.
        while (ids.length > 0) {
            const { data, error } = await read(FLEET_CLOCK_BATCH - rows.length, ids);
            if (error) { log.warn(`fleet clock: ${what} could not be read`, { code: error.code }); failed = true; break; }
            const got = (data ?? []) as T[];
            let dropped = false;
            for (const org of new Set(got.map((r) => r.organization_id))) {
                if (clientRole.has(org) || unplaced.has(org)) continue;
                const id = await clientRoleIdOf(org).catch(() => null);
                if (id === null) { unplaced.add(org); dropped = true; } else clientRole.set(org, id);
            }
            if (!dropped) { rows.push(...got.filter((r) => clientRole.has(r.organization_id))); break; }
            ids = ids.filter((o) => !unplaced.has(o));
        }
    }
    if (unplaced.size > 0) {
        log.warn(`fleet clock: a Client role could not be placed; that org's ${what} wait`, { orgs: unplaced.size });
        failed = true;
    }
    return { rows, clientRole, failed };
}

function byOrgOf<T extends { organization_id: string }>(rows: readonly T[]): Map<string, T[]> {
    const out = new Map<string, T[]>();
    for (const r of rows) out.set(r.organization_id, [...(out.get(r.organization_id) ?? []), r]);
    return out;
}

interface LoanDueRow { id: string; organization_id: string; user_ship_id: number; borrower_user_id: number | null; borrower_org_id: string | null; due_at: string; source: string }
const LOAN_DUE_COLS = 'id, organization_id, user_ship_id, borrower_user_id, borrower_org_id, due_at, source';

/** The live members of this org among `ids` who are not on the Client role (a gone or Client borrower is told nothing). */
async function liveMembersOf(organizationId: string, ids: readonly number[], clientRoleId: number): Promise<Set<number>> {
    const out = new Set<number>();
    for (const chunk of chunksOf([...new Set(ids)])) {
        if (chunk.length === 0) continue;
        const { data, error } = await supabase.from('users').select('id, role_id')
            .eq('organization_id', organizationId).in('id', chunk).is('deleted_at', null)
            .order('id', { ascending: true }).limit(chunk.length);
        if (error) throw error;
        for (const u of (data ?? []) as Array<{ id: number; role_id: number | null }>) if (u.role_id !== clientRoleId) out.add(u.id);
    }
    return out;
}

/**
 * Half 4 ('due', overdue_told 0 → 1) or half 5 ('staff', 1 → 2 once three days gone): read, claim by the id list under
 * the stage's guard, tell the rows that came back. Answers the told count per org.
 */
async function loanStage(stage: 'due' | 'staff', nowMs: number, orgsOf: () => Promise<string[]>): Promise<{ told: Map<string, number>; failed: boolean }> {
    const from = stage === 'due' ? 0 : 1;
    const cutoff = new Date(nowMs - (stage === 'due' ? 0 : LOAN_STAFF_STAGE_DAYS * 86_400_000)).toISOString();
    const read: DueRead = (limit, orgIds) => {
        let q = supabase.from('fleet_loans').select(LOAN_DUE_COLS).is('returned_at', null).eq('overdue_told', from).lte('due_at', cutoff);
        if (orgIds) q = q.in('organization_id', [...orgIds]);
        return q.order('due_at', { ascending: true }).order('id', { ascending: true }).limit(limit);
    };
    const due = await dueOfPlacedOrgs<LoanDueRow>(stage === 'due' ? 'loans due' : 'overdue loans', read, orgsOf);
    let failed = due.failed;
    const told = new Map<string, number>();
    for (const [organizationId, rows] of byOrgOf(due.rows)) {
        const clientRoleId = due.clientRole.get(organizationId) as number;
        // What the notices need, read BEFORE anything is claimed: an org whose reads fail has nothing claimed.
        let hulls: Map<number, HullRow>;
        let borrowers = new Set<number>();
        try {
            hulls = await readHullsByIds(organizationId, rows.map((r) => r.user_ship_id));
            if (stage === 'due') borrowers = await liveMembersOf(organizationId, rows.flatMap((r) => (r.borrower_user_id === null ? [] : [r.borrower_user_id])), clientRoleId);
        } catch (e) {
            log.warn('fleet clock: a loan\'s hull or borrower could not be read; that org waits', { kind: e instanceof Error ? e.name : typeof e, stage });
            failed = true;
            continue;
        }
        for (const chunk of chunksOf(rows.map((r) => r.id))) {
            const { data: flipped, error } = await supabase.from('fleet_loans').update({ overdue_told: from + 1 })
                .eq('organization_id', organizationId).in('id', chunk)
                .is('returned_at', null).eq('overdue_told', from).lte('due_at', cutoff)
                .select('id');
            if (error) { log.warn('fleet clock: a loan claim failed', { code: error.code, stage }); failed = true; continue; }
            const won = new Set(((flipped ?? []) as Array<{ id: string }>).map((r) => r.id));
            for (const loan of rows.filter((r) => won.has(r.id))) {
                const hull = hulls.get(loan.user_ship_id);
                const memberHull = !!hull && !hull.org_owned;
                // Fleet staff are told of, or owed, only a hull they may open: a member's Private hull is the ONE 404 to them.
                const staffMayOpen = !!hull && reachableByOthers(hull);
                let sent = false;
                if (stage === 'staff') {
                    if (staffMayOpen) {
                        await notifyLoanOverdueStaff(organizationId, { loanId: loan.id, userShipId: loan.user_ship_id, excludeUserIds: memberHull && hull ? [hull.user_id] : [] });
                        sent = true;
                    }
                } else {
                    const label = hull ? hullLabelOf(hull) : null;
                    // A borrower who may not open the hull (its owner gone, or it is Private) is told unnamed.
                    if (loan.borrower_user_id !== null && borrowers.has(loan.borrower_user_id) && hull) {
                        const issued = loan.source === 'issued';
                        const seesRegister = !issued && await userHoldsPermission(organizationId, loan.borrower_user_id, 'fleet:view').catch(() => false);
                        const named = borrowerMayOpen(hull, loan.borrower_user_id, clientRoleId, { issued, seesRegister }) ? label : null;
                        await notifyBorrower(organizationId, { borrowerId: loan.borrower_user_id, loanId: loan.id, userShipId: loan.user_ship_id, hullLabel: named, notice: 'overdue' });
                        sent = true;
                    }
                    // A hull lent to a partner org tells that org (its alliance officers and the flyer they named, in its
                    // own tenant, generic; Alliances' notices.ts). The owner is owed the return as for any loan.
                    if (loan.borrower_org_id !== null) {
                        const { tellPartnerLoan } = await import('../fleetNotices.js');
                        await tellPartnerLoan(organizationId, loan.id, 'overdue');
                        sent = true;
                    }
                    // The owner is owed the return (moved to staff if they leave meanwhile); fleet staff for an org-owned hull
                    // (named) or an owner gone (unnamed); nobody for a gone owner's Private hull.
                    if (hull && memberHull && !ownerExcluded(hull, clientRoleId)) {
                        await oweLoanDueToOwner(organizationId, { loanId: loan.id, userShipId: loan.user_ship_id, ownerId: hull.user_id, hullLabel: label, dueBy: Date.parse(cutoff), clientRoleId });
                        sent = true;
                    } else if (staffMayOpen) {
                        await oweLoanDue(organizationId, { loanId: loan.id, userShipId: loan.user_ship_id, to: { permission: 'fleet:manage' }, hullLabel: hull && !memberHull ? label : null, dueBy: Date.parse(cutoff) });
                        sent = true;
                    }
                }
                if (sent) told.set(organizationId, (told.get(organizationId) ?? 0) + 1);
            }
        }
    }
    return { told, failed };
}

interface ClaimDueRow { id: number; organization_id: string; lent_out: boolean | null; in_storage: boolean | null }

/** Half 6: claims whose timer ran out, settled by the guarded write per marker group; the winners told. */
async function claimHalf(nowMs: number, orgsOf: () => Promise<string[]>): Promise<{ settled: Map<string, number>; failed: boolean }> {
    const nowIso = new Date(nowMs).toISOString();
    const read: DueRead = (limit, orgIds) => {
        let q = supabase.from('user_ships').select('id, organization_id, lent_out, in_storage')
            .is('archived_at', null).eq('condition', 'destroyed').lte('insurance_due_at', nowIso);
        if (orgIds) q = q.in('organization_id', [...orgIds]);
        return q.order('insurance_due_at', { ascending: true }).order('id', { ascending: true }).limit(limit);
    };
    const due = await dueOfPlacedOrgs<ClaimDueRow>('claims', read, orgsOf);
    let failed = due.failed;
    const settled = new Map<string, number>();
    for (const [organizationId, rows] of byOrgOf(due.rows)) {
        const clientRoleId = due.clientRole.get(organizationId) as number;
        let hulls: Map<number, HullRow>;
        try { hulls = await readHullsByIds(organizationId, rows.map((r) => r.id)); } catch (e) {
            log.warn('fleet clock: a claim\'s hull could not be read; that org waits', { kind: e instanceof Error ? e.name : typeof e });
            failed = true;
            continue;
        }
        // Grouped by the markers the status mirrors; each group claimed under them, so the status written is the right one.
        const groups = new Map<string, { lentOut: boolean; inStorage: boolean; ids: number[] }>();
        for (const r of rows) {
            const g = { lentOut: r.lent_out === true, inStorage: r.in_storage === true };
            const key = `${g.lentOut}|${g.inStorage}`;
            groups.set(key, { ...g, ids: [...(groups.get(key)?.ids ?? []), r.id] });
        }
        for (const g of groups.values()) {
            for (const chunk of chunksOf(g.ids)) {
                let won: number[];
                try { won = await settleClaimsBy(organizationId, chunk, g, nowIso); } catch (e) {
                    log.warn('fleet clock: a claim settle failed', { code: (e as { code?: string })?.code ?? null });
                    failed = true;
                    continue;
                }
                for (const id of won) {
                    recordClaimLine(organizationId, id, 'settled', null);
                    const hull = hulls.get(id);
                    if (hull && hull.org_owned) await notifyClaimSettled(organizationId, { userShipId: id, to: { permission: 'fleet:manage' }, hullLabel: hullLabelOf(hull) });
                    else if (hull && !ownerExcluded(hull, clientRoleId)) await notifyClaimSettled(organizationId, { userShipId: id, to: { users: [hull.user_id] }, hullLabel: hullLabelOf(hull) });
                    void broadcastToOrg(organizationId, 'fleet_update', { userShipId: id });
                    settled.set(organizationId, (settled.get(organizationId) ?? 0) + 1);
                }
            }
        }
    }
    return { settled, failed };
}

// ── Half 7 (diagrams that can no longer be flown as drawn; presence pruned) ──────────────────────────

/** Operations read per page by half 7 (under PostgREST's 1,000 cut). */
export const DIAGRAM_OP_PAGE = 500;
/** An operation's markers read for the projection; past it the operation is read as hidden (nobody told). */
const DIAGRAM_OP_MARKER_CAP = 200;

interface DiagramOpRow {
    id: string; organization_id: string; status: string; type: string; owner_id: number | null; clearance_level: number | null;
    is_special: boolean | null; scheduled_start: string | null; scheduled_end: string | null;
}
const DIAGRAM_OP_COLS = 'id, organization_id, status, type, owner_id, clearance_level, is_special, scheduled_start, scheduled_end';

/**
 * Who of the author and the commanders is told: live members off the Client role (by its id), holding fleet:view and the
 * diagram read's own operation gate (operations:view or manage, each through the ladder), whom the operation's projection
 * admits in full. Read before anything is claimed; a read that fails throws.
 */
async function diagramAudience(organizationId: string, op: DiagramOpRow, candidates: readonly number[], clientRoleId: number): Promise<number[]> {
    const live = await liveMembersOf(organizationId, candidates, clientRoleId);
    if (live.size === 0) return [];
    const { data: marks, error } = await supabase.from('operation_limiting_markers').select('marker_id')
        .eq('operation_id', op.id).order('marker_id', { ascending: true }).limit(DIAGRAM_OP_MARKER_CAP + 1);
    if (error) throw error;
    const markRows = (marks ?? []) as Array<{ marker_id: number }>;
    if (markRows.length > DIAGRAM_OP_MARKER_CAP) return [];
    const seeing = {
        id: op.id, status: op.status as HydratedOperation['status'], type: op.type as HydratedOperation['type'], ownerId: op.owner_id ?? undefined,
        isSpecial: op.is_special === true, clearanceLevel: op.clearance_level ?? 0, limitingMarkers: markRows.map((m) => ({ id: m.marker_id })),
    };
    const out: number[] = [];
    for (const userId of [...live].sort((a, b) => a - b)) {
        if (!(await userHoldsPermission(organizationId, userId, 'fleet:view'))) continue;
        if (!(await userHoldsPermission(organizationId, userId, 'operations:view')) && !(await userHoldsPermission(organizationId, userId, 'operations:manage'))) continue;
        if (await memberSeesOperation({ op: seeing as never, hostOrgId: organizationId }, userId)) out.push(userId);
    }
    return out;
}

const toldGuard = (toldBefore: string): string => 'unachievable_told_at.is.null,unachievable_told_at.lt.' + toldBefore;

/** How often half 7 prunes presence claims: at most once an hour. */
export const DIAGRAM_PRESENCE_PRUNE_EVERY_SECONDS = 60 * 60;
/**
 * The running server's prune memory (lib/cronBackstop.ts): due on the first tick of each UTC hour, marked run only once the delete
 * answered, so a failed one is tried again five minutes on. A claim lives up to an hour past its day (readers use 90 s).
 */
export const DIAGRAM_PRESENCE_PRUNE_BACKSTOP: Backstop = createBackstop(DIAGRAM_PRESENCE_PRUNE_EVERY_SECONDS);

/** Half 7: see the file comment. Answers the diagrams told per org and the presence claims pruned. */
async function diagramHalf(nowMs: number, orgsOf: () => Promise<string[]>, aheadMayHave: boolean, presencePrune: Backstop): Promise<{ told: Map<string, number>; pruned: number; failed: boolean }> {
    const told = new Map<string, number>();
    let failed = false;
    let pruned = 0;
    if (presencePrune.due(nowMs)) {
        const cutoff = new Date(nowMs - DIAGRAM_PRESENCE_PRUNE_MS).toISOString();
        const { count: gone, error: pruneErr } = await supabase.from('fleet_diagram_editors').delete({ count: 'exact' }).lt('seen_at', cutoff);
        if (pruneErr) { log.warn('fleet clock: presence not pruned', { code: pruneErr.code }); failed = true; } else { pruned = gone ?? 0; presencePrune.ran(nowMs); }
    }
    const nowIso = new Date(nowMs).toISOString();
    const horizonIso = new Date(nowMs + DIAGRAM_NOTICE_HORIZON_DAYS * 86_400_000).toISOString();
    const toldBefore = new Date(nowMs - DIAGRAM_NOTICE_EVERY_MS).toISOString();
    // The minute's answer named no operation ahead (fiveMinuteDue.ts operationsAheadDue): the probe would have found none.
    if (!aheadMayHave) return { told, pruned, failed };
    const { data: some, error: someErr } = await applyMinuteDue(supabase.from('operations').select('id'), operationsAheadDue(nowMs)).limit(1);
    if (someErr) { log.warn('fleet clock: the operations ahead could not be read', { code: someErr.code }); return { told, pruned, failed: true }; }
    if (((some ?? []) as unknown[]).length === 0) return { told, pruned, failed };
    let orgs: string[];
    try { orgs = await orgsOf(); } catch (e) {
        log.warn('fleet clock: the orgs could not be judged; no diagram told', { kind: e instanceof Error ? e.name : typeof e });
        return { told, pruned, failed: true };
    }
    const placed = new Map<string, number | null>();
    const opsOn = new Map<string, boolean>();
    for (const chunk of chunksOf(orgs)) {
        let cursor: string | null = null;
        for (;;) {
            let q = supabase.from('operations').select(DIAGRAM_OP_COLS).in('organization_id', chunk)
                .neq('status', 'Concluded').gt('scheduled_start', nowIso).lte('scheduled_start', horizonIso);
            if (cursor !== null) q = q.gt('id', cursor);
            const { data, error } = await q.order('id', { ascending: true }).limit(DIAGRAM_OP_PAGE);
            if (error) { log.warn('fleet clock: the operations ahead could not be read', { code: error.code }); failed = true; break; }
            const ops = (data ?? []) as DiagramOpRow[];
            for (const ids of chunksOf(ops.map((o) => o.id))) {
                if (ids.length === 0) continue;
                const { data: rows, error: dErr } = await supabase.from('fleet_diagrams').select('id, organization_id, operation_id, created_by')
                    .in('operation_id', ids).is('archived_at', null).eq('is_template', false).or(toldGuard(toldBefore))
                    .order('id', { ascending: true }).limit(ids.length);
                if (dErr) { log.warn('fleet clock: diagrams could not be read', { code: dErr.code }); failed = true; continue; }
                for (const d of (rows ?? []) as Array<{ id: string; organization_id: string; operation_id: string; created_by: number | null }>) {
                    const op = ops.find((o) => o.id.toLowerCase() === String(d.operation_id).toLowerCase());
                    const w = op ? windowOf({ scheduledStart: op.scheduled_start, scheduledEnd: op.scheduled_end }) : null;
                    if (!op || !w || op.organization_id !== d.organization_id) continue;
                    const org = d.organization_id;
                    try {
                        if (!opsOn.has(org)) opsOn.set(org, await isModuleOn(org, 'operations'));
                        if (!opsOn.get(org)) continue;
                        if (!placed.has(org)) placed.set(org, await clientRoleIdOf(org).catch(() => null));
                        const clientRoleId = placed.get(org);
                        if (clientRoleId === null || clientRoleId === undefined) { failed = true; continue; }
                        const verdict = await assessDiagram(org, d.id, op.id, w, nowMs);
                        if (verdict.achievable) continue;
                        const candidates = [...(typeof d.created_by === 'number' ? [d.created_by] : []), ...verdict.commanderIds];
                        // What the notice needs, read BEFORE the claim: a read that fails claims nothing.
                        const audience = await diagramAudience(org, op, candidates, clientRoleId);
                        const { data: won, error: claimErr } = await supabase.from('fleet_diagrams').update({ unachievable_told_at: nowIso })
                            .eq('id', d.id).eq('organization_id', org).is('archived_at', null).eq('operation_id', op.id).or(toldGuard(toldBefore))
                            .select('id');
                        if (claimErr) { log.warn('fleet clock: a diagram claim failed', { code: claimErr.code }); failed = true; continue; }
                        if (((won ?? []) as unknown[]).length === 0 || audience.length === 0) continue;
                        await notifyDiagramUnachievable(org, { diagramId: d.id, userIds: audience });
                        told.set(org, (told.get(org) ?? 0) + 1);
                    } catch (e) {
                        log.warn('fleet clock: a diagram could not be assessed; it waits', { kind: e instanceof Error ? e.name : typeof e });
                        failed = true;
                    }
                }
            }
            if (ops.length < DIAGRAM_OP_PAGE) break;
            const last = ops[ops.length - 1].id;
            if (cursor !== null && last <= cursor) { failed = true; break; }
            cursor = last;
        }
    }
    return { told, pruned, failed };
}

/** The fleet_clock cron body (see the file comment). Never throws. `opts.presencePrune` is half 7's hourly prune memory. */
export async function runFleetClock(nowMs: number = Date.now(), opts: { due?: MinuteDueAnswer; presencePrune?: Backstop } = {}): Promise<FleetClockResult> {
    // The minute's answer (server.ts passes it with its instant as nowMs): a probe answered idle is not read.
    const due = opts.due ?? unknownMinuteDue(nowMs);
    const presencePrune = opts.presencePrune ?? DIAGRAM_PRESENCE_PRUNE_BACKSTOP;
    const result: FleetClockResult = { lapsed: 0, resolved: 0, coverTold: 0, coverClaimedSilently: 0, loansOverdue: 0, loansStaffTold: 0, claimsSettled: 0, logged: 0, failed: false };
    const lines: SweepLogEntry[] = [];
    try {
        const { claimed, failed } = due.mayHave('fleet_bookings') ? await lapseRequests(nowMs) : { claimed: [], failed: false };
        result.failed = failed;
        result.lapsed = claimed.length;
        for (const r of claimed) {
            result.resolved += (await resolveBookingRequest(r.organization_id, r.id, { by: 'system', reason: 'expired' })) > 0 ? 1 : 0;
            await notifyRequestOutcome(r.organization_id, { bookingId: r.id, requesterId: r.created_by, outcome: 'lapsed' });
        }
        const byOrg = new Map<string, number>();
        for (const r of claimed) byOrg.set(r.organization_id, (byOrg.get(r.organization_id) ?? 0) + 1);
        for (const [organizationId, count] of byOrg) lines.push({ organizationId, job: JOB, subject: 'fleet_bookings', recordId: null, outcome: 'lapsed', count });
    } catch (e) {
        result.failed = true;
        log.warn('fleet clock: the requests half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    // The orgs that may be told (cover, loans, claims), listed at most once a tick (and only when something is due).
    let listed: Promise<string[]> | null = null;
    const orgsOf = () => (listed ??= listCoverOrgs(nowMs));
    // One probe for the three user_ships halves (cover today, cover soon, claims), one for the two loan stages.
    const shipsDue = due.mayHave('user_ships') && await anyDue('user_ships', [coverDueTerm('today', nowMs), coverDueTerm('soon', nowMs), claimDueTerm(nowMs)]);
    for (const stage of shipsDue ? ['today', 'soon'] as const : [] as const) {
        try {
            const pass = await coverPass(stage, nowMs, orgsOf);
            result.failed = result.failed || pass.failed;
            result.coverClaimedSilently += pass.silent;
            for (const [organizationId, count] of pass.told) {
                result.coverTold += count;
                lines.push({ organizationId, job: JOB, subject: 'user_ships', recordId: null, outcome: 'told', count });
            }
        } catch (e) {
            result.failed = true;
            log.warn('fleet clock: a cover pass threw', { stage, kind: e instanceof Error ? e.name : typeof e });
        }
    }
    // Halves 4 to 6, one count line per org and outcome (the two loan stages share theirs).
    const counted = new Map<string, { organizationId: string; subject: string; outcome: SweepOutcome; count: number }>();
    const count = (organizationId: string, subject: string, outcome: SweepOutcome, n: number) => {
        const key = `${organizationId}|${subject}|${outcome}`;
        const line = counted.get(key) ?? { organizationId, subject, outcome, count: 0 };
        line.count += n;
        counted.set(key, line);
    };
    const loansDue = due.mayHave('fleet_loans') && await anyDue('fleet_loans', [loanDueTerm('due', nowMs), loanDueTerm('staff', nowMs)]);
    for (const stage of loansDue ? ['due', 'staff'] as const : [] as const) {
        try {
            const pass = await loanStage(stage, nowMs, orgsOf);
            result.failed = result.failed || pass.failed;
            for (const [organizationId, n] of pass.told) {
                if (stage === 'due') result.loansOverdue += n; else result.loansStaffTold += n;
                count(organizationId, 'fleet_loans', 'told', n);
            }
        } catch (e) {
            result.failed = true;
            log.warn('fleet clock: a loan stage threw', { stage, kind: e instanceof Error ? e.name : typeof e });
        }
    }
    // Claims (half 6): under the same user_ships probe.
    if (shipsDue) {
        try {
            const pass = await claimHalf(nowMs, orgsOf);
            result.failed = result.failed || pass.failed;
            for (const [organizationId, n] of pass.settled) {
                result.claimsSettled += n;
                count(organizationId, 'user_ships', 'concluded', n);
            }
        } catch (e) {
            result.failed = true;
            log.warn('fleet clock: the claims half threw', { kind: e instanceof Error ? e.name : typeof e });
        }
    }
    try {
        const pass = await diagramHalf(nowMs, orgsOf, due.mayHave('operations_ahead'), presencePrune);
        result.failed = result.failed || pass.failed;
        result.presencePruned = pass.pruned;
        result.diagramsTold = 0;
        for (const [organizationId, n] of pass.told) {
            result.diagramsTold += n;
            count(organizationId, 'fleet_diagrams', 'told', n);
        }
    } catch (e) {
        result.failed = true;
        log.warn('fleet clock: the diagrams half threw', { kind: e instanceof Error ? e.name : typeof e });
    }
    for (const l of counted.values()) lines.push({ organizationId: l.organizationId, job: JOB, subject: l.subject, recordId: null, outcome: l.outcome, count: l.count });
    try { result.logged = (await recordSweepActions(lines)).written; } catch { result.failed = true; }
    return result;
}
