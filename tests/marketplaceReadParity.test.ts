import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb } from './fixtures/marketplaceFakeDb';

// =============================================================================
// =============================================================================
// A contract read by id (the contract page, the conversation's party check) asks for exactly the columns the contract
// list asks for, and Org trades' bands read contracts the same way; the conversation's page inside the contract page is
// the conversation's own read. Observed on the wire: every select the REAL readers send is recorded and compared, so a
// by-id read that drifts to its own column list fails here whatever the source says.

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
const { readContracts } = await import('../lib/db/marketplace/reads/contracts');
const { readContractPage } = await import('../lib/db/marketplace/reads/contractPage');
const { readThread } = await import('../lib/db/marketplace/reads/thread');
const { readOrgTrades } = await import('../lib/db/marketplace/reads/orgTrades');
const { invalidateFeatureCache } = await import('../lib/db/common');

const { ORG_A, ORG_B, A_HOLDER_1 } = W;

type Builder = { select: (cols?: string, opts?: { head?: boolean }) => unknown };
const client = h.db.client as { from: (table: string) => Builder };
const realFrom = client.from;
let seen: Array<{ table: string; cols: string; head: boolean }> = [];
client.from = (table: string) => {
    const b = realFrom(table);
    const select = b.select.bind(b);
    b.select = (cols?: string, opts?: { head?: boolean }) => { seen.push({ table, cols: cols ?? '', head: !!opts?.head }); return select(cols, opts); };
    return b;
};

/** The column lists one read sent to a table (head counts left out). */
async function colsOf(table: string, read: () => Promise<unknown>): Promise<string[]> {
    seen = [];
    await read();
    return [...new Set(seen.filter((s) => s.table === table && !s.head).map((s) => s.cols))];
}

beforeEach(() => {
    h.db.reset();
    C.seedContractWorld(h.db);
    h.db.honourOrder = true;
    for (const org of [ORG_A, ORG_B]) invalidateFeatureCache(org);
});

describe('a by-id contract read reuses the list\'s column list', () => {
    it('the contract page and the conversation read a contract exactly as the list does', async () => {
        const list = await colsOf('marketplace_contracts', () => readContracts(ORG_A, A_HOLDER_1, { scope: 'org' }));
        expect(list).toHaveLength(1);
        expect(list[0]).not.toMatch(/\*/);
        expect(await colsOf('marketplace_contracts', () => readContractPage(ORG_A, A_HOLDER_1, C.C_X))).toEqual(list);
        expect(await colsOf('marketplace_contracts', () => readThread(ORG_A, A_HOLDER_1, C.C_X))).toEqual(list);
        expect(await colsOf('marketplace_contracts', () => readOrgTrades(ORG_A, A_HOLDER_1, { band: 'in_flight' }))).toEqual(list);
        expect(await colsOf('marketplace_contracts', () => readOrgTrades(ORG_A, A_HOLDER_1, { band: 'offers' }))).toEqual(list);
    });

    it('the page\'s first page of the conversation is the conversation\'s own read', async () => {
        const thread = await colsOf('marketplace_contract_messages', () => readThread(ORG_A, A_HOLDER_1, C.C_X));
        expect(thread).toHaveLength(1);
        expect(await colsOf('marketplace_contract_messages', () => readContractPage(ORG_A, A_HOLDER_1, C.C_X))).toEqual(thread);
    });
});
