// The ONE sanction list and tracker, shared by People Ops and Justice. Pure: no database, no I/O.

const DAY_MS = 24 * 60 * 60 * 1000;

/** sanction_actions_source_check: who imposed it. */
export const SANCTION_SOURCES = ['hr_case', 'judgment'] as const;
export type SanctionSourceKind = typeof SANCTION_SOURCES[number];

/** sanction_actions_kind_check: every kind either module writes. */
export const SANCTION_KINDS = [
    'conduct', 'fine', 'suspension', 'seat_removal', 'order_revoke', 'election_void', 'org_removal',
    'rank_demotion', 'unit_transfer', 'reseat', 'ban_review', 'rank_restore', 'fine_refund',
] as const;
export type SanctionKind = typeof SANCTION_KINDS[number];

/** hr_record_finding: the six only a court writes (court_only); the seven a People Ops finding may carry. */
export const COURT_ONLY_SANCTION_KINDS = ['order_revoke', 'election_void', 'reseat', 'ban_review', 'rank_restore', 'fine_refund'] as const;
export const HR_SANCTION_KINDS = ['conduct', 'fine', 'suspension', 'seat_removal', 'rank_demotion', 'unit_transfer', 'org_removal'] as const;

/** sanction_actions_mode_check: what the app carries out (does) against what goes to a desk (owes). */
export const SANCTION_MODES = ['does', 'owes'] as const;
export type SanctionMode = typeof SANCTION_MODES[number];

/** sanction_actions_state_check. */
export const SANCTION_STATES = ['planned', 'due', 'done', 'failed', 'owed', 'accepted', 'refused', 'withdrawn', 'undone'] as const;
export type SanctionState = typeof SANCTION_STATES[number];

/** idx_sanction_actions_open: the states that are still someone's work. */
export const OPEN_SANCTION_STATES = ['due', 'owed'] as const;

/** answerSanctionAction's answers (Justice contract item 8). */
export const SANCTION_ANSWERS = ['done', 'accepted', 'refused', 'withdrawn', 'undone'] as const;
export type SanctionAnswer = typeof SANCTION_ANSWERS[number];

/** sanction_actions_item_key_check: the per-source idempotency key. */
export const SANCTION_ITEM_KEY_PATTERN = /^[a-z0-9][a-z0-9_:.-]{0,63}$/;
/** sanction_actions_answered_check. */
export const SANCTION_ANSWER_REASON_MAX = 500;

/** sanction_actions_org_removal_owed: removal from the org is always owed to admin:user:ban, never done. */
export function sanctionModeAllowed(kind: SanctionKind, mode: SanctionMode): boolean {
    return kind !== 'org_removal' || mode === 'owes';
}

/** hr_record_finding: a conduct item's type (People Ops' conduct types less Commendation). */
export const CONDUCT_SANCTION_TYPES = ['Observation', 'Counseling', 'Warning', 'Infraction'] as const;
export type ConductSanctionType = typeof CONDUCT_SANCTION_TYPES[number];

// ── Suspensions (member_suspensions) ─────────────────────────────────────────────

/** member_suspensions_privilege_check. */
export const SUSPENSION_PRIVILEGES = ['kit', 'marketplace_listing', 'hull_loan'] as const;
export type SuspensionPrivilege = typeof SUSPENSION_PRIVILEGES[number];
/** hr_record_finding: the privileges a suspension may name; hull_loan since loans ship. */
export const SUSPENDABLE_PRIVILEGES = ['kit', 'marketplace_listing', 'hull_loan'] as const;
export type SuspendablePrivilege = typeof SUSPENDABLE_PRIVILEGES[number];
export const isSuspendablePrivilege = (v: unknown): v is SuspendablePrivilege =>
    typeof v === 'string' && (SUSPENDABLE_PRIVILEGES as readonly string[]).includes(v);
/** A suspendable privilege on screen (the finding and judgment pickers). */
export const SUSPENSION_PRIVILEGE_WORDS: Readonly<Record<SuspendablePrivilege, string>> = Object.freeze({
    kit: 'Kit issue',
    marketplace_listing: 'Marketplace listing',
    hull_loan: 'Hull loans',
});

/** member_suspensions_span_check: ONE bound for both sources. */
export const SUSPENSION_MIN_DAYS = 1;
export const SUSPENSION_MAX_DAYS = 90;

/**
 * The span member_suspensions_span_check admits: the end at least SUSPENSION_MIN_DAYS and at most SUSPENSION_MAX_DAYS
 * after the start (both instants). Null when admitted, else 'too_short', 'too_long' or 'invalid' (an unreadable date).
 */
export function suspensionSpanProblem(startsAt: string | Date, endsAt: string | Date): 'too_short' | 'too_long' | 'invalid' | null {
    const s = new Date(startsAt).getTime();
    const e = new Date(endsAt).getTime();
    if (!Number.isFinite(s) || !Number.isFinite(e)) return 'invalid';
    if (e - s < SUSPENSION_MIN_DAYS * DAY_MS) return 'too_short';
    if (e - s > SUSPENSION_MAX_DAYS * DAY_MS) return 'too_long';
    return null;
}

/** The actions a live suspension refuses, per privilege, with the end date only. */
export const SUSPENSION_GATED_ACTIONS: Readonly<Record<SuspensionPrivilege, readonly string[]>> = Object.freeze({
    kit: Object.freeze(['qm:request_issuance', 'qm:fulfil_issuance', 'qm:issue_direct', 'qm:issue_bulk']),
    // The org's listings too, for the acting member.
    marketplace_listing: Object.freeze(['marketplace:create_listing', 'marketplace:update_listing', 'marketplace:create_org_listing', 'marketplace:update_org_listing']),
    // A hull loan gates no action of the suspended member's own; the lend refuses them as the BORROWER.
    hull_loan: Object.freeze([]),
});

// ── What a writer hands the tracker (Justice contract item 8) ────────────────────

/** Who imposed it: a People Ops case or a court's judgment, by id (uuid). */
export interface SanctionSource {
    kind: SanctionSourceKind;
    id: string;
}

/** Who is applying it: People Ops (the deciding member) or the court (the entering member). */
export interface SanctionActor {
    kind: 'hr' | 'court';
    id: number;
}

/**
 * One item of a finding or judgment: its key (idempotent per source), kind, mode, target and parameters (the conduct
 * type, the fine's amount and account, the privilege and its end, the transfer's target unit, the from / to rank).
 * `holderId`, `orderId` and `electionId` name the seat, order or election a Government kind acts on.
 */
export interface SanctionItem {
    key: string;
    kind: SanctionKind;
    mode: SanctionMode;
    targetUserId: number;
    params: Readonly<Record<string, string | number | boolean | null>>;
    holderId?: number;
    orderId?: string;
    electionId?: number;
}

/** What applySanctions answers per item: the tracker row and the state it stands in. */
export interface SanctionResult {
    key: string;
    sanctionId: string;
    state: SanctionState;
}

// ── Desks: who answers an owed row ──────────────────

/**
 * The permission an owed row of each kind goes to, and the one that may refuse it (personnel:refuse_sanction reads it here,
 * never anywhere else). Rank `admin:user:update`, removal from the org `admin:user:ban`, a seat with a power, an order and
 * a reseat `gov:admin`, an election the electoral officers (the void's own permission), a transfer People Ops' manager
 * rung. Conduct and a suspension are written by the finding or judgment itself and a fine by the treasury spine, so none of
 * them is owed; a court kind's desk is the permission its doing act already sits on.
 */
export const SANCTION_DESKS: Readonly<Record<SanctionKind, string | null>> = Object.freeze({
    conduct: null,
    fine: null,
    suspension: null,
    seat_removal: 'gov:admin',
    order_revoke: 'gov:admin',
    election_void: 'gov:electoral_officer',
    reseat: 'gov:admin',
    org_removal: 'admin:user:ban',
    rank_demotion: 'admin:user:update',
    unit_transfer: 'hr:manager',
    ban_review: 'admin:user:ban',
    rank_restore: 'admin:user:update',
    fine_refund: 'finance:approve',
});

/** The two desks a reseat may sit on: a title-only seat is gov:manage's to fill again, a seat with a power gov:admin's. */
export const RESEAT_DESKS = ['gov:manage', 'gov:admin'] as const;

/**
 * The desk of ONE row (the refuse action, the owed notice and its resolve all read it here): its kind's, except a reseat
 * the court sent to gov:manage (a title-only seat), which names that desk in its params.
 */
export function sanctionDeskOf(row: { kind: SanctionKind; params?: Readonly<Record<string, unknown>> | null }): string | null {
    if (row.kind === 'reseat' && row.params?.desk === 'gov:manage') return 'gov:manage';
    return SANCTION_DESKS[row.kind];
}

/**
 * An undo row (a judgment putting right a sanction it overturned) is carried out by the court's own writer, never applied
 * as the sanction its kind names: it carries `params.undo`, and the id of the row it overturns when there is one.
 */
export function isUndoSanction(row: { params?: Readonly<Record<string, unknown>> | null; undoes_action_id?: string | null }): boolean {
    return row.params?.undo === true || (typeof row.undoes_action_id === 'string' && row.undoes_action_id.length > 0);
}

/** The Government kinds: written only while Government is on, their owed notices through lib/db/government/notices.ts. */
export const GOVERNMENT_SANCTION_KINDS = ['seat_removal', 'order_revoke', 'election_void', 'reseat'] as const;
export const isGovernmentSanctionKind = (kind: string): boolean => (GOVERNMENT_SANCTION_KINDS as readonly string[]).includes(kind);

/** The states an answer may move a row from: open work is done, accepted, refused or withdrawn; a carried-out one undone. */
export const SANCTION_ANSWER_FROM: Readonly<Record<SanctionAnswer, readonly SanctionState[]>> = Object.freeze({
    done: OPEN_SANCTION_STATES,
    accepted: OPEN_SANCTION_STATES,
    refused: OPEN_SANCTION_STATES,
    withdrawn: OPEN_SANCTION_STATES,
    undone: ['done', 'accepted'],
});

/** A finding's items: at most this many, and of these kinds at most one each. */
export const FINDING_ITEMS_MAX = 10;
export const ONE_PER_FINDING_KINDS = ['conduct', 'fine', 'rank_demotion', 'unit_transfer', 'org_removal'] as const;

/** A case's short reference ("C-1A2B3C4D", its id's first eight characters): the fine's ledger note names it. */
export const caseRefOf = (caseId: string): string => `C-${String(caseId).replace(/-/g, '').slice(0, 8).toUpperCase()}`;

/** The fine's ledger line: source hr_case, this source id, category fine, and notes with no reason. */
export const fineSourceIdOf = (caseId: string): string => `hr_case:${caseId}:fine`;
export const fineNotesOf = (caseId: string): string => `Fine · case ${caseRefOf(caseId)}`;

/**
 * A suspension's end from a length in days, against `now`: the length exactly, nudged two minutes inward at the bound
 * it sits on so the database's own start (its now(), a moment later) still passes 028's span CHECK. Null when the length
 * is not a whole number of days between the bounds.
 */
export function suspensionEndFor(days: unknown, now: number = Date.now()): string | null {
    if (typeof days !== 'number' || !Number.isInteger(days) || days < SUSPENSION_MIN_DAYS || days > SUSPENSION_MAX_DAYS) return null;
    const nudge = days >= SUSPENSION_MAX_DAYS ? -2 * 60_000 : 2 * 60_000;
    return new Date(now + days * DAY_MS + nudge).toISOString();
}

/** The words a live suspension refuses with: the end date only (never the reason, the case or the judgment). */
export const suspendedUntilWords = (endsAt: string): string =>
    `Suspended until ${new Date(endsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}.`;

/** The ONE owed notice's words (sanction_action_owed, either source): generic, never the kind, the member or the reason. */
export const SANCTION_OWED_WORDS = Object.freeze({ title: 'A sanction needs carrying out', body: 'Open it to carry it out or refuse it.' });
