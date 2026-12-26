// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// The Marketplace clock is claim-first (lib/db/marketplace/clock.ts)
// =============================================================================
// withCronLease fails open, so two replicas can run one tick: each proves one warning (one row per recipient), one
// expiry (its offers resolved once), one sweep-log line. A listing is warned only inside its last day and only while it
// has not expired: never late, never early, and once. The listings' half runs only in orgs with Marketplace on (the gate
// read, suspension and the lock are sweeps/orgGate.ts's, stood in here); the contracts' half in every org the gate
// passes whatever its switches: a cancelled stage waiting on another org's books is retried with an actor of that org,
// and a frozen org's books wait. The real clock, writers, notify() and unwinding run on the row-store fake; 036's stage
// functions stand in (tests/fixtures/marketplaceStageSql.ts).

const h = vi.hoisted(() => ({
    db: null as unknown as MarketplaceFakeDb,
    on: [] as string[],
    every: [] as string[],
    listFails: false,
    lines: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: vi.fn(async () => ({ byUser: new Map(), unreadUserIds: [] })),
    loadRecipientProfiles: vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }]))),
}));
vi.mock('../lib/db/sweeps/orgGate', () => {
    const listModuleOrgs = async (key: string | null) => {
        if (h.listFails) throw new Error('the orgs could not be read');
        if (key === 'marketplace') return [...h.on];
        return key === null ? [...h.every] : [];
    };
    // The clock reads both of its lists in one go (perf 16.0.6): each exactly listModuleOrgs(key)'s.
    return { listModuleOrgs, listModuleOrgSets: async (keys: Array<string | null>) => Promise.all(keys.map((k) => listModuleOrgs(k))) };
});
vi.mock('../lib/db/sweeps/log', () => ({
    recordSweepActions: async (lines: Array<Record<string, unknown>>) => { h.lines.push(...lines); return { written: lines.length, dropped: 0, lost: 0 }; },
}));

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const N = await import('./fixtures/marketplaceNoticeWorld');
const mkt = await import('../lib/db/marketplace');
const { runMarketplaceClock, ORPHAN_SWEEP_FIRST_MINUTES } = await import('../lib/db/marketplace/clock');
const { CRON_JOBS } = await import('../lib/cronJobs');
const { updateOrgListing } = await import('../lib/db/marketplace/orgListings');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_MEMBER, B_MEMBER } = W;
const { L_MEMBER_A, STOCK_A } = K;
const A_HOLDERS = [A_HOLDER_1, A_HOLDER_2, A_NAMED_MEMBER];
const EXPIRING = 'marketplace_expiring';
const OFFER = 'marketplace_offer';
const NOW = Date.parse('2026-11-20T12:15:00.000Z');
const MIN = 60_000;
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

const listing = (id: string) => h.db.tables.marketplace_listings.find((l) => l.id === id)!;
const contract = (cid: string) => h.db.tables.marketplace_contracts.find((c) => c.id === cid)!;
const warnedIn = (org: string, id: string) => N.toldIn(h.db, EXPIRING, org, id);
const linesOf = (org: string) => h.lines.filter((l) => l.organizationId === org);
const resetCaches = () => { for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); } };

beforeEach(() => {
    h.db.reset();
    N.seedNoticeWorld(h.db);
    resetCaches();
    h.on = [ORG_A, ORG_B];
    h.every = [ORG_A, ORG_B];
    h.listFails = false;
    h.lines = [];
});

describe('the expiry warning: claim-first, once, never late, never early', () => {
    it('two replicas on one tick warn once: one claim, one row per recipient, one log line', async () => {
        listing(L_ORG).expires_at = iso(NOW + 12 * 60 * MIN);
        listing(L_MEMBER_A).expires_at = iso(NOW + DAY);
        const [a, b] = await Promise.all([runMarketplaceClock(NOW), runMarketplaceClock(NOW)]);
        expect(a.warned + b.warned).toBe(2);
        expect(listing(L_ORG).expiry_warned_at).toBe(iso(NOW));
        expect(listing(L_ORG).status).toBe('active');
        // An org listing tells every holder; a member listing its owner. Each once.
        expect(warnedIn(ORG_A, L_ORG)).toEqual(A_HOLDERS);
        expect(warnedIn(ORG_A, L_MEMBER_A)).toEqual([A_MEMBER]);
        expect(N.noticeRows(h.db, { type: EXPIRING }).every((n) => n.kind === 'fyi' && n.category === 'trade' && n.source === 'marketplace')).toBe(true);
        expect(linesOf(ORG_A)).toEqual([{ organizationId: ORG_A, job: 'marketplace_clock', subject: null, recordId: null, outcome: 'advanced', count: 2 }]);
        // The next tick finds nothing to warn.
        const next = await runMarketplaceClock(NOW + 15 * MIN);
        expect(next.warned).toBe(0);
        expect(warnedIn(ORG_A, L_ORG)).toEqual(A_HOLDERS);
    });

    it('never early: more than a day out waits; the tick that brings it inside the day warns it, once', async () => {
        listing(L_ORG).expires_at = iso(NOW + DAY + MIN);
        expect((await runMarketplaceClock(NOW)).warned).toBe(0);
        expect(listing(L_ORG).expiry_warned_at ?? null).toBeNull();
        expect(warnedIn(ORG_A, L_ORG)).toEqual([]);
        expect((await runMarketplaceClock(NOW + 2 * MIN)).warned).toBe(1);
        expect(warnedIn(ORG_A, L_ORG)).toEqual(A_HOLDERS);
        expect((await runMarketplaceClock(NOW + 4 * MIN)).warned).toBe(0);
    });

    it('never late: a listing at or past its expiry is never warned; it expires instead', async () => {
        listing(L_ORG).expires_at = iso(NOW);
        listing(L_MEMBER_A).expires_at = iso(NOW - 3 * DAY);
        const r = await runMarketplaceClock(NOW);
        expect(r.warned).toBe(0);
        expect(N.noticeRows(h.db, { type: EXPIRING })).toEqual([]);
        expect(listing(L_ORG).status).toBe('expired');
        expect(listing(L_MEMBER_A).status).toBe('expired');
    });

    it('a paused, closed or undated listing is neither warned nor expired', async () => {
        listing(L_ORG).expires_at = iso(NOW + 60 * MIN);
        listing(L_ORG).status = 'paused';
        listing(L_MEMBER_A).expires_at = iso(NOW - MIN);
        listing(L_MEMBER_A).status = 'closed';
        const r = await runMarketplaceClock(NOW);
        expect(r.warned + r.expired).toBe(0);
        expect([listing(L_ORG).status, listing(L_MEMBER_A).status]).toEqual(['paused', 'closed']);
        expect(N.noticeRows(h.db, { type: EXPIRING })).toEqual([]);
    });
});

describe("a moved end date is warned of again; a new listing's end date is parsed", () => {
    const holder = { organizationId: ORG_A, userId: A_HOLDER_1 };

    it('the org edit: the same date keeps the stamp; a moved one clears it and the clock warns of the new end, once', async () => {
        listing(L_ORG).expires_at = iso(NOW + DAY - MIN);
        expect((await runMarketplaceClock(NOW)).warned).toBe(1);
        const stamp = listing(L_ORG).expiry_warned_at;
        expect(typeof stamp).toBe('string');
        await updateOrgListing(L_ORG, { expiresAt: iso(NOW + DAY - MIN) }, holder);
        expect(listing(L_ORG).expiry_warned_at).toBe(stamp);
        await updateOrgListing(L_ORG, { expiresAt: iso(NOW + 3 * DAY) }, holder);
        expect(listing(L_ORG).expiry_warned_at ?? null).toBeNull();
        expect((await runMarketplaceClock(NOW + DAY)).warned).toBe(0);
        expect((await runMarketplaceClock(NOW + 2 * DAY + MIN)).warned).toBe(1);
        expect((await runMarketplaceClock(NOW + 2 * DAY + 2 * MIN)).warned).toBe(0);
    });

    it('the member edit: a moved end clears the stamp; the same date keeps it', async () => {
        listing(L_MEMBER_A).expires_at = iso(NOW + DAY - MIN);
        listing(L_MEMBER_A).expiry_warned_at = iso(NOW);
        await mkt.updateMarketplaceListing(L_MEMBER_A, { expiresAt: iso(NOW + DAY - MIN) }, ORG_A, A_MEMBER, false);
        expect(listing(L_MEMBER_A).expiry_warned_at).toBe(iso(NOW));
        await mkt.updateMarketplaceListing(L_MEMBER_A, { expiresAt: iso(NOW + 5 * DAY) }, ORG_A, A_MEMBER, false);
        expect(listing(L_MEMBER_A).expiry_warned_at ?? null).toBeNull();
    });

    it("a member's new listing: an end date that is no date is refused, nothing written; a date is written as ISO", async () => {
        const before = h.db.tables.marketplace_listings.length;
        const input = { kind: 'item' as const, listingType: 'sell' as const, categoryId: null, title: 'Spare hull plates', quantity: 2, visibility: 'internal' as const };
        await expect(mkt.createMarketplaceListing({ ...input, expiresAt: 'next week' }, A_MEMBER, ORG_A)).rejects.toThrow('The expiry is not a date.');
        expect(h.db.tables.marketplace_listings).toHaveLength(before);
        const made = await mkt.createMarketplaceListing({ ...input, expiresAt: '2026-12-24T10:00:00+11:00' }, A_MEMBER, ORG_A);
        expect(h.db.tables.marketplace_listings.find((l) => l.id === made.id)?.expires_at).toBe('2026-12-23T23:00:00.000Z');
    });
});

describe('expiry: claim-first, one winner, its offers stop being owed', () => {
    it('two replicas expire it once: its open offers resolve system:expired once, and stay proposed', async () => {
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3 }, B_MEMBER, ORG_B)).id;
        expect(N.noticeRows(h.db, { type: OFFER, org: ORG_A, contractId: cid, open: true }).map((n) => n.user_id)).toHaveLength(3);
        listing(L_ORG).expires_at = iso(NOW - MIN);
        const [a, b] = await Promise.all([runMarketplaceClock(NOW), runMarketplaceClock(NOW)]);
        expect(a.expired + b.expired).toBe(1);
        expect(a.offersResolved + b.offersResolved).toBe(3);
        expect(listing(L_ORG)).toMatchObject({ status: 'expired', updated_at: iso(NOW) });
        expect([...new Set(N.noticeRows(h.db, { type: OFFER, org: ORG_A, contractId: cid }).map((n) => n.resolved_by))]).toEqual(['system:expired']);
        expect(contract(cid).status).toBe('proposed');
        expect(linesOf(ORG_A)).toEqual([{ organizationId: ORG_A, job: 'marketplace_clock', subject: null, recordId: null, outcome: 'advanced', count: 1 }]);
    });
});

describe('the org gate', () => {
    it('Marketplace off (or the org suspended or locked, which the gate reads): its listings are neither warned nor expired', async () => {
        h.on = [ORG_B];
        listing(L_ORG).expires_at = iso(NOW + 60 * MIN);
        listing(L_MEMBER_A).expires_at = iso(NOW - MIN);
        const r = await runMarketplaceClock(NOW);
        expect(r.orgs).toBe(1);
        expect(r.warned + r.expired).toBe(0);
        expect(listing(L_ORG).expiry_warned_at ?? null).toBeNull();
        expect(listing(L_MEMBER_A).status).toBe('active');
        expect(linesOf(ORG_A)).toEqual([]);
    });

    it('the orgs unread: nothing is claimed, warned, expired, retried or dropped', async () => {
        h.listFails = true;
        listing(L_ORG).expires_at = iso(NOW + 60 * MIN);
        listing(L_MEMBER_A).expires_at = iso(NOW - MIN);
        // 13:00, an hour's first tick: the one that would drop orphans.
        const r = await runMarketplaceClock(NOW + 45 * MIN);
        expect(r.failed).toBe(true);
        expect(listing(L_ORG).expiry_warned_at ?? null).toBeNull();
        expect(listing(L_MEMBER_A).status).toBe('active');
        expect(h.db.rpcCalls.filter((c) => c.name === 'marketplace_drop_orphans')).toEqual([]);
        expect(h.lines).toEqual([]);
    });
});

describe('the contracts\' half: every org the gate passes, whatever its switches', () => {
    /** A sells three from its stock to B's member in two stages, both delivered; B's member cancels (A's books wait). */
    async function cancelledFromDelivered(): Promise<{ cid: string; stages: Row[] }> {
        listing(L_ORG).warehouse_stock_id = STOCK_A;
        h.db.tables.warehouse_movements.push({ id: 'move-initial', organization_id: ORG_A, stock_id: STOCK_A, delta: 10, reason: 'initial' });
        const cid = (await mkt.proposeMarketplaceContract({ listingId: L_ORG, quantity: 3, stages: [{ quantity: 1, amountUec: 100 }, { quantity: 2, amountUec: 200 }] }, B_MEMBER, ORG_B)).id;
        await mkt.acceptMarketplaceContract(cid, A_HOLDER_2, ORG_A);
        const [s1, s2] = K.stagesOf(h.db, cid);
        await mkt.deliverContractStage(cid, s1.id, A_HOLDER_2, ORG_A);
        await mkt.deliverContractStage(cid, s2.id, A_HOLDER_2, ORG_A);
        const out = await mkt.cancelMarketplaceContract(cid, B_MEMBER, ORG_B, 'The second load never arrived');
        expect(out.stages.map((s) => s.state)).toEqual(['waiting_other_org', 'waiting_other_org']);
        return { cid, stages: [s1, s2] };
    }
    const reversals = () => h.db.rpcCalls.filter((c) => c.name === 'marketplace_reverse_stage');

    it('a stage waiting on another org\'s books is retried with an actor of that org (the holder who acted for it), once', async () => {
        h.on = [];
        const { cid, stages } = await cancelledFromDelivered();
        const r = await runMarketplaceClock(NOW);
        expect(r.unwound).toBe(2);
        expect(K.stagesOf(h.db, cid).every((s) => s.unwound_at != null)).toBe(true);
        expect(K.ledgerOf(h.db, ORG_A).map((e) => e.status)).toEqual(['rejected', 'rejected']);
        expect(reversals().map((c) => [c.args.p_org, c.args.p_actor, c.args.p_stage])).toEqual(stages.map((s) => [ORG_A, A_HOLDER_2, s.id]));
        expect(linesOf(ORG_A).map((l) => l.count)).toEqual([2]);
        // Unwound, so the next tick does nothing.
        const next = await runMarketplaceClock(NOW + 15 * MIN);
        expect(next.unwound).toBe(0);
        expect(reversals()).toHaveLength(2);
    });

    it('a frozen org (not passed by the gate) is never acted for: its books wait', async () => {
        const { cid } = await cancelledFromDelivered();
        h.every = [ORG_B];
        const r = await runMarketplaceClock(NOW);
        expect(r.unwound).toBe(0);
        expect(K.stagesOf(h.db, cid).every((s) => s.unwound_at == null)).toBe(true);
        expect(reversals()).toEqual([]);
        expect(K.ledgerOf(h.db, ORG_A).map((e) => e.status)).toEqual(['receivable', 'receivable']);
    });

    it('the orphan on the first tick of each hour, bounded at 100 (: it ran every tick)', async () => {
        const orphanCalls = () => h.db.rpcCalls.filter((c) => c.name === 'marketplace_drop_orphans').map((c) => c.args);
        // NOW is 12:15: a tick that is not its hour's first drops nothing.
        await runMarketplaceClock(NOW);
        await runMarketplaceClock(NOW + 15 * MIN);
        await runMarketplaceClock(NOW + 30 * MIN);
        expect(orphanCalls()).toEqual([]);
        // 13:00 is its hour's first tick; 13:15 is not; 14:14, a 14:00 tick that ran late, is still 14:00's.
        await runMarketplaceClock(NOW + 45 * MIN);
        expect(orphanCalls()).toEqual([{ p_limit: 100 }]);
        await runMarketplaceClock(NOW + 60 * MIN);
        expect(orphanCalls()).toHaveLength(1);
        await runMarketplaceClock(NOW + 119 * MIN);
        expect(orphanCalls()).toEqual([{ p_limit: 100 }, { p_limit: 100 }]);
    });

    it('the first tick is the job\'s own interval: one tick an hour falls under it', () => {
        expect(CRON_JOBS.marketplace_clock.intervalSeconds).toBe(ORPHAN_SWEEP_FIRST_MINUTES * 60);
        expect(CRON_JOBS.marketplace_clock.schedule).toBe('*/15 * * * *');
    });
});
