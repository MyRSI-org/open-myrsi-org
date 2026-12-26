// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// Each member reports a listing once
// =============================================================================
// 056's unique index holds one waiting report per member per listing. The second report a member files while the first
// waits is refused by the database (race-safe) and answered in words (ALREADY_REPORTED, 409), never the raw Postgres error:
// nothing more is written and the desk is owed nothing more. Another member reports the same listing freely, and once the
// first is decided the member may report it again. The fake's insert guard stands in for the index.

const h = vi.hoisted(() => ({ db: null as unknown as MarketplaceFakeDb }));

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

const W = await import('./fixtures/marketplaceFakeDb');
const K = await import('./fixtures/marketplaceK2World');
const R = await import('./fixtures/marketplaceReportWorld');
const mod = await import('../lib/db/marketplace/moderation');
const { ONE_REPORT_INDEX } = await import('../lib/db/marketplace');
const { MARKETPLACE_WORDS } = await import('../lib/marketplace');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, A_HOLDER_1, A_HOLDER_2 } = W;
const { L_MEMBER_A } = K;
const as = (userId: number) => ({ organizationId: ORG_A, userId });
const file = (reporter: number) => mod.reportListing({ listingId: L_MEMBER_A, reasonCategory: 'scam', details: 'Sold me rocks' }, as(reporter));
const reports = (): Row[] => (h.db.tables.marketplace_reports ?? []) as Row[];

beforeEach(() => {
    h.db.reset();
    R.seedReportWorld(h.db);
    // 056: UNIQUE (reporter_id, listing_id) WHERE listing_id IS NOT NULL AND status IN ('open', 'reviewing').
    h.db.insertGuards.marketplace_reports = (row, store) => (row.listing_id != null && store.some((r) => r.reporter_id === row.reporter_id
        && r.listing_id === row.listing_id && ['open', 'reviewing'].includes(String(r.status ?? 'open'))))
        ? { code: '23505', message: `duplicate key value violates unique constraint "${ONE_REPORT_INDEX}"` }
        : null;
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

describe('one waiting report per member per listing', () => {
    it('a second report while the first waits: refused in words (409), nothing more written, the desk owed nothing more', async () => {
        const first = (await file(A_HOLDER_1)).reportId;
        const owedBefore = (h.db.tables.notifications ?? []).length;
        const e = await file(A_HOLDER_1).catch((x: unknown) => x);
        expect(e).toMatchObject({ clientCode: 'ALREADY_REPORTED', httpStatus: 409, message: MARKETPLACE_WORDS.ALREADY_REPORTED.words });
        expect(String((e as Error).message)).not.toMatch(/duplicate key|constraint|23505/);
        expect(reports().map((r) => r.id)).toEqual([first]);
        expect((h.db.tables.notifications ?? []).length).toBe(owedBefore);
    });

    it('another member reports the same listing freely', async () => {
        await file(A_HOLDER_1);
        await expect(file(A_HOLDER_2)).resolves.toMatchObject({ reportId: expect.anything() });
        expect(reports()).toHaveLength(2);
    });

    it('once the first is decided, the member may report the listing again', async () => {
        const first = (await file(A_HOLDER_1)).reportId;
        Object.assign(R.report(h.db, first as number), { status: 'dismissed', decision_words: 'Left up.', decided_at: '2026-11-22T00:00:00Z' });
        await expect(file(A_HOLDER_1)).resolves.toMatchObject({ reportId: expect.anything() });
        expect(reports()).toHaveLength(2);
    });

    it('any other write failure is not dressed as a repeat', async () => {
        h.db.insertGuards.marketplace_reports = () => ({ code: '23505', message: 'duplicate key value violates unique constraint "marketplace_reports_pkey"' });
        const e = await file(A_HOLDER_1).catch((x: unknown) => x);
        expect(e).not.toMatchObject({ clientCode: 'ALREADY_REPORTED' });
        // The index named, but not a unique violation (a damaged index): not a repeat either.
        h.db.insertGuards.marketplace_reports = () => ({ code: 'XX002', message: `index "${ONE_REPORT_INDEX}" contains unexpected zero page` });
        expect(await file(A_HOLDER_2).catch((x: unknown) => x)).not.toMatchObject({ clientCode: 'ALREADY_REPORTED' });
    });
});
