import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The crew's pay on an operation read under the books presets
// =============================================================================
// While the system Member set holds no finance:view a member without finance:view reads their own payout on an operation and never
// another member's: the read carries `crewPay`, the server's split with every other member's amount, share, allowance and hulls null
// and withheld, no other member's Custom share and no paid count. Open books, a finance:view holder and the operation's staff (who type
// the shares) read what they read before; a preset that could not be told withholds. Each read path through the real projection
// (lib/db/opGuests.ts) over tests/fixtures/opGuestWorld: the detail, the by-id read, the seats read.

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { world, resetOpGuestWorld, liveAlliance, HOST, OP, U, ROLE, VIEWER } = await import('./fixtures/opGuestWorld');
const { getOperationById, getFullOperationDetails, getOperationSeatsForReader, getOperations } = await import('../lib/db/ops');
const { computePayouts } = await import('../lib/operations/payouts');
const { payoutsOf } = await import('../components/views/operations/debrief/debriefModel');
const { perHullAllowance } = await import('../lib/operations/splitBasis');
import type { HydratedOperation, User } from '../types';

const FINANCE_VIEW = 7001;
const member = { id: U.hugo, organizationId: HOST, roleId: ROLE.hostMember, permissions: ['operations:view'], name: 'Hugo Host' } as unknown as User;
const officer = { ...member, permissions: ['operations:view', 'finance:view'] } as unknown as User;
const staff = VIEWER.hostStaff as unknown as User;

type Read = (viewer: User) => Promise<HydratedOperation>;
const READS: Array<[string, Read]> = [
    ['the detail', async (v) => await getFullOperationDetails(OP, HOST, v) as HydratedOperation],
    ['the by-id read', async (v) => await getOperationById(OP, v) as HydratedOperation],
    ['the seats read', async (v) => await getOperationSeatsForReader(OP, HOST, v) as HydratedOperation],
];

/** The presets as the roles editor leaves them: Open books grants the Member set finance:view; the other two do not. */
const preset = (p: 'open' | 'summary' | 'officers') => {
    world.rows.permissions = [{ id: FINANCE_VIEW, name: 'finance:view' }];
    world.rows.role_permissions = p === 'open' ? [{ role_id: ROLE.hostMember, permission_id: FINANCE_VIEW }] : [];
    world.rows.settings = p === 'summary' ? [{ organization_id: HOST, key: 'financesConfig', value: { summaryBooks: true } }] : [];
};

beforeEach(() => {
    resetOpGuestWorld();
    liveAlliance();
    // Concluded, unsettled, Custom shares: Hana 40, Hugo 30, Alice (the ally's guest) 30, over a net of 4,900.
    const row = world.rows.operations[0] as Record<string, unknown> & { participants: Array<Record<string, unknown>> };
    const [hana, alice] = row.participants;
    const hugo = { ...hana, user_id: U.hugo, payout_share_percent: 30, user: { ...(hana.user as object), id: U.hugo, name: 'Hugo Host' } };
    Object.assign(row, {
        status: 'Concluded', active_end_time: new Date(Date.now() - 86_400_000).toISOString(), closed_hulls: [],
        payout_mode: 'custom', settled_at: null, split_basis: null,
        participants: [{ ...hana, payout_share_percent: 40 }, hugo, { ...alice, payout_share_percent: 30 }],
    });
    world.rows.operation_participants.push({ operation_id: OP, user_id: U.hugo });
    preset('summary');
});

const rowOf = (op: HydratedOperation, id: number) => op.crewPay?.rows.find((r) => r.userId === id);
const shareOf = (op: HydratedOperation, id: number) => op.participants.find((p) => p.userId === id)?.payoutSharePercent;

describe.each(READS)('%s', (_name, read) => {
    it('Summary only: a member reads their own line and every other member\'s figures withheld, no other share', async () => {
        const op = await read(member);
        expect(rowOf(op, U.hugo)).toMatchObject({ withheld: false, amount: 1470, sharePercent: 30 });
        for (const other of op.crewPay?.rows.filter((r) => r.userId !== U.hugo) ?? []) {
            expect(other).toMatchObject({ withheld: true, amount: null, sharePercent: null, allowance: null, hulls: null });
        }
        expect(op.crewPay?.rows).toHaveLength(3);
        expect(shareOf(op, U.hugo)).toBe(30);
        expect(op.participants.filter((p) => p.userId !== U.hugo).every((p) => !('payoutSharePercent' in p))).toBe(true);
        // Hana's 40% of 4,900 is nowhere in the answer; the totals stay (the preset shows totals).
        expect(JSON.stringify(op)).not.toContain('1960');
        expect(op).toMatchObject({ totalUec: 5000, totalCosts: 100 });
    });

    it('Officers only withholds the same (the stricter preset never reads wider)', async () => {
        preset('officers');
        const op = await read(member);
        expect(rowOf(op, U.hugo)).toMatchObject({ withheld: false, amount: 1470 });
        expect(rowOf(op, U.hana)).toMatchObject({ withheld: true, amount: null });
    });

    it('Open books: the member reads the split as before, every share, no crewPay', async () => {
        preset('open');
        const op = await read(member);
        expect(op).not.toHaveProperty('crewPay');
        expect(shareOf(op, U.hana)).toBe(40);
    });

    it('a finance:view holder reads every share under Summary only, no crewPay', async () => {
        const op = await read(officer);
        expect(op).not.toHaveProperty('crewPay');
        expect(shareOf(op, U.hana)).toBe(40);
        expect(shareOf(op, U.hugo)).toBe(30);
    });

    it("the operation's staff read what they type (every share), and the preset is not even read for them", async () => {
        world.reads = [];
        const op = await read(staff);
        expect(op).not.toHaveProperty('crewPay');
        expect(shareOf(op, U.hugo)).toBe(30);
        expect(world.reads).not.toContain('role_permissions');
    });

    it('a preset that could not be told withholds (fail closed)', async () => {
        preset('open');
        world.failTables.add('role_permissions');
        const op = await read(member);
        expect(rowOf(op, U.hana)).toMatchObject({ withheld: true, amount: null });
        expect(rowOf(op, U.hugo)).toMatchObject({ withheld: false, amount: 1470 });
    });
});

// A count of the rows owed beside the Paid stamps named every unstamped member as owed nothing once the desk had paid the
// rest ("2 of 2 paid" over three in-org rows), and so opened Custom by subtraction. A narrowed read carries none: a member
// owed nothing and a member owed and not yet paid read the same.
describe('a narrowed settled read carries no paid count: owed nothing and owed but unpaid read the same', () => {
    const HAL = 503;
    const PAID = { payout_paid_at: '2026-10-22T10:00:00.000Z', payout_paid_by: U.hana };
    const READY_MS = Date.parse('2026-10-21T09:00:00.000Z');
    type Row = Record<string, unknown> & { participants: Array<Record<string, unknown>> };
    let base: { hana: Record<string, unknown>; hugo: Record<string, unknown>; alice: Record<string, unknown> };
    beforeEach(() => {
        const row = world.rows.operations[0] as Row;
        Object.assign(row, { settled_at: '2026-10-21T10:00:00.000Z', settled_by: U.hana, settle_ready_at: '2026-10-21T09:00:00.000Z' });
        const [hana, hugo, alice] = row.participants;
        base = { hana, hugo, alice };
        (world.rows.users as Array<Record<string, unknown>>).push({ id: HAL, organization_id: HOST, name: 'Hal Host', role_id: ROLE.hostMember, deleted_at: null, avatar_url: null, rsi_handle: 'HalRSI' });
        world.rows.operation_participants.push({ operation_id: OP, user_id: HAL });
    });
    /** Custom over a net of 4,900: Hana, Hugo (the reader) 50%, Hal and the ally's guest Alice 20%; the desk has paid Hugo and Hal. */
    const shares = (hana: number, hal: number) => {
        (world.rows.operations[0] as Row).participants = [
            { ...base.hana, payout_share_percent: hana, payout_paid_at: null, payout_paid_by: null },
            { ...base.hugo, payout_share_percent: 50, ...PAID },
            { ...base.hana, user_id: HAL, payout_share_percent: hal, ...PAID, user: { ...(base.hana.user as object), id: HAL, name: 'Hal Host' } },
            { ...base.alice, payout_share_percent: 20 },
        ];
    };
    const LIST_AND_DETAIL: Array<[string, Read]> = [
        ['the detail', async (v) => await getFullOperationDetails(OP, HOST, v) as HydratedOperation],
        ['the list read', async (v) => (await getOperations(v) as HydratedOperation[]).find((o) => o.id === OP) as HydratedOperation],
    ];
    const hanaOf = async () => computePayouts(await getFullOperationDetails(OP, HOST, staff) as HydratedOperation, 4900, READY_MS).find((r) => r.userId === U.hana)?.amount;

    for (const p of ['summary', 'officers'] as const) {
        for (const [name, read] of LIST_AND_DETAIL) {
            it(`${p}, ${name}: Hana owed 0 and Hana owed 490 unpaid give the member the same answer, and no count is drawn`, async () => {
                preset(p);
                // The clock stands still between the two reads, so the whole answers compare (a mapper stamps "now").
                vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-22T12:00:00.000Z') });
                let owedNothing: HydratedOperation;
                let owedUnpaid: HydratedOperation;
                try {
                    shares(0, 30);
                    expect(await hanaOf()).toBe(0);
                    owedNothing = await read(member);
                    shares(10, 20);
                    expect(await hanaOf()).toBe(490);
                    owedUnpaid = await read(member);
                } finally {
                    vi.useRealTimers();
                }

                expect(owedNothing.crewPay).toEqual({ rows: expect.any(Array) });
                expect(JSON.stringify(owedUnpaid)).toBe(JSON.stringify(owedNothing));
                const drawn = payoutsOf(owedNothing, READY_MS);
                expect(drawn).toMatchObject({ owed: null, paidCount: null, countWithheld: true });
                expect(drawn.rows.find((r) => r.userId === U.hana)?.paid.word).toBe('Withheld');
                expect(drawn.rows.find((r) => r.userId === U.hugo)).toMatchObject({ amount: 2450, paid: { word: 'Paid' } });
            });
        }
    }

    it('the staff still read the count over every row', async () => {
        shares(0, 30);
        const drawn = payoutsOf(await getFullOperationDetails(OP, HOST, staff) as HydratedOperation, READY_MS);
        expect(drawn).toMatchObject({ owed: 2, paidCount: 2, countWithheld: false });
    });
});

describe("the split's basis on a narrowed detail read: trimmed to the reader's own hulls, and the allowance still open to arithmetic", () => {
    // Settled By role weight with a 10% hull allowance over a net of 4,900: Hana x2 (Pilot) with 2 hulls, Hugo with 1.
    const SETTLED = { settled_at: '2026-10-21T10:00:00.000Z', settled_by: U.hana, settle_ready_at: '2026-10-21T09:00:00.000Z' };
    const READY_MS = Date.parse('2026-10-21T09:00:00.000Z');
    const pool = (op: HydratedOperation) => Math.max((op.totalUec || 0) - (op.totalCosts || 0), 0);
    type Basis = { per_hull: number; percent: number; weights: Array<{ user_id: number }>; hulls: Array<{ user_id: number; count: number }> };
    const basisOf = (op: HydratedOperation) => (op.splitBasis as { basis: Basis }).basis;
    beforeEach(() => {
        const row = world.rows.operations[0] as Record<string, unknown>;
        Object.assign(row, {
            payout_mode: 'role', ...SETTLED,
            split_basis: { v: 1, mode: 'role', percent: 10, per_hull: 490, weights: [{ user_id: U.hana, tenths: 20, role: 'Pilot' }], hulls: [{ user_id: U.hana, count: 2 }, { user_id: U.hugo, count: 1 }] },
        });
    });

    for (const p of ['summary', 'officers'] as const) {
        it(`${p}: the reader's own hulls only, per_hull 0; their own line is the whole basis's figure`, async () => {
            preset(p);
            const truthOp = await getFullOperationDetails(OP, HOST, staff) as HydratedOperation;
            const truth = computePayouts(truthOp, pool(truthOp), READY_MS);
            const hanaTruth = truth.find((r) => r.userId === U.hana);
            const hugoTruth = truth.find((r) => r.userId === U.hugo);
            expect(hanaTruth).toMatchObject({ hulls: 2, allowance: 980 });

            const mine = await getFullOperationDetails(OP, HOST, member) as HydratedOperation;
            const basis = basisOf(mine);
            expect(basis.hulls).toEqual([{ user_id: U.hugo, count: 1 }]);
            expect(basis.per_hull).toBe(0);
            // The weights and the percent stay: each row names its role and weight, the allowance line its percent.
            expect(basis.percent).toBe(10);
            expect(basis.weights).toContainEqual({ user_id: U.hana, tenths: 20, role: 'Pilot' });
            // Worked out from the whole basis before it was narrowed.
            expect(rowOf(mine, U.hugo)).toMatchObject({ withheld: false, amount: hugoTruth?.amount, hulls: 1, allowance: 490 });
            expect(rowOf(mine, U.hana)).toMatchObject({ withheld: true, amount: null, hulls: null, allowance: null });
        });

        // Reading 3's premise, pinned: the trimmed basis hides nothing. The elements' booked hulls name their owners (the
        // operation's structure, read the same in Fleet; the close counts exactly these) and the percent with the totals gives
        // the per-hull figure, so Hana's withheld figures come back exactly from Hugo's own answer.
        it(`${p}: the elements name each hull's owner and the percent and totals give per_hull, so Hana's withheld line comes back`, async () => {
            preset(p);
            const base = world.rows.operation_ship_slots[0] as Record<string, unknown>;
            const owners: Array<[number, number]> = [[901, U.hana], [902, U.hana], [903, U.hugo]];
            owners.forEach(([hullId, ownerId], i) => {
                world.rows.operation_ship_slots.push({ ...base, id: 51 + i, label: `Ship ${i + 1}`, fleet_booking_id: `b${i}` });
                (world.rows.fleet_bookings ??= []).push({ id: `b${i}`, organization_id: HOST, user_ship_id: hullId, state: 'held', holder_kind: 'operation' });
                (world.rows.user_ships ??= []).push({ id: hullId, organization_id: HOST, custom_name: null, user_id: ownerId, ship: { name: 'Cutlass Black' } });
            });
            const truthOp = await getFullOperationDetails(OP, HOST, staff) as HydratedOperation;
            const hanaTruth = computePayouts(truthOp, pool(truthOp), READY_MS).find((r) => r.userId === U.hana);
            expect(hanaTruth).toMatchObject({ hulls: 2, allowance: 980 });

            const mine = await getFullOperationDetails(OP, HOST, member) as HydratedOperation;
            expect(rowOf(mine, U.hana)).toMatchObject({ withheld: true, amount: null, hulls: null, allowance: null });
            const counts = new Map<number, number>();
            for (const s of mine.shipSlots ?? []) if (s.hull?.ownerId) counts.set(s.hull.ownerId, (counts.get(s.hull.ownerId) ?? 0) + 1);
            expect(Object.fromEntries(counts)).toEqual({ [U.hana]: 2, [U.hugo]: 1 });
            const basis = basisOf(mine);
            const hulls = [...counts].map(([user_id, count]) => ({ user_id, count }));
            const perHull = perHullAllowance(pool(mine), basis.percent, hulls.reduce((n, h) => n + h.count, 0));
            const own = rowOf(mine, U.hugo);
            expect(perHull).toBe((own?.allowance ?? 0) / (own?.hulls ?? 1));
            const rebuilt = computePayouts({ ...mine, splitBasis: { state: 'stored', basis: { ...basis, per_hull: perHull, hulls } } } as HydratedOperation, pool(mine), READY_MS)
                .find((r) => r.userId === U.hana);
            expect(rebuilt).toMatchObject({ amount: hanaTruth?.amount, allowance: 980, hulls: 2 });
        });
    }

    it('the staff and a finance:view holder read the whole basis', async () => {
        for (const viewer of [staff, officer]) {
            const op = await getFullOperationDetails(OP, HOST, viewer) as HydratedOperation;
            expect(basisOf(op)).toMatchObject({ per_hull: 490, hulls: [{ user_id: U.hana, count: 2 }, { user_id: U.hugo, count: 1 }] });
        }
    });
});
