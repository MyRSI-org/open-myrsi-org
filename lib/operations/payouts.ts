import type { OperationPayoutMode } from '../../types.js';
import { closedSpansOf, openMs } from './seatTime.js';
import { basisOfRead, DEFAULT_ROLE_TENTHS, perHullAllowance, ROLE_TENTHS_MAX, ROLE_TENTHS_MIN, type SplitBasis, type SplitBasisRead } from './splitBasis.js';

export interface PayoutRow {
    userId: number;
    name: string;
    /** The row's part of the pool. With a hull allowance taken it is amount / pool (the allowance inside it), so it always agrees with `amount`. */
    sharePercent: number;
    /** The row's whole aUEC: its share of what is left after the hull allowance, plus its own allowance. */
    amount: number;
    /** By role weight: the seat role the weight came from (null: no seat, or a seat with no role). Null in every other split. */
    role: string | null;
    /** By role weight: the weight, in tenths of ×1 (15 = ×1.5). Null in every other split. */
    tenths: number | null;
    /** The hulls this row's owner was counted for (0 when none). */
    hulls: number;
    /** The hull allowance on this row (per hull × hulls), already inside `amount`. */
    allowance: number;
}

/**
 * What the split reads, and nothing else. A HydratedOperation satisfies it (the op screen's
 * estimate), and so do the frozen inputs settlement reads on the server (lib/settlementPlan.ts),
 * so the estimate, the settlement preview and the rows it writes come from this ONE function.
 */
export interface PayoutSource {
    payoutMode?: OperationPayoutMode | null;
    activeStartTime?: string | null;
    activeEndTime?: string | null;
    /** The spans a reopened operation stood closed (025, operations.closed_spans): never By-time. */
    closedSpans?: unknown;
    participants?: ReadonlyArray<PayoutParticipant> | null;
    /**
     * 041: what the split is worked out on (lib/operations/splitBasis.ts): the weights By role weight reads and the hulls
     * the allowance counts. A bare basis, or a read of one (`stored` and `live` carry it; `none_before_041` and `unread` do
     * not). None: no weights (each member ×1) and no allowance.
     */
    splitBasis?: SplitBasis | SplitBasisRead | null;
}

export interface PayoutParticipant {
    userId: number;
    user?: { name?: string | null } | null;
    timeJoined: string;
    timeLeft?: string | null;
    payoutSharePercent?: number | null;
}

type Participant = PayoutParticipant;

/** One row of a split before the allowance: its share and its amount of the pool it was given. */
type ShareRow = { userId: number; name: string; sharePercent: number; amount: number; role: string | null; tenths: number | null };

/**
 * Compute estimated payouts for an operation under the operation's current
 * `payoutMode`. Pure function — easy to unit-test, no React/DOM dependencies.
 *
 *   * `equal`     — each *active* (timeLeft === null) participant gets 1/N.
 *   * `weighted`  — time-weighted across the whole operation lifetime, less the time a
 *                   reopened operation stood closed (closedSpans, 025) (the split
 *                   the debrief's Ledger & payout shows and the settlement plan
 *                   writes: components/views/operations/debrief/debriefModel.ts
 *                   and lib/settlementPlan.ts). Falls back to equal-split
 *                   when the op has no `activeStartTime`.
 *   * `role`      — By role weight (041): the members Even pays, each a share of
 *                   tenths / Σ tenths, the weights from the basis ONLY (a member it
 *                   does not weigh is ×1). Time on station does not enter it.
 *   * `custom`    — uses each participant's `payoutSharePercent`. If the sum
 *                   doesn't equal 100 (defensive — server validates on write),
 *                   the values are renormalised so the math still holds.
 *
 * The hull allowance: when the basis's percent is above 0 and the split is not Custom, each
 * hull the basis counts for an owner this split pays a share takes `perHullAllowance(pool,
 * percent, hulls)` off the top (each hull the percentage, all of them never more than half
 * the pool), added to its owner's row; the rest splits by the mode. An owner the split would
 * pay nothing at all takes no hull (its portion stays in the pool), so every counted hull
 * lands on a paid row. Floors everywhere: Σ amount never passes the pool.
 *
 * `netPool` may be negative (when costs exceed deposits); the function passes
 * that sign through to the caller, which decides how to render. No allowance is taken from a loss.
 */
export function computePayouts(
    operation: PayoutSource,
    netPool: number,
    nowMs: number = Date.now(),
): PayoutRow[] {
    const participants = operation.participants || [];
    const mode: OperationPayoutMode = operation.payoutMode || 'equal';
    if (participants.length === 0) return [];

    const basis = basisOfRead(operation.splitBasis);
    const percent = mode === 'custom' || !basis ? 0 : basis.percent;
    const plain = (rows: ShareRow[]): PayoutRow[] => rows.map((r) => ({ ...r, hulls: 0, allowance: 0 }));
    if (!(percent > 0) || !(netPool > 0)) return plain(shareRows(operation, mode, netPool, nowMs, basis));

    // The hulls the basis counts, for the owners this split gives a share.
    const shared = new Set(shareRows(operation, mode, netPool, nowMs, basis).filter((r) => r.sharePercent > 0).map((r) => r.userId));
    const counted = new Map<number, number>();
    for (const h of basis?.hulls ?? []) {
        if (!Number.isSafeInteger(h.count) || h.count < 1 || !shared.has(h.user_id)) continue;
        counted.set(h.user_id, (counted.get(h.user_id) ?? 0) + h.count);
    }
    for (;;) {
        const total = [...counted.values()].reduce((s, n) => s + n, 0);
        const perHull = perHullAllowance(netPool, percent, total);
        const rows = shareRows(operation, mode, netPool - perHull * total, nowMs, basis).map((r) => {
            const hulls = counted.get(r.userId) ?? 0;
            return { ...r, hulls, allowance: perHull * hulls, amount: r.amount + perHull * hulls };
        });
        // With a pool too small to give a hull anything, an owner whose share rounds to 0 is paid no row: they take no
        // hull, and the rest is worked out again without it (the settle pays only owners it pays a row).
        const unpaid = [...counted.keys()].filter((id) => !rows.some((r) => r.userId === id && r.amount > 0));
        // With an allowance taken, a row's percent is its whole amount's part of the pool (its allowance inside it): the
        // mode's share of what was left is not the figure beside the amount, and the notice, sheet and debrief print it.
        if (unpaid.length === 0) return perHull * total > 0 ? rows.map((r) => ({ ...r, sharePercent: (r.amount / netPool) * 100 })) : rows;
        for (const id of unpaid) counted.delete(id);
    }
}

/** The split of `pool` by the mode alone (no allowance). */
function shareRows(operation: PayoutSource, mode: OperationPayoutMode, netPool: number, nowMs: number, basis: SplitBasis | null): ShareRow[] {
    const participants = operation.participants || [];
    const plainRow = (userId: number, name: string, sharePercent: number, amount: number): ShareRow =>
        ({ userId, name, sharePercent, amount, role: null, tenths: null });

    if (mode === 'custom') {
        const rawShares = participants.map((p: Participant) => ({
            userId: p.userId,
            name: p.user?.name || 'Unknown',
            share: typeof p.payoutSharePercent === 'number' ? p.payoutSharePercent : 0,
        }));
        const totalShare = rawShares.reduce((s: number, r: { share: number }) => s + r.share, 0);
        // Renormalise if the persisted shares don't sum to 100 — defensive
        // safety net so the UI doesn't render misleading totals.
        const norm = totalShare > 0 ? 100 / totalShare : 0;
        return rawShares.map((r: { userId: number; name: string; share: number }) => {
            const sharePercent = norm > 0 ? r.share * norm : 0;
            return plainRow(r.userId, r.name, sharePercent, Math.floor((sharePercent / 100) * netPool));
        });
    }

    if (mode === 'weighted' && operation.activeStartTime) {
        const opStart = new Date(operation.activeStartTime).getTime();
        const opEnd = operation.activeEndTime ? new Date(operation.activeEndTime).getTime() : nowMs;
        const closed = closedSpansOf(operation.closedSpans);
        // Aggregate per-user time across (re)joins.
        const byUser = new Map<number, { name: string; totalTime: number }>();

        for (const p of participants) {
            const joined = new Date(p.timeJoined).getTime();
            const left = p.timeLeft ? new Date(p.timeLeft).getTime() : opEnd;
            const start = Math.max(opStart, joined);
            const end = Math.max(start, left);
            const seconds = Math.max(0, openMs(start, end, closed) / 1000);
            const existing = byUser.get(p.userId);
            if (existing) {
                existing.totalTime += seconds;
            } else {
                byUser.set(p.userId, { name: p.user?.name || 'Unknown', totalTime: seconds });
            }
        }

        const grandTotal = Array.from(byUser.values()).reduce((s, r) => s + r.totalTime, 0);
        if (grandTotal === 0) return [];

        return Array.from(byUser.entries()).map(([userId, r]) => {
            const sharePercent = (r.totalTime / grandTotal) * 100;
            return plainRow(userId, r.name, sharePercent, Math.floor((sharePercent / 100) * netPool));
        });
    }

    // 'equal', 'role' (and weighted-without-activeStartTime fallback): all currently
    // active participants.
    const active = participants.filter((p: Participant) => !p.timeLeft);
    const list = active.length > 0 ? active : participants;

    if (mode === 'role') {
        // The weights are the basis's alone: a member it does not weigh (or weighs out of shape) is ×1.
        const weightOf = new Map((basis?.weights ?? []).map((w) => [w.user_id, w]));
        const tenthsOf = (userId: number): number => {
            const t = weightOf.get(userId)?.tenths;
            return typeof t === 'number' && Number.isSafeInteger(t) && t >= ROLE_TENTHS_MIN && t <= ROLE_TENTHS_MAX ? t : DEFAULT_ROLE_TENTHS;
        };
        const total = list.reduce((s, p) => s + tenthsOf(p.userId), 0);
        return list.map((p: Participant) => {
            const tenths = tenthsOf(p.userId);
            return {
                userId: p.userId,
                name: p.user?.name || 'Unknown',
                sharePercent: (tenths / total) * 100,
                amount: Math.floor((netPool * tenths) / total),
                role: weightOf.get(p.userId)?.role ?? null,
                tenths,
            };
        });
    }

    const sharePercent = 100 / list.length;
    const equalShare = Math.floor(netPool / list.length);
    return list.map((p: Participant) => plainRow(p.userId, p.user?.name || 'Unknown', sharePercent, equalShare));
}
