import { describe, it, expect, beforeEach, vi, onTestFinished } from 'vitest';

// =============================================================================
// A joint operation's payouts stay the host's
// =============================================================================
// The host pays its guests from its own treasury: the share and the paid stamp on a guest's roster row are the host's own
// payout record, read by the host (the guest by key, never their id or name) and set by its Custom shares naming the guest
// by that key. An ally reads no money on anyone (the mirror), acts on no money of the host's operation (every money act is
// host-only at the write guard; no money writer on operation:* at all) and cannot settle it. The world:
// tests/fixtures/opGuestWorld.ts. 041: the split's basis is the host's payout record too, so the mirror carries none (the
// detail read's own basis, from the settled row's split_basis; splitBasisHostOnly).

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

const { world, resetOpGuestWorld, liveAlliance, HOST, ALLY, OP, U, LEAKS, idLeak, VIEWER } = await import('./fixtures/opGuestWorld');
const { getOperationById, getFullOperationDetails, setOperationPayoutSplits } = await import('../lib/db/ops');
const { guestKeyOf, withGuestTargets } = await import('../lib/db/opGuests');
const { loadOpForWrite } = await import('../lib/db/opPhase');
const { readSettlementInputs } = await import('../lib/db/settlement');
const { SecurityDenial } = await import('../lib/errors');
const { OPERATION_PHASE_WORDS } = await import('../lib/operations/phase');
import type { HydratedOperation, User } from '../types';

const PAID_AT = '2026-10-21T10:00:00.000Z';
const host = VIEWER.hostStaff as unknown as User;
const ally = VIEWER.allyMember as unknown as User;
const refusalOf = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);

beforeEach(() => {
    resetOpGuestWorld();
    liveAlliance();
    // The host gave Alice (the ally's) 40 and Hana 60, and ticked Alice paid.
    const roster = world.rows.operations[0].participants as Array<Record<string, unknown>>;
    Object.assign(roster.find((p) => p.user_id === U.alice)!, { payout_share_percent: 40, payout_paid_at: PAID_AT, payout_paid_by: U.hana });
    Object.assign(roster.find((p) => p.user_id === U.hana)!, { payout_share_percent: 60 });
});

describe("the host's payout record on a guest", () => {
    it("the host reads a guest's share and paid stamp, by the guest's key; the ally's mirror carries no money on anyone", async () => {
        for (const op of [await getOperationById(OP, host), await getFullOperationDetails(OP, HOST, host)] as HydratedOperation[]) {
            const alice = op.participants.find((p) => p.userId === guestKeyOf(OP, U.alice));
            expect(alice).toMatchObject({ payoutSharePercent: 40, payoutPaidAt: PAID_AT, payoutPaidBy: U.hana });
            expect(op.participants.find((p) => p.userId === U.hana)).toMatchObject({ payoutSharePercent: 60 });
            const json = JSON.stringify(op);
            expect(LEAKS[U.alice].filter((s) => json.includes(s))).toEqual([]);
            expect(idLeak(U.alice).test(json)).toBe(false);
        }
        for (const op of [await getOperationById(OP, ally), await getFullOperationDetails(OP, HOST, ally)] as HydratedOperation[]) {
            expect(op).toMatchObject({ mirror: true, tracksUec: false });
            for (const p of op.participants) for (const k of ['payoutSharePercent', 'payoutPaidAt', 'payoutPaidBy']) expect(p, k).not.toHaveProperty(k);
        }
    });

    it("the split's basis (041) reaches the host keyed as its roster, and never the ally's mirror", async () => {
        // The debrief window runs from the fixture's fixed close: the clock is held inside it, where an ally still reads the op.
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-25T00:00:00.000Z') });
        onTestFinished(() => { vi.useRealTimers(); });
        Object.assign(world.rows.operations[0], {
            status: 'Concluded', active_end_time: new Date(Date.now() - 86_400_000).toISOString() /* inside the 14-day debrief window, whenever this runs */, payout_mode: 'role', settled_at: PAID_AT, settled_by: U.hana, closed_hulls: [],
            split_basis: { v: 1, mode: 'role', percent: 0, per_hull: 0, weights: [{ user_id: U.alice, tenths: 20, role: 'Pilot' }, { user_id: U.hana, tenths: 10, role: null }], hulls: [] },
        });
        const op = await getFullOperationDetails(OP, HOST, host) as HydratedOperation;
        expect(op.splitBasis?.state === 'stored' && op.splitBasis.basis.weights.map((w) => w.user_id)).toEqual([guestKeyOf(OP, U.alice), U.hana]);
        for (const mirror of [await getOperationById(OP, ally), await getFullOperationDetails(OP, HOST, ally)] as HydratedOperation[]) {
            expect(mirror).toMatchObject({ mirror: true });
            expect(mirror).not.toHaveProperty('splitBasis');
        }
    });

    it("the host's Custom shares name a guest by key and land on the guest's own row", async () => {
        const p = await withGuestTargets(OP, HOST, HOST, {
            operationId: OP, splits: [{ userId: guestKeyOf(OP, U.alice), percent: 25 }, { userId: U.hana, percent: 75 }],
        });
        expect(p.splits).toEqual([{ userId: U.alice, percent: 25 }, { userId: U.hana, percent: 75 }]);
        await setOperationPayoutSplits(OP, p.splits as Array<{ userId: number; percent: number }>, U.hana, HOST);
        const row = (id: number) => world.rows.operation_participants.find((r) => r.user_id === id);
        expect(row(U.alice)).toMatchObject({ payout_share_percent: 25 });
        expect(row(U.hana)).toMatchObject({ payout_share_percent: 75 });
    });

    it("a key that names nobody on this operation stays a key, and the split is refused", async () => {
        const stranger = guestKeyOf('d0000000-0000-4000-8000-0000000000d9', U.alice);
        const p = await withGuestTargets(OP, HOST, HOST, { operationId: OP, splits: [{ userId: stranger, percent: 100 }] });
        expect(p.splits).toEqual([{ userId: stranger, percent: 100 }]);
        await expect(setOperationPayoutSplits(OP, p.splits as Array<{ userId: number; percent: number }>, U.hana, HOST)).rejects.toThrow('Everyone in a split must be on the roster.');
    });
});

describe('an ally reaches none of the money', () => {
    const allyOfficer = { ...VIEWER.allyMember, permissions: ['operations:view', 'operations:manage'] };

    for (const action of ['operation:set_payout_mode', 'operation:set_payout_splits', 'operation:add_uec', 'operation:add_cost', 'operation:update_participant']) {
        it(`${action}: an accepted ally's officer is refused host-only at the write guard`, async () => {
            const e = await refusalOf(loadOpForWrite({ operationId: OP, callerOrg: ALLY, viewer: allyOfficer, action }));
            expect(e).toBeInstanceOf(SecurityDenial);
            expect(e).toMatchObject({ message: OPERATION_PHASE_WORDS.hostOnly, auditEvent: 'authz.cross_org.denied' });
            await expect(loadOpForWrite({ operationId: OP, callerOrg: HOST, viewer: VIEWER.hostStaff, action })).resolves.toMatchObject({ hostOrgId: HOST });
        });
    }

    it("settling is the host's: an ally's treasurer finds no such operation, and nothing is read of it", async () => {
        for (const org of world.rows.organizations) org.features = { finances: { enabled: true }, operations: { enabled: true } };
        world.reads = [];
        const e = await refusalOf(readSettlementInputs(ALLY, OP, { id: U.alice, permissions: ['finance:manage', 'operations:view'], clearanceLevel: null, limitingMarkers: [] }));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ message: 'Operation not found.', auditEvent: 'authz.cross_org.denied' });
        expect(world.reads).not.toContain('operation_participants');
    });
});
