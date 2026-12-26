/**
 * Hull loans on the server.
 *
 * Who may is lib/fleet/claim.ts's (mayLend, mayTendLoan); the data is 039's three functions, each one transaction that
 * locks the hull and writes the loan, its hold, the Lent out marker with its mirrored status and a name-free history line
 * (fleet_lend, fleet_extend_loan, fleet_end_loan; service_role only). Every writer here: the org is required (fail
 * closed); every client-supplied id (the hull, the loan, the borrower, the berth) is read IN THIS ORG first and anything
 * else is a SecurityDenial (ONE "Ship not found." for a hull or a loan); refusals are words (lib/fleet/refusals.ts)
 * before the database refuses in a constraint name; the condition out is the hull's, read by fleet_lend under its lock,
 * never a payload value; a notice never fails its act and the actor is never told of their own act.
 *
 *   issueLoan lend a member (LoanBorrower 'member'), or a partner org under our hull-loan term
 *                      ('partner', `partnerOrgId` only; the term, Fleet in both orgs and the label are the server's).
 *                      returnLoan as it left · needs work · did not come back (Destroyed, and the claim opened,
 *                      fleetInsurance.ts). extendLoan a new due date within 30 days (DUE_RANGE is the server's; the
 *                      database admits any date ahead). nudgeLoan the borrower reminded, at most once a day
 *                      (claim-first on nudged_at). nameBorrower who has a carried loan, and when it is due; it stays
 *                      `unrecorded` with issued_at NULL, its hold runs from now to the due date (a clash refused in
 *                      words); the borrower brings a lent hull to an operation on the loan's own hold, only inside
 *                      the loan; a loan that ends (a return, a retire, a remove) takes it off every element.
 */
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import { SecurityDenial, RenderableDenial } from '../errors.js';
import { log as baseLog } from '../log.js';
import { userHoldsPermission } from './permissionHolders.js';
import { liveSuspensionEndsAt } from './sanctions.js';
import { actorSeesOperation, clashHolder, loadOperation, type FleetBookingActor } from './fleetBookings.js';
import {
    loadHullForWrite, hullFactsOf, fleetManages, requireClientRoleId, fleetRefusal, readOpenLoan, hullNotFound, ownerExcluded, borrowerMayOpen, LOAN_COLS,
    readHullsByIds, borrowerFactsOf, hullIdOf,
    type HullRow, type LoanRow,
} from './fleetFilters.js';
import { recordHullEvents } from './fleetHistory.js';
import { notifyBorrower, notifyHullChanged, resolveLoanDue, hullLabelOf, tellPartnerLoan } from './fleetNotices.js';
import { openInsuranceClaim, readClaimDays } from './fleetInsurance.js';
import { isHullBorrower, mayLend, mayTendLoan, partnerHullAccess, type HullFacts } from '../fleet/claim.js';
import { conditionOf, lentOf } from '../fleet/condition.js';
import { dueAtProblem, handoverNoteOf, isReturnOutcome, type ReturnOutcome } from '../fleet/loans.js';
import { repairReportOf } from '../fleet/repairs.js';
import { writeRepair } from './fleetRepairs.js';
import { borrowerSuspendedWords, loanClashWords } from '../fleet/refusals.js';

const log = baseLog.child({ module: 'db.fleetLoans' });

/** The actor: the dispatcher's user (id, permissions, and what the clash words read), never a payload field. */
export type LoanActor = FleetBookingActor;

/**
 * Who borrows: a member of this org, or a partner org by id ONLY. The partner's label and the term id are read on the
 * server (lib/db/alliances/hullLoans.ts partnerBorrowerOf), never the caller's.
 */
export type LoanBorrower = { kind: 'member'; userId: number } | { kind: 'partner'; partnerOrgId: string };

export type { TellPartnerLoan } from './fleetNotices.js';

const DAY_MS = 86_400_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INT4_MAX = 2_147_483_647;
const idOf = (v: unknown): number | null => {
    const n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : NaN);
    return Number.isInteger(n) && n > 0 && n <= INT4_MAX ? n : null;
};

const OWNER_ONLY = "Only the ship's owner can change that.";
const RETIRED = 'That ship is retired.';
const MEMBER_NOT_FOUND = 'Member not found.';
const BERTH_UNKNOWN = 'Pick a berth from the list.';

function emit(organizationId: string, userShipId: number): void {
    void broadcastToOrg(organizationId, 'fleet_update', { userShipId });
}

/** The borrower off the wire: a partner by its org id alone (any other caller field is dropped), else a member id. */
export function loanBorrowerOf(payload: { borrowerId?: unknown; partnerOrgId?: unknown }): LoanBorrower | null {
    if (payload.partnerOrgId !== undefined && payload.partnerOrgId !== null) {
        return typeof payload.partnerOrgId === 'string' && UUID_RE.test(payload.partnerOrgId)
            ? { kind: 'partner', partnerOrgId: payload.partnerOrgId.toLowerCase() } : null;
    }
    const id = idOf(payload.borrowerId);
    return id === null ? null : { kind: 'member', userId: id };
}

// ── The borrower ─────────────────────────────────────────────────────────────────────────────────────────────

interface BorrowerRow { id: number; role_id: number | null; deleted_at: string | null; departed_at: string | null }

/** BOLA: a member row of THIS org, or a SecurityDenial ("Member not found."), whatever the id was. */
export async function assertBorrowerInOrg(organizationId: string, actorId: number, raw: unknown): Promise<BorrowerRow> {
    if (!organizationId) throw new Error('assertBorrowerInOrg: organizationId is required');
    const id = idOf(raw);
    let row: BorrowerRow | null = null;
    if (id !== null) {
        const { data, error } = await supabase.from('users').select('id, role_id, deleted_at, departed_at')
            .eq('id', id).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: "Couldn't read the borrower. Try again." });
        row = (data as BorrowerRow | null) ?? null;
    }
    if (!row) throw new SecurityDenial(MEMBER_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actorId, targetUserId: id } });
    return row;
}

/**
 * Reading 2: a borrower is a current member who keeps a hangar (fleet:manage_own, resolved), never a Client (by the
 * org's system Client ROLE ID, never by what the role holds), never someone suspended from borrowing (refused with the
 * end date only), never the hull's own owner. Returns the borrower's id.
 */
async function assertBorrower(organizationId: string, actor: LoanActor, raw: unknown, hullOwnerId: number | null): Promise<number> {
    const u = await assertBorrowerInOrg(organizationId, actor.id, raw);
    const fields = { userId: actor.id, targetUserId: u.id };
    if (u.deleted_at !== null || u.departed_at !== null) throw fleetRefusal(organizationId, 'BORROWER_GONE', fields);
    const clientRoleId = await requireClientRoleId(organizationId);
    if (u.role_id === clientRoleId) throw fleetRefusal(organizationId, 'BORROWER_CLIENT', fields);
    if (hullOwnerId !== null && u.id === hullOwnerId) throw fleetRefusal(organizationId, 'BORROWER_IS_OWNER', fields);
    if (!(await userHoldsPermission(organizationId, u.id, 'fleet:manage_own'))) throw fleetRefusal(organizationId, 'BORROWER_NO_HANGAR', fields);
    const until = await liveSuspensionEndsAt(organizationId, u.id, 'hull_loan');
    if (until) throw fleetRefusal(organizationId, 'BORROWER_SUSPENDED', fields, borrowerSuspendedWords(until));
    return u.id;
}

/**
 * Whether a loan's borrower may still be told of it (the clock's rule): a live member of this org, not departed, off the
 * Client role (by its id). A Client or someone gone is no borrower, so a notice naming the hull never reaches them. A
 * failed read throws.
 */
async function borrowerReachable(organizationId: string, borrowerId: number): Promise<boolean> {
    const { data, error } = await supabase.from('users').select('id, role_id, deleted_at, departed_at')
        .eq('id', borrowerId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the borrower. Try again." });
    const u = (data as BorrowerRow | null) ?? null;
    if (!u || u.deleted_at !== null || u.departed_at !== null) return false;
    return u.role_id !== await requireClientRoleId(organizationId);
}

/** A borrower's notice after its act: sent only to a borrower still reachable; a failed read is logged (never fails the act). */
/** The hull's name for its borrower's notice, or null (told unnamed) when they may not open it; unread: null (fail closed). */
async function labelForBorrower(organizationId: string, row: HullRow, loan: LoanRow, borrowerId: number): Promise<string | null> {
    try {
        const issued = loan.source === 'issued';
        const seesRegister = !issued && await userHoldsPermission(organizationId, borrowerId, 'fleet:view');
        return borrowerMayOpen(row, borrowerId, await requireClientRoleId(organizationId), { issued, seesRegister }) ? hullLabelOf(row) : null;
    } catch {
        return null;
    }
}

async function tellBorrower(organizationId: string, p: Parameters<typeof notifyBorrower>[1]): Promise<void> {
    try {
        if (await borrowerReachable(organizationId, p.borrowerId)) await notifyBorrower(organizationId, p);
    } catch (e) {
        log.warn(`loan ${p.notice}: the borrower could not be read; not told`, { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

// ── The functions' refusals, in words ────────────────────────────────────────────────────────────────────────

interface FnError { code?: string; message?: string }

/** A loan function's error as words: a clash, a refusal by its word, or a generic line (never the database's text). */
async function refusalOf(
    organizationId: string, error: FnError, ctx: { actorId: number; userShipId: number; clash?: { actor: LoanActor; startsAt: string; endsAt: string } },
): Promise<Error> {
    const fields = { userId: ctx.actorId, userShipId: ctx.userShipId };
    if (error.code === '23P01') {
        const clash = ctx.clash ? await clashHolder(organizationId, ctx.userShipId, ctx.clash.startsAt, ctx.clash.endsAt, ctx.clash.actor) : null;
        return fleetRefusal(organizationId, 'LOAN_CLASH', fields, loanClashWords(clash?.operationName ?? null));
    }
    if (error.code === '23505') return fleetRefusal(organizationId, 'ON_LOAN', fields);
    if (error.code === '23514') return fleetRefusal(organizationId, 'HULL_DESTROYED', fields);
    if (error.code === 'P0001') {
        switch (error.message) {
            case 'already_lent': return fleetRefusal(organizationId, 'ON_LOAN', fields);
            case 'hull_not_lendable': return fleetRefusal(organizationId, 'IN_REPAIR', fields);
            case 'hull_archived': return new Error(RETIRED);
            case 'loan_terms': return fleetRefusal(organizationId, 'DUE_RANGE', fields);
            case 'loan_closed': return fleetRefusal(organizationId, 'LOAN_ENDED', fields);
            case 'loan_extended_max': return fleetRefusal(organizationId, 'EXTENDED_MAX', fields);
            case 'hull_not_found': case 'loan_not_found': case 'not_in_org': return hullNotFound(organizationId, { id: ctx.actorId }, ctx.userShipId);
            default: break;
        }
    }
    log.warn('loan function refused', { organizationId, code: error.code ?? null });
    return new Error("Couldn't record the loan. Try again.");
}

const dueOf = (organizationId: string, actorId: number, userShipId: number, raw: unknown, nowMs: number): string => {
    if (dueAtProblem(raw, nowMs) !== null) throw fleetRefusal(organizationId, 'DUE_RANGE', { userId: actorId, userShipId });
    return new Date(Date.parse(raw as string)).toISOString();
};

/** A note off the wire: absent or empty → null; else 1 to 500 characters, or NOTE_TOO_LONG. */
function noteOf(organizationId: string, actorId: number, raw: unknown): string | null {
    if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return null;
    const note = handoverNoteOf(raw);
    if (note === null) throw fleetRefusal(organizationId, 'NOTE_TOO_LONG', { userId: actorId });
    return note;
}

const tellOwner = (organizationId: string, row: HullRow, actor: LoanActor, change: 'lent' | 'returned' | 'borrower_recorded'): void => {
    if (row.org_owned || row.user_id === actor.id) return;
    void notifyHullChanged(organizationId, { ownerId: row.user_id, userShipId: row.id, hullLabel: hullLabelOf(row), change });
};

// ── Lend ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface IssueLoanInput {
    organizationId: string;
    actor: LoanActor;
    userShipId: unknown;
    borrower: LoanBorrower | null;
    dueAt: unknown;
    note?: unknown;
    nowMs?: number;
}

export async function issueLoan(input: IssueLoanInput): Promise<{ loanId: string }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('issueLoan: organizationId is required');
    // The seam: a partner borrower holds our hull-loan term in force, Fleet on in both orgs, asserted before the hull is
    // read (TERM_NOT_IN_FORCE in words otherwise); its label is read from the directory there, never the caller's. The
    // term is read again on every issue, so a drop or an end refuses NEW loans only (lib/db/alliances/hullLoans.ts).
    const partner = input.borrower?.kind === 'partner'
        ? await (await import('./alliances/hullLoans.js')).partnerBorrowerOf(organizationId, input.borrower.partnerOrgId, actor)
        : null;
    const nowMs = input.nowMs ?? Date.now();
    const row = await loadHullForWrite(organizationId, actor, input.userShipId);
    const facts = hullFactsOf(row);
    const fields = { userId: actor.id, userShipId: row.id };
    // A gone owner's hull (fleet staff reach it only to retire it) is never lent: its borrower could not open it.
    if (ownerExcluded(row, await requireClientRoleId(organizationId))) throw fleetRefusal(organizationId, 'OWNER_GONE', fields);
    switch (mayLend(facts, actor, fleetManages(actor))) {
        case 'forbidden': throw new SecurityDenial(OWNER_ONLY, { auditEvent: 'authz.ownership.denied', fields: { organizationId, ...fields } });
        case 'retired': throw new Error(RETIRED);
        case 'not_loanable': throw fleetRefusal(organizationId, 'NOT_LOANABLE', fields);
        default: break;
    }
    if (lentOf(row) || await readOpenLoan(organizationId, row.id)) throw fleetRefusal(organizationId, 'ON_LOAN', fields);
    const condition = conditionOf(row);
    if (condition === 'destroyed') throw fleetRefusal(organizationId, 'HULL_DESTROYED', fields);
    if (condition === 'in_repair') throw fleetRefusal(organizationId, 'IN_REPAIR', fields);
    // An allied org borrows only what it may see: a live, flyable hull at Loan out or org-owned, not lent.
    if (partner && partnerHullAccess({ ...facts, condition, lent: false }) === 'none') throw fleetRefusal(organizationId, 'PARTNER_FLYABLE', fields);
    const dueAt = dueOf(organizationId, actor.id, row.id, input.dueAt, nowMs);
    const note = noteOf(organizationId, actor.id, input.note);
    if (!input.borrower) throw new SecurityDenial(MEMBER_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, ...fields } });
    // The court's hull_loan suspension and the member rules bind our own members only: a partner org has neither.
    const borrowerId = input.borrower.kind === 'member'
        ? await assertBorrower(organizationId, actor, input.borrower.userId, facts.orgOwned ? null : facts.ownerId)
        : null;

    const { data, error } = await supabase.rpc('fleet_lend', {
        p_org: organizationId, p_ship: row.id, p_source: 'issued', p_borrower: borrowerId,
        p_partner_org: partner?.orgId ?? null, p_partner_label: partner?.label ?? null, p_term: partner?.termId ?? null,
        p_due_at: dueAt, p_note: note, p_actor: actor.id,
    } as never);
    if (error) throw await refusalOf(organizationId, error, { actorId: actor.id, userShipId: row.id, clash: { actor, startsAt: new Date(nowMs).toISOString(), endsAt: dueAt } });
    const loanId = String(data);
    if (borrowerId !== null && borrowerId !== actor.id) void notifyBorrower(organizationId, { borrowerId, loanId, userShipId: row.id, hullLabel: hullLabelOf(row), notice: 'out' });
    if (partner) void tellPartnerLoan(organizationId, loanId, 'out');
    tellOwner(organizationId, row, actor, 'lent');
    emit(organizationId, row.id);
    return { loanId };
}

// ── Tend: the loan by id, as its owner or fleet staff may ────────────────────────────────────────────────────

/** The open-or-ended loan of THIS org, or the ONE "Ship not found." (another org's id, a malformed one, none). */
export async function assertLoanInOrg(organizationId: string, actor: { id: number }, raw: unknown): Promise<LoanRow> {
    if (!organizationId) throw new Error('assertLoanInOrg: organizationId is required');
    const id = typeof raw === 'string' && UUID_RE.test(raw) ? raw.toLowerCase() : null;
    let loan: LoanRow | null = null;
    if (id !== null) {
        const { data, error } = await supabase.from('fleet_loans').select(LOAN_COLS).eq('id', id).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: "Couldn't read the loan. Try again." });
        loan = (data as unknown as LoanRow | null) ?? null;
    }
    if (!loan) throw new SecurityDenial('Ship not found.', { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id } });
    return loan;
}

/** The open loan this actor may tend (return, extend, nudge, name), with its hull. */
async function loanToTend(organizationId: string, actor: LoanActor, rawLoanId: unknown): Promise<{ loan: LoanRow; row: HullRow; facts: HullFacts }> {
    const loan = await assertLoanInOrg(organizationId, actor, rawLoanId);
    const row = await loadHullForWrite(organizationId, actor, loan.user_ship_id);
    const facts = hullFactsOf(row);
    if (!mayTendLoan(facts, actor, fleetManages(actor))) {
        throw new SecurityDenial(OWNER_ONLY, { auditEvent: 'authz.ownership.denied', fields: { organizationId, userId: actor.id, userShipId: row.id } });
    }
    if (loan.returned_at !== null) throw fleetRefusal(organizationId, 'LOAN_ENDED', { userId: actor.id, userShipId: row.id });
    return { loan, row, facts };
}

// ── Return ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface ReturnLoanInput {
    organizationId: string;
    actor: LoanActor;
    loanId: unknown;
    outcome: unknown;
    berthId?: unknown;
    note?: unknown;
    nowMs?: number;
}

export async function returnLoan(input: ReturnLoanInput): Promise<{ outcome: ReturnOutcome; repairRaised: boolean; claimOpened: boolean }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('returnLoan: organizationId is required');
    const { loan, row } = await loanToTend(organizationId, actor, input.loanId);
    const fields = { userId: actor.id, userShipId: row.id };
    if (!isReturnOutcome(input.outcome) || input.outcome === 'retired') throw fleetRefusal(organizationId, 'RETURN_OUTCOME', fields);
    const outcome = input.outcome;
    const note = noteOf(organizationId, actor.id, input.note);
    const berth = input.berthId === undefined || input.berthId === null ? null : await berthInOrg(organizationId, actor.id, input.berthId);
    // A hull destroyed mid-loan cannot come back "needing work" (its open claim would make 039 refuse the condition in
    // a constraint's name); it is said in words first, nothing written.
    if (outcome === 'needs_work' && conditionOf(row) === 'destroyed') throw fleetRefusal(organizationId, 'HULL_DESTROYED', fields);
    // The claim timer is read BEFORE the loan ends: a failed read refuses the return with nothing written.
    const claimDays = outcome === 'did_not' ? await readClaimDays(organizationId) : null;

    const { error } = await supabase.rpc('fleet_end_loan', { p_org: organizationId, p_loan: loan.id, p_outcome: outcome, p_actor: actor.id } as never);
    if (error) throw await refusalOf(organizationId, error, { actorId: actor.id, userShipId: row.id });
    await resolveLoanDue(organizationId, loan.id, { by: 'user', userId: actor.id });
    await clearLoanElements(organizationId, loan.id, 'returned');

    let repairRaised = false;
    if (outcome === 'needs_work') repairRaised = await raiseReturnRepair(organizationId, { loan, row, actorId: actor.id, report: note });
    let claimOpened = false;
    // The loan has ended: a claim write that fails is logged and answered as false, never as a return that did not happen
    // (Set the condition › Destroyed opens a claim the hull lacks, fleetRegister.ts setCondition).
    if (outcome === 'did_not') {
        claimOpened = await openInsuranceClaim(organizationId, { userShipId: row.id, actorId: actor.id, claimDays }).catch((e: unknown) => {
            log.warn('return claim not opened', { organizationId, kind: e instanceof Error ? e.name : typeof e });
            return false;
        });
    }
    if (berth && berth.id !== row.berth_id) await moveBerthAfterReturn(organizationId, row, berth, actor.id);
    tellOwner(organizationId, row, actor, 'returned');
    emit(organizationId, row.id);
    return { outcome, repairRaised, claimOpened };
}

/**
 * A "needs work" return writes the repair record: open, naming the borrower it came back from, the return's note as its
 * report, through the raise's own writer, so it owes `fleet_repair` to fleet staff (the one recording the return left out)
 * with every resolve path the raise has. One live job a hull: a repair already open stands for it (false). A write that
 * fails is logged and answered as false: the loan has already ended.
 */
async function raiseReturnRepair(organizationId: string, p: { loan: LoanRow; row: HullRow; actorId: number; report: string | null }): Promise<boolean> {
    try {
        await writeRepair(organizationId, {
            row: p.row, raisedBy: p.actorId, report: repairReportOf(p.report) ?? 'Came back needing work.', loanId: p.loan.id,
            namesUserId: p.loan.borrower_user_id, operationId: null,
        });
        return true;
    } catch (e) {
        if (!(e instanceof RenderableDenial && e.clientCode === 'REPAIR_OPEN')) log.warn('return repair not written', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return false;
    }
}

async function berthInOrg(organizationId: string, actorId: number, raw: unknown): Promise<{ id: number; name: string }> {
    const id = idOf(raw);
    let berth: { id: number; name: string } | null = null;
    if (id !== null) {
        const { data, error } = await supabase.from('fleet_berths').select('id, name').eq('id', id).eq('organization_id', organizationId).maybeSingle();
        handleSupabaseError({ error, message: "Couldn't read the berth. Try again." });
        berth = (data as { id: number; name: string } | null) ?? null;
    }
    if (!berth) throw new SecurityDenial(BERTH_UNKNOWN, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actorId, berthId: id } });
    return berth;
}

async function moveBerthAfterReturn(organizationId: string, row: HullRow, berth: { id: number; name: string }, actorId: number): Promise<void> {
    const { error } = await supabase.from('user_ships').update({ berth_id: berth.id }).eq('id', row.id).eq('organization_id', organizationId);
    handleSupabaseError({ error, message: 'It is back, but its berth could not be set. Set it on the ship.' });
    let fromName: string | null = null;
    if (row.berth_id) {
        const { data } = await supabase.from('fleet_berths').select('name').eq('id', row.berth_id).eq('organization_id', organizationId).maybeSingle();
        fromName = (data as { name?: string } | null)?.name ?? null;
    }
    void recordHullEvents(organizationId, [{ userShipId: row.id, kind: 'berth', from: fromName ?? 'Somewhere else', to: berth.name, actorId }]);
}

// ── Extend, nudge, name the borrower ─────────────────────────────────────────────────────────────────────────

export async function extendLoan(input: { organizationId: string; actor: LoanActor; loanId: unknown; dueAt: unknown; nowMs?: number }): Promise<{ dueAt: string }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('extendLoan: organizationId is required');
    const nowMs = input.nowMs ?? Date.now();
    const { loan, row } = await loanToTend(organizationId, actor, input.loanId);
    if (loan.due_at === null) throw fleetRefusal(organizationId, 'NAME_FIRST', { userId: actor.id, userShipId: row.id });
    const dueAt = dueOf(organizationId, actor.id, row.id, input.dueAt, nowMs);
    if (Date.parse(dueAt) < Date.parse(loan.due_at)) await assertNoRideAfter(organizationId, loan.id, dueAt, { userId: actor.id, userShipId: row.id });
    const { error } = await supabase.rpc('fleet_extend_loan', { p_org: organizationId, p_loan: loan.id, p_due_at: dueAt, p_borrower: null, p_actor: actor.id } as never);
    if (error) throw await refusalOf(organizationId, error, { actorId: actor.id, userShipId: row.id, clash: { actor, startsAt: new Date(nowMs).toISOString(), endsAt: dueAt } });
    await resolveLoanDue(organizationId, loan.id, { by: 'user', userId: actor.id });
    if (loan.borrower_user_id !== null && loan.borrower_user_id !== actor.id) {
        const borrowerId = loan.borrower_user_id;
        void labelForBorrower(organizationId, row, loan, borrowerId)
            .then((hullLabel) => tellBorrower(organizationId, { borrowerId, loanId: loan.id, userShipId: row.id, hullLabel, notice: 'extended' }));
    }
    emit(organizationId, row.id);
    return { dueAt };
}

/**
 * A due date brought in: no operation not yet Concluded whose element rides the loan's hold may end after it (a lent
 * hull rides only inside its loan), refused in words before anything is written. Org-scoped; a failed read throws.
 */
async function assertNoRideAfter(organizationId: string, loanId: string, dueAt: string, fields: { userId: number; userShipId: number }): Promise<void> {
    const { data: holds, error } = await supabase.from('fleet_bookings').select('id')
        .eq('organization_id', organizationId).eq('holder_kind', 'loan').eq('holder_id', loanId).eq('state', 'held')
        .order('id', { ascending: true }).limit(10);
    handleSupabaseError({ error, message: "Couldn't read the loan. Try again." });
    const holdIds = ((holds ?? []) as Array<{ id: string }>).map((r) => r.id);
    if (holdIds.length === 0) return;
    const { data: slots, error: slotErr } = await supabase.from('operation_ship_slots').select('operation_id')
        .in('fleet_booking_id', holdIds).order('id', { ascending: true }).limit(1000);
    handleSupabaseError({ error: slotErr, message: "Couldn't read the loan. Try again." });
    const opIds = [...new Set(((slots ?? []) as Array<{ operation_id: string }>).map((r) => String(r.operation_id).toLowerCase()))];
    if (opIds.length === 0) return;
    const { data: ops, error: opErr } = await supabase.from('operations').select('id, status, scheduled_end')
        .eq('organization_id', organizationId).in('id', opIds).order('id', { ascending: true }).limit(opIds.length);
    handleSupabaseError({ error: opErr, message: "Couldn't read the loan. Try again." });
    const due = Date.parse(dueAt);
    const rides = ((ops ?? []) as Array<{ status: string | null; scheduled_end: string | null }>)
        .some((o) => o.status !== 'Concluded' && o.scheduled_end !== null && Date.parse(o.scheduled_end) > due);
    if (rides) throw fleetRefusal(organizationId, 'LOAN_RIDDEN', fields);
}

export async function nudgeLoan(input: { organizationId: string; actor: LoanActor; loanId: unknown; nowMs?: number }): Promise<{ nudgedAt: string }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('nudgeLoan: organizationId is required');
    const nowMs = input.nowMs ?? Date.now();
    const { loan, row } = await loanToTend(organizationId, actor, input.loanId);
    const fields = { userId: actor.id, userShipId: row.id };
    if (loan.borrower_user_id === null) throw fleetRefusal(organizationId, 'NAME_FIRST', fields);
    if (loan.nudged_at !== null && nowMs - Date.parse(loan.nudged_at) < DAY_MS) throw fleetRefusal(organizationId, 'NUDGED_TODAY', fields);
    // A nudge is only its notice: a borrower who can no longer be told (gone, or on the Client role) is refused in words,
    // nothing written, never a nudge "sent" to nobody.
    if (!(await borrowerReachable(organizationId, loan.borrower_user_id))) throw fleetRefusal(organizationId, 'BORROWER_GONE', fields);
    const nudgedAt = new Date(nowMs).toISOString();
    // Claim-first on the nudged_at read: of two nudges at once, one is sent.
    let q = supabase.from('fleet_loans').update({ nudged_at: nudgedAt, nudge_count: loan.nudge_count + 1 })
        .eq('id', loan.id).eq('organization_id', organizationId).is('returned_at', null);
    q = loan.nudged_at === null ? q.is('nudged_at', null) : q.eq('nudged_at', loan.nudged_at);
    const { data, error } = await q.select('id');
    handleSupabaseError({ error, message: "Couldn't send the nudge. Try again." });
    if (!Array.isArray(data) || data.length === 0) throw fleetRefusal(organizationId, 'NUDGED_TODAY', fields);
    if (loan.borrower_user_id !== actor.id) {
        const borrowerId = loan.borrower_user_id;
        void labelForBorrower(organizationId, row, loan, borrowerId)
            .then((hullLabel) => notifyBorrower(organizationId, { borrowerId, loanId: loan.id, userShipId: row.id, hullLabel, notice: 'nudge' }));
    }
    emit(organizationId, row.id);
    return { nudgedAt };
}

export async function nameBorrower(input: { organizationId: string; actor: LoanActor; loanId: unknown; borrowerId: unknown; dueAt: unknown; nowMs?: number }): Promise<{ borrowerId: number; dueAt: string }> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('nameBorrower: organizationId is required');
    const nowMs = input.nowMs ?? Date.now();
    const { loan, row, facts } = await loanToTend(organizationId, actor, input.loanId);
    if (loan.source !== 'unrecorded' || loan.borrower_user_id !== null || loan.borrower_org_id !== null) {
        throw fleetRefusal(organizationId, 'BORROWER_RECORDED', { userId: actor.id, userShipId: row.id });
    }
    // As a lend: a gone owner's hull (fleet staff reach it only to record its return or retire it) takes no new borrower.
    if (ownerExcluded(row, await requireClientRoleId(organizationId))) throw fleetRefusal(organizationId, 'OWNER_GONE', { userId: actor.id, userShipId: row.id });
    // As a lend and a hold: a destroyed hull takes no borrower and no calendar hold (039 carried v15's markers whatever the hull).
    if (conditionOf(row) === 'destroyed') throw fleetRefusal(organizationId, 'HULL_DESTROYED', { userId: actor.id, userShipId: row.id });
    const dueAt = dueOf(organizationId, actor.id, row.id, input.dueAt, nowMs);
    const borrowerId = await assertBorrower(organizationId, actor, input.borrowerId, facts.orgOwned ? null : facts.ownerId);
    const { error } = await supabase.rpc('fleet_extend_loan', { p_org: organizationId, p_loan: loan.id, p_due_at: dueAt, p_borrower: borrowerId, p_actor: actor.id } as never);
    if (error) throw await refusalOf(organizationId, error, { actorId: actor.id, userShipId: row.id, clash: { actor, startsAt: new Date(nowMs).toISOString(), endsAt: dueAt } });
    tellOwner(organizationId, row, actor, 'borrower_recorded');
    emit(organizationId, row.id);
    return { borrowerId, dueAt };
}

// ── The seam: retire and remove ────────────────────────────────────────────────────────────────────────────

/**
 * Retire and remove (and any hard delete of a hull): the hull's open loan ended FIRST ('retired': its hold cancelled, the
 * marker off), failing closed, so no hold is left on a hull that leaves the register and fleet_bookings_has_hull_v2 never
 * refuses its delete. The owed work resolved (system:withdrawn); the borrower told, a member or a partner org (its
 * alliance officers and named flyer, `withdrawn`), never silently. Null when none was open.
 */
export async function endLoanBeforeRemoval(organizationId: string, userShipId: number, actor: { id: number } | null, hull: HullRow | null): Promise<string | null> {
    if (!organizationId) throw new Error('endLoanBeforeRemoval: organizationId is required');
    const loan = await readOpenLoan(organizationId, userShipId);
    if (!loan) return null;
    const { error } = await supabase.rpc('fleet_end_loan', { p_org: organizationId, p_loan: loan.id, p_outcome: 'retired', p_actor: actor?.id ?? null } as never);
    if (error) {
        log.warn('loan not ended before the hull left', { organizationId, code: error.code ?? null });
        throw new Error("The ship's loan could not be ended, so nothing changed. Try again.");
    }
    await resolveLoanDue(organizationId, loan.id, { by: 'system', reason: 'withdrawn' });
    await clearLoanElements(organizationId, loan.id, 'removed');
    // Unnamed when they may not open the hull (a gone owner's, a Private one, a carried loan's borrower without fleet:view)
    // or the hull was not read.
    if (loan.borrower_user_id !== null && loan.borrower_user_id !== actor?.id) {
        const borrowerId = loan.borrower_user_id;
        void (hull ? labelForBorrower(organizationId, hull, loan, borrowerId) : Promise.resolve(null))
            .then((hullLabel) => tellBorrower(organizationId, { borrowerId, loanId: loan.id, userShipId, hullLabel, notice: 'ended' }));
    }
    // A partner org's loan ends with the hull too: its alliance officers and flyer are told (best-effort, never throws).
    if (loan.borrower_org_id) void tellPartnerLoan(organizationId, loan.id, 'withdrawn');
    return loan.id;
}

// ── Bring a lent hull ───────────────────────────────────────────────────────────────────────

const OP_NOT_FOUND = 'Operation not found.';
const ELEMENTS_MAX = 50;

/**
 * A borrowed hull rides an operation on the LOAN'S OWN hold, never on a booking of the borrower's. The open ISSUED loan's
 * member borrower, as the ladder admits them (a live Loan out or org-owned hull, never a Client by the system Client ROLE
 * ID, never a gone owner's hull: the record's ONE 404), may point an element at that hold only when the operation (this
 * org's, one they may see, not concluded) runs inside it, and while no other element points at it over that window.
 * Outside the loan it is refused in words. Null when the actor holds no open issued loan on the hull: the owner's route
 * (createFleetBooking) answers then, and the loan's hold refuses it there ("It is out on loan then."). Nothing is written
 * here: the caller points the element at the hold.
 */
export async function loanHoldToBring(input: {
    organizationId: string;
    actor: LoanActor;
    userShipId: unknown;
    operationId: string;
    slotId: number;
    startsAt: string;
    endsAt: string;
    nowMs?: number;
}): Promise<{ bookingId: string; userShipId: number } | null> {
    const { organizationId, actor } = input;
    if (!organizationId) throw new Error('loanHoldToBring: organizationId is required');
    const id = hullIdOf(input.userShipId);
    if (id === null) return null;
    const { data, error } = await supabase.from('fleet_loans').select(LOAN_COLS)
        .eq('organization_id', organizationId).eq('user_ship_id', id).eq('source', 'issued').eq('borrower_user_id', actor.id)
        .is('returned_at', null).maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the loan. Try again." });
    const loan = (data as unknown as LoanRow | null) ?? null;
    if (!loan) return null;
    const fields = { userId: actor.id, userShipId: id };

    // The borrower as the ladder admits them, the record's own rule: otherwise the ONE "Ship not found.".
    const clientRoleId = await requireClientRoleId(organizationId);
    const row = (await readHullsByIds(organizationId, [id])).get(id) ?? null;
    const borrower = row ? await borrowerFactsOf(organizationId, loan, clientRoleId) : null;
    if (!row || ownerExcluded(row, clientRoleId) || !isHullBorrower({ ...hullFactsOf(row), borrower }, actor)) throw hullNotFound(organizationId, actor, id);
    if (conditionOf(row) === 'destroyed') throw fleetRefusal(organizationId, 'HULL_DESTROYED', fields);

    const op = UUID_RE.test(input.operationId) ? await loadOperation(organizationId, input.operationId) : null;
    if (!op || !(await actorSeesOperation(organizationId, op, actor))) {
        throw new SecurityDenial(OP_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id } });
    }
    if (op.status === 'Concluded') throw new Error('That operation has concluded.');
    const startMs = Date.parse(input.startsAt);
    const endMs = Date.parse(input.endsAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) throw new Error('Pick a start and an end time.');
    if (endMs <= (input.nowMs ?? Date.now())) throw new Error('That window has already ended.');

    // The loan's hold, and the operation inside it.
    const { data: holdRow, error: holdErr } = await supabase.from('fleet_bookings').select('id, starts_at, ends_at')
        .eq('organization_id', organizationId).eq('holder_kind', 'loan').eq('holder_id', loan.id).eq('state', 'held').maybeSingle();
    handleSupabaseError({ error: holdErr, message: "Couldn't read the loan. Try again." });
    const hold = (holdRow as { id: string; starts_at: string; ends_at: string } | null) ?? null;
    if (!hold || startMs < Date.parse(hold.starts_at) || endMs > Date.parse(hold.ends_at)) throw fleetRefusal(organizationId, 'OUTSIDE_LOAN', fields);

    // One operation at a time: another element on the hold over this window refuses (an operation not read counts; a
    // concluded one has flown, so its old window no longer holds the hull).
    const { data: others, error: othersErr } = await supabase.from('operation_ship_slots').select('id, operation_id')
        .eq('fleet_booking_id', hold.id).neq('id', input.slotId).order('id', { ascending: true }).limit(ELEMENTS_MAX);
    handleSupabaseError({ error: othersErr, message: "Couldn't read the loan. Try again." });
    const opIds = [...new Set(((others ?? []) as Array<{ operation_id: string }>).map((o) => String(o.operation_id).toLowerCase()))];
    if (opIds.length > 0) {
        const { data: ops, error: opsErr } = await supabase.from('operations').select('id, status, scheduled_start, scheduled_end')
            .eq('organization_id', organizationId).in('id', opIds).order('id', { ascending: true }).limit(ELEMENTS_MAX);
        handleSupabaseError({ error: opsErr, message: "Couldn't read the loan. Try again." });
        const windows = new Map(((ops ?? []) as Array<{ id: string; status: string | null; scheduled_start: string | null; scheduled_end: string | null }>)
            .map((o) => [String(o.id).toLowerCase(), o] as const));
        const overlaps = opIds.some((oid) => {
            const w = windows.get(oid);
            if (w?.status === 'Concluded') return false;
            if (!w || !w.scheduled_start || !w.scheduled_end) return true;
            return Date.parse(w.scheduled_start) < endMs && Date.parse(w.scheduled_end) > startMs;
        });
        if (overlaps) throw fleetRefusal(organizationId, 'LOAN_ON_OPERATION', fields);
    }
    return { bookingId: hold.id, userShipId: id };
}

/** The open issued loan whose hold this booking is, when its borrower is this actor (withdrawHull's borrower branch). */
export async function isBorrowerOfHold(organizationId: string, actorId: number, holdHolderId: string): Promise<boolean> {
    if (!organizationId) throw new Error('isBorrowerOfHold: organizationId is required');
    if (!UUID_RE.test(holdHolderId)) return false;
    const { data, error } = await supabase.from('fleet_loans').select('id')
        .eq('organization_id', organizationId).eq('id', holdHolderId).eq('source', 'issued').eq('borrower_user_id', actorId)
        .is('returned_at', null).maybeSingle();
    handleSupabaseError({ error, message: "Couldn't read the loan. Try again." });
    return !!data;
}

/**
 * Reading 22: a loan that ends (a return, a retire, a remove) takes its hull off every element that rode its hold. The
 * holds are read in this org, so only elements pointing at this org's booking ids are touched; each operation is told
 * (id-only). Best-effort and logged: the loan has already ended, so a failure here never answers the act as failed.
 *
 * Decision 15: a RETURN keeps the hull on the elements of an operation that already went live (`active_start_time` set),
 * riding the now released hold, so the close records it (operations.closed_hulls counts a hold released after go-live) and
 * its history says flown. Every other element is cleared, and a retire or a remove clears them all (a retired hull never
 * counts, decision 16).
 */
async function clearLoanElements(organizationId: string, loanId: string, end: 'returned' | 'removed'): Promise<void> {
    try {
        const { data: holds, error } = await supabase.from('fleet_bookings').select('id')
            .eq('organization_id', organizationId).eq('holder_kind', 'loan').eq('holder_id', loanId).order('id', { ascending: true }).limit(ELEMENTS_MAX);
        if (error) throw error;
        const ids = ((holds ?? []) as Array<{ id: string }>).map((b) => b.id);
        if (ids.length === 0) return;
        const flew = end === 'returned' ? await operationsLiveAmong(organizationId, ids) : new Set<string>();
        let clear = supabase.from('operation_ship_slots').update({ fleet_booking_id: null, updated_at: new Date().toISOString() }).in('fleet_booking_id', ids);
        if (flew.size > 0) clear = clear.not('operation_id', 'in', `(${[...flew].join(',')})`);
        const { data: cleared, error: clearErr } = await clear.select('operation_id');
        if (clearErr) throw clearErr;
        // A kept element changed too (its hull is no longer held): its operation is told as well (by its id only where it is open:
        // lib/db/opSignal.ts, which reads the operation first, so the signal is waited for).
        const told = new Set([...((cleared ?? []) as Array<{ operation_id: string }>).map((r) => r.operation_id), ...flew]);
        await Promise.all([...told].map((operationId) => broadcastToOrg(organizationId, 'operation_update', { operationId })));
    } catch (e) {
        log.warn('a lent hull was not taken off its elements', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
}

/** The operations (this org's) that went live among those with an element on these holds. Throws on a failed read. */
async function operationsLiveAmong(organizationId: string, holdIds: readonly string[]): Promise<Set<string>> {
    const { data: riding, error } = await supabase.from('operation_ship_slots').select('operation_id')
        .in('fleet_booking_id', [...holdIds]).order('id', { ascending: true }).limit(ELEMENTS_MAX);
    if (error) throw error;
    const opIds = [...new Set(((riding ?? []) as Array<{ operation_id: string }>).map((r) => String(r.operation_id).toLowerCase()))].filter((id) => UUID_RE.test(id));
    if (opIds.length === 0) return new Set();
    const { data: live, error: liveErr } = await supabase.from('operations').select('id')
        .eq('organization_id', organizationId).in('id', opIds).not('active_start_time', 'is', null).order('id', { ascending: true }).limit(opIds.length);
    if (liveErr) throw liveErr;
    return new Set(((live ?? []) as Array<{ id: string }>).map((o) => String(o.id).toLowerCase()));
}
