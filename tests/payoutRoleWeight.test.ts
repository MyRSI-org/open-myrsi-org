import { describe, it, expect } from 'vitest';
import { computePayouts, type PayoutParticipant, type PayoutSource } from '../lib/operations/payouts';
import { finalSplitBasis, perHullAllowance, type SplitBasis } from '../lib/operations/splitBasis';
import type { OperationPayoutMode } from '../types';

// =============================================================================
// By role weight and the hull allowance, in the ONE split (lib/operations/payouts.ts)
// =============================================================================
// The fourth split shares by the org's weight per seat role, read from the basis ONLY; the allowance goes to ship
// owners off the top before the split (each hull takes the percentage, all of them never more than half the pool, cut
// equally past that), never under Custom, never from a loss. Σ never passes the pool in any split at any hull count,
// and the basis the settle keeps (finalSplitBasis) reproduces exactly the rows it paid, so the SQL's per-hull check
// (041: LEAST(floor(pool × percent / 100), floor(floor(pool / 2) / hulls))) and the stored split agree.

const START = '2026-10-01T19:00:00.000Z';
const END = '2026-10-01T22:00:00.000Z';
const person = (userId: number, over: Partial<PayoutParticipant> = {}): PayoutParticipant =>
    ({ userId, user: { name: `P${userId}` }, timeJoined: START, ...over });
const basis = (over: Partial<SplitBasis> = {}): SplitBasis => ({ v: 1, mode: 'role', percent: 0, per_hull: 0, weights: [], hulls: [], ...over });
const op = (mode: OperationPayoutMode, participants: PayoutParticipant[], splitBasis: SplitBasis | null): PayoutSource =>
    ({ payoutMode: mode, activeStartTime: START, activeEndTime: END, participants, splitBasis });
const sum = (rows: Array<{ amount: number }>): number => rows.reduce((s, r) => s + r.amount, 0);

/** The SQL's per-hull figure, written out independently (041 f2). */
const sqlPerHull = (pool: number, pct: number, hulls: number): number =>
    hulls === 0 ? 0 : Number([(BigInt(pool) * BigInt(pct)) / 100n, (BigInt(pool) / 2n) / BigInt(hulls)].reduce((a, b) => (a < b ? a : b)));

describe('By role weight', () => {
    const crew = [person(1), person(2), person(3)];
    const weighted = basis({
        weights: [{ user_id: 1, tenths: 20, role: 'Pilot' }, { user_id: 2, tenths: 10, role: 'Gunner' }, { user_id: 3, tenths: 10, role: null }],
    });

    it('shares by weight alone: tenths / Σ tenths of the pool, floored, the role and weight on every row', () => {
        const rows = computePayouts(op('role', crew, weighted), 10_000);
        expect(rows.map((r) => [r.userId, r.amount, r.tenths, r.role])).toEqual([[1, 5_000, 20, 'Pilot'], [2, 2_500, 10, 'Gunner'], [3, 2_500, 10, null]]);
        expect(rows.map((r) => r.sharePercent)).toEqual([50, 25, 25]);
        expect(rows.every((r) => r.allowance === 0 && r.hulls === 0)).toBe(true);
    });

    it('reads the weights from the basis only: a member it does not weigh is ×1, and no basis is everyone ×1', () => {
        const partial = computePayouts(op('role', crew, basis({ weights: [{ user_id: 1, tenths: 30, role: 'Pilot' }] })), 5_000);
        expect(partial.map((r) => [r.userId, r.tenths, r.amount])).toEqual([[1, 30, 3_000], [2, 10, 1_000], [3, 10, 1_000]]);
        const none = computePayouts(op('role', crew, null), 3_000);
        expect(none.map((r) => [r.tenths, r.amount])).toEqual([[10, 1_000], [10, 1_000], [10, 1_000]]);
        // A change in the basis's weights moves the split; nothing else does.
        const heavier = computePayouts(op('role', crew, basis({ weights: [{ user_id: 2, tenths: 50, role: 'Medic' }] })), 7_000);
        expect(heavier.map((r) => r.amount)).toEqual([1_000, 5_000, 1_000]);
    });

    it('time on station does not enter it (a late joiner weighs the same)', () => {
        const late = [person(1), person(2, { timeJoined: '2026-10-01T21:59:00.000Z' })];
        expect(computePayouts(op('role', late, null), 1_000).map((r) => r.amount)).toEqual([500, 500]);
    });
});

describe('the hull allowance, off the top', () => {
    const crew = [person(1), person(2), person(3), person(4)];

    it('each counted hull takes the percentage first, onto its owner\'s row; the rest splits by the mode', () => {
        const rows = computePayouts(op('equal', crew, basis({ mode: 'equal', percent: 10, hulls: [{ user_id: 1, count: 1 }, { user_id: 3, count: 2 }] })), 100_000);
        // 10% of 100,000 per hull, three hulls: 30,000 off the top; 70,000 / 4 = 17,500 each.
        expect(rows.map((r) => [r.userId, r.hulls, r.allowance, r.amount])).toEqual([
            [1, 1, 10_000, 27_500], [2, 0, 0, 17_500], [3, 2, 20_000, 37_500], [4, 0, 0, 17_500],
        ]);
        expect(sum(rows)).toBe(100_000);
    });

    it('all hulls together never take more than half the pool: past it, each hull\'s slice is cut equally', () => {
        const rows = computePayouts(op('equal', crew, basis({ mode: 'equal', percent: 20, hulls: [{ user_id: 1, count: 4 }, { user_id: 2, count: 3 }] })), 100_001);
        // 7 hulls × 20% would be 140%: each takes floor(floor(100,001 / 2) / 7) = 7,142 instead.
        expect(rows.find((r) => r.userId === 1)?.allowance).toBe(4 * 7_142);
        expect(rows.find((r) => r.userId === 2)?.allowance).toBe(3 * 7_142);
        const allowance = rows.reduce((s, r) => s + r.allowance, 0);
        expect(allowance).toBeLessThanOrEqual(Math.floor(100_001 / 2));
        expect(perHullAllowance(100_001, 20, 7)).toBe(7_142);
    });

    it('Custom never takes it, whatever the basis says', () => {
        const custom = crew.map((p, i) => ({ ...p, payoutSharePercent: [40, 20, 20, 20][i] }));
        const rows = computePayouts(op('custom', custom, basis({ mode: 'custom', percent: 20, hulls: [{ user_id: 1, count: 2 }] })), 10_000);
        expect(rows.map((r) => [r.amount, r.allowance, r.hulls])).toEqual([[4_000, 0, 0], [2_000, 0, 0], [2_000, 0, 0], [2_000, 0, 0]]);
    });

    it('a loss takes none', () => {
        const rows = computePayouts(op('equal', crew, basis({ mode: 'equal', percent: 10, hulls: [{ user_id: 1, count: 1 }] })), -4_000);
        expect(rows.every((r) => r.allowance === 0)).toBe(true);
    });

    it('an owner the split gives no share takes no hull: its portion stays with the crew', () => {
        // By time: member 2 joined after the close, so has no time and no share.
        const late = [person(1), person(2, { timeJoined: '2026-10-01T23:00:00.000Z' })];
        const rows = computePayouts(op('weighted', late, basis({ mode: 'weighted', percent: 10, hulls: [{ user_id: 2, count: 1 }] })), 10_000);
        expect(rows.map((r) => [r.userId, r.allowance, r.amount])).toEqual([[1, 0, 10_000], [2, 0, 0]]);
    });

    it('with a pool too small for a hull, an owner paid nothing is dropped and the rest worked out again', () => {
        // Role weights 1 and 50 tenths, 20 aUEC, 20%: with 16 hulls each is worth floor(10 / 16) = 0; member 1's share of 20
        // rounds to 0, so they take no hull; member 2's one hull is then worth min(4, 10) = 4.
        const rows = computePayouts(op('role', [person(1), person(2)], basis({
            percent: 20, weights: [{ user_id: 1, tenths: 1, role: 'Cargo' }, { user_id: 2, tenths: 50, role: 'Pilot' }],
            hulls: [{ user_id: 1, count: 15 }, { user_id: 2, count: 1 }],
        })), 20);
        expect(rows.map((r) => [r.userId, r.hulls, r.allowance, r.amount])).toEqual([[1, 0, 0, 0], [2, 1, 4, 19]]);
    });
});

describe('every split at every hull count: Σ within the pool, and the kept basis pays what was paid', () => {
    const MODES: OperationPayoutMode[] = ['equal', 'weighted', 'role', 'custom'];
    const crew = (mode: OperationPayoutMode): PayoutParticipant[] => [1, 2, 3, 4, 5].map((id) => person(id, {
        timeJoined: id === 5 ? '2026-10-01T21:00:00.000Z' : START,
        payoutSharePercent: mode === 'custom' ? [30, 25, 20, 15, 10][id - 1] : null,
    }));
    const weights = [1, 2, 3, 4, 5].map((id) => ({ user_id: id, tenths: [15, 10, 7, 50, 1][id - 1], role: `R${id}` }));

    it('holds for 0 to 25 hulls, pools large and small, percents 1 to 20', () => {
        let checked = 0;
        for (const mode of MODES) {
            for (const pool of [0, 1, 7, 99, 1_000, 123_457, 9_876_543_211]) {
                for (const pct of [1, 10, 20]) {
                    for (let n = 0; n <= 25; n++) {
                        const hulls = n === 0 ? [] : [{ user_id: 1, count: Math.ceil(n / 2) }, { user_id: 4, count: Math.floor(n / 2) }].filter((h) => h.count > 0);
                        const draft = basis({ mode, percent: mode === 'custom' ? 0 : pct, weights: mode === 'role' ? weights : [], hulls });
                        const rows = computePayouts(op(mode, crew(mode), draft), pool);
                        expect(sum(rows), `${mode} ${pool} ${pct}% ${n}`).toBeLessThanOrEqual(pool);
                        for (const r of rows) expect(Number.isSafeInteger(r.amount) && r.amount >= 0).toBe(true);
                        // The percent beside each amount agrees with it (the notice, sheet and debrief print both): its
                        // part of the pool is within one aUEC of the amount, the allowance inside it.
                        if (pool > 0) for (const r of rows) expect(Math.abs((r.sharePercent / 100) * pool - r.amount), `${mode} ${pool} ${pct}% ${n} row ${r.userId} %`).toBeLessThan(1);
                        // The basis the settle keeps: its per-hull figure is the SQL's, every counted owner is paid, each
                        // row's allowance is that figure times its hulls, and the split from it is the split that was paid.
                        const kept = finalSplitBasis(draft, rows, pool);
                        const counted = kept.hulls.reduce((s, h) => s + h.count, 0);
                        expect(kept.per_hull).toBe(sqlPerHull(pool, kept.percent, counted));
                        expect(kept.per_hull * counted).toBeLessThanOrEqual(Math.floor(pool / 2));
                        for (const r of rows) {
                            const h = kept.hulls.find((x) => x.user_id === r.userId);
                            expect(r.allowance, `${mode} ${pool} ${pct}% ${n} row ${r.userId}`).toBe(h ? kept.per_hull * h.count : 0);
                        }
                        expect(computePayouts(op(mode, crew(mode), kept), pool)).toEqual(rows);
                        checked++;
                    }
                }
            }
        }
        expect(checked).toBe(4 * 7 * 3 * 26);
    });
});
