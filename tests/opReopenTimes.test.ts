import { describe, it, expect } from 'vitest';
import { closedSpansOf, closedSpansWire, openMs, openPieces, seatTimeByMember, type SeatEventInput } from '../lib/operations/seatTime';
import { computePayouts } from '../lib/operations/payouts';
import { buildSettlementPlan, type SettlementInputs } from '../lib/settlementPlan';

// =============================================================================
// 025: a reopened operation stood closed between each close and its reopen. operations.closed_spans records each span;
// the By-time split and the seat time take every span out, over two reopen cycles as over one.
// =============================================================================

const H = 60 * 60 * 1000;
const T0 = Date.parse('2026-10-15T10:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();
// Live 10:00; closed 12:00, reopened 13:00; closed 14:00, reopened 16:00; closed for good 17:00. Open 4 h of 7.
const SPANS = [{ from: iso(T0 + 2 * H), to: iso(T0 + 3 * H) }, { from: iso(T0 + 4 * H), to: iso(T0 + 6 * H) }];

describe('the closed spans, read', () => {
    it('keeps the well-formed spans in order and drops anything else', () => {
        expect(closedSpansWire(SPANS)).toEqual(SPANS);
        expect(closedSpansWire([...SPANS, { from: 'nope', to: iso(T0) }, { from: iso(T0) }, null, 7])).toEqual(SPANS);
        expect(closedSpansWire(null)).toEqual([]);
        expect(closedSpansWire({ from: iso(T0), to: iso(T0 + H) })).toEqual([]);
        expect(closedSpansOf([{ from: iso(T0 + H), to: iso(T0 + H) }])).toEqual([]);
    });

    it('takes every span out of a stretch of time, two cycles included', () => {
        const closed = closedSpansOf(SPANS);
        expect(openPieces(T0, T0 + 7 * H, closed)).toEqual([
            { fromMs: T0, toMs: T0 + 2 * H }, { fromMs: T0 + 3 * H, toMs: T0 + 4 * H }, { fromMs: T0 + 6 * H, toMs: T0 + 7 * H },
        ]);
        expect(openMs(T0, T0 + 7 * H, closed)).toBe(4 * H);
        expect(openMs(T0 + 2.5 * H, T0 + 5 * H, closed)).toBe(H);
        expect(openMs(T0, T0 + 7 * H)).toBe(7 * H);
    });
});

describe('By-time (weighted) never counts the time it stood closed', () => {
    // A was there from go-live; B joined at the second reopen (16:00) and flew the last hour.
    const op = (closedSpans: unknown) => ({
        payoutMode: 'weighted' as const,
        activeStartTime: iso(T0),
        activeEndTime: iso(T0 + 7 * H),
        closedSpans,
        participants: [
            { userId: 1, user: { name: 'A' }, timeJoined: iso(T0) },
            { userId: 2, user: { name: 'B' }, timeJoined: iso(T0 + 6 * H) },
        ],
    });

    it('A flew 4 open hours, B 1: an 80 / 20 split of 10,000', () => {
        const rows = computePayouts(op(SPANS), 10_000);
        expect(rows.map((r) => [r.userId, Math.round(r.sharePercent), r.amount])).toEqual([[1, 80, 8_000], [2, 20, 2_000]]);
    });

    it('without the spans A would be paid for seven hours', () => {
        const rows = computePayouts(op([]), 10_000);
        expect(rows.map((r) => r.amount)).toEqual([8_750, 1_250]);
    });

    it('settlement writes the split with the spans taken out (the ONE split, the plan included)', () => {
        const inputs: SettlementInputs = {
            organizationId: 'org-1',
            op: {
                id: '0f3a2c1b-7e44-4d1a-9b2e-5c6d7e8f9a01', status: 'Concluded', tracksUec: true, totalUec: 10_000, totalCosts: 0, payoutMode: 'weighted',
                activeStartTime: iso(T0), activeEndTime: iso(T0 + 7 * H), closedSpans: SPANS, settleReadyAt: iso(T0 + 7 * H), settledAt: null,
            },
            participants: [
                { userId: 1, joinedAt: iso(T0), sharePercent: null, rsvpStatus: 'Going', paidAt: null, name: 'A', organizationId: 'org-1', deletedAt: null },
                { userId: 2, joinedAt: iso(T0 + 6 * H), sharePercent: null, rsvpStatus: 'Going', paidAt: null, name: 'B', organizationId: 'org-1', deletedAt: null },
            ],
            costLog: [],
            basis: { state: 'live', basis: { v: 1, mode: 'weighted', percent: 0, per_hull: 0, weights: [], hulls: [] } },
            nowMs: T0 + 30 * H,
        };
        expect(buildSettlementPlan(inputs).rpcPayouts).toEqual([{ user_id: 1, amount: 8_000 }, { user_id: 2, amount: 2_000 }]);
    });
});

describe('seat time never counts the time it stood closed', () => {
    const ev = (id: number, kind: 'claim' | 'release', userId: number, atMs: number): SeatEventInput => ({ id, kind, userId, slotId: 5, at: iso(atMs) });
    const run = { startMs: T0, endMs: T0 + 7 * H, closed: closedSpansOf(SPANS) };

    it('a seat held across both reopens (the log missed the close\'s releases) counts only the open hours', () => {
        const t = seatTimeByMember([ev(1, 'claim', 1, T0)], run).get(1);
        expect(t?.minutes).toBe(240);
    });

    it('a seat released at each close and claimed at each reopen counts the same four hours', () => {
        const events = [
            ev(1, 'claim', 1, T0), ev(2, 'release', 1, T0 + 2 * H), ev(3, 'claim', 1, T0 + 3 * H),
            ev(4, 'release', 1, T0 + 4 * H), ev(5, 'claim', 1, T0 + 6 * H),
        ];
        expect(seatTimeByMember(events, run).get(1)?.minutes).toBe(240);
    });

    it('a seat taken while it stood closed starts counting at the reopen', () => {
        const t = seatTimeByMember([ev(1, 'claim', 2, T0 + 5 * H)], run).get(2);
        expect(t?.minutes).toBe(60);
        expect(t?.firstSeatMs).toBe(T0 + 6 * H);
    });
});
