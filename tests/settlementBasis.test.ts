import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeSettlementDb, type SettlementDb, type Row } from './fixtures/settlementDb';
import { RenderableDenial } from '../lib/errors';
import { SETTLEMENT_BLOCKER_WORDS } from '../lib/settlementPlan';

// =============================================================================
// Every settlement carries the basis it split on (lib/db/settlement.ts + lib/db/splitBasis.ts)
// =============================================================================
// On the settlement fake, whose finance_settle_operation mirrors 041's (tests/fixtures/settlementDb.ts basisAgrees: the one
// shape, weights only under role, hull counts EXACTLY closed_hulls' for each paid owner, per_hull exactly the SQL's). A
// four-member op with two owners' hulls (one lent) and three roles settles By role weight with the allowance, writing what
// the preview showed and keeping its basis; a weight changed after the preview is 409 STALE_PREVIEW; a basis that cannot be
// read refuses in words; a settled op reads no settings and its split from its stored basis is what the ledger paid.

const h = vi.hoisted(() => ({ db: null as unknown as import('./fixtures/settlementDb').SettlementDb }));
vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        supabase: { from: (t: string) => h.db.client.from(t), rpc: (fn: string, a: Record<string, unknown>) => h.db.client.rpc(fn, a) },
        handleSupabaseError: ({ error, message }: { error: { code?: string } | null; message: string }) => {
            if (error) throw Object.assign(new Error(message), { code: error.code });
        },
        broadcastToOrg: vi.fn(async () => undefined),
    };
});
vi.mock('../lib/db/notifications', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 1),
}));
const { getSettlementPreview, settleOperation } = await import('../lib/db/settlement');

const ORG = 'org-1';
const OP = '0f3a2c1b-7e44-4d1a-9b2e-5c6d7e8f9a01';
const START = '2026-10-20T19:00:00.000000+00:00';
const END = '2026-10-20T22:00:00.000000+00:00';
const READY = '2026-10-20T22:00:05.123456+00:00';
const ACCOUNT = 5;
const SETTLER = 7;
const CREW = [101, 102, 103, 104];
const ROLES = [{ label: 'Pilot', tenths: 15 }, { label: 'Gunner', tenths: 12 }, { label: 'Medic', tenths: 8 }];
// 101 flew their own hull; 102 lent theirs to 103, who flew it (the slice is 102's, paid on this op); the org's own hull
// counts for nobody.
const CLOSED_HULLS = [
    { ship_id: 1, owner_id: 101, via: 'operation' },
    { ship_id: 2, owner_id: 102, via: 'loan' },
    { ship_id: 3, owner_id: null, via: 'operation' },
];
const treasurer = { id: SETTLER, permissions: ['finance:manage', 'finance:approve', 'operations:view'], clearanceLevel: { level: 2 }, limitingMarkers: [] };

function seed(over: { op?: Row; settings?: Row[] | null } = {}): SettlementDb {
    return makeSettlementDb({
        organizations: [{ id: ORG, name: 'Home', slug: 'home', features: { finances: { enabled: true } } }],
        operations: [{
            id: OP, organization_id: ORG, status: 'Concluded', tracks_uec: true, total_uec: 3_420_000, total_costs: 430_000,
            payout_mode: 'role', active_start_time: START, active_end_time: END, closed_spans: null, debrief_locks_at: '2026-11-03T22:00:00.000000+00:00',
            settle_ready_at: READY, settled_at: null, settled_by: null, owner_id: 50, clearance_level: 1, is_joint: false,
            closed_hulls: CLOSED_HULLS, split_basis: null, ...over.op,
        }],
        operation_limiting_markers: [],
        operation_participants: CREW.map((id) => ({ operation_id: OP, user_id: id, joined_at: START, payout_share_percent: null, rsvp_status: 'Going', payout_paid_at: null, payout_paid_by: null })),
        operation_log_entries: [
            { id: 2, operation_id: OP, entry_type: 'UEC_COST', log_entry: 'x', author_id: 50, uec_amount: 430_000, created_at: START, cost_category: 'repairs', cost_description: null },
        ],
        users: [SETTLER, 50, ...CREW].map((id) => ({ id, organization_id: ORG, name: `Pilot ${id}`, deleted_at: null })),
        treasury_accounts: [{ id: ACCOUNT, organization_id: ORG, name: 'Main', balance_cached: 0, is_active: true, type: 'general' }],
        treasury_ledger_entries: [],
        settings: over.settings === null ? [] : over.settings ?? [{ organization_id: ORG, key: 'operationsConfig', value: { debriefLockDays: 14, seatRoles: ROLES, hullAllowancePercent: 10 } }],
        operation_ship_slots: [10, 11, 12].map((id, i) => ({ id, operation_id: OP, label: `Seat ${id}`, seat_role: ['Pilot', 'gunner ', 'MEDIC'][i] })),
        operation_seat_events: [101, 102, 103].map((u, i) => ({ id: i + 1, organization_id: ORG, operation_id: OP, kind: 'claim', user_id: u, slot_id: 10 + i, created_at: START })),
        operation_slot_assignments: [101, 102, 103].map((u, i) => ({ id: i + 1, operation_id: OP, user_id: u, slot_id: 10 + i, status: 'assigned' })),
    });
}

const settingsValue = () => (h.db.tables.settings[0].value as Record<string, unknown>);
const payoutsWritten = () => (h.db.tables.treasury_ledger_entries ?? []).filter((e) => e.entry_type === 'payout')
    .map((e) => [e.counterparty_user_id, -Number(e.amount)]).sort((a, b) => Number(a[0]) - Number(b[0]));
async function refusal(p: Promise<unknown>): Promise<Error> {
    try { await p; } catch (e) { return e as Error; }
    throw new Error('expected a refusal');
}

beforeEach(() => { h.db = seed(); });

describe('By role weight with the hull allowance, settled exactly as previewed', () => {
    it('the preview names each payee\'s role, weight and allowance; Settle writes those rows and keeps the basis', async () => {
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer);
        // pool 2,990,000; each hull 10% = 299,000 (two counted: the org's own counts for nobody); 2,392,000 by 15:12:8:10.
        expect(p.payouts.map((x) => [x.userId, x.role, x.tenths, x.hulls, x.allowance, x.amount])).toEqual([
            [101, 'Pilot', 15, 1, 299_000, 797_333 + 299_000],
            [102, 'Gunner', 12, 1, 299_000, 637_866 + 299_000],
            [103, 'Medic', 8, 0, 0, 425_244],
            [104, null, 10, 0, 0, 531_555],
        ]);
        expect(p).toMatchObject({ allowancePercent: 10, blockers: [] });

        await settleOperation(ORG, OP, ACCOUNT, p.planVersion, treasurer);
        const basis = {
            v: 1, mode: 'role', percent: 10, per_hull: 299_000,
            weights: [{ user_id: 101, tenths: 15, role: 'Pilot' }, { user_id: 102, tenths: 12, role: 'Gunner' }, { user_id: 103, tenths: 8, role: 'Medic' }, { user_id: 104, tenths: 10, role: null }],
            hulls: [{ user_id: 101, count: 1 }, { user_id: 102, count: 1 }],
        };
        expect((h.db.rpcCalls('finance_settle_operation')[0].args?.p_expect as Row).basis).toEqual(basis);
        expect(h.db.tables.operations[0]).toMatchObject({ settled_by: SETTLER, split_basis: basis });
        expect(payoutsWritten()).toEqual(p.payouts.map((x) => [x.userId, x.amount]));
    });

    it('each payee is told a percent that is their whole amount\'s part of the pool, the allowance inside it', async () => {
        const { notify } = await import('../lib/db/notifications');
        vi.mocked(notify).mockClear();
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer);
        // The sheet's percent beside each amount: amount / pool (2,990,000).
        expect(p.payouts.map((x) => [x.userId, x.sharePercent.toFixed(2)])).toEqual([[101, '36.67'], [102, '31.33'], [103, '14.22'], [104, '17.78']]);
        await settleOperation(ORG, OP, ACCOUNT, p.planVersion, treasurer);
        const told = vi.mocked(notify).mock.calls.map((c) => c[0]).find((a) => a.type === 'finance_settled');
        const body = (userId: number) => told?.perRecipient?.({ userId, timezone: null, dateFormat: null })?.body;
        expect(CREW.map(body)).toEqual([
            'Your share: 1,096,333 aUEC (36.67%).',
            'Your share: 936,866 aUEC (31.33%).',
            'Your share: 425,244 aUEC (14.22%).',
            'Your share: 531,555 aUEC (17.78%).',
        ]);
    });

    it('every app settlement carries a basis: an Even split with nothing set sends percent 0 and nothing else', async () => {
        h.db = seed({ op: { payout_mode: 'equal' }, settings: null });
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer);
        await settleOperation(ORG, OP, ACCOUNT, p.planVersion, treasurer);
        const empty = { v: 1, mode: 'equal', percent: 0, per_hull: 0, weights: [], hulls: [] };
        expect((h.db.rpcCalls('finance_settle_operation')[0].args?.p_expect as Row).basis).toEqual(empty);
        expect(h.db.tables.operations[0].split_basis).toEqual(empty);
    });

    it('Custom takes no allowance however the org has it set', async () => {
        h.db = seed({ op: { payout_mode: 'custom' } });
        for (const r of h.db.tables.operation_participants) r.payout_share_percent = 25;
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer);
        expect(p.payouts.map((x) => x.amount)).toEqual([747_500, 747_500, 747_500, 747_500]);
        await settleOperation(ORG, OP, ACCOUNT, p.planVersion, treasurer);
        expect(h.db.tables.operations[0].split_basis).toMatchObject({ mode: 'custom', percent: 0, hulls: [] });
    });

    it('a ship owner with more than 20 hulls refuses in words (041 counts 20 at most)', async () => {
        h.db = seed({ op: { closed_hulls: Array.from({ length: 21 }, (_, i) => ({ ship_id: 100 + i, owner_id: 101, via: 'operation' })) } });
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer);
        expect(p.blockers).toEqual(['hulls_over_cap']);
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, p.planVersion, treasurer));
        expect(e).toMatchObject({ clientCode: 'SETTLE_BLOCKED', message: SETTLEMENT_BLOCKER_WORDS.hulls_over_cap });
        expect(h.db.rpcCalls()).toEqual([]);
    });
});

describe('a basis changed after the preview, or unread, writes nothing', () => {
    it('a weight changed after the preview is 409 STALE_PREVIEW', async () => {
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer);
        settingsValue().seatRoles = [{ label: 'Pilot', tenths: 20 }, { label: 'Gunner', tenths: 12 }, { label: 'Medic', tenths: 8 }];
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, p.planVersion, treasurer));
        expect(e).toBeInstanceOf(RenderableDenial);
        expect(e).toMatchObject({ clientCode: 'STALE_PREVIEW', httpStatus: 409 });
        expect(h.db.rpcCalls()).toEqual([]);
        expect(h.db.tables.treasury_ledger_entries).toEqual([]);
    });

    it('so is a role renamed on the list, the allowance changed, or a hull the basis did not count, even when no amount moves', async () => {
        const changes: Array<() => void> = [
            () => { settingsValue().seatRoles = [{ label: 'PILOT', tenths: 15 }, { label: 'Gunner', tenths: 12 }, { label: 'Medic', tenths: 8 }]; },
            () => { settingsValue().hullAllowancePercent = 11; },
            () => { h.db.tables.operations[0].closed_hulls = [...CLOSED_HULLS, { ship_id: 4, owner_id: 103, via: 'operation' }]; },
        ];
        for (const change of changes) {
            h.db = seed();
            const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer);
            change();
            await expect(settleOperation(ORG, OP, ACCOUNT, p.planVersion, treasurer)).rejects.toMatchObject({ clientCode: 'STALE_PREVIEW' });
            expect(h.db.rpcCalls()).toEqual([]);
        }
    });

    it('settings that cannot be read are basis_unread: no split shown, Settle refused in words, nothing sent', async () => {
        h.db.fail = (c) => (c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
        const p = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer);
        expect(p.blockers).toEqual(['basis_unread']);
        expect(p.payouts).toEqual([]);
        expect(p.unpaid).toEqual([]);
        // No allowance figure for "could not tell" (never a confident 0 = off).
        expect(p.allowancePercent).toBeUndefined();
        const e = await refusal(settleOperation(ORG, OP, ACCOUNT, p.planVersion, treasurer));
        expect(e).toMatchObject({ clientCode: 'SETTLE_BLOCKED', message: SETTLEMENT_BLOCKER_WORDS.basis_unread });
        expect(h.db.rpcCalls()).toEqual([]);
    });

    it('so is a seat log that cannot be read under By role weight', async () => {
        h.db.fail = (c) => (c.table === 'operation_seat_events' ? { code: '57014', message: 'timeout' } : null);
        expect((await getSettlementPreview(ORG, OP, ACCOUNT, treasurer)).blockers).toEqual(['basis_unread']);
    });
});

describe('a settled operation reads only the basis it kept', () => {
    it('reads no settings, and its split from its stored basis is what the ledger paid, whatever the org changed since', async () => {
        const before = await getSettlementPreview(ORG, OP, ACCOUNT, treasurer);
        await settleOperation(ORG, OP, ACCOUNT, before.planVersion, treasurer);
        settingsValue().seatRoles = [{ label: 'Medic', tenths: 50 }];
        settingsValue().hullAllowancePercent = 20;
        h.db.calls.length = 0;
        const after = await getSettlementPreview(ORG, OP, null, treasurer);
        expect(after.blockers).toEqual(['settled']);
        expect(h.db.calls.map((c) => c.table)).not.toContain('settings');
        expect(h.db.calls.map((c) => c.table)).not.toContain('operation_ship_slots');
        expect(after.payouts.map((x) => [x.userId, x.amount])).toEqual(payoutsWritten());
        expect(after.payouts.map((x) => [x.role, x.allowance])).toEqual(before.payouts.map((x) => [x.role, x.allowance]));
    });

    it('one settled (no basis kept) stays a plain split after the org turns the allowance on', async () => {
        h.db = seed({ op: { payout_mode: 'equal', settled_at: '2026-10-21T10:00:00.000000+00:00', split_basis: null } });
        settingsValue().hullAllowancePercent = 20;
        const p = await getSettlementPreview(ORG, OP, null, treasurer);
        expect(p.blockers).toEqual(['settled']);
        expect(p.allowancePercent).toBe(0);
        expect(p.payouts.map((x) => [x.amount, x.allowance])).toEqual(CREW.map(() => [747_500, 0]));
        expect(h.db.calls.map((c) => c.table)).not.toContain('settings');
    });
});
