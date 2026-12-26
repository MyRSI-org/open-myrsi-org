/**
 * Foundation 04 — the settlement plan: what settling an operation writes, worked out from frozen inputs.
 *
 * Pure (no database, no clock, no I/O), so it compiles under both tsconfigs. lib/db/settlement.ts reads
 * the inputs, builds the plan here, returns it as the preview, and sends the SAME plan to
 * `finance_settle_operation` when a treasury holder presses Settle. The split is `computePayouts`
 * (lib/operations/payouts.ts): the op screen's estimate, the preview and the rows the batch writes come
 * from one function, so the settlement writes exactly what was shown.
 *
 * The model ("costs are already spent").
 *   - ONE confirmed deposit of the take (OP EARNINGS) when the take is above zero;
 *   - one confirmed withdrawal per mapped cost category. Their sum is the op's `total_costs` column —
 *     the cost LOG only sorts it, whatever the log does not cover is one Unsorted line, and a log that
 *     adds up to MORE than the column refuses the settlement;
 *   - one pending payout per payee with a positive amount.
 *   - no org-cut row. What the org keeps is the take less the costs less the payouts.
 *
 * The basis (041, lib/operations/splitBasis.ts): every plan for an unsettled operation carries the basis its split was
 * worked out on (the role weights, the hulls counted, the allowance's percent; percent 0 and nothing else when nothing
 * needs them) in `expect.basis`, so a weight, role or hull changed after the preview changes the plan's version (409
 * STALE_PREVIEW) and the SQL keeps exactly what was paid. A basis that could not be read refuses (`basis_unread`), never a
 * split on a guess. A settled operation's rows come from its stored basis, never the org's settings.
 */
import { computePayouts } from './operations/payouts.js';
import { ledgerCategoryForOpCost, type LedgerCategory } from './ledger.js';
import type { OperationPayoutMode } from '../types.js';
import { OPERATION_PAYOUT_MODES } from './operations/payoutModes.js';
import { finalSplitBasis, HULLS_PER_OWNER_MAX, type SplitBasis, type SplitBasisRead } from './operations/splitBasis.js';
import type { GuestLabel } from './guestLabel.js';

/** Why an operation cannot be settled right now. The words are SETTLEMENT_BLOCKER_WORDS. */
export type SettlementBlocker = 'not_concluded' | 'closed_before_v16' | 'settled' | 'no_uec_tracking'
    | 'nothing_to_settle' | 'nobody_paid' | 'cost_log_exceeds_total' | 'basis_unread' | 'hulls_over_cap';

/** The order blockers are reported in: the first is the one a refusal names. */
export const SETTLEMENT_BLOCKERS: readonly SettlementBlocker[] = [
    'settled', 'not_concluded', 'closed_before_v16', 'no_uec_tracking', 'nothing_to_settle', 'cost_log_exceeds_total',
    'basis_unread', 'hulls_over_cap', 'nobody_paid',
];

export const SETTLEMENT_BLOCKER_WORDS: Readonly<Record<SettlementBlocker, string>> = {
    settled: 'This operation is already settled.',
    not_concluded: "This operation isn't closed yet.",
    closed_before_v16: "Operations closed before v16 aren't settled.",
    no_uec_tracking: "This operation doesn't track aUEC.",
    nothing_to_settle: 'No earnings or costs are recorded on this operation.',
    cost_log_exceeds_total: "The cost log adds up to more than the operation's recorded costs.",
    nobody_paid: 'This split pays nobody.',
    basis_unread: "The seat roles or hulls couldn't be read, so this split can't be worked out. Try again.",
    hulls_over_cap: `A ship owner has more than ${HULLS_PER_OWNER_MAX} hulls on this operation, more than the hull allowance counts.`,
};

/**
 * THE rule for whether an operation needs settling at all: only when it has money to settle, that is it tracks aUEC and a
 * take or costs are recorded on it (a payout is a share of the take, so there is none without one). An operation without
 * money is never listed, counted or offered for settling, and nothing waits on it. The server's ready list runs the same
 * rule in SQL (`HAS_MONEY_SQL`, lib/db/financePosition.ts), the debrief reads this function, and the settlement's own
 * blockers still refuse one (`no_uec_tracking`, `nothing_to_settle`).
 */
export function operationHasMoney(op: { tracksUec?: boolean | null; totalUec?: number | null; totalCosts?: number | null }): boolean {
    return op.tracksUec === true && ((op.totalUec ?? 0) > 0 || (op.totalCosts ?? 0) > 0);
}

/** `operationHasMoney` as PostgREST filters on `operations`: tracks_uec is true, and a take or costs above zero. */
export const HAS_MONEY_SQL = Object.freeze({ tracksUec: true, moneyOr: 'total_uec.gt.0,total_costs.gt.0' });

/**
 * The owed-work row a settlement writes to everyone who can mark payouts paid. Its subject is the
 * ledger rows' own pair (`operation`, <op uuid>), so the resolve is narrowed to this type.
 */
export const PAYOUTS_OWED_TYPE = 'finance_payouts_owed';

/** Who a payout goes to: a live member, a member who has since left, or an allied guest. */
export type SettlementPayee = 'member' | 'departed' | 'guest';

/** An allied guest whose org could not be read, or is withheld from the officer: no name and no code on the line. */
export const SETTLEMENT_GUEST_FALLBACK = 'Allied guest';
/** The most a ledger line keeps of the label (045's finance_settle_operation, left(guest_label, 80)). */
const GUEST_LABEL_MAX = 80;

/**
 * An allied guest as the settlement writes them: "Vance (JIM)", the handle lib/guestLabel.ts gives and their org's short code.
 * The ONE builder: the preview shows what this returns and the payload carries it, so the line reads what was shown. Cut at the
 * handle, so the line keeps the code whole.
 */
export function settlementGuestLabel(label: GuestLabel | null | undefined): string {
    if (!label || !label.orgCode) return SETTLEMENT_GUEST_FALLBACK;
    const code = ` (${label.orgCode})`;
    return `${label.handle.slice(0, Math.max(0, GUEST_LABEL_MAX - code.length))}${code}`;
}

export interface SettlementPayoutLine {
    userId: number;
    name: string;
    amount: number;
    sharePercent: number;
    payee: SettlementPayee;
    /** Equal and weighted splits cover every roster row, declined RSVPs included — the preview says so. */
    declinedRsvp: boolean;
    /**
     * The rework: on the roster but never in a seat (the seat log shows no claim). Such a member is a payee by default — an
     * unseated "I'm in" counts as having taken part — and the preview names them. Display only: the split is the same with
     * or without it. False when the seat log could not be read (unknown, never said).
     */
    noSeat?: boolean;
    /** Ticked paid on the op screen before settlement. The payout still goes to the desk to be confirmed. */
    tickedBefore: boolean;
    /** 041, By role weight: the seat role the weight came from (null: no seat, or one with no role); null in any other split. */
    role?: string | null;
    /** 041, By role weight: the weight in tenths of ×1; null in any other split. */
    tenths?: number | null;
    /** 041: the hulls the allowance counted for this payee (0: none). */
    hulls?: number;
    /** 041: the hull allowance inside `amount` (0: none). */
    allowance?: number;
}

export interface SettlementPreview {
    operationId: string;
    readyAt: string | null;
    settledAt: string | null;
    earned: number;
    costTotal: number;
    /** earned − costTotal. Below zero is a loss: the settlement records it and pays nobody. */
    pool: number;
    costs: { category: LedgerCategory | null; amount: number }[];
    /** An allied guest's `name` here is their settlement label (settlementGuestLabel), never their name. */
    payouts: SettlementPayoutLine[];
    /** Participants whose share rounds to 0, an allied guest by their label too. */
    unpaid: { userId: number; name: string }[];
    payoutTotal: number;
    orgKeeps: number;
    entryCount: number;
    account: { id: number; name: string; heldBefore: number; heldAfter: number } | null;
    /** 041: the hull allowance's percent this split used (0: off, Custom, or none on record); absent while the basis is unread. */
    allowancePercent?: number;
    blockers: SettlementBlocker[];
    planVersion: string;
}

/**
 * Everything the plan is computed from, as read. Timestamps and shares are the values PostgREST
 * returned, kept VERBATIM: they go back to the SQL as the expectation it checks under its locks, and a
 * string passed through `Date` loses its microseconds and would never match.
 */
export interface SettlementInputs {
    organizationId: string;
    op: {
        id: string;
        status: string;
        tracksUec: boolean | null;
        totalUec: number | null;
        totalCosts: number | null;
        payoutMode: string | null;
        activeStartTime: string | null;
        activeEndTime: string | null;
        /** 025: the spans a reopened operation stood closed (operations.closed_spans): taken out of a weighted split. */
        closedSpans?: unknown;
        settleReadyAt: string | null;
        settledAt: string | null;
    };
    /** Every roster row, in any order. `organizationId` / `deletedAt` are the user row; `name` a member's, never read for a guest. */
    participants: Array<{
        userId: number;
        joinedAt: string;
        sharePercent: number | null;
        rsvpStatus: string | null;
        paidAt: string | null;
        name: string;
        organizationId: string | null;
        deletedAt: string | null;
        /** The seat log shows a claim by them on this operation; null when it could not be read (display only). */
        seated?: boolean | null;
        /** A member of another org: what their own org holds of them (lib/guestLabel.ts); null when it could not be read. */
        guest?: GuestLabel | null;
    }>;
    /** The op's UEC_COST log lines. */
    costLog: Array<{ category: string | null; amount: number | null }>;
    /**
     * 041: what the split is worked out on (lib/db/splitBasis.ts readSplitBasis). Unsettled: `live` (the draft from the
     * org's settings, the seat roles and the hulls recorded at close) or `unread`; settled: `stored` or `none_before_041`.
     */
    basis: SplitBasisRead;
    /**
     * When the inputs were read (ms). A weighted split ends at the op's recorded end, or at its ready
     * time when there is none; this is used only when there is neither — an op that is not closed,
     * which cannot be settled.
     */
    nowMs: number;
}

/**
 * What `finance_settle_operation` re-checks under its locks (`p_expect`). Members sorted by user id.
 * A type alias, not an interface, so it is assignable to the generated `Json` argument type.
 */
export type SettlementExpectation = {
    uec: number;
    costs: number;
    mode: string | null;
    start: string | null;
    end: string | null;
    ready_at: string | null;
    members: Array<{ user_id: number; share: number | null; joined_at: string }>;
    /** 041: the basis the split was worked out on, kept by the settle's claim (null only on a settled op's plan, never sent). */
    basis: SplitBasis | null;
};

export interface SettlementPlan extends Omit<SettlementPreview, 'account' | 'planVersion'> {
    expect: SettlementExpectation;
    /** `p_costs`: one line per category, each category (and Unsorted) at most once. */
    rpcCosts: Array<{ category: LedgerCategory | null; amount: number }>;
    /** `p_payouts`: one line per payee with a positive amount, user ids distinct; a guest's carries their label. */
    rpcPayouts: Array<{ user_id: number; amount: number; guest_label?: string }>;
}

/** The op cost categories the SQL accepts, in the order a plan lists them (Unsorted last). */
const COST_ORDER: ReadonlyArray<LedgerCategory | null> = ['kit_supply', 'repairs', 'payout', null];

const asPayoutMode = (m: string | null): OperationPayoutMode | null =>
    m !== null && (OPERATION_PAYOUT_MODES as readonly string[]).includes(m) ? (m as OperationPayoutMode) : null;

const wholeAuec = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

/**
 * The plan for one operation. Throws only when the op's own figures are not whole aUEC amounts (a
 * legacy write the server no longer accepts) — every other reason not to settle is a blocker, so the
 * preview can still show the numbers.
 */
export function buildSettlementPlan(inputs: SettlementInputs): SettlementPlan {
    const { op } = inputs;
    const earned = op.totalUec ?? 0;
    const costTotal = op.totalCosts ?? 0;
    if (!wholeAuec(earned) || !wholeAuec(costTotal)) {
        throw new Error("This operation's recorded earnings or costs aren't whole aUEC amounts.");
    }
    const pool = earned - costTotal;

    // Costs: the column is the amount; the log sorts it. Lines the log cannot vouch for (no amount, or
    // not a positive whole number) sort nothing, so they fall into the Unsorted remainder.
    const byCategory = new Map<LedgerCategory | null, number>();
    let logged = 0;
    for (const line of inputs.costLog) {
        const amount = line.amount;
        if (amount === null || !Number.isSafeInteger(amount) || amount <= 0) continue;
        const category = ledgerCategoryForOpCost(line.category);
        byCategory.set(category, (byCategory.get(category) ?? 0) + amount);
        logged += amount;
    }
    const logExceeds = logged > costTotal;
    if (!logExceeds && costTotal > logged) byCategory.set(null, (byCategory.get(null) ?? 0) + (costTotal - logged));
    const costs = COST_ORDER
        .filter((c) => (byCategory.get(c) ?? 0) > 0)
        .map((c) => ({ category: c, amount: byCategory.get(c) ?? 0 }));

    // The basis (041): an unsettled op's is the draft read live, a settled op's the one it kept. Any other reading, or
    // none, is a basis nobody can stand behind: the plan refuses and shows no split.
    const settled = op.settledAt !== null;
    const read = inputs.basis;
    const draft: SplitBasis | null = (settled ? read.state === 'stored' : read.state === 'live') && 'basis' in read ? read.basis : null;
    const unread = draft === null && !(settled && read.state === 'none_before_041');

    // The split: the ONE function, over the whole net pool (no org cut), never over a loss.
    const roster = [...inputs.participants].sort((a, b) => a.userId - b.userId);
    const readyMs = op.settleReadyAt ? Date.parse(op.settleReadyAt) : Number.NaN;
    const endMs = Number.isFinite(readyMs) ? readyMs : inputs.nowMs;
    const split = computePayouts({
        payoutMode: asPayoutMode(op.payoutMode),
        activeStartTime: op.activeStartTime,
        activeEndTime: op.activeEndTime,
        closedSpans: op.closedSpans,
        participants: roster.map((p) => ({
            userId: p.userId,
            user: { name: p.name },
            timeJoined: p.joinedAt,
            payoutSharePercent: p.sharePercent,
        })),
        splitBasis: draft,
    }, Math.max(pool, 0), endMs);
    const rowFor = new Map(split.map((r) => [r.userId, r]));
    // What the settle sends and keeps: the draft's weights and percent, the hulls of the owners this split pays.
    const basis = draft === null ? null : finalSplitBasis(draft, split, pool);

    const payouts: SettlementPayoutLine[] = [];
    const unpaid: { userId: number; name: string }[] = [];
    for (const p of unread ? [] : roster) {
        const isGuest = p.organizationId !== inputs.organizationId;
        const name = isGuest ? settlementGuestLabel(p.guest) : p.name;
        const row = rowFor.get(p.userId);
        if (!row || !Number.isSafeInteger(row.amount) || row.amount <= 0) {
            unpaid.push({ userId: p.userId, name });
            continue;
        }
        const payee: SettlementPayee = isGuest ? 'guest' : p.deletedAt ? 'departed' : 'member';
        payouts.push({
            userId: p.userId,
            name,
            amount: row.amount,
            sharePercent: row.sharePercent,
            payee,
            declinedRsvp: (p.rsvpStatus ?? '').toLowerCase() === 'declined',
            noSeat: p.seated === false,
            tickedBefore: p.paidAt !== null,
            role: row.role,
            tenths: row.tenths,
            hulls: row.hulls,
            allowance: row.allowance,
        });
    }
    const payoutTotal = payouts.reduce((s, p) => s + p.amount, 0);
    // The SQL refuses a batch whose payouts exceed the pool; the plan never offers one.
    if (payoutTotal > Math.max(pool, 0)) throw new Error('The split adds up to more than the pool.');

    const blockers: SettlementBlocker[] = [];
    const add = (b: SettlementBlocker, when: boolean) => { if (when) blockers.push(b); };
    add('settled', op.settledAt !== null);
    add('not_concluded', op.status !== 'Concluded');
    add('closed_before_v16', op.status === 'Concluded' && op.settleReadyAt === null);
    add('no_uec_tracking', op.tracksUec !== true);
    add('nothing_to_settle', earned === 0 && costTotal === 0);
    add('cost_log_exceeds_total', logExceeds);
    add('basis_unread', unread && !settled);
    // 041 counts at most 20 hulls for one owner, and a count must be every hull the close recorded for them.
    add('hulls_over_cap', (basis?.hulls ?? []).some((h) => h.count > HULLS_PER_OWNER_MAX));
    // A crew on the roster and nobody given any share (custom shares all zero, or a weighted split with
    // no time counted). A pool too small to give anyone a whole aUEC, or an empty roster, settles with
    // no payouts, and the org keeps the pool — but By role weight never settles without a weight to
    // keep (041), so with nobody on the roster it pays nobody.
    add('nobody_paid', !unread && ((pool > 0 && payouts.length === 0 && roster.length > 0 && !split.some((r) => r.sharePercent > 0))
        || (op.payoutMode === 'role' && roster.length === 0)));
    blockers.sort((a, b) => SETTLEMENT_BLOCKERS.indexOf(a) - SETTLEMENT_BLOCKERS.indexOf(b));

    return {
        operationId: op.id,
        readyAt: op.settleReadyAt,
        settledAt: op.settledAt,
        earned,
        costTotal,
        pool,
        costs,
        payouts,
        unpaid,
        payoutTotal,
        orgKeeps: earned - costTotal - payoutTotal,
        entryCount: (earned > 0 ? 1 : 0) + costs.length + payouts.length,
        // No figure while the basis could not be read (basis_unread blocks the settle); 0 only for a known off.
        allowancePercent: unread ? undefined : (basis?.percent ?? 0),
        blockers,
        expect: {
            uec: earned,
            costs: costTotal,
            mode: op.payoutMode,
            start: op.activeStartTime,
            end: op.activeEndTime,
            ready_at: op.settleReadyAt,
            members: roster.map((p) => ({ user_id: p.userId, share: p.sharePercent, joined_at: p.joinedAt })),
            basis,
        },
        rpcCosts: costs.map((c) => ({ category: c.category, amount: c.amount })),
        rpcPayouts: payouts.map((p) => (p.payee === 'guest' ? { user_id: p.userId, amount: p.amount, guest_label: p.name } : { user_id: p.userId, amount: p.amount })),
    };
}

/**
 * The canonical text a plan's version is the hash of: the expectation and every row the batch would
 * write. A guest's label is in it (the SQL writes it into the row); a member's name is not (only their id is
 * written). The account is not: its balance moves with every approval, and the settlement's rows do
 * not depend on it.
 */
export function settlementPlanFingerprint(plan: SettlementPlan): string {
    return JSON.stringify({
        v: 1,
        operation: plan.operationId,
        expect: plan.expect,
        costs: plan.rpcCosts.map((c) => [c.category, c.amount]),
        payouts: plan.payouts.map((p) => [p.userId, p.amount, p.payee, p.payee === 'guest' ? p.name : null]),
    });
}
