// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeFleetDb, Row } from './fixtures/fleetDb';
import type { SpineInput } from './fixtures/fleetSpine';

// =============================================================================
// Insurance claims (lib/db/fleetInsurance.ts; lib/db/sweeps/fleet.ts half 6). The claim clock settles a live destroyed
// hull whose timer ran out: claim-first (two replicas: one settle, one line, one notice), the status mirrored per marker
// group, gated orgs only, no timer never settled. By hand: Destroyed opens the claim in the condition's own write,
// leaving it clears it, settle_claim as anyone who may report the condition, the timer (1 to 90 days or none), and a
// retire clears an open claim.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeFleetDb,
    sent: [] as SpineInput[],
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFleetDb } = await import('./fixtures/fleetDb');
    h.db = makeFleetDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/notifications.js', async () => (await import('./fixtures/fleetSpine')).spineOn(() => h.db, () => h.sent));
vi.mock('../lib/db/opPhase.js', () => ({ memberSeesOperation: async () => true }));

const W = await import('./fixtures/fleetLoanWorld');
const { ORG, OTHER, M, HULL, A, isoIn, HOUR, DAY, refusalOf } = W;
const { cache } = await import('../lib/cache');
const { runFleetClock } = await import('../lib/db/sweeps/fleet');
const { _resetSharedReads } = await import('../lib/sharedRead');
const ins = await import('../lib/db/fleetInsurance');
const reg = await import('../lib/db/fleetRegister');

const hull = (id: number) => h.db.tables.user_ships.find((r) => r.id === id) as Row;
const claimLines = (id: number, label: string) => h.db.tables.fleet_hull_events.filter((e) => e.user_ship_id === id && e.kind === 'insurance' && e.to_label === label);

/** A destroyed hull with a claim open, due `dueMs` from now (null: no timer). */
function destroyed(id: number, dueMs: number | null, markers: { lent_out?: boolean; in_storage?: boolean } = {}): void {
    Object.assign(hull(id), {
        condition: 'destroyed', status: markers.lent_out ? 'Lent' : 'Damaged', lent_out: false, in_storage: false, ...markers,
        insurance_opened_at: isoIn(-10 * DAY), insurance_due_at: dueMs === null ? null : isoIn(dueMs),
    });
}

function secondReplicaBeforeFirstClaim(table: string): void {
    type Then = (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => unknown;
    type B = { update: (p: unknown) => B; then: Then };
    const client = h.db.client as unknown as { from: (t: string) => B };
    const real = client.from;
    client.from = (t: string) => {
        const b = real(t);
        if (t !== table) return b;
        const update = b.update.bind(b);
        let updating = false;
        b.update = (p: unknown) => { updating = true; return update(p); };
        const then = b.then.bind(b);
        b.then = (res, rej) => {
            if (!updating) return then(res, rej);
            client.from = real;
            return runFleetClock().then(() => then(res, rej));
        };
        return b;
    };
}

beforeEach(() => {
    W.seedLoanWorld(h.db);
    cache.clear();
    h.sent = [];
});

describe('the claim clock', () => {
    it('two replicas in one tick: one settle, one "Claim settled" line, one notice', async () => {
        destroyed(HULL.albatross, -HOUR);
        secondReplicaBeforeFirstClaim('user_ships');
        await runFleetClock();
        expect(hull(HULL.albatross)).toMatchObject({ condition: 'flyable', status: 'Active', insurance_opened_at: null, insurance_due_at: null });
        expect(claimLines(HULL.albatross, 'Claim settled')).toHaveLength(1);
        expect(h.sent.filter((n) => n.type === 'fleet_claim_settled')).toEqual([expect.objectContaining({
            to: { users: [M.owner] }, title: 'The claim on ALBATROSS settled', kind: 'fyi', category: 'about_me', push: false,
        })]);
    });

    it('the status is mirrored per marker group; an org-owned hull tells fleet staff; an owner gone, nobody', async () => {
        destroyed(HULL.albatross, -HOUR);
        destroyed(HULL.mercy, -HOUR, { lent_out: true });
        destroyed(HULL.workhorse, -HOUR, { in_storage: true });
        destroyed(HULL.apollo, -HOUR);
        destroyed(HULL.leftover, -HOUR);
        const r = await runFleetClock();
        expect(r.claimsSettled).toBe(5);
        expect(hull(HULL.albatross)).toMatchObject({ condition: 'flyable', status: 'Active' });
        expect(hull(HULL.mercy)).toMatchObject({ condition: 'flyable', status: 'Lent' });
        expect(hull(HULL.workhorse)).toMatchObject({ condition: 'flyable', status: 'Stored' });
        const told = h.sent.filter((n) => n.type === 'fleet_claim_settled');
        expect(told.map((n) => n.to)).toEqual(expect.arrayContaining([{ users: [M.owner] }, { users: [M.peer] }, { permission: 'fleet:manage' }]));
        expect(told).toHaveLength(4);
        expect(h.db.emits.filter((e) => e.event === 'fleet_update').map((e) => e.payload)).toEqual(expect.arrayContaining([{ userShipId: HULL.leftover }, { userShipId: HULL.apollo }]));
        expect(h.db.tables.sweep_actions).toEqual(expect.arrayContaining([expect.objectContaining({ organization_id: ORG, subject: 'user_ships', outcome: 'concluded', count: 5 })]));
    });

    it('no timer, not yet due, or a retired hull: never settled', async () => {
        destroyed(HULL.albatross, null);
        destroyed(HULL.mercy, HOUR);
        destroyed(HULL.sold, -HOUR);
        expect((await runFleetClock()).claimsSettled).toBe(0);
        expect(hull(HULL.albatross).condition).toBe('destroyed');
        expect(hull(HULL.mercy).condition).toBe('destroyed');
        expect(hull(HULL.sold).condition).toBe('destroyed');
    });

    it('gated orgs only: Fleet off, nothing settled; on again, settled', async () => {
        h.db.tables.organizations[1].features = { fleet: { enabled: false } };
        destroyed(HULL.foreign, -HOUR);
        await runFleetClock();
        expect(hull(HULL.foreign).condition).toBe('destroyed');
        h.db.tables.organizations[1].features = {};
        // The next tick comes minutes later: the org gate's shared read (at most 15 s old, lib/sharedRead.ts) is long gone.
        _resetSharedReads();
        await runFleetClock();
        expect(hull(HULL.foreign).condition).toBe('flyable');
        expect(h.sent.filter((n) => n.organizationId === OTHER && n.type === 'fleet_claim_settled')).toHaveLength(1);
    });
});

describe('by hand', () => {
    it('Destroyed opens the claim in the condition write, on the timer; leaving it clears the claim with its line', async () => {
        await ins.setClaimTimer(ORG, 14);
        await reg.setCondition({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, condition: 'destroyed' });
        const s = hull(HULL.albatross);
        expect(Date.parse(String(s.insurance_due_at)) - Date.parse(String(s.insurance_opened_at))).toBe(14 * DAY);
        expect(claimLines(HULL.albatross, 'Claim open')).toHaveLength(1);
        expect(h.db.writes('user_ships')).toHaveLength(1);
        await reg.setCondition({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, condition: 'needs_work' });
        expect(hull(HULL.albatross)).toMatchObject({ condition: 'needs_work', insurance_opened_at: null, insurance_due_at: null });
        expect(claimLines(HULL.albatross, 'Claim cleared')).toHaveLength(1);
    });

    it('a timer that cannot be read refuses Destroyed with nothing written', async () => {
        h.db.failNext.push({ table: 'settings', verb: 'select' });
        await expect(reg.setCondition({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, condition: 'destroyed' })).rejects.toThrow("Couldn't read the claim timer. Try again.");
        expect(hull(HULL.albatross).condition).not.toBe('destroyed');
        expect(h.db.writes('user_ships')).toEqual([]);
    });

    it('settle_claim: the owner, or fleet staff (the owner told); nobody else; none open is said in words', async () => {
        destroyed(HULL.albatross, null);
        expect((await refusalOf(ins.settleClaim({ organizationId: ORG, actor: A.peer, userShipId: HULL.albatross }))).kind).toBe('security');
        expect(hull(HULL.albatross).condition).toBe('destroyed');
        await ins.settleClaim({ organizationId: ORG, actor: A.officer, userShipId: HULL.albatross });
        expect(hull(HULL.albatross)).toMatchObject({ condition: 'flyable', status: 'Active', insurance_opened_at: null });
        expect(h.sent).toEqual([expect.objectContaining({ to: { users: [M.owner] }, type: 'fleet_hull_changed', title: 'Fleet staff settled the claim on ALBATROSS' })]);
        expect(await refusalOf(ins.settleClaim({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross }))).toMatchObject({ code: 'NO_CLAIM', status: 409 });
        expect(claimLines(HULL.albatross, 'Claim settled')).toHaveLength(1);
    });

    it('Maintenance offers Settle now exactly where settle_claim accepts it (fleet:manage_own and the report rule)', async () => {
        const reads = await import('../lib/db/fleetReadiness');
        destroyed(HULL.albatross, null);
        destroyed(HULL.apollo, 3 * DAY);
        destroyed(HULL.ghost, null);
        const flags = async (viewer: typeof A.officer) => {
            const v = await reads.readMaintenance(ORG, viewer);
            return v.claims?.status === 'ok' ? Object.fromEntries(v.claims.rows.map((r) => [r.hull.id, r.can.settle])) : null;
        };
        // Staff with manage_own: every claim they may see (a member's shared hull, an org-owned one); a Private hull withheld.
        expect(await flags(A.officer)).toEqual({ [HULL.albatross]: true, [HULL.apollo]: true });
        // fleet:manage without fleet:manage_own: the dispatcher's key is missing, so none (hidden, never refused).
        expect(await flags(W.STAFF_ONLY)).toEqual({ [HULL.albatross]: false, [HULL.apollo]: false });
        // The flag is the writer's rule: staff settle the org-owned claim it offered.
        await ins.settleClaim({ organizationId: ORG, actor: A.officer, userShipId: HULL.apollo });
        expect(hull(HULL.apollo).insurance_opened_at).toBeNull();
    });

    it('the timer: 1 to 90 days or none, refused in words outside it, one row per org', async () => {
        expect(await ins.setClaimTimer(ORG, 30)).toEqual({ claimDays: 30 });
        expect(await ins.readClaimDays(ORG)).toBe(30);
        for (const bad of [0, 91, 1.5, '30', { days: 3 }]) {
            expect(await refusalOf(ins.setClaimTimer(ORG, bad))).toMatchObject({ code: 'CLAIM_DAYS', status: 400 });
        }
        expect(await ins.setClaimTimer(ORG, null)).toEqual({ claimDays: null });
        expect(await ins.readClaimDays(ORG)).toBeNull();
        expect(h.db.tables.settings.filter((s) => s.organization_id === ORG && s.key === 'fleetConfig')).toHaveLength(1);
    });

    it('a retire clears an open claim with its line', async () => {
        destroyed(HULL.albatross, HOUR);
        await reg.retireHull({ organizationId: ORG, actor: A.owner, userShipId: HULL.albatross, reason: 'destroyed', confirmName: 'ALBATROSS' });
        expect(hull(HULL.albatross)).toMatchObject({ insurance_opened_at: null, insurance_due_at: null, status: 'Sold' });
        expect(claimLines(HULL.albatross, 'Claim cleared')).toHaveLength(1);
    });
});
