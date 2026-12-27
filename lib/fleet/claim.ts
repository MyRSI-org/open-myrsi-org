/**
 * The claim ladder. Pure: both programs import it.
 *
 * A hull's claim level is what the ORG may do with it, and only its owner sets it — no officer, no
 * Admin. Each rung adds one capability.
 *
 *   private   nobody's business: no row anywhere but the owner's own; counted in the org's totals, per
 *             capability and per group, never per owner or per berth. visible listed: model, role, size,
 *             crew, berth, condition, owner and its name, no loadout notes. pledged the same, and
 *             plannable: an officer may REQUEST it for an operation the owner can see; the owner says yes
 *             each time. loanable the same, plus the loadout notes ("Everything"); flown by others under
 *             a loan record (loans arrive later). Org-owned hulls are always here and skip the ladder:
 *             fleet staff book them directly.
 *
 * An archived (sold / destroyed) hull is the owner's and fleet staff's only, and out of every count.
 */

export const CLAIM_LEVELS = ['private', 'visible', 'pledged', 'loanable'] as const;
export type ClaimLevel = typeof CLAIM_LEVELS[number];

/** The one set of names a screen shows for the levels, each read after "Visibility". */
export const VISIBILITY_NAMES: Readonly<Record<ClaimLevel, string>> = Object.freeze({
    private: 'Private', visible: 'Visible', pledged: 'Pledged', loanable: 'Loanable',
});

/** The labels a hull's history rows are STORED with (fleet_hull_events). Never shown as they are: `storedVisibility` names them. */
export const CLAIM_HISTORY_LABELS: Readonly<Record<ClaimLevel, string>> = Object.freeze({
    private: 'Private', visible: 'Visible', pledged: 'Pledge', loanable: 'Loan out',
});

/** A stored history label as the screen names it ("Loan out" reads "Loanable"); a label no level has stays as it is. */
export const storedVisibility = (label: string): string => {
    const level = CLAIM_LEVELS.find((l) => CLAIM_HISTORY_LABELS[l] === label);
    return level ? VISIBILITY_NAMES[level] : label;
};

export const isClaimLevel = (v: unknown): v is ClaimLevel => typeof v === 'string' && (CLAIM_LEVELS as readonly string[]).includes(v);

/** A stored rung. Anything unknown reads as the most withheld rung, never as a shared one. */
export const claimOf = (v: unknown): ClaimLevel => (isClaimLevel(v) ? v : 'private');

/** Rungs a booking request may be raised against. */
export const REQUESTABLE_LEVELS: readonly ClaimLevel[] = ['pledged', 'loanable'];

/** Who is looking: the server-resolved id and permission set (never a payload value). */
export interface FleetViewer {
    id: number;
    permissions?: readonly string[] | null;
}

/** The facts the ladder reads off a hull row. */
export interface HullFacts {
    ownerId: number;
    claimLevel: ClaimLevel;
    orgOwned: boolean;
    archived: boolean;
    /**
     * The open ISSUED loan's member borrower, when the caller read it (a carried, unrecorded loan has none, even once its
     * borrower is named). `client` is the caller's comparison of the borrower's role with the org's system Client ROLE
     * ID, never what the role holds. Absent: no borrower access anywhere.
     */
    borrower?: { id: number; client: boolean } | null;
}

/**
 * What a viewer may see of a hull: 'owner' everything (the owner of a member's hull; fleet staff on an org-owned
 * hull); 'borrower' the open issued loan's borrower, short of the owner: the hull with its notes, the loan band and
 * its
 *              condition; never claim, berth, notes, retire or bookings. On a live hull at Loan out or org-owned only (a
 *              Private hull stays withheld from its borrower too), never a Client by role id; the return takes it away;
 *   'notes'    listed, with the loadout notes (Loan out, and any org-owned hull, to any fleet viewer);
 *   'listed'   listed, no notes (Visible, Pledge);
 *   'none'     no row (a private hull not yours; an archived hull for anyone but its owner and fleet staff).
 * `manage` is the viewer's fleet:manage (resolved through the ladder by the caller).
 */
export type HullAccess = 'owner' | 'borrower' | 'notes' | 'listed' | 'none';

/** Is this viewer the hull's borrower, as the ladder admits one (see HullAccess)? */
export function isHullBorrower(h: HullFacts, viewer: FleetViewer): boolean {
    const b = h.borrower;
    if (!b || b.client || b.id !== viewer.id || h.archived) return false;
    return h.orgOwned || h.claimLevel === 'loanable';
}

export function hullAccess(h: HullFacts, viewer: FleetViewer, manage: boolean): HullAccess {
    const own = !h.orgOwned && h.ownerId === viewer.id;
    if (own) return 'owner';
    if (h.orgOwned) return manage ? 'owner' : (h.archived ? 'none' : (isHullBorrower(h, viewer) ? 'borrower' : 'notes'));
    if (h.archived) return manage && h.claimLevel !== 'private' ? 'listed' : 'none';
    if (isHullBorrower(h, viewer)) return 'borrower';
    switch (h.claimLevel) {
        case 'loanable': return 'notes';
        case 'pledged':
        case 'visible': return 'listed';
        default: return 'none';
    }
}

/** May this viewer change the claim level? The owner of a member's hull, and nobody else — ever. */
export const maySetClaim = (h: HullFacts, viewer: FleetViewer): boolean => !h.orgOwned && h.ownerId === viewer.id;

/**
 * The owner's own edits (name, notes, star, cover, markers, retire): the owner of a member's hull; fleet staff on an
 * org-owned hull. `departedOwner` lets fleet staff retire a departed member's hull (nothing else).
 */
export function mayEditAsOwner(h: HullFacts, viewer: FleetViewer, manage: boolean): boolean {
    if (h.orgOwned) return manage;
    return h.ownerId === viewer.id;
}

/**
 * Condition and berth: the owner, or fleet staff on any SHARED hull (Visible or better) — the owner is told each
 * time. A private hull is invisible to staff, so they cannot act on it.
 */
export function mayReportOrMove(h: HullFacts, viewer: FleetViewer, manage: boolean): boolean {
    if (mayEditAsOwner(h, viewer, manage)) return true;
    return manage && !h.archived && h.claimLevel !== 'private';
}

// ── loans ──────────────────────────────────────────

/**
 * May this viewer lend this hull? A member's hull only at Loan out, by its owner or by fleet staff on that standing
 * consent (the owner told); an org-owned hull by fleet staff. The owner too lends only at Loan out. The condition and
 * an open loan are the writer's (fleet_lend reads them under the hull's lock).
 */
export type LendVerdict = 'ok' | 'forbidden' | 'retired' | 'not_loanable';
export function mayLend(h: HullFacts, viewer: FleetViewer, manage: boolean): LendVerdict {
    if (h.orgOwned ? !manage : (h.ownerId !== viewer.id && !manage)) return 'forbidden';
    if (h.archived) return 'retired';
    if (!h.orgOwned && h.claimLevel !== 'loanable') return 'not_loanable';
    return 'ok';
}

/** Return, nudge, extend, and name the borrower of a carried loan: the hull's owner or fleet staff (org-owned: staff). */
export function mayTendLoan(h: HullFacts, viewer: FleetViewer, manage: boolean): boolean {
    if (h.orgOwned) return manage;
    return h.ownerId === viewer.id || manage;
}

/**
 * Reading 18, the rung lock: a member's hull may not go below Loan out while an ISSUED loan is open ("Record the return
 * first."); a carried (unrecorded) loan is a fact, not a consent, and locks nothing.
 */
export function rungLockedByLoan(openLoanSource: 'issued' | 'unrecorded' | null, level: ClaimLevel): boolean {
    return openLoanSource === 'issued' && level !== 'loanable';
}

/**
 * Reading 16: what a PARTNER org may see of a hull: a live, flyable hull not out on loan, at Loan out or org-owned, by
 * model, size and capability only ('model'); never a member's hull name or owner. Anything else is 'none'.
 */
export function partnerHullAccess(h: HullFacts & { condition: string; lent: boolean }): 'model' | 'none' {
    if (h.archived || h.lent || h.condition !== 'flyable') return 'none';
    return h.orgOwned || h.claimLevel === 'loanable' ? 'model' : 'none';
}

// ── Repairs (1k "anyone can raise a repair") ─────────────────────────────
// "Staff" is mayReportOrMove's: fleet:manage on an org-owned hull or on a member's shared hull (never a Private one, which
// is the ONE 404 to them). Nothing here acts on a retired hull.

/** Raise a repair: as mayReportOrMove (the owner, fleet staff on a shared hull), or the open issued loan's borrower. */
export function mayRaiseRepair(h: HullFacts, viewer: FleetViewer, manage: boolean): boolean {
    if (h.archived) return false;
    return mayReportOrMove(h, viewer, manage) || isHullBorrower(h, viewer);
}

/** Take the job (it becomes theirs, in hand): the hull's owner, or fleet staff. */
export const mayTakeRepair = (h: HullFacts, viewer: FleetViewer, manage: boolean): boolean =>
    !h.archived && mayReportOrMove(h, viewer, manage);

/** Assign the job to someone: fleet staff only, on a hull they may reach (org-owned, or a member's hull not Private). */
export const mayAssignRepair = (h: HullFacts, manage: boolean): boolean =>
    manage && !h.archived && (h.orgOwned || h.claimLevel !== 'private');

/** Work the job (the fault, the estimate, the cost, ready by, parts) and close it: the assignee, the owner or fleet staff. */
export const mayWorkRepair = (h: HullFacts, viewer: FleetViewer, manage: boolean, assigneeId: number | null): boolean =>
    !h.archived && ((assigneeId !== null && assigneeId === viewer.id) || mayReportOrMove(h, viewer, manage));

/**
 * Withdraw it: the owner or fleet staff, or the one who raised it while they still may raise it (a borrower only while the
 * loan is open: the return takes the withdraw away with the raise).
 */
export const mayWithdrawRepair = (h: HullFacts, viewer: FleetViewer, manage: boolean, raisedBy: number | null): boolean =>
    !h.archived && (mayReportOrMove(h, viewer, manage) || (raisedBy !== null && raisedBy === viewer.id && mayRaiseRepair(h, viewer, manage)));
