import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { MarketplaceFakeDb, Row } from './fixtures/marketplaceFakeDb';

// =============================================================================
// `marketplace:post_message`
// =============================================================================
// A party writes on its contract's conversation, by the contract page's own standing rule: its member side, or an org side
// it may act for. A stranger in the org, a member of another org and a Client who is not a party get the ONE 404 a missing
// contract gets, and nothing is written or told. The body is 1 to 2,000 characters once trimmed, refused in words past it;
// an ended contract takes no more. The reply travels marked; the other side is told through notify() with the fixed words
// (no message text), never the author. The REAL writer against the row store.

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
const C = await import('./fixtures/marketplaceContractWorld');
const { postMessage } = await import('../lib/db/marketplace/thread');
const { readThread } = await import('../lib/db/marketplace/reads/thread');
const { MARKETPLACE_NOTICE_WORDS } = await import('../lib/db/marketplace/notices');
const { MARKETPLACE_WORDS, MESSAGE_BODY_MAX } = await import('../lib/marketplace');
const { invalidateFeatureCache } = await import('../lib/db/common');
const { invalidateOrgEnforcementCache } = await import('../lib/db/organizations');

const { ORG_A, ORG_B, A_HOLDER_1, A_HOLDER_2, A_MEMBER, A_CLIENT, B_MEMBER, B_HOLDER } = W;
const { C_X, C_CLIENT, C_PAIR, C_MISSING } = C;

beforeEach(() => {
    h.db.reset();
    C.seedContractWorld(h.db);
    h.db.honourOrder = true;
    h.db.tables.notifications = [];
    // A permissions catalogue with one id per name (the holder audience walks permission ids).
    const ids: Record<string, number> = { [W.SELL]: 901, 'marketplace:contract': 902, 'marketplace:admin': 903 };
    h.db.tables.permissions = Object.entries(ids).map(([name, id]) => ({ id, name }));
    for (const g of h.db.tables.role_permissions) g.permission_id = ids[(g.permission as { name: string }).name];
    for (const org of [ORG_A, ORG_B]) { invalidateFeatureCache(org); invalidateOrgEnforcementCache(org); }
});

const messages = (): Row[] => h.db.tables.marketplace_contract_messages;
const told = (): Row[] => h.db.tables.notifications.filter((n) => n.source === 'marketplace');

async function refusal(p: Promise<unknown>): Promise<{ code: unknown; status: unknown; message: unknown }> {
    try { await p; } catch (e) {
        const err = e as { clientCode?: unknown; httpStatus?: unknown; message?: unknown };
        return { code: err.clientCode, status: err.httpStatus, message: err.message };
    }
    throw new Error('expected a refusal');
}

describe('parties only, by side', () => {
    it('the member side writes in its own org; any seller for the org side writes for it, acted or not; a Client who is a party writes', async () => {
        const before = messages().length;
        const mine = await postMessage(ORG_B, B_MEMBER, C_X, '  Pad 4 is clear now.  ');
        expect(mine).toMatchObject({ author: { kind: 'member', memberId: B_MEMBER }, mine: true, body: { text: 'Pad 4 is clear now.', capture: 'classified' } });
        const ours = await postMessage(ORG_A, A_HOLDER_2, C_X, 'On our way.');
        expect(ours.body.text).toBe('On our way.');
        const client = await postMessage(ORG_A, A_CLIENT, C_CLIENT, 'When does it ship?');
        expect(client.mine).toBe(true);
        const written = messages().slice(before);
        expect(written.map((m) => [m.contract_id, m.organization_id, m.author_id, m.body])).toEqual([
            [C_X, ORG_B, B_MEMBER, 'Pad 4 is clear now.'],
            [C_X, ORG_A, A_HOLDER_2, 'On our way.'],
            [C_CLIENT, ORG_A, A_CLIENT, 'When does it ship?'],
        ]);
        // The thread reads them back, each marked, each its author's face.
        const thread = await readThread(ORG_B, B_MEMBER, C_X);
        expect(thread.messages.slice(-2).map((m) => [m.body, m.mine])).toEqual([
            [{ text: 'Pad 4 is clear now.', capture: 'classified' }, true],
            [{ text: 'On our way.', capture: 'classified' }, false],
        ]);
    });

    it('a stranger in the org, another org\'s member and a Client who is not a party: the ONE 404 a missing contract gets; nothing written, nobody told', async () => {
        const before = messages().length;
        const missing = await refusal(postMessage(ORG_A, A_HOLDER_1, C_MISSING, 'Hello?'));
        expect(missing).toEqual({ code: 'RECORD_GONE', status: 404, message: MARKETPLACE_WORDS.RECORD_GONE.words });
        for (const [org, who] of [[ORG_A, A_MEMBER], [ORG_B, B_HOLDER], [ORG_A, A_CLIENT]] as Array<[string, number]>) {
            expect(await refusal(postMessage(org, who, C_X, 'Let me in.')), `${who}`).toEqual(missing);
        }
        expect(await refusal(postMessage(ORG_A, A_HOLDER_1, 'not-a-contract', 'Hello?'))).toEqual(missing);
        expect(messages()).toHaveLength(before);
        expect(told()).toEqual([]);
    });
});

describe('the body', () => {
    it('1 to 2,000 characters once trimmed: blank and past the bound refused in words before anything is read; the bound itself is fine', async () => {
        const before = messages().length;
        expect(await refusal(postMessage(ORG_B, B_MEMBER, C_X, '   '))).toEqual({ code: 'MESSAGE_EMPTY', status: 400, message: MARKETPLACE_WORDS.MESSAGE_EMPTY.words });
        expect(await refusal(postMessage(ORG_B, B_MEMBER, C_X, { text: 'not a string' }))).toMatchObject({ code: 'MESSAGE_EMPTY' });
        expect(await refusal(postMessage(ORG_B, B_MEMBER, C_X, 'x'.repeat(MESSAGE_BODY_MAX + 1))))
            .toEqual({ code: 'MESSAGE_TOO_LONG', status: 400, message: MARKETPLACE_WORDS.MESSAGE_TOO_LONG.words });
        // Asked before the contract is read: a stranger's over-long body says the bound, never whether the contract exists.
        expect(await refusal(postMessage(ORG_A, A_MEMBER, C_MISSING, 'x'.repeat(MESSAGE_BODY_MAX + 1)))).toMatchObject({ code: 'MESSAGE_TOO_LONG' });
        expect(messages()).toHaveLength(before);
        const full = await postMessage(ORG_B, B_MEMBER, C_X, 'y'.repeat(MESSAGE_BODY_MAX));
        expect(full.body.text).toHaveLength(MESSAGE_BODY_MAX);
    });

    it('an ended contract takes no more messages, said in words; nothing written', async () => {
        const before = messages().length;
        expect(await refusal(postMessage(ORG_A, A_MEMBER, C_PAIR, 'One more thing.')))
            .toEqual({ code: 'CONVERSATION_CLOSED', status: 409, message: MARKETPLACE_WORDS.CONVERSATION_CLOSED.words });
        h.db.tables.marketplace_contracts.find((c) => c.id === C_X)!.status = 'cancelled';
        expect(await refusal(postMessage(ORG_B, B_MEMBER, C_X, 'Why?'))).toMatchObject({ code: 'CONVERSATION_CLOSED' });
        expect(messages()).toHaveLength(before);
    });
});

describe('the other side is told, generically', () => {
    it('the member buyer writes: the org side\'s members who acted on it hear, in their own org, in the fixed words; the author never', async () => {
        const text = 'The second load is short by two crates';
        await postMessage(ORG_B, B_MEMBER, C_X, text);
        const rows = told();
        expect(rows.map((n) => [n.organization_id, n.user_id, n.type, n.kind, n.category])).toEqual([[ORG_A, A_HOLDER_1, 'marketplace_message', 'fyi', 'trade']]);
        expect({ title: rows[0].title, body: rows[0].body }).toEqual(MARKETPLACE_NOTICE_WORDS.message);
        // The notice opens its contract.
        expect(rows[0].link).toBe(`?view=marketplace&contract=${C_X}`);
        expect(rows[0].source_id).toBe(C_X);
        expect(JSON.stringify(rows[0])).not.toContain('short by two');
    });

    it('the org side writes: the member buyer hears in his org; nobody on the author\'s side', async () => {
        await postMessage(ORG_A, A_HOLDER_1, C_X, 'Loading now');
        expect(told().map((n) => [n.organization_id, n.user_id])).toEqual([[ORG_B, B_MEMBER]]);
        expect(JSON.stringify(told())).not.toContain('Loading now');
    });
});
