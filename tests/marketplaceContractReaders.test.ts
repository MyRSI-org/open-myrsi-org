import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// =============================================================================
// The contract page and its conversation are its parties' only: the viewer's own member side, or an org side of their org
// they may act for (a role holder of marketplace:sell_as_org, never the system Client role by id). A stranger in the org,
// a member of another org and a Client who is not a party all get the ONE 404, the same words as a missing contract. The
// money state of a stage's line is read only for the viewer acting for an org side, only from that org's own books: never
// to the counterparty, member or org. A live contract still reads after the trade term drops. A foreign member is the
// guest label, never a name, an avatar or an id; every member's words travel marked. The REAL readers against the row
// store (tests/fixtures/marketplaceFakeDb.ts).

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
const { readContractPage } = await import('../lib/db/marketplace/reads/contractPage');
const { readThread } = await import('../lib/db/marketplace/reads/thread');
const { readContracts } = await import('../lib/db/marketplace/reads/contracts');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_NAMED_ADMIN, A_CLIENT, B_MEMBER, B_HOLDER } = W;
const { C_X, C_IN, C_OO, C_CLIENT, C_MISSING, S_X1, S_X2, S_IN, S_OO } = C;
const GONE = { clientCode: 'RECORD_GONE', httpStatus: 404 };

const refresh = (): void => { for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); } };
const orgRow = (id: string): Row => h.db.tables.organizations.find((o) => o.id === id) as Row;

beforeEach(() => {
    h.db.reset();
    C.seedContractWorld(h.db);
    h.db.honourOrder = true;
    refresh();
});

/** The words and status a refusal carries, to compare two of them. */
async function refusal(p: Promise<unknown>): Promise<{ code: unknown; status: unknown; message: unknown }> {
    try { await p; } catch (e) {
        const err = e as { clientCode?: unknown; httpStatus?: unknown; message?: unknown };
        return { code: err.clientCode, status: err.httpStatus, message: err.message };
    }
    throw new Error('expected a refusal');
}

describe('parties only: everyone else gets the ONE 404', () => {
    it('the member side reads its contract; the org side reads it through any of its sellers', async () => {
        const buyer = await readContractPage(ORG_B, B_MEMBER, C_X);
        expect(buyer.standing).toEqual({ side: 'buyer', asOrg: false });
        expect(buyer.buyer).toEqual({ kind: 'member', memberId: B_MEMBER });
        expect(buyer.seller).toMatchObject({ kind: 'org', own: false, orgId: ORG_A, code: 'ALPHAF' });
        for (const holder of [A_HOLDER_1, A_HOLDER_2]) {
            const seller = await readContractPage(ORG_A, holder, C_X);
            expect(seller.standing).toEqual({ side: 'seller', asOrg: true });
            expect(seller.seller).toEqual({ kind: 'org', own: true });
        }
    });

    it('a stranger in the org, another org\'s member and a Client who is not a party: the same 404 as a missing contract', async () => {
        const missing = await refusal(readContractPage(ORG_A, A_HOLDER_1, C_MISSING));
        expect(missing).toMatchObject({ code: GONE.clientCode, status: GONE.httpStatus });
        const cases: Array<[string, string, number, string]> = [
            ['a member of the org without the selling permission', ORG_A, A_NAMED_ADMIN, C_X],
            ['the org\'s Client, holding sell_as_org by a custom grant', ORG_A, A_CLIENT, C_X],
            ['another org\'s seller, on a contract its org is not a side of', ORG_B, B_HOLDER, C_X],
            ['another org\'s member, on a contract between two of ours', ORG_B, B_MEMBER, C_IN],
            ['another org\'s member asking from our org id', ORG_A, B_MEMBER, C_X],
            ['a malformed id', ORG_A, A_HOLDER_1, 'not-a-uuid'],
        ];
        for (const [who, org, user, contract] of cases) {
            expect(await refusal(readContractPage(org, user, contract)), who).toEqual(missing);
            expect(await refusal(readThread(org, user, contract)), who).toEqual(missing);
        }
    });

    it('a Client who is a party reads their own contract', async () => {
        const page = await readContractPage(ORG_A, A_CLIENT, C_CLIENT);
        expect(page.standing).toEqual({ side: 'buyer', asOrg: false });
    });

    it('nothing in another org is read for a party: the wire never names a foreign member', async () => {
        const seller = await readContractPage(ORG_A, A_HOLDER_1, C_X);
        expect(seller.buyer).toEqual({ kind: 'guest', label: { handle: `rsi_${B_MEMBER}`, orgCode: expect.any(String) } });
        expect(seller.acts.find((a) => a.act === 'proposed')?.by).toMatchObject({ kind: 'guest' });
        expect(seller.thread.messages.find((m) => m.id === 31)?.author).toMatchObject({ kind: 'guest' });
        const wire = JSON.stringify(seller);
        for (const leak of [`User ${B_MEMBER}`, 'avatar', `"memberId":${B_MEMBER}`, 'rater_id', 'actor_id', 'author_id', 'seller_account_id']) {
            expect(wire).not.toContain(leak);
        }
        const buyer = JSON.stringify(await readContractPage(ORG_B, B_MEMBER, C_X));
        for (const leak of [`User ${A_HOLDER_1}`, `"memberId":${A_HOLDER_1}`]) expect(buyer).not.toContain(leak);
    });
});

describe('the page: the rail, the frozen terms, the movement, the acts, the conversation and the ratings', () => {
    it('reads every part, each member\'s words marked', async () => {
        const page = await readContractPage(ORG_B, B_MEMBER, C_X);
        expect(page.reference).toBe('MKT-C0000000');
        expect(page.rail).toEqual({ status: 'in_progress', stages: { total: 2, delivered: 1, received: 0 } });
        expect(page.terms).toEqual({
            quantity: 4, totalUec: 400, note: { text: 'Meet at the pad', capture: 'classified' },
            considerations: [{ componentType: 'item', label: 'Medpens', quantity: 2, notes: { text: 'Sealed only', capture: 'classified' } }],
        });
        expect(page.stages.map((s) => [s.id, s.deliveredAt !== null])).toEqual([[S_X1, true], [S_X2, false]]);
        expect(page.milestones).toEqual([{ id: C.M_X_PLAIN, sortOrder: 2, title: 'Check the cargo', description: { text: 'Bring the manifest', capture: 'classified' }, completedAt: null }]);
        expect(page.acts.map((a) => a.act)).toEqual(['proposed', 'accepted', 'stage_delivered']);
        expect(page.acts[1].by).toMatchObject({ kind: 'guest' });
        expect(page.ratings).toEqual([{ id: 51, raterSide: 'buyer', stars: 5, feedback: { text: 'Quick and fair', capture: 'classified' }, at: '2026-10-03T00:00:00Z' }]);
        expect(page.cancelOutcome?.outcome).toBe('delivered_stand');
    });

    it('the conversation: both sides\' halves of THIS contract, oldest first, every body marked, a keyset page', async () => {
        const first = await readThread(ORG_B, B_MEMBER, C_X, { limit: 1 });
        expect(first.messages).toEqual([{ id: 31, author: { kind: 'member', memberId: B_MEMBER }, mine: true, body: { text: 'Is the pad clear?', capture: 'classified' }, at: '2026-10-02T00:00:01Z' }]);
        expect(first.next).toBe(31);
        const rest = await readThread(ORG_B, B_MEMBER, C_X, { after: first.next as number });
        expect(rest.messages.map((m) => [m.id, m.mine])).toEqual([[32, false]]);
        expect(rest.messages[0].body).toEqual({ text: 'Ready when you are', capture: 'classified' });
        expect(rest.next).toBeNull();
        const whole = await readContractPage(ORG_A, A_HOLDER_1, C_X);
        expect(whole.thread.messages.map((m) => m.id)).toEqual([31, 32]);
        expect(whole.thread.messages.find((m) => m.id === 32)?.mine).toBe(true);
    });
});

describe('a money state never to the counterparty', () => {
    const moneyOf = (page: { stages: Array<{ id: number; money?: unknown }> }) => Object.fromEntries(page.stages.map((s) => [s.id, s.money]));

    it('the selling org reads its own line; the member buying across orgs reads none at all', async () => {
        expect(moneyOf(await readContractPage(ORG_A, A_HOLDER_1, C_X))).toEqual({ [S_X1]: { state: 'line', status: 'receivable' }, [S_X2]: { state: 'not_yet' } });
        const buyer = await readContractPage(ORG_B, B_MEMBER, C_X);
        expect(moneyOf(buyer)).toEqual({ [S_X1]: undefined, [S_X2]: undefined });
        expect(JSON.stringify(buyer)).not.toContain('receivable');
    });

    it('in one org: the member buying from the org reads none; the org\'s seller reads the org\'s line', async () => {
        expect(moneyOf(await readContractPage(ORG_A, A_MEMBER, C_IN))).toEqual({ [S_IN]: undefined });
        expect(moneyOf(await readContractPage(ORG_A, A_HOLDER_1, C_IN))).toEqual({ [S_IN]: { state: 'line', status: 'receivable' } });
    });

    it('org to org: each org reads only its own books, never the other\'s line', async () => {
        expect(moneyOf(await readContractPage(ORG_A, A_HOLDER_1, C_OO))).toEqual({ [S_OO]: { state: 'line', status: 'receivable' } });
        expect(moneyOf(await readContractPage(ORG_B, B_HOLDER, C_OO))).toEqual({ [S_OO]: { state: 'line', status: 'pending' } });
    });

    it('org to org: the buying org\'s line waits on its own Received, whatever the seller\'s delivery wrote', async () => {
        const s = h.db.tables.marketplace_contract_milestones.find((m) => m.id === S_OO) as Row;
        s.received_at = null;
        h.db.tables.treasury_ledger_entries = h.db.tables.treasury_ledger_entries.filter((l) => l.id !== 'e-oo-b');
        expect(moneyOf(await readContractPage(ORG_B, B_HOLDER, C_OO))).toEqual({ [S_OO]: { state: 'not_yet' } });
        expect(moneyOf(await readContractPage(ORG_A, A_HOLDER_1, C_OO))).toEqual({ [S_OO]: { state: 'line', status: 'receivable' } });
    });

    it('the moment came and no line: said in words, Finances off told apart from a line not written', async () => {
        h.db.tables.treasury_ledger_entries = h.db.tables.treasury_ledger_entries.filter((l) => l.id !== 'e-in');
        expect(moneyOf(await readContractPage(ORG_A, A_HOLDER_1, C_IN))[S_IN]).toEqual({ state: 'not_written', words: 'Payment line not written' });
        (orgRow(ORG_A).features as Row).finances = { enabled: false };
        refresh();
        expect(moneyOf(await readContractPage(ORG_A, A_HOLDER_1, C_IN))[S_IN]).toEqual({ state: 'finances_off', words: 'No treasury line: Finances was off.' });
    });
});

describe('a live contract still reads after the trade term drops (1j)', () => {
    it('reach lost every way: the page, the conversation and the list all still read for both sides', async () => {
        h.db.tables.alliance_terms[0].state = 'dropped';
        (orgRow(ORG_A).features as Row).marketplace = { enabled: true, org_selling: true, cross_org_visible: false, default_account_id: W.ACCOUNT_A };
        h.db.tables.marketplace_listings = h.db.tables.marketplace_listings.map((l) => ({ ...l, status: 'paused' }));
        refresh();
        expect((await readContractPage(ORG_B, B_MEMBER, C_X)).status).toBe('in_progress');
        expect((await readContractPage(ORG_A, A_HOLDER_1, C_X)).stages).toHaveLength(2);
        expect((await readThread(ORG_B, B_MEMBER, C_X)).messages).toHaveLength(2);
        expect((await readContracts(ORG_B, B_MEMBER, { scope: 'mine' })).rows.map((r) => r.id)).toContain(C_X);
    });
});

describe('the list: mine by my member side, the org\'s only for its sellers', () => {
    it('mine is my member side in my org; the org\'s is every contract the org is a side of', async () => {
        expect((await readContracts(ORG_A, A_MEMBER, { scope: 'mine' })).rows.map((r) => r.id)).toEqual([C.C_PAIR, C_IN]);
        const org = await readContracts(ORG_A, A_HOLDER_1, { scope: 'org' });
        expect(org.rows.map((r) => r.id)).toEqual([C.C_OUR_OFFER, C_CLIENT, C_OO, C_IN, C_X, C.C_OFFER]);
        expect(org.rows.every((r) => r.standing.asOrg)).toBe(true);
        expect(org.rows.find((r) => r.id === C_X)?.counterparty).toMatchObject({ kind: 'guest' });
    });

    it('the org\'s list is refused in words to a member who does not sell for it, the Client role by id included', async () => {
        for (const user of [A_MEMBER, A_CLIENT]) {
            await expect(readContracts(ORG_A, user, { scope: 'org' })).rejects.toMatchObject({ clientCode: 'NOT_FOR_ORG', httpStatus: 403 });
        }
    });
});
