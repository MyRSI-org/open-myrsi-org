/**
 * Fleet's notices, every one through the spine's notify().
 *
 *   1. a booking request → the hull's owner: an ACTION (category work, source `fleet_booking` + the booking id,
 *      pushed — the only fleet notice that pushes). Written only together with its five resolve paths, each in
 *      the write that settles it; it is server-internal, never dispatched.
 *   2. a request answered or lapsed → the officer who asked (fyi, ops_duty, bell only).
 *   3. an ask to pledge → the owner(s) (fyi, about_me, bell only): "Saying no tells nobody."
 *   4. someone else changed your hull (condition, berth, group, a booking of it cancelled) → the owner (fyi, about_me,
 *      source `fleet_hull` + the hull id, so a burst groups in the hour; bell only).
 *   5. cover lapsing in 14 days, then on the day → the owner, or fleet staff for an org-owned hull (fyi; twice, then
 *      never — the sweep's cover_told is the claim).
 *   6. a hull you booked or asked for was retired or removed → the booker (fyi, ops_duty, bell only).
 *
 * Bodies are GENERIC with a deep link: a hull's name goes only to the one person whose hull or booking it is (or, for
 * an org-owned hull, to fleet staff, who may all read it); no operation name rides a notice. Nothing goes to Discord.
 * A notice that cannot be written is logged and never fails the act that caused it.
 */
import { supabase } from './common.js';
import { notify, resolveNotifications } from './notifications.js';
import { ownerExcluded, reachableByOthers } from './fleetFilters.js';
import { log as baseLog } from '../log.js';
import type { ResolvedBy } from '../notificationSpine.js';

const log = baseLog.child({ module: 'db.fleetNotices' });

export const FLEET_BOOKING_SOURCE = 'fleet_booking';
export const FLEET_HULL_SOURCE = 'fleet_hull';
export const FLEET_ASK_SOURCE = 'fleet_ask';
export const FLEET_COVER_SOURCE = 'fleet_cover';

/** The bell row's type for a booking request (the resolve narrows on nothing else: one kind of owed work per booking). */
export const BOOKING_REQUEST_TYPE = 'fleet_booking_request';

const hullLink = (userShipId: number): string => `?view=fleet&hull=${userShipId}`;
const hangarLink = '?view=fleet&page=hangar';
const bookingsLink = '?view=fleet&page=bookings';

async function quietly(what: string, organizationId: string, fn: () => Promise<unknown>): Promise<void> {
    try { await fn(); } catch (e) { log.warn(`fleet notice not written: ${what}`, { organizationId, kind: e instanceof Error ? e.name : typeof e }); }
}

/** 1 — the owner's owed work: answer a booking request. */
export function notifyBookingRequest(organizationId: string, p: { bookingId: string; ownerId: number; userShipId: number; hullLabel: string }): Promise<void> {
    return quietly('booking request', organizationId, () => notify({
        organizationId,
        to: { users: [p.ownerId] },
        kind: 'action',
        category: 'work',
        source: FLEET_BOOKING_SOURCE,
        sourceId: p.bookingId,
        type: BOOKING_REQUEST_TYPE,
        title: `A fleet officer asked to book ${p.hullLabel}`,
        body: 'Open it to say yes or no. Nothing is booked until you answer.',
        link: hullLink(p.userShipId),
        metadata: { userShipId: p.userShipId },
    }));
}

/** The one resolver of a booking request's owed work (server-internal; every settling write calls it). */
export async function resolveBookingRequest(organizationId: string, bookingId: string, resolvedBy: ResolvedBy): Promise<number> {
    try {
        return await resolveNotifications({ organizationId, source: FLEET_BOOKING_SOURCE, sourceId: bookingId, resolvedBy, scope: 'group' });
    } catch (e) {
        log.warn('booking request not resolved', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return 0;
    }
}

export type RequestOutcome = 'approved' | 'declined' | 'lapsed' | 'withdrawn';

const OUTCOME_TITLE: Readonly<Record<Exclude<RequestOutcome, 'withdrawn'>, string>> = {
    approved: 'Your booking request was approved',
    declined: 'Your booking request was declined',
    lapsed: 'Your booking request lapsed unanswered',
};

/** 2 — the officer who asked, told how it ended. */
export function notifyRequestOutcome(organizationId: string, p: { bookingId: string; requesterId: number | null; outcome: Exclude<RequestOutcome, 'withdrawn'> }): Promise<void> {
    if (!p.requesterId) return Promise.resolve();
    return quietly('request outcome', organizationId, () => notify({
        organizationId,
        to: { users: [p.requesterId as number] },
        kind: 'fyi',
        category: 'ops_duty',
        source: FLEET_BOOKING_SOURCE,
        sourceId: p.bookingId,
        type: 'fleet_booking_outcome',
        title: OUTCOME_TITLE[p.outcome],
        body: 'Open the bookings to see the week.',
        link: bookingsLink,
        push: false,
    }));
}

/** 3 — an ask to pledge (or to share, for a private hull — unnamed: the ask goes to its owner without anyone learning who). */
export function notifyAskClaim(organizationId: string, p: { ownerIds: number[]; subjectKey: string; hullLabel: string | null; userShipId: number | null }): Promise<void> {
    if (p.ownerIds.length === 0) return Promise.resolve();
    return quietly('ask to pledge', organizationId, () => notify({
        organizationId,
        to: { users: p.ownerIds },
        kind: 'fyi',
        category: 'about_me',
        source: FLEET_ASK_SOURCE,
        sourceId: p.subjectKey,
        type: 'fleet_ask_claim',
        title: p.hullLabel ? `Fleet staff asked if you would pledge ${p.hullLabel}` : 'Fleet staff asked if you would pledge a ship',
        body: p.hullLabel ? `Open ${p.hullLabel} to choose. Saying no tells nobody.` : 'Open your hangar to choose. Saying no tells nobody.',
        link: p.userShipId ? hullLink(p.userShipId) : hangarLink,
        push: false,
    }));
}

export type HullChange = 'condition' | 'berth' | 'group' | 'booking_cancelled' | 'lent' | 'returned' | 'borrower_recorded' | 'claim_settled'
    | 'repair_raised' | 'repaired';

const CHANGE_TITLE: Readonly<Record<HullChange, (hull: string) => string>> = {
    condition: (h) => `Fleet staff changed the condition of ${h}`,
    berth: (h) => `Fleet staff moved ${h} to another berth`,
    group: (h) => `Fleet staff placed ${h} in a fleet group`,
    booking_cancelled: (h) => `A booking of ${h} was cancelled`,
    // Staff lend a member's Loan out hull on that standing consent, record its return, or name who has a carried one.
    lent: (h) => `Fleet staff lent ${h}`,
    returned: (h) => `Fleet staff recorded ${h} back`,
    borrower_recorded: (h) => `Fleet staff recorded who has ${h}`,
    claim_settled: (h) => `Fleet staff settled the claim on ${h}`,
    // Someone else (fleet staff, or its borrower) reported damage on the hull, or closed its repair.
    repair_raised: (h) => `Damage was reported on ${h}`,
    repaired: (h) => `${h} was repaired`,
};

/** 4 — someone else changed your hull. */
export function notifyHullChanged(organizationId: string, p: { ownerId: number; userShipId: number; hullLabel: string; change: HullChange }): Promise<void> {
    return quietly('hull changed', organizationId, () => notify({
        organizationId,
        to: { users: [p.ownerId] },
        kind: 'fyi',
        category: 'about_me',
        source: FLEET_HULL_SOURCE,
        sourceId: String(p.userShipId),
        type: 'fleet_hull_changed',
        title: CHANGE_TITLE[p.change](p.hullLabel),
        body: 'Open it to see the change and who made it.',
        link: hullLink(p.userShipId),
        push: false,
    }));
}

/** 5 — cover lapsing (14 days out) or lapsed (on the day). */
export function notifyCoverLapse(organizationId: string, p: { to: { users: number[] } | { permission: 'fleet:manage' }; userShipId: number; hullLabel: string; stage: 'soon' | 'today'; coverUntil: string }): Promise<void> {
    return quietly('cover lapse', organizationId, () => notify({
        organizationId,
        to: p.to,
        kind: 'fyi',
        category: 'about_me',
        source: FLEET_COVER_SOURCE,
        sourceId: `${p.userShipId}:${p.coverUntil}`,
        type: 'fleet_cover',
        title: p.stage === 'soon' ? `Cover on ${p.hullLabel} lapses on ${p.coverUntil}` : `Cover on ${p.hullLabel} lapses today`,
        body: p.stage === 'soon' ? 'You will be told once more, on the day. Update it on the hull if you renewed.' : 'Update it on the hull if you renewed.',
        link: hullLink(p.userShipId),
        push: false,
    }));
}

/** 6 — a hull you booked or asked for left the register. */
export function notifyHullGone(organizationId: string, p: { bookerIds: number[] }): Promise<void> {
    const ids = [...new Set(p.bookerIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (ids.length === 0) return Promise.resolve();
    return quietly('hull gone', organizationId, () => notify({
        organizationId,
        to: { users: ids },
        kind: 'fyi',
        category: 'ops_duty',
        source: FLEET_HULL_SOURCE,
        type: 'fleet_hull_gone',
        title: 'A ship you booked or asked for left the register',
        body: 'Its bookings and requests ended. Open the bookings to find another.',
        link: bookingsLink,
        push: false,
    }));
}

// ── loans. A hull's name goes to its owner and its borrower; the actor is never told of their own act; a notice never
// fails its act. ──────────────────────────────────────────────────────────────────────

/** A loan's source on the spine: `fleet_loan` + the loan id (the clock's owed `fleet_loan_due` row uses it too). */
export const FLEET_LOAN_SOURCE = 'fleet_loan';
/** The owed type the loan clock writes (sweeps/fleet.ts half 4, oweLoanDue); every resolve path resolves by the loan's source. */
export const LOAN_DUE_TYPE = 'fleet_loan_due';

export type LoanNotice = 'out' | 'nudge' | 'extended' | 'ended' | 'overdue';

const LOAN_NOTICE: Readonly<Record<LoanNotice, { type: string; push: boolean; title: (h: string) => string; body: string }>> = {
    out: { type: 'fleet_loan_out', push: true, title: (h) => `${h} was lent to you`, body: 'Open it to see when it is due back.' },
    // The loan clock (sweeps/fleet.ts half 4): once, when the due date passes with the hull not back.
    overdue: { type: 'fleet_loan_overdue', push: true, title: (h) => `${h} is due back`, body: 'Its due date has passed. Bring it back, or ask for more time.' },
    nudge: { type: 'fleet_loan_nudge', push: true, title: (h) => `A reminder: ${h} is due back`, body: 'Open it to see when it is due.' },
    extended: { type: 'fleet_loan_extended', push: false, title: (h) => `Your loan of ${h} was extended`, body: 'Open it to see the new date.' },
    ended: { type: 'fleet_loan_ended', push: false, title: (h) => `${h} was retired, so your loan of it ended`, body: 'Nothing for you to do.' },
};

/** A borrower who may not open the hull (`hullLabel` null: its owner gone, or it is hidden from them) is told without its name or link. */
const LOAN_NOTICE_UNNAMED: Readonly<Record<LoanNotice, { title: string; body: string }>> = {
    out: { title: 'A ship was lent to you', body: 'Ask fleet staff for the details.' },
    overdue: { title: 'A ship you borrowed is due back', body: 'Its due date has passed. Bring it back, or ask fleet staff for more time.' },
    nudge: { title: 'A reminder: a ship you borrowed is due back', body: 'Bring it back, or ask fleet staff for more time.' },
    extended: { title: 'Your loan of a ship was extended', body: 'Ask fleet staff for the new date.' },
    ended: { title: 'A ship you borrowed was retired, so your loan of it ended', body: 'Nothing for you to do.' },
};

/** The borrower, told (never the actor: the caller leaves them out). */
export function notifyBorrower(organizationId: string, p: { borrowerId: number; loanId: string; userShipId: number; hullLabel: string | null; notice: LoanNotice }): Promise<void> {
    const n = LOAN_NOTICE[p.notice];
    const unnamed = p.hullLabel === null ? LOAN_NOTICE_UNNAMED[p.notice] : null;
    return quietly(`loan ${p.notice}`, organizationId, () => notify({
        organizationId,
        to: { users: [p.borrowerId] },
        kind: 'fyi',
        category: 'about_me',
        source: FLEET_LOAN_SOURCE,
        sourceId: p.loanId,
        type: n.type,
        title: unnamed ? unnamed.title : n.title(p.hullLabel as string),
        body: unnamed ? unnamed.body : n.body,
        link: p.notice === 'ended' || unnamed ? hangarLink : hullLink(p.userShipId),
        // Pushed by the spine's default; a bell-only notice says so.
        ...(n.push ? {} : { push: false as const }),
    }));
}

/**
 * The loan's owed work resolved (server-internal; never dispatched): the return, an extension, a retire or a remove end
 * what `fleet_loan_due` asked for. Never throws.
 */
export async function resolveLoanDue(organizationId: string, loanId: string, resolvedBy: ResolvedBy): Promise<number> {
    try {
        return await resolveNotifications({ organizationId, source: FLEET_LOAN_SOURCE, sourceId: loanId, resolvedBy, scope: 'group', types: [LOAN_DUE_TYPE] });
    } catch (e) {
        log.warn('loan owed work not resolved', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return 0;
    }
}

/** Who the owed `fleet_loan_due` row is for: the hull's owner, or fleet staff (an org-owned hull, or its owner gone). */
export type LoanDueTo = { users: [number] } | { permission: 'fleet:manage' };

/**
 * The loan clock's owed work (half 4): the hull is not back by its due date. ONE row per loan (source `fleet_loan` + the
 * loan id), resolved by every path that ends what it asks for: the return, an extension, the Lent out marker's end, a
 * retire, a remove (each through resolveLoanDue), and the owner gone (reoweLoanDueToStaff). `hullLabel` is null for
 * fleet staff on a member's hull: the name goes only to its owner (or to staff for an org-owned hull).
 *
 * The caller read the loan earlier (the clock's claim, the owner's row closed), so a return, a retire or an extension
 * that landed in between found no row to resolve: once the row is written the loan is read again, and if it has ended
 * or is no longer due by `dueBy` the row is resolved here (requestBooking's settleIfEnded, for a loan).
 */
export async function oweLoanDue(organizationId: string, p: { loanId: string; userShipId: number; to: LoanDueTo; hullLabel: string | null; dueBy: number }): Promise<void> {
    await quietly('loan due', organizationId, () => notify({
        organizationId,
        to: p.to,
        kind: 'action',
        category: 'work',
        source: FLEET_LOAN_SOURCE,
        sourceId: p.loanId,
        type: LOAN_DUE_TYPE,
        title: p.hullLabel ? `${p.hullLabel} is not back from its loan` : 'A ship on loan is not back',
        body: 'Its due date has passed. Record its return, or extend the loan.',
        link: hullLink(p.userShipId),
        metadata: { userShipId: p.userShipId },
    }));
    await settleLoanDueIfEnded(organizationId, p.loanId, p.dueBy);
}

/**
 * The loan read again after its owed row was written: returned (or retired), or extended past `dueBy`, and the row is
 * resolved as that path would have (the return's member, else system:withdrawn). A read that fails is logged and leaves
 * the row (the loan is then still open to the return and the extension, which resolve it). Never throws.
 */
async function settleLoanDueIfEnded(organizationId: string, loanId: string, dueBy: number): Promise<void> {
    const { data, error } = await supabase.from('fleet_loans').select('returned_at, returned_by, return_outcome, due_at')
        .eq('id', loanId).eq('organization_id', organizationId).maybeSingle();
    if (error) { log.warn('loan owed work: not re-read after its notice', { organizationId, code: (error as { code?: string }).code ?? null }); return; }
    const l = data as { returned_at: string | null; returned_by: number | null; return_outcome: string | null; due_at: string | null } | null;
    if (l && l.returned_at === null && l.due_at !== null && Date.parse(l.due_at) <= dueBy) return;
    const byMember = !!l && l.returned_at !== null && l.return_outcome !== 'retired' && l.returned_by !== null;
    await resolveLoanDue(organizationId, loanId, byMember ? { by: 'user', userId: l.returned_by as number } : { by: 'system', reason: 'withdrawn' });
}

/**
 * The loan clock's owed row to a member's hull's owner (half 4), then the owner read again. The clock read their standing
 * before its claim, so an owner who left in between met fleetMemberGone's re-owe with no row yet to move; if they are gone
 * now, the row is moved here (reoweLoanDueToStaff). Whichever of the two runs second sees the other's write, so the row
 * never stays with a gone owner. A failed re-read is logged and leaves the row (the departure's own re-owe ran before it
 * only if the owner left before the write). Never throws.
 */
export async function oweLoanDueToOwner(organizationId: string, p: { loanId: string; userShipId: number; ownerId: number; hullLabel: string | null; dueBy: number; clientRoleId: number }): Promise<void> {
    await oweLoanDue(organizationId, { loanId: p.loanId, userShipId: p.userShipId, to: { users: [p.ownerId] }, hullLabel: p.hullLabel, dueBy: p.dueBy });
    const { data, error } = await supabase.from('users').select('id, role_id, deleted_at')
        .eq('organization_id', organizationId).eq('id', p.ownerId).maybeSingle();
    if (error) { log.warn('loan owed work: the owner not re-read after its notice', { organizationId, code: (error as { code?: string }).code ?? null }); return; }
    const o = data as { id: number; role_id: number | null; deleted_at: string | null } | null;
    const owner = o ? { id: o.id, name: null, avatar_url: null, role_id: o.role_id, deleted_at: o.deleted_at } : null;
    if (!ownerExcluded({ org_owned: false, owner }, p.clientRoleId)) return;
    await reoweLoanDueToStaff(organizationId, { loanId: p.loanId, userShipId: p.userShipId, ownerId: p.ownerId, nowMs: p.dueBy });
}

/**
 * The owner gone (fleetGone.ts, and oweLoanDueToOwner): THEIR open `fleet_loan_due` row closes (`system:member_left`) and
 * the same work is owed again to fleet staff, never naming the hull, but only for a hull staff may open
 * (reachableByOthers): a member's Private hull is the ONE "Ship not found." to them, so its row is closed and owed to
 * nobody. The hull is read first, here, after the owner has gone (their rung can no longer move); a read that fails
 * changes nothing. Only when a row of theirs was open: a second call re-owes nothing. True when staff were owed it.
 */
export async function reoweLoanDueToStaff(organizationId: string, p: { loanId: string; userShipId: number; ownerId: number; nowMs?: number }): Promise<boolean> {
    const { data: hull, error: hullError } = await supabase.from('user_ships').select('id, org_owned, claim_level')
        .eq('organization_id', organizationId).eq('id', p.userShipId).maybeSingle();
    if (hullError) { log.warn('loan owed work not re-owed: its hull could not be read', { organizationId, code: (hullError as { code?: string }).code ?? null }); return false; }
    let closed: number;
    try {
        closed = await resolveNotifications({
            organizationId, source: FLEET_LOAN_SOURCE, sourceId: p.loanId, resolvedBy: { by: 'system', reason: 'member_left' },
            scope: 'self', userId: p.ownerId, types: [LOAN_DUE_TYPE],
        });
    } catch (e) {
        log.warn('loan owed work not re-owed', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return false;
    }
    if (closed === 0) return false;
    // No hull (it cannot be: the loan's FK) or a member's Private hull: nobody else could ever resolve it.
    const h = hull as { org_owned: boolean | null; claim_level: string | null } | null;
    if (!h || !reachableByOthers(h)) return false;
    await oweLoanDue(organizationId, { loanId: p.loanId, userShipId: p.userShipId, to: { permission: 'fleet:manage' }, hullLabel: null, dueBy: p.nowMs ?? Date.now() });
    return true;
}

/** Day three overdue (half 5): fleet staff, the owner left out, once. Generic: no hull name, no borrower. */
export function notifyLoanOverdueStaff(organizationId: string, p: { loanId: string; userShipId: number; excludeUserIds: number[] }): Promise<void> {
    return quietly('loan overdue staff', organizationId, () => notify({
        organizationId,
        to: { permission: 'fleet:manage' },
        kind: 'fyi',
        category: 'ops_duty',
        source: FLEET_LOAN_SOURCE,
        sourceId: p.loanId,
        type: 'fleet_loan_overdue_staff',
        title: 'A ship on loan is three days overdue',
        body: 'Open it to see the loan.',
        link: hullLink(p.userShipId),
        push: false,
        ...(p.excludeUserIds.length > 0 ? { excludeUserIds: p.excludeUserIds } : {}),
    }));
}

/** A claim settled by its timer (half 6): the owner, or fleet staff for an org-owned hull (who may read its name). */
export function notifyClaimSettled(organizationId: string, p: { userShipId: number; to: { users: [number] } | { permission: 'fleet:manage' }; hullLabel: string }): Promise<void> {
    return quietly('claim settled', organizationId, () => notify({
        organizationId,
        to: p.to,
        kind: 'fyi',
        category: 'about_me',
        source: FLEET_HULL_SOURCE,
        sourceId: String(p.userShipId),
        type: 'fleet_claim_settled',
        title: `The claim on ${p.hullLabel} settled`,
        body: 'It is back as flyable.',
        link: hullLink(p.userShipId),
        push: false,
    }));
}

/**
 * A borrower gone (fleetGone.ts): the loan stays open (the hull is still out); each owner told once, of all their hulls
 * that member held (fleet staff for org-owned hulls, which they may name). Never the member's name.
 */
export function notifyBorrowerGone(organizationId: string, p: { to: { users: [number] } | { permission: 'fleet:manage' }; hulls: Array<{ userShipId: number; hullLabel: string }> }): Promise<void> {
    if (p.hulls.length === 0) return Promise.resolve();
    const one = p.hulls.length === 1 ? p.hulls[0] : null;
    return quietly('borrower gone', organizationId, () => notify({
        organizationId,
        to: p.to,
        kind: 'fyi',
        category: 'about_me',
        source: FLEET_LOAN_SOURCE,
        type: 'fleet_loan_borrower_gone',
        title: one ? `The member who has ${one.hullLabel} left the org` : `The member who borrowed ${p.hulls.length} ships left the org`,
        body: 'The loan stays open. Record the return when it is back.',
        link: one ? hullLink(one.userShipId) : hangarLink,
        push: false,
    }));
}

// ── Repairs (lib/db/fleetRepairs.ts). A hull's name only to fleet staff for an org-owned hull, or to its owner; the actor
// never told of their own act; a notice never fails its act. ─────────────────────────

/** A repair's source on the spine: `fleet_repair` + the repair id. */
export const FLEET_REPAIR_SOURCE = 'fleet_repair';
/** The owed type: a repair nobody has. */
export const REPAIR_OWED_TYPE = 'fleet_repair';

/**
 * The owed `fleet_repair` row (action, work, bell): a repair nobody has, to fleet staff, the raiser left out. Resolved by
 * every path that gives it someone or ends it: taken, assigned, closed, withdrawn, the hull retired or removed (each
 * through resolveRepairOwed); a gone assignee's job owes it again (fleetRepairs.ts returnGoneAssigneeRepairs). `hullLabel`
 * is null for a member's hull: the name goes to staff only for an org-owned hull.
 *
 * The caller wrote the repair (or put it back to open) a moment earlier, so a take, an assign, a close or a withdraw that
 * landed in between found no row to resolve: once the row is written the repair is read again, and if it is no longer
 * open the row is resolved as that path would have (its member, else system:withdrawn). Never throws.
 */
export async function oweRepair(organizationId: string, p: { repairId: string; userShipId: number; hullLabel: string | null; excludeUserIds: number[] }): Promise<void> {
    const exclude = [...new Set(p.excludeUserIds.filter((id) => Number.isInteger(id) && id > 0))];
    await quietly('repair owed', organizationId, () => notify({
        organizationId,
        to: { permission: 'fleet:manage' },
        kind: 'action',
        category: 'work',
        source: FLEET_REPAIR_SOURCE,
        sourceId: p.repairId,
        type: REPAIR_OWED_TYPE,
        title: p.hullLabel ? `${p.hullLabel} needs a repair` : 'A ship needs a repair',
        body: 'Nobody has the job yet. Open it to take it or give it to someone.',
        link: hullLink(p.userShipId),
        push: false,
        metadata: { userShipId: p.userShipId },
        ...(exclude.length > 0 ? { excludeUserIds: exclude } : {}),
    }));
    const { data, error } = await supabase.from('fleet_repairs').select('state, assigned_by, closed_by')
        .eq('id', p.repairId).eq('organization_id', organizationId).maybeSingle();
    if (error) { log.warn('repair owed work: not re-read after its notice', { organizationId, code: (error as { code?: string }).code ?? null }); return; }
    const r = data as { state: string; assigned_by: number | null; closed_by: number | null } | null;
    if (r && r.state === 'open') return;
    const by = r?.state === 'in_hand' ? r.assigned_by : (r?.closed_by ?? null);
    await resolveRepairOwed(organizationId, p.repairId, by !== null && by !== undefined ? { by: 'user', userId: by } : { by: 'system', reason: 'withdrawn' });
}

/** The repair's owed work resolved (server-internal; never dispatched). Never throws. */
export async function resolveRepairOwed(organizationId: string, repairId: string, resolvedBy: ResolvedBy): Promise<number> {
    try {
        return await resolveNotifications({ organizationId, source: FLEET_REPAIR_SOURCE, sourceId: repairId, resolvedBy, scope: 'group', types: [REPAIR_OWED_TYPE] });
    } catch (e) {
        log.warn('repair owed work not resolved', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        return 0;
    }
}

/** A repair job given to someone (fyi, ops_duty, bell): the assignee, never the one who assigned it. */
export function notifyRepairAssigned(organizationId: string, p: { assigneeId: number; repairId: string; userShipId: number; hullLabel: string | null }): Promise<void> {
    return quietly('repair assigned', organizationId, () => notify({
        organizationId,
        to: { users: [p.assigneeId] },
        kind: 'fyi',
        category: 'ops_duty',
        source: FLEET_REPAIR_SOURCE,
        sourceId: p.repairId,
        type: 'fleet_repair_assigned',
        title: p.hullLabel ? `The repair of ${p.hullLabel} is yours` : 'A repair job is yours',
        body: 'Open it to see what is wrong.',
        link: hullLink(p.userShipId),
        push: false,
    }));
}

/**
 * Generic rows in the partner's tenant, to its alliance:manage holders and the flyer they named). The loan is read in
 * the lender's org; a member's loan tells nobody. Never throws.
 */
export type TellPartnerLoan = (organizationId: string, loanId: string, kind: 'out' | 'returned' | 'lost' | 'extended' | 'overdue' | 'ended' | 'withdrawn') => Promise<void>;
export const tellPartnerLoan: TellPartnerLoan = async (organizationId, loanId, kind) => {
    const { tellPartnerLoan: tell } = await import('./alliances/notices.js');
    await tell(organizationId, loanId, kind);
};

/**
 * The partner org holding hulls on loan left the platform (fleetGone.ts fleetOrgGone). Each loan stays open (the hull is
 * still out, as a gone member's does); each owner told once, of all their hulls that org held (fleet staff for org-owned
 * hulls). Never the org's name.
 */
export function notifyBorrowerOrgGone(organizationId: string, p: { to: { users: [number] } | { permission: 'fleet:manage' }; hulls: Array<{ userShipId: number; hullLabel: string }> }): Promise<void> {
    if (p.hulls.length === 0) return Promise.resolve();
    const one = p.hulls.length === 1 ? p.hulls[0] : null;
    return quietly('borrowing org gone', organizationId, () => notify({
        organizationId,
        to: p.to,
        kind: 'fyi',
        category: 'about_me',
        source: FLEET_LOAN_SOURCE,
        type: 'fleet_loan_partner_gone',
        title: one ? `The allied org that has ${one.hullLabel} left` : `The allied org that borrowed ${p.hulls.length} ships left`,
        body: 'The loan stays open. Record the return when it is back.',
        link: one ? hullLink(one.userShipId) : hangarLink,
        push: false,
    }));
}

/** The label a notice uses for a hull: its name, else its model. */
export const hullLabelOf = (row: { custom_name?: string | null; ship?: { name?: string | null } | null }): string =>
    (row.custom_name && row.custom_name.trim()) || row.ship?.name || 'your ship';

// ── diagrams ────────────────────────────────────────────────────────────────────────────────────────────

export const FLEET_DIAGRAM_SOURCE = 'fleet_diagram';
export const DIAGRAM_UNACHIEVABLE_TYPE = 'fleet_diagram_unachievable';

/**
 * Half 7: a diagram attached to an operation starting within 7 days can no longer be flown as drawn. Its author and
 * each affected group's commander, each already held to fleet:view and the operation's projection by the clock (fyi,
 * ops_duty, bell only). Generic: no operation, diagram, ship or member named; the link opens the diagram, whose read
 * admits only what the reader may see.
 */
export function notifyDiagramUnachievable(organizationId: string, p: { diagramId: string; userIds: number[] }): Promise<void> {
    if (p.userIds.length === 0) return Promise.resolve();
    return quietly('diagram unachievable', organizationId, () => notify({
        organizationId,
        to: { users: [...new Set(p.userIds)] },
        kind: 'fyi',
        category: 'ops_duty',
        source: FLEET_DIAGRAM_SOURCE,
        sourceId: p.diagramId,
        type: DIAGRAM_UNACHIEVABLE_TYPE,
        title: "A diagram for an upcoming operation can't be flown as drawn",
        body: 'Open it to see which ships stop it.',
        link: `?view=fleet&page=diagrams&diagram=${p.diagramId}`,
        push: false,
    }));
}
