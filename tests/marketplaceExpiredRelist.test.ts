import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// A new end date on an EXPIRED listing puts it back on sale
// =============================================================================
// Through the real update_listing / update_org_listing handlers (api/actions/marketplace.ts) and the real writers on the
// Marketplace row-store fake. The edit is turned into Put back on sale's own write (status active), so it meets every check
// that act meets: the suspension gate (asserted here to be asked), a moderator's close, the org selling as itself, an end
// already past. A check that refuses refuses the WHOLE save: the end date is not written and the listing stays Expired.
// A listing in any other state, and a past date on an expired one, are edited as before (the date alone).

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb, suspended: false, gateCalls: [] as string[] }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/sanctions.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    assertListingReopenNotSuspended: async (...a: unknown[]) => { h.gateCalls.push(`member:${String(a[1])}`); if (h.suspended) throw new Error('You are suspended from listing.'); },
    assertNotSuspended: async () => { h.gateCalls.push('org'); if (h.suspended) throw new Error('You are suspended from listing.'); },
}));

const W = await import('./fixtures/marketplaceFakeDb');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');
const { ORG_A, ORG_B, L_ORG, A_HOLDER_1, A_MEMBER } = W;
const actions = async () => (await import('../api/actions/marketplace')).marketplaceActions as unknown as Record<string, (p: unknown) => Promise<unknown>>;

const MEMBER_LISTING = 'ab000000-0000-4000-8000-0000000000e1';
const ahead = () => new Date(Date.now() + 14 * 86_400_000).toISOString();
const past = () => new Date(Date.now() - 3_600_000).toISOString();
const row = () => h.db.tables.marketplace_listings.find((l) => l.id === MEMBER_LISTING)!;
const orgRow = () => h.db.tables.marketplace_listings.find((l) => l.id === L_ORG)!;
const OLD_END = '2026-01-01T00:00:00Z';
const own = (patch: Record<string, unknown>) => actions().then((a) => a['marketplace:update_listing']({
    listingId: MEMBER_LISTING, organizationId: ORG_A, userId: A_MEMBER, user: { permissions: ['marketplace:list'] }, ...patch,
}));
const forOrg = (patch: Record<string, unknown>) => actions().then((a) => a['marketplace:update_org_listing']({
    listingId: L_ORG, organizationId: ORG_A, userId: A_HOLDER_1, user: { permissions: ['marketplace:list', W.SELL] }, ...patch,
}));

beforeEach(() => {
    h.db.reset();
    h.suspended = false;
    h.gateCalls = [];
    W.seedWorld(h.db);
    h.db.tables.marketplace_listings.push(W.orgListingRow({ id: MEMBER_LISTING, by_org: false, seller_id: A_MEMBER, listed_by_id: A_MEMBER, account_id: null, status: 'expired', expires_at: OLD_END }));
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

describe("a member's expired listing", () => {
    it('a new end date ahead puts it back on sale, through the put-back gate', async () => {
        const fresh = ahead();
        await own({ expiresAt: fresh });
        expect(row()).toMatchObject({ status: 'active', expires_at: fresh });
        expect(h.gateCalls).toEqual([`member:${MEMBER_LISTING}`]);
    });

    it('no end date at all puts it back on sale too', async () => {
        await own({ expiresAt: null });
        expect(row()).toMatchObject({ status: 'active', expires_at: null });
    });

    it('a check that refuses refuses the whole save: a moderator\'s close, the date not written, still Expired', async () => {
        Object.assign(row(), { moderation_closed_at: '2026-10-20T00:00:00Z' });
        const err = await own({ expiresAt: ahead() }).catch((e) => e);
        expect(err).toMatchObject({ message: 'This listing was closed by a moderator and cannot be reopened.' });
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(row()).toMatchObject({ status: 'expired', expires_at: OLD_END });
    });

    it('the suspension gate refuses it, as it refuses Put back on sale: nothing written', async () => {
        h.suspended = true;
        expect(await own({ expiresAt: ahead() }).catch((e) => e)).toMatchObject({ message: 'You are suspended from listing.' });
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(row()).toMatchObject({ status: 'expired', expires_at: OLD_END });
    });

    it('a date already past is not a relist: the date alone is written, no gate asked, still Expired', async () => {
        const gone = past();
        await own({ expiresAt: gone });
        expect(row()).toMatchObject({ status: 'expired', expires_at: gone });
        expect(h.gateCalls).toEqual([]);
    });

    it.each(['closed', 'paused', 'draft', 'active'])('a %s listing is edited as before: the date alone, status unchanged', async (status) => {
        row().status = status;
        const fresh = ahead();
        await own({ expiresAt: fresh });
        expect(row()).toMatchObject({ status, expires_at: fresh });
        expect(h.gateCalls).toEqual([]);
    });

    it('an edit that names no end date leaves an expired listing Expired', async () => {
        await own({ title: 'Better title' });
        expect(row()).toMatchObject({ status: 'expired', title: 'Better title' });
    });

    it("a peer's edit of it is the writer's ONE 404 and writes nothing", async () => {
        const a = await actions();
        const err = await a['marketplace:update_listing']({ listingId: MEMBER_LISTING, organizationId: ORG_A, userId: A_HOLDER_1, user: { permissions: ['marketplace:list'] }, expiresAt: ahead() }).catch((e) => e);
        expect(err).toMatchObject({ clientCode: 'RECORD_GONE', httpStatus: 404 });
        expect(row()).toMatchObject({ status: 'expired', expires_at: OLD_END });
    });
});

describe("the org's expired listing", () => {
    beforeEach(() => { Object.assign(orgRow(), { status: 'expired', expires_at: OLD_END }); });

    it('a new end date ahead puts it back on sale through the org gate, and none does too', async () => {
        const fresh = ahead();
        await forOrg({ expiresAt: fresh });
        expect(orgRow()).toMatchObject({ status: 'active', expires_at: fresh });
        expect(h.gateCalls).toEqual(['org']);
        Object.assign(orgRow(), { status: 'expired', expires_at: OLD_END });
        await forOrg({ expiresAt: null });
        expect(orgRow()).toMatchObject({ status: 'active', expires_at: null });
    });

    it('the org not selling as itself refuses the whole save in words: the date not written, still Expired', async () => {
        const o = h.db.tables.organizations.find((x) => x.id === ORG_A)!;
        o.features = { marketplace: { enabled: true, cross_org_visible: true, default_account_id: W.ACCOUNT_A }, finances: { enabled: true } };
        invalidateFeatureCache(ORG_A);
        expect(await forOrg({ expiresAt: ahead() }).catch((e) => e)).toMatchObject({ clientCode: 'ORG_SELLING_OFF', httpStatus: 409 });
        expect(h.db.written('marketplace_listings', 'update')).toEqual([]);
        expect(orgRow()).toMatchObject({ status: 'expired', expires_at: OLD_END });
    });

    it('a moderator\'s close holds: refused, the date not written', async () => {
        Object.assign(orgRow(), { moderation_closed_at: '2026-10-20T00:00:00Z' });
        expect(await forOrg({ expiresAt: ahead() }).catch((e) => e)).toMatchObject({ message: 'This listing was closed by a moderator and cannot be reopened.' });
        expect(orgRow()).toMatchObject({ status: 'expired', expires_at: OLD_END });
    });

    it('the suspension gate is asked and refuses', async () => {
        h.suspended = true;
        expect(await forOrg({ expiresAt: ahead() }).catch((e) => e)).toMatchObject({ message: 'You are suspended from listing.' });
        expect(orgRow()).toMatchObject({ status: 'expired', expires_at: OLD_END });
    });

    it('a closed org listing keeps its status with a new date (a close is a choice)', async () => {
        orgRow().status = 'closed';
        const fresh = ahead();
        await forOrg({ expiresAt: fresh });
        expect(orgRow()).toMatchObject({ status: 'closed', expires_at: fresh });
        expect(h.gateCalls).toEqual([]);
    });
});
