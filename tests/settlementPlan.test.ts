import { describe, it, expect } from 'vitest';
import { buildSettlementPlan, settlementPlanFingerprint, SETTLEMENT_BLOCKER_WORDS, SETTLEMENT_BLOCKERS, type SettlementInputs } from '../lib/settlementPlan';
import { computePayouts } from '../lib/operations/payouts';
import { draftSplitBasis } from '../lib/operations/splitBasis';

// =============================================================================
// The settlement plan (lib/settlementPlan.ts): what settling an operation writes
// =============================================================================
// One confirmed deposit of the take, one confirmed withdrawal per mapped cost category (Σ = the
// op's total_costs column; the log only sorts it), one pending payout per payee, and NO org-cut
// row; the org keeps the remainder.

const ORG = 'org-1';
const OP = '0f3a2c1b-7e44-4d1a-9b2e-5c6d7e8f9a01';
const START = '2026-09-20T19:00:00.000000+00:00';
const END = '2026-09-20T22:00:00.000000+00:00';
const READY = '2026-09-20T22:00:05.123456+00:00';
const T_READ = Date.parse('2026-09-24T12:00:00Z');

type Crew = SettlementInputs['participants'][number];
const member = (userId: number, over: Partial<Crew> = {}): Crew => ({
    userId, joinedAt: START, sharePercent: null, rsvpStatus: 'Going', paidAt: null,
    name: `Pilot ${userId}`, organizationId: ORG, deletedAt: null, ...over,
});
const canonCrew = (): Crew[] => [
    ...Array.from({ length: 10 }, (_, i) => member(101 + i)),
    member(201, { name: 'Vex Talon', organizationId: 'org-2', guest: { handle: 'Vance', orgCode: 'JIM' } }),
];

const inputs = (over: { op?: Partial<SettlementInputs['op']>; participants?: Crew[]; costLog?: SettlementInputs['costLog']; nowMs?: number; basis?: SettlementInputs['basis'] } = {}): SettlementInputs => {
    const op: SettlementInputs['op'] = {
        id: OP, status: 'Concluded', tracksUec: true, totalUec: 3_420_000, totalCosts: 430_000, payoutMode: 'equal',
        activeStartTime: START, activeEndTime: END, settleReadyAt: READY, settledAt: null,
        ...over.op,
    };
    const participants = over.participants ?? canonCrew();
    // 041: an org with no seat-role list and the allowance off (an unsettled op's live draft; none on a settled one).
    const basis: SettlementInputs['basis'] = over.basis ?? (op.settledAt !== null ? { state: 'none_before_041' } : {
        state: 'live',
        basis: draftSplitBasis({ mode: op.payoutMode, percent: 0, seatRoles: [], rosterUserIds: participants.map((p) => p.userId), memberRoles: null, closedHulls: [] }),
    });
    return {
        organizationId: ORG,
        op,
        participants,
        costLog: over.costLog ?? [{ category: 'fuel', amount: 180_000 }, { category: 'repairs', amount: 250_000 }],
        basis,
        nowMs: over.nowMs ?? T_READ,
    };
};

describe('1g, with the org cut struck', () => {
    const plan = buildSettlementPlan(inputs());

    it('splits the whole net pool: 11 × floor(2,990,000 / 11) = 11 × 271,818, and the org keeps the 2 aUEC of dust', () => {
        expect(plan.earned).toBe(3_420_000);
        expect(plan.costTotal).toBe(430_000);
        expect(plan.pool).toBe(2_990_000);
        expect(plan.payouts).toHaveLength(11);
        for (const p of plan.payouts) expect(p.amount).toBe(271_818);
        expect(plan.payoutTotal).toBe(2_989_998);
        expect(plan.orgKeeps).toBe(2);
        expect(plan.earned - plan.costTotal - plan.payoutTotal).toBe(plan.orgKeeps);
        expect(plan.unpaid).toEqual([]);
        expect(plan.blockers).toEqual([]);
    });

    it('writes 14 rows: 1 deposit + 2 cost lines (fuel → KIT & SUPPLY, repairs → REPAIRS) + 11 payouts', () => {
        expect(plan.entryCount).toBe(14);
        expect(plan.costs).toEqual([{ category: 'kit_supply', amount: 180_000 }, { category: 'repairs', amount: 250_000 }]);
        expect(plan.rpcCosts).toEqual(plan.costs);
        expect(plan.rpcPayouts).toHaveLength(11);
        expect(plan.rpcPayouts.reduce((s, p) => s + p.amount, 0)).toBe(plan.payoutTotal);
    });

    it('the allied guest is a payee of their own kind', () => {
        const guest = plan.payouts.find((p) => p.userId === 201);
        expect(guest?.payee).toBe('guest');
        expect(guest?.name).toBe('Vance (JIM)');
        expect(plan.payouts.filter((p) => p.payee === 'member')).toHaveLength(10);
    });

    it('sends the SQL its expectation verbatim, crew sorted by user id', () => {
        const shuffled = buildSettlementPlan(inputs({ participants: [...canonCrew()].reverse() }));
        expect(shuffled.expect).toEqual(plan.expect);
        expect(plan.expect).toMatchObject({ uec: 3_420_000, costs: 430_000, mode: 'equal', start: START, end: END, ready_at: READY });
        expect(plan.expect.members.map((m) => m.user_id)).toEqual([101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 201]);
        expect(plan.expect.members[0]).toEqual({ user_id: 101, share: null, joined_at: START });
    });

    it('is the op screen\'s own estimate — the same computePayouts over the same pool', () => {
        const screen = computePayouts({
            payoutMode: 'equal', activeStartTime: START, activeEndTime: END,
            participants: canonCrew().map((c) => ({ userId: c.userId, user: { name: c.name }, timeJoined: c.joinedAt })),
        }, 3_420_000 - 430_000);
        expect(plan.payouts.map((p) => [p.userId, p.amount])).toEqual(screen.map((r) => [r.userId, r.amount]));
    });
});

describe('payees and flags', () => {
    it('a member who has left stays owed: departed, not dropped', () => {
        const crew = canonCrew();
        crew[3] = member(104, { name: 'Deleted User', deletedAt: '2026-09-22T10:00:00+00:00' });
        const plan = buildSettlementPlan(inputs({ participants: crew }));
        expect(plan.payouts.find((p) => p.userId === 104)).toMatchObject({ payee: 'departed', amount: 271_818 });
    });

    it('equal splits over declined RSVPs too — the plan flags them rather than guessing', () => {
        const crew = canonCrew();
        crew[0] = member(101, { rsvpStatus: 'Declined' });
        const plan = buildSettlementPlan(inputs({ participants: crew }));
        expect(plan.payouts.find((p) => p.userId === 101)).toMatchObject({ declinedRsvp: true, amount: 271_818 });
        expect(plan.payouts.filter((p) => p.declinedRsvp)).toHaveLength(1);
    });

    it('a pay tick from before settlement is flagged, and the payout is still written', () => {
        const crew = canonCrew();
        crew[1] = member(102, { paidAt: '2026-09-20T21:00:00+00:00' });
        const plan = buildSettlementPlan(inputs({ participants: crew }));
        expect(plan.payouts.find((p) => p.userId === 102)).toMatchObject({ tickedBefore: true, amount: 271_818 });
    });

    it('a share that rounds to nothing is listed as unpaid, never written as a zero row', () => {
        const crew = [member(101, { sharePercent: 99.99995 }), member(102, { sharePercent: 0.00005 })];
        const plan = buildSettlementPlan(inputs({ op: { payoutMode: 'custom', totalUec: 10_000, totalCosts: 0 }, participants: crew, costLog: [] }));
        expect(plan.payouts.map((p) => p.userId)).toEqual([101]);
        expect(plan.unpaid).toEqual([{ userId: 102, name: 'Pilot 102' }]);
        expect(plan.rpcPayouts.every((p) => p.amount > 0)).toBe(true);
    });
});

describe('costs: the column is the amount, the log only sorts it', () => {
    it('what the log does not cover is one Unsorted line (merged with any "other")', () => {
        const plan = buildSettlementPlan(inputs({
            op: { totalCosts: 500_000 },
            costLog: [{ category: 'fuel', amount: 100_000 }, { category: 'other', amount: 50_000 }, { category: 'supplies', amount: 20_000 }],
        }));
        expect(plan.costs).toEqual([{ category: 'kit_supply', amount: 120_000 }, { category: null, amount: 380_000 }]);
        expect(plan.costs.reduce((s, c) => s + c.amount, 0)).toBe(500_000);
        expect(plan.blockers).toEqual([]);
    });

    it('an unknown cost word is Unsorted, never guessed; crew costs are PAYOUT', () => {
        const plan = buildSettlementPlan(inputs({
            op: { totalCosts: 300 },
            costLog: [{ category: 'bribes', amount: 100 }, { category: 'crew', amount: 200 }],
        }));
        expect(plan.costs).toEqual([{ category: 'payout', amount: 200 }, { category: null, amount: 100 }]);
    });

    it('a log that adds up to MORE than the column refuses the settlement', () => {
        const plan = buildSettlementPlan(inputs({ op: { totalCosts: 400_000 } }));
        expect(plan.blockers).toEqual(['cost_log_exceeds_total']);
        expect(SETTLEMENT_BLOCKER_WORDS.cost_log_exceeds_total).toMatch(/cost log/);
    });

    it('log lines with no whole positive amount sort nothing (they fall into Unsorted)', () => {
        const plan = buildSettlementPlan(inputs({
            op: { totalCosts: 430_000 },
            costLog: [{ category: 'fuel', amount: 180_000 }, { category: 'repairs', amount: null }, { category: 'repairs', amount: 1.5 }],
        }));
        expect(plan.costs).toEqual([{ category: 'kit_supply', amount: 180_000 }, { category: null, amount: 250_000 }]);
    });
});

describe('a loss, and a split that pays nobody', () => {
    it('costs above the take: the loss is recorded, nobody is paid, and it is not blocked', () => {
        const plan = buildSettlementPlan(inputs({ op: { totalUec: 100_000, totalCosts: 430_000 } }));
        expect(plan.pool).toBe(-330_000);
        expect(plan.payouts).toEqual([]);
        expect(plan.unpaid).toHaveLength(11);
        expect(plan.orgKeeps).toBe(-330_000);
        expect(plan.entryCount).toBe(3);
        expect(plan.blockers).toEqual([]);
    });

    it('a pool above zero that a split pays nobody from is refused', () => {
        const crew = canonCrew().map((c) => ({ ...c, sharePercent: null }));
        const plan = buildSettlementPlan(inputs({ op: { payoutMode: 'custom' }, participants: crew }));
        expect(plan.payouts).toEqual([]);
        expect(plan.blockers).toEqual(['nobody_paid']);
    });

    it('custom shares all set to zero are refused the same way', () => {
        const crew = canonCrew().map((c) => ({ ...c, sharePercent: 0 }));
        expect(buildSettlementPlan(inputs({ op: { payoutMode: 'custom' }, participants: crew })).blockers).toEqual(['nobody_paid']);
    });

    it('a weighted split that counts no time for anyone is refused (nobody was given a share)', () => {
        const late = canonCrew().map((c) => ({ ...c, joinedAt: '2026-09-20T23:00:00.000000+00:00' }));
        const plan = buildSettlementPlan(inputs({ op: { payoutMode: 'weighted' }, participants: late }));
        expect(plan.payouts).toEqual([]);
        expect(plan.blockers).toEqual(['nobody_paid']);
    });

    it('a pool too small to give anyone a whole aUEC settles with no payouts, and the org keeps it', () => {
        const plan = buildSettlementPlan(inputs({
            op: { totalUec: 250_005, totalCosts: 250_000 }, participants: canonCrew().slice(0, 10), costLog: [{ category: 'repairs', amount: 250_000 }],
        }));
        expect(plan.pool).toBe(5);
        expect(plan.payouts).toEqual([]);
        expect(plan.unpaid).toHaveLength(10);
        expect(plan.blockers).toEqual([]);
        expect(plan.orgKeeps).toBe(5);
        expect(plan.entryCount).toBe(2);
        expect(plan.rpcPayouts).toEqual([]);
    });

    it('custom shares the pool is too small for settle the same way', () => {
        const crew = canonCrew().slice(0, 10).map((c) => ({ ...c, sharePercent: 10 }));
        const plan = buildSettlementPlan(inputs({ op: { payoutMode: 'custom', totalUec: 9, totalCosts: 0 }, participants: crew, costLog: [] }));
        expect(plan.payouts).toEqual([]);
        expect(plan.blockers).toEqual([]);
        expect(plan.orgKeeps).toBe(9);
    });

    it('nobody left on the roster: the take settles with no payouts, and the org keeps it', () => {
        const plan = buildSettlementPlan(inputs({ op: { totalUec: 90_000, totalCosts: 0 }, participants: [], costLog: [] }));
        expect(plan.payouts).toEqual([]);
        expect(plan.blockers).toEqual([]);
        expect(plan.orgKeeps).toBe(90_000);
        expect(plan.entryCount).toBe(1);
    });
});

describe('weighted with no recorded end', () => {
    const crew = [member(101, { joinedAt: START }), member(102, { joinedAt: '2026-09-20T20:30:00.000000+00:00' })];
    const plan = (nowMs: number) => buildSettlementPlan(inputs({ op: { payoutMode: 'weighted', activeEndTime: null, totalUec: 1_000_000, totalCosts: 0 }, participants: crew, costLog: [], nowMs }));

    it('ends at the ready time, so the preview and the write agree whenever they run', () => {
        const a = plan(T_READ);
        const b = plan(T_READ + 3_600_000);
        expect(a.payouts).toEqual(b.payouts);
        expect(settlementPlanFingerprint(a)).toBe(settlementPlanFingerprint(b));
        // 3h00m05s vs 1h30m05s of a window that ends at READY.
        const full = Date.parse(READY) - Date.parse(START);
        const late = Date.parse(READY) - Date.parse('2026-09-20T20:30:00Z');
        expect(a.payouts[0].amount).toBe(Math.floor((full / (full + late)) * 1_000_000));
    });
});

describe('blockers', () => {
    const blockers = (op: Partial<SettlementInputs['op']>, rest: Parameters<typeof inputs>[0] = {}) => buildSettlementPlan(inputs({ ...rest, op })).blockers;

    it('an op still open is not settled', () => {
        expect(blockers({ status: 'Active', settleReadyAt: null })).toEqual(['not_concluded']);
    });
    it('an op concluded before v16 never is — no ready stamp', () => {
        expect(blockers({ settleReadyAt: null })).toEqual(['closed_before_v16']);
    });
    it('a settled op is settled once', () => {
        expect(blockers({ settledAt: '2026-09-21T10:00:00+00:00' })).toEqual(['settled']);
    });
    it('an op that does not track aUEC', () => {
        expect(blockers({ tracksUec: false })).toEqual(['no_uec_tracking']);
    });
    it('nothing recorded at all', () => {
        expect(blockers({ totalUec: 0, totalCosts: 0 }, { costLog: [] })).toEqual(['nothing_to_settle']);
        expect(blockers({ totalUec: null, totalCosts: 0 }, { costLog: [] })).toEqual(['nothing_to_settle']);
    });
    it('reports several in a fixed order, the most basic first', () => {
        expect(blockers({ status: 'Active', settleReadyAt: null, tracksUec: false, settledAt: '2026-09-21T10:00:00+00:00' }))
            .toEqual(['settled', 'not_concluded', 'no_uec_tracking']);
        expect([...SETTLEMENT_BLOCKERS].sort()).toEqual(Object.keys(SETTLEMENT_BLOCKER_WORDS).sort());
    });
    it('figures that are not whole aUEC refuse outright', () => {
        expect(() => buildSettlementPlan(inputs({ op: { totalUec: -5 } }))).toThrow(/whole aUEC/);
        expect(() => buildSettlementPlan(inputs({ op: { totalCosts: 1.5 } }))).toThrow(/whole aUEC/);
    });
});

describe('the fingerprint covers every row it writes, and nothing it does not', () => {
    const base = settlementPlanFingerprint(buildSettlementPlan(inputs()));
    const crewWith = (i: number, over: Partial<Crew>) => { const c = canonCrew(); c[i] = { ...c[i], ...over }; return c; };

    it('changes with a share, a join time (to the microsecond), the cost sorting, the mode or the take', () => {
        const variants = [
            inputs({ participants: crewWith(0, { sharePercent: 12 }) }),
            inputs({ participants: crewWith(0, { joinedAt: '2026-09-20T19:00:00.000001+00:00' }) }),
            inputs({ costLog: [{ category: 'fuel', amount: 180_000 }, { category: 'other', amount: 250_000 }] }),
            inputs({ op: { payoutMode: 'weighted' } }),
            inputs({ op: { totalUec: 3_420_001 } }),
            inputs({ op: { settleReadyAt: '2026-09-20T22:00:05.123457+00:00' } }),
            inputs({ participants: canonCrew().slice(1) }),
            inputs({ participants: crewWith(10, { guest: { handle: 'Vex T.', orgCode: 'JIM' } }) }),   // a guest's label is written into their row
        ];
        for (const v of variants) expect(settlementPlanFingerprint(buildSettlementPlan(v))).not.toBe(base);
    });

    it('does not change with a member\'s display name (only their id is written)', () => {
        expect(settlementPlanFingerprint(buildSettlementPlan(inputs({ participants: crewWith(0, { name: 'Renamed' }) })))).toBe(base);
    });
});
