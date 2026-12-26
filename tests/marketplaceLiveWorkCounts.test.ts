// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// With the Marketplace off, the navigation's "any live work?" ask reads one row of the live band. It now says `counts:
// false`, and marketplace:contracts reads no band count for it (four exact head counts it never needed, at boot and on each
// refocus): its counts say skipped, never a number, and the row alone answers live. The contracts page, which asks without
// the flag, still reads its four counts. The real action and reader on the fake.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeMarketplaceFakeDb } = await import('./fixtures/marketplaceFakeDb');
    h.db = makeMarketplaceFakeDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/push.js', () => ({ sendPushToPermission: async () => undefined, sendPushToUsers: async () => undefined }));

const W = await import('./fixtures/marketplaceFakeDb');
const C = await import('./fixtures/marketplaceContractWorld');
const { marketplaceActions } = await import('../api/actions/marketplace');
const { liveWorkAsks, liveWorkFacts } = await import('../lib/marketplaceLiveWork');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, A_MEMBER } = W;
let headCounts = 0;
const contracts = (payload: Record<string, unknown>) =>
    (marketplaceActions['marketplace:contracts'] as unknown as (p: Record<string, unknown>) => Promise<{ rows: unknown[]; counts: unknown }>)({ organizationId: ORG_A, userId: A_MEMBER, ...payload });

beforeEach(() => {
    h.db.reset();
    C.seedContractWorld(h.db);
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
    headCounts = 0;
    // A head count selects the id alone; the rows select the read's column list.
    h.db.readErrors.marketplace_contracts = (cols) => { if (cols === 'id') headCounts += 1; return null; };
});

describe('the live-work ask reads the row alone', () => {
    it('no head count, counts skipped, and the row says live', async () => {
        const [ask] = liveWorkAsks({ off: true, isClient: false, has: (p) => p === 'marketplace:view' || p === 'marketplace:contract' });
        expect(ask.payload).toMatchObject({ counts: false });
        const raw = await contracts(ask.payload);
        expect(headCounts).toBe(0);
        expect(raw.counts).toEqual({ state: 'skipped' });
        expect(raw.rows).toHaveLength(1);
        expect(liveWorkFacts([{ ask, raw }]).liveContracts).toBe(true);
    });

    it('the contracts page, asking without the flag, still reads its four counts', async () => {
        const raw = await contracts({ scope: 'mine' });
        expect(headCounts).toBe(4);
        expect(raw.counts).toEqual({ state: 'ok', data: { offered: 0, live: 1, completed: 1, cancelled: 0 } });
    });

    it('a flag other than false counts as before', async () => {
        await contracts({ scope: 'mine', band: 'live', limit: 1, counts: 'no' });
        expect(headCounts).toBe(4);
    });
});
