// =============================================================================
// The crew's pay on an operation read, for a reader the books preset narrows. While the system Member set holds no
// finance:view (Summary only and Officers only alike, so the stricter preset never reads wider) a member without
// finance:view reads their own payout and never another member's. The server works the split out here with the ONE split
// (`computePayouts`, the call the debrief and settlement make) and sends it as `crewPay`: every other member's amount,
// share, allowance and hulls null and withheld, the reader's own line kept, and no paid count: settled, a count of the
// rows owed beside the Paid stamps names every unstamped member as owed nothing once the desk has paid the rest. Every
// other member's Custom share (`payoutSharePercent`, a per-member figure) leaves the read. This withholds the figures from
// the screen; it is not a boundary for every split. Every split but Custom, the hull allowance included, can be worked out
// from the same read: the totals (take, costs, net), the roster times and the weights stay, each element's booked hull
// names its owner (the operation's structure, read the same in Fleet; the close counts exactly these hulls), and the
// percent with the totals gives the per-hull figure (so does the reader's own allowance over their own hulls).
// `basisForReader` trims the basis to the reader's own hulls and `per_hull` 0 to match `crewPay`; it hides nothing. Pure:
// the caller (lib/db/opGuests.ts) decides who is narrowed.
// =============================================================================

import type { HydratedOperation, OperationCrewPay, OperationCrewPayRow } from '../../types.js';
import { computePayouts } from './payouts.js';
import type { SplitBasisRead } from './splitBasis.js';

/**
 * The split's basis on a narrowed read: the hulls counted for the reader alone and no per-hull figure (0), to match `crewPay`.
 * Worked out after `crewPay`, which reads the whole basis. Not a boundary: the elements name every hull's owner and the
 * percent with the totals gives the per-hull figure (the header).
 */
function basisForReader(read: SplitBasisRead | undefined, readerId: number | null | undefined): SplitBasisRead | undefined {
    if (!read || !('basis' in read)) return read;
    return { ...read, basis: { ...read.basis, per_hull: 0, hulls: read.basis.hulls.filter((h) => typeof readerId === 'number' && h.user_id === readerId) } };
}

/**
 * `op` as `readerId` reads its crew's pay when the preset narrows them: `crewPay` set, every other member's Custom share
 * gone, the basis trimmed to the reader's own hulls. Never mutates `op`. `nowMs` ends a By time split with no recorded end, as the debrief does (the ready time first).
 */
export function withholdCrewPay<T extends HydratedOperation>(op: T, readerId: number | null | undefined, nowMs: number): T {
    const participants = op.participants ?? [];
    const pool = Math.max((op.totalUec || 0) - (op.totalCosts || 0), 0);
    const readyMs = op.settleReadyAt ? Date.parse(op.settleReadyAt) : NaN;
    const split = computePayouts(op, pool, Number.isFinite(readyMs) ? readyMs : nowMs);
    const byUser = new Map(split.map((r) => [r.userId, r]));
    const rows: OperationCrewPayRow[] = participants.map((p) => {
        const r = byUser.get(p.userId);
        const amount = r?.amount ?? 0;
        const own = typeof readerId === 'number' && p.userId === readerId;
        return {
            userId: p.userId,
            withheld: !own,
            amount: own ? amount : null,
            sharePercent: own ? (r?.sharePercent ?? 0) : null,
            allowance: own ? (r?.allowance ?? 0) : null,
            hulls: own ? (r?.hulls ?? 0) : null,
            role: r?.role ?? null,
            tenths: r?.tenths ?? null,
        };
    });
    const crewPay: OperationCrewPay = { rows };
    const splitBasis = basisForReader(op.splitBasis, readerId);
    return {
        ...op,
        crewPay,
        ...(splitBasis === undefined ? {} : { splitBasis }),
        participants: participants.map((p) => {
            if (p.userId === readerId || p.payoutSharePercent === undefined) return p;
            const { payoutSharePercent: _withheld, ...kept } = p;
            return kept;
        }),
    };
}
