// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
//
//   postLedgerEntry
//     - Finances OFF → `finances_off`, nothing read past the switch and NOTHING written; an
//       unreadable switch THROWS (never "off"); the switch is read uncached, per call;
//     - a caller bug (unknown source / category / direction, a wrong-way category, CORRECTION, a
//       bad amount, an operation source) throws before anything is read;
//     - the status is DERIVED: in → a `receivable` deposit, out → a `pending` payout / withdrawal;
//       never confirmed, whatever the caller smuggles in;
//     - the account (active), the actor, the counterparty (a departed member allowed) and the op
//       are asserted in the org (SecurityDenial authz.cross_org.denied);
//     - a second post of a live source line → `exists` with the first row, one row total;
//   markReceivablePaid / withdrawReceivable — one live claim per receivable, the claim's
//   approval collects, a rejected claim leaves it standing, a withdrawal needs the desk clear
//   first; racing each other, each re-checks after its own write: no claim is ever left live on
//   a withdrawn receivable, and a confirmed claim always leaves its receivable collected;
//   closeFinanceWork — both kinds of treasury owed work, closed as system:closed.
// =============================================================================

import type { TreasuryDb, Row, Call } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as TreasuryDb,
    broadcasts: [] as Array<{ channel: string; event: string; payload: Record<string, unknown> }>,
    pushPerm: [] as Array<{ permission: string; payload: any; organizationId: string }>,
    resolves: [] as any[],
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => k === 'channel'
            ? (name: string) => ({ httpSend: async (event: string, payload: Record<string, unknown>) => { h.broadcasts.push({ channel: name, event, payload }); return { success: true }; } })
            : (h.db.client as unknown as Record<string | symbol, unknown>)[k],
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/push.js', () => ({
    sendPushToPermission: vi.fn(async (permission: string, payload: unknown, organizationId: string) => { h.pushPerm.push({ permission, payload, organizationId }); }),
}));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    createNotification: vi.fn(async () => null),
    resolveNotifications: vi.fn(async (input: unknown) => { h.resolves.push(input); return 1; }),
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
import { postLedgerEntry, markReceivablePaid, withdrawReceivable, closeFinanceWork, type PostLedgerEntryInput } from '../lib/db/ledgerSpine';
import { approveLedgerEntry, rejectLedgerEntry } from '../lib/db/finances';
import { SecurityDenial, RenderableDenial } from '../lib/errors';

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';
const OP = '11111111-1111-4111-8111-111111111111';
const FOREIGN_OP = '22222222-2222-4222-8222-222222222222';

const ACTOR = 7;
const MEMBER = 8;
const DEPARTED = 9;
const STRANGER = 50;

function world(features: unknown = { finances: { enabled: true } }): TreasuryDb {
    return makeTreasuryDb({
        organizations: [
            { id: ORG, name: 'Org', slug: 'org', features },
            { id: OTHER, name: 'Other', slug: 'other', features: { finances: { enabled: true } } },
        ],
        users: [
            { id: ACTOR, organization_id: ORG, name: 'Treasurer', deleted_at: null },
            { id: MEMBER, organization_id: ORG, name: 'Pilot', deleted_at: null },
            { id: DEPARTED, organization_id: ORG, name: 'Deleted User', deleted_at: '2026-09-01T00:00:00.000Z' },
            { id: STRANGER, organization_id: OTHER, name: 'Elsewhere', deleted_at: null },
        ],
        operations: [
            { id: OP, organization_id: ORG, name: 'Halo Sweep', status: 'Concluded' },
            { id: FOREIGN_OP, organization_id: OTHER, name: 'Theirs', status: 'Concluded' },
        ],
        treasury_accounts: [
            { id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 0, is_active: true },
            { id: 2, organization_id: ORG, name: 'Old', type: 'general', balance_cached: 0, is_active: false },
            { id: 3, organization_id: OTHER, name: 'Theirs', type: 'general', balance_cached: 0, is_active: true },
        ],
    });
}

const base = (over: Partial<PostLedgerEntryInput> = {}): PostLedgerEntryInput => ({
    organizationId: ORG,
    actorUserId: ACTOR,
    source: 'marketplace',
    sourceId: 'contract:42',
    direction: 'in',
    amount: 840_000,
    category: 'contract',
    accountId: 1,
    ...over,
});

const ledgerInserts = () => h.db.writes('treasury_ledger_entries').filter((c) => c.verb === 'insert');

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.db = world();
    h.broadcasts = [];
    h.pushPerm = [];
    h.resolves = [];
});

// ---------------------------------------------------------------------------
describe('postLedgerEntry — the Finances switch', () => {
    it.each([
        ['never switched on', {}],
        ['switched off', { finances: { enabled: false } }],
        ['a truthy non-boolean', { finances: { enabled: 'true' } }],
    ])('%s → finances_off, and nothing is written', async (_label, features) => {
        h.db = world(features);
        const res = await postLedgerEntry(base());
        expect(res).toEqual({ status: 'finances_off' });
        expect(h.db.writes()).toEqual([]);
        expect(h.db.ledger()).toHaveLength(0);
        expect(h.pushPerm).toEqual([]);
        expect(h.broadcasts).toEqual([]);
    });

    it('an unreadable switch THROWS — it is never read as "off", and nothing is written', async () => {
        h.db.fail = (c) => (c.table === 'organizations' ? { code: '08006', message: 'connection lost' } : null);
        await expect(postLedgerEntry(base())).rejects.toThrow('Could not check whether Finances is on');
        expect(h.db.writes()).toEqual([]);
    });

    it('an org row that cannot be found throws too', async () => {
        await expect(postLedgerEntry(base({ organizationId: '00000000-0000-4000-8000-00000000dead' }))).rejects.toThrow('Could not check whether Finances is on');
        expect(h.db.writes()).toEqual([]);
    });

    it('reads the switch fresh on every call (a switch-off on another replica is seen at once)', async () => {
        await postLedgerEntry(base({ sourceId: 'contract:1' }));
        (h.db.tables.organizations[0] as Row).features = { finances: { enabled: false } };
        expect(await postLedgerEntry(base({ sourceId: 'contract:2' }))).toEqual({ status: 'finances_off' });
        expect(h.db.reads('organizations')).toHaveLength(2);
        expect(h.db.ledger()).toHaveLength(1);
    });

    it('refuses a missing org before reading anything', async () => {
        await expect(postLedgerEntry(base({ organizationId: '' }))).rejects.toThrow('organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('postLedgerEntry — a caller bug throws before anything is read or written', () => {
    const bad: Array<[string, Partial<PostLedgerEntryInput> | Record<string, unknown>, RegExp]> = [
        ['an unknown source', { source: 'casino' }, /unknown source/],
        ['an operation source (the settlement is its writer)', { source: 'operation', sourceId: OP }, /settlement/],
        ['a malformed sourceId', { sourceId: 'contract 42; drop' }, /sourceId/],
        ['an unknown direction', { direction: 'sideways' }, /direction/],
        ['an in-category going out', { direction: 'out', category: 'contract' }, /category/],
        ['an out-category coming in', { direction: 'in', category: 'payout' }, /category/],
        ['CORRECTION coming in', { category: 'correction' }, /category/],
        ['CORRECTION going out', { direction: 'out', category: 'correction' }, /category/],
        ['an unknown category', { category: 'bribes' }, /category/],
        ['a zero amount', { amount: 0 }, /amount/],
        ['a negative amount', { amount: -5 }, /amount/],
        ['a fractional amount', { amount: 1.5 }, /amount/],
        ['an amount past the safe integers', { amount: 2 ** 60 }, /amount/],
        ['an amount as text', { amount: '100' }, /amount/],
        ['no account', { accountId: 0 }, /accountId/],
        ['a malformed operation id', { operationUuid: 'op-1' }, /operationUuid/],
        ['a counterparty text past 100 characters', { counterpartyText: 'x'.repeat(101) }, /counterpartyText/],
        ['a note past 500 characters', { notes: 'x'.repeat(501) }, /notes/],
    ];
    it.each(bad)('%s', async (_label, over, message) => {
        await expect(postLedgerEntry({ ...base(), ...over } as PostLedgerEntryInput)).rejects.toThrow(message);
        expect(h.db.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('postLedgerEntry — what is written', () => {
    it('money coming in is a RECEIVABLE deposit: moves nothing, raises no notice', async () => {
        const res = await postLedgerEntry(base({ counterpartyText: 'Outside buyer', notes: 'Hauling contract' }));
        expect(res.status).toBe('written');
        const [row] = h.db.ledger();
        expect(row).toMatchObject({
            organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 840_000, status: 'receivable',
            memo: null, category: 'contract', source: 'marketplace', source_id: 'contract:42',
            counterparty_text: 'Outside buyer', notes: 'Hauling contract', created_by_user_id: ACTOR,
            transfer_group_id: null, related_entry_id: null,
        });
        expect(h.db.account(1)?.balance_cached).toBe(0);
        expect(h.pushPerm).toEqual([]);
        if (res.status !== 'finances_off') expect(res.entry).toMatchObject({ id: row.id, status: 'receivable', category: 'contract', source: 'marketplace', sourceId: 'contract:42' });
        expect(h.broadcasts).toEqual([{ channel: `db-staff-${ORG}`, event: 'finances:ledger_update', payload: { entryId: row.id } }]);
    });

    it('money going out to a member on a PAYOUT line is a pending payout, and the approvers are told generically', async () => {
        const res = await postLedgerEntry(base({ direction: 'out', category: 'payout', counterpartyUserId: MEMBER, amount: 90_000, sourceId: 'repair:3' }));
        const [row] = h.db.ledger();
        expect(row).toMatchObject({ entry_type: 'payout', amount: -90_000, status: 'pending', counterparty_user_id: MEMBER, category: 'payout' });
        expect(res.status).toBe('written');
        expect(h.pushPerm).toHaveLength(1);
        expect(h.pushPerm[0].permission).toBe('finance:approve');
        expect(h.pushPerm[0].organizationId).toBe(ORG);
        expect(h.pushPerm[0].payload.notice).toEqual({ kind: 'action', category: 'work', source: 'finance', sourceId: String(row.id), link: '?view=finances&page=desk', excludeUserIds: [ACTOR], room: { group: 'finance:approve' } });
        expect(h.pushPerm[0].payload.body).toBe('A payout is awaiting approval.');
        expect(JSON.stringify(h.pushPerm[0].payload)).not.toMatch(/90,?000|repair|marketplace/);
    });

    it('money going out with no member named, or on another category, is a pending withdrawal', async () => {
        await postLedgerEntry(base({ direction: 'out', category: 'payout', amount: 5, sourceId: 'a:1', counterpartyText: 'A guest' }));
        await postLedgerEntry(base({ direction: 'out', category: 'kit_supply', amount: 6, sourceId: 'a:2', counterpartyUserId: MEMBER }));
        expect(h.db.ledger().map((r) => [r.entry_type, r.status, r.amount])).toEqual([['withdrawal', 'pending', -5], ['withdrawal', 'pending', -6]]);
        expect(h.pushPerm.map((p) => p.payload.body)).toEqual(['A withdrawal is awaiting approval.', 'A withdrawal is awaiting approval.']);
    });

    it('the status is derived, never taken from the caller — a smuggled `confirmed` is ignored', async () => {
        await postLedgerEntry({ ...base({ direction: 'out', category: 'repairs', sourceId: 'r:1' }), status: 'confirmed' } as PostLedgerEntryInput);
        await postLedgerEntry({ ...base({ sourceId: 'c:1' }), status: 'confirmed' } as PostLedgerEntryInput);
        expect(h.db.ledger().map((r) => r.status)).toEqual(['pending', 'receivable']);
        expect(h.db.ledger().some((r) => r.status === 'confirmed')).toBe(false);
        expect(h.db.account(1)?.balance_cached).toBe(0);
    });

    it('a departed member may still be the counterparty — an owed payment stays theirs', async () => {
        const res = await postLedgerEntry(base({ direction: 'out', category: 'payout', counterpartyUserId: DEPARTED, sourceId: 'owed:1' }));
        expect(res.status).toBe('written');
        expect(h.db.ledger()[0]).toMatchObject({ entry_type: 'payout', counterparty_user_id: DEPARTED });
    });

    it('an in-org operation link is carried', async () => {
        await postLedgerEntry(base({ operationUuid: OP }));
        expect(h.db.ledger()[0].operation_uuid).toBe(OP);
    });
});

// ---------------------------------------------------------------------------
describe('postLedgerEntry — every target is asserted in the org', () => {
    const denial = async (over: Partial<PostLedgerEntryInput>) => {
        const err = await postLedgerEntry(base(over)).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        expect(ledgerInserts()).toEqual([]);
    };
    it("another org's account", () => denial({ accountId: 3 }));
    it("another org's member as counterparty", () => denial({ counterpartyUserId: STRANGER }));
    it("another org's operation", () => denial({ operationUuid: FOREIGN_OP }));
    it("another org's member as the actor", () => denial({ actorUserId: STRANGER }));

    it('an archived account is refused', async () => {
        await expect(postLedgerEntry(base({ accountId: 2 }))).rejects.toThrow('archived');
        expect(ledgerInserts()).toEqual([]);
    });

    it('025: an account archived between the check and the insert is refused by the database, in ACCOUNT_ARCHIVED\'s words, nothing written', async () => {
        h.db.beforeWrite = (call) => { if (call.table === 'treasury_ledger_entries' && call.verb === 'insert') (h.db.account(1) as Row).is_active = false; };
        const err = await postLedgerEntry(base()).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ clientCode: 'ACCOUNT_ARCHIVED', httpStatus: 409 });
        expect(h.db.ledger()).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
describe('postLedgerEntry — idempotent by the source line', () => {
    it('a second post of a live receivable returns `exists` with the first row; one row total', async () => {
        const first = await postLedgerEntry(base());
        const again = await postLedgerEntry(base({ amount: 1 }));
        expect(again.status).toBe('exists');
        if (first.status === 'finances_off' || again.status === 'finances_off') throw new Error('unreachable');
        expect(again.entry.id).toBe(first.entry.id);
        expect(again.entry.amount).toBe(840_000);
        expect(h.db.ledger()).toHaveLength(1);
        expect(h.broadcasts).toHaveLength(1);
    });

    it('A Marketplace stage\'s pair is one the spine takes, every leg of it, and a stage posts once', async () => {
        const { stageMoneySourceId } = await import('../lib/marketplace');
        const C = 'cc000000-0000-4000-8000-0000000000ff';
        const sourceId = stageMoneySourceId(C, 9_007_199_254);
        expect((await postLedgerEntry(base({ sourceId }))).status).toBe('written');
        expect((await postLedgerEntry(base({ sourceId }))).status).toBe('exists');
        expect((await postLedgerEntry(base({ sourceId: stageMoneySourceId(C, 9_007_199_254, 'refund_due') }))).status).toBe('written');
        expect(h.db.ledger().map((r) => [r.source, r.source_id, r.status])).toEqual([
            ['marketplace', sourceId, 'receivable'], ['marketplace', `${sourceId}:refund_due`, 'receivable'],
        ]);
    });

    it('A craft\'s materials claim is a pair the spine takes: a pending payout to the crafter under blueprint, posted once', async () => {
        const { craftMaterialsSourceId, craftMaterialsNotes } = await import('../lib/blueprintMaterials');
        const sourceId = craftMaterialsSourceId(9_007_199_254, MEMBER);
        const claim = base({
            source: 'blueprint', sourceId, direction: 'out', category: 'payout', counterpartyUserId: MEMBER, amount: 340_000,
            notes: craftMaterialsNotes(9_007_199_254, 'cc000000-0000-4000-8000-0000000000ff'),
        });
        expect((await postLedgerEntry(claim)).status).toBe('written');
        expect((await postLedgerEntry(claim)).status).toBe('exists');
        expect(h.db.ledger().map((r) => [r.source, r.source_id, r.entry_type, r.status, r.counterparty_user_id, r.notes])).toEqual([
            ['blueprint', `craft:9007199254:materials:${MEMBER}`, 'payout', 'pending', MEMBER, 'Craft materials · craft 9007199254 · MKT-CC000000'],
        ]);
        expect(() => craftMaterialsSourceId(0, MEMBER)).toThrow();
        expect(() => craftMaterialsSourceId(1, 0)).toThrow();
    });

    it('a second post of a live withdrawal line returns `exists`, and the approvers are told once', async () => {
        const first = await postLedgerEntry(base({ direction: 'out', category: 'repairs', sourceId: 'repair:9' }));
        const again = await postLedgerEntry(base({ direction: 'out', category: 'repairs', sourceId: 'repair:9' }));
        expect(again.status).toBe('exists');
        if (first.status === 'finances_off' || again.status === 'finances_off') throw new Error('unreachable');
        expect(again.entry.id).toBe(first.entry.id);
        expect(h.pushPerm).toHaveLength(1);
    });

    it('once the line is no longer live (rejected), the same source may post again', async () => {
        const first = await postLedgerEntry(base({ direction: 'out', category: 'repairs', sourceId: 'repair:9' }));
        if (first.status === 'finances_off') throw new Error('unreachable');
        await rejectLedgerEntry(ORG, ACTOR, first.entry.id, 'wrong hull');
        const again = await postLedgerEntry(base({ direction: 'out', category: 'repairs', sourceId: 'repair:9' }));
        expect(again.status).toBe('written');
        expect(h.db.ledger()).toHaveLength(2);
    });
});

// ---------------------------------------------------------------------------
describe('receivables — mark paid, collect, withdraw', () => {
    async function raise(sourceId = 'contract:42'): Promise<string> {
        const res = await postLedgerEntry(base({ sourceId, counterpartyUserId: MEMBER }));
        if (res.status === 'finances_off') throw new Error('unreachable');
        return res.entry.id;
    }

    it('025: a claim whose account was archived after its receivable was raised is refused, in ACCOUNT_ARCHIVED\'s words', async () => {
        const r = await raise();
        h.db.beforeWrite = (call) => { if (call.table === 'treasury_ledger_entries' && call.verb === 'insert') (h.db.account(1) as Row).is_active = false; };
        const err = await markReceivablePaid(ORG, MEMBER, r).catch((e: unknown) => e);
        expect(err).toMatchObject({ clientCode: 'ACCOUNT_ARCHIVED', httpStatus: 409 });
        expect(h.db.ledger().filter((x) => x.related_entry_id === r)).toEqual([]);
    });

    it('mark paid writes ONE pending claim linked to the receivable, and the receivable does not move', async () => {
        const r = await raise();
        h.pushPerm = [];
        h.broadcasts = [];
        const { claim, existed } = await markReceivablePaid(ORG, MEMBER, r);
        expect(existed).toBe(false);
        const rows = h.db.ledger();
        const c = rows.find((x) => x.id === claim.id);
        expect(c).toMatchObject({
            entry_type: 'deposit', status: 'pending', amount: 840_000, category: 'contract', account_id: 1,
            source: 'marketplace', source_id: 'contract:42', related_entry_id: r, created_by_user_id: MEMBER,
            counterparty_user_id: MEMBER, memo: null,
        });
        expect(rows.find((x) => x.id === r)?.status).toBe('receivable');
        expect(h.pushPerm).toHaveLength(1);
        expect(h.pushPerm[0].payload.notice).toEqual({ kind: 'action', category: 'work', source: 'finance', sourceId: claim.id, link: '?view=finances&page=desk', excludeUserIds: [MEMBER], room: { group: 'finance:approve' } });
        expect(h.pushPerm[0].payload.body).toBe('A deposit is awaiting confirmation.');
        expect(h.broadcasts.map((b) => b.payload)).toEqual([{ entryId: claim.id }]);
    });

    it('a second mark returns the live claim — no second claim, no second notice', async () => {
        const r = await raise();
        const first = await markReceivablePaid(ORG, MEMBER, r);
        h.pushPerm = [];
        const again = await markReceivablePaid(ORG, ACTOR, r);
        expect(again).toMatchObject({ existed: true, claim: { id: first.claim.id } });
        expect(h.db.ledger().filter((x) => x.related_entry_id === r)).toHaveLength(1);
        expect(h.pushPerm).toEqual([]);
    });

    it("the claim's approval collects the receivable; a later mark is refused in words", async () => {
        const r = await raise();
        const { claim } = await markReceivablePaid(ORG, MEMBER, r);
        expect(await approveLedgerEntry(ORG, ACTOR, claim.id)).toBe(true);
        expect(h.db.ledger().find((x) => x.id === r)?.status).toBe('collected');
        expect(h.db.account(1)?.balance_cached).toBe(840_000);
        const err = await markReceivablePaid(ORG, MEMBER, r).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLOSED', httpStatus: 409, message: 'This payment has already been collected.' });
    });

    it('a rejected claim leaves the receivable standing, and it can be marked again', async () => {
        const r = await raise();
        const { claim } = await markReceivablePaid(ORG, MEMBER, r);
        expect(await rejectLedgerEntry(ORG, ACTOR, claim.id, 'not in the alt')).toBe(true);
        expect(h.db.ledger().find((x) => x.id === r)?.status).toBe('receivable');
        const again = await markReceivablePaid(ORG, MEMBER, r);
        expect(again.existed).toBe(false);
        expect(again.claim.id).not.toBe(claim.id);
    });

    it("another org's receivable, or an unknown id, is a cross-org denial; a malformed id reads nothing", async () => {
        h.db.tables.treasury_ledger_entries.push(ledgerRow({ organization_id: OTHER, account_id: 3, entry_type: 'deposit', amount: 5, status: 'receivable', source: 'request', source_id: 'fee:1', created_by_user_id: STRANGER }));
        const foreign = String(h.db.ledger()[0].id);
        for (const id of [foreign, '33333333-3333-4333-8333-333333333333']) {
            const err = await markReceivablePaid(ORG, MEMBER, id).catch((e: unknown) => e);
            expect(err).toBeInstanceOf(SecurityDenial);
            expect((err as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        }
        const before = h.db.calls.length;
        await expect(markReceivablePaid(ORG, MEMBER, 'not-a-uuid')).rejects.toThrow('That entry could not be found.');
        expect(h.db.calls.length).toBe(before);
        expect(ledgerInserts()).toEqual([]);
    });

    it('an entry that is not a receivable (a pending claim) cannot be marked paid', async () => {
        h.db.tables.treasury_ledger_entries.push(ledgerRow({ organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 5, status: 'pending', created_by_user_id: MEMBER }));
        const err = await markReceivablePaid(ORG, MEMBER, String(h.db.ledger()[0].id)).catch((e: unknown) => e);
        expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLOSED', message: 'That entry is not waiting for a payment.' });
        expect(ledgerInserts()).toEqual([]);
    });

    it('withdraw: the receivable becomes rejected with the reason on its notes, and its source key is free again', async () => {
        const r = await raise();
        h.broadcasts = [];
        const out = await withdrawReceivable(ORG, ACTOR, r, '  Buyer backed out  ');
        const row = h.db.ledger().find((x) => x.id === r);
        expect(row).toMatchObject({ status: 'rejected', notes: '[withdrawn] Buyer backed out', approved_by_user_id: ACTOR });
        expect(out.status).toBe('rejected');
        expect(h.broadcasts.map((b) => b.payload)).toEqual([{ entryId: r }]);
        expect((await postLedgerEntry(base({ counterpartyUserId: MEMBER }))).status).toBe('written');
    });

    it('a fine the actor owes is someone else\'s to write off where it is asked for (lib/ownRecord.ts); nothing written', async () => {
        const fine = await postLedgerEntry(base({ counterpartyUserId: ACTOR, category: 'fine' }));
        if (fine.status === 'finances_off') throw new Error('unreachable');
        const statusNow = () => h.db.ledger().find((x) => x.id === fine.entry.id)?.status;
        await expect(withdrawReceivable(ORG, ACTOR, fine.entry.id, 'Waived', { refuseOwnFine: true }))
            .rejects.toMatchObject({ httpStatus: 403, clientCode: 'OWN_FINE', message: 'Someone else must write off a fine you owe.' });
        expect(statusNow()).toBe('receivable');
        // Another member's fine, and the actor's own debt that is no fine, are written off as ever.
        for (const over of [{ counterpartyUserId: MEMBER, category: 'fine' as const, sourceId: 'x-1' }, { counterpartyUserId: ACTOR, sourceId: 'x-2' }]) {
            const other = await postLedgerEntry(base(over));
            if (other.status === 'finances_off') throw new Error('unreachable');
            expect((await withdrawReceivable(ORG, ACTOR, other.entry.id, 'Waived', { refuseOwnFine: true })).status).toBe('rejected');
        }
        // The court's undo asks for no such refusal.
        expect((await withdrawReceivable(ORG, ACTOR, fine.entry.id, 'Appeal upheld')).status).toBe('rejected');
    });

    it('withdraw keeps a module note and appends the reason', async () => {
        const res = await postLedgerEntry(base({ notes: 'Hauling contract' }));
        if (res.status === 'finances_off') throw new Error('unreachable');
        await withdrawReceivable(ORG, ACTOR, res.entry.id, 'Waived');
        expect(h.db.ledger()[0].notes).toBe('Hauling contract\n[withdrawn] Waived');
    });

    it('withdraw is refused while a payment claim for it waits on the desk', async () => {
        const r = await raise();
        await markReceivablePaid(ORG, MEMBER, r);
        const err = await withdrawReceivable(ORG, ACTOR, r, 'nope').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(RenderableDenial);
        expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLAIMED', httpStatus: 409, message: 'A payment for this is waiting on the desk. Confirm or reject it first.' });
        expect(h.db.ledger().find((x) => x.id === r)?.status).toBe('receivable');
    });

    it('withdraw loses a race to a collection: the status compare refuses, the notes stay', async () => {
        const r = await raise();
        h.db.beforeWrite = (c) => {
            if (c.verb === 'update' && c.table === 'treasury_ledger_entries') {
                const row = h.db.ledger().find((x) => x.id === r);
                if (row) row.status = 'collected';
            }
        };
        const err = await withdrawReceivable(ORG, ACTOR, r, 'too late').catch((e: unknown) => e);
        expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLOSED', message: 'This payment has already been collected.' });
        expect(h.db.ledger().find((x) => x.id === r)?.notes).toBeNull();
    });

    it('withdraw needs a reason, 500 characters at most, and refuses a closed receivable', async () => {
        const r = await raise();
        await expect(withdrawReceivable(ORG, ACTOR, r, '   ')).rejects.toThrow('Give a reason for withdrawing it.');
        await expect(withdrawReceivable(ORG, ACTOR, r, 'x'.repeat(501))).rejects.toThrow('Keep the reason under 500 characters.');
        await withdrawReceivable(ORG, ACTOR, r, 'gone');
        await expect(withdrawReceivable(ORG, ACTOR, r, 'again')).rejects.toMatchObject({ clientCode: 'RECEIVABLE_CLOSED', message: 'This receivable was withdrawn.' });
    });

    it('each receivable act refuses a missing org before reading anything', async () => {
        await expect(markReceivablePaid('', MEMBER, 'x')).rejects.toThrow('organizationId is required');
        await expect(withdrawReceivable('', MEMBER, 'x', 'r')).rejects.toThrow('organizationId is required');
        expect(h.db.calls).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// Withdraw racing mark paid. Neither act locks the receivable R. The other side's committed write is
// landed exactly where production could land it — `beforeWrite` just before a write applies, `fail`
// (returning null) just before a read runs — through the fake's own SQL functions, which model 010's
// refusal to approve a claim whose receivable no longer waits (P0001 receivable_not_waiting, nothing
// written).
// ---------------------------------------------------------------------------
describe('receivables — withdraw racing mark paid', () => {
    const SALE = 840_000;
    const REASON_WITHDRAWN = '[rejected] The receivable was withdrawn.';
    const REASON_CHANGED = '[rejected] The receivable changed while this payment was being recorded.';
    const TOLD_CHANGED = 'This receivable changed while you were marking it paid. Mark it paid again.';
    const NOT_WAITING = { data: null, error: { code: 'P0001', message: 'receivable_not_waiting' } };
    const APPROVED = { data: 1, error: null };

    async function raise(sourceId = 'contract:42'): Promise<string> {
        const res = await postLedgerEntry(base({ sourceId }));
        if (res.status === 'finances_off') throw new Error('unreachable');
        return res.entry.id;
    }
    const row = (id: unknown) => h.db.ledger().find((x) => x.id === id);
    const claimsOn = (r: string) => h.db.ledger().filter((x) => x.related_entry_id === r);
    /** Every confirmed deposit of the sale's source line: what the org booked for the one sale. */
    const bookedForSale = () => h.db.ledger().filter((x) => x.entry_type === 'deposit' && x.status === 'confirmed' && x.source_id === 'contract:42').length;
    const isLedgerRead = (c: Call) => c.verb === 'select' && c.table === 'treasury_ledger_entries';
    /** withdraw's second look for a live claim (the first look is a head count). */
    const looksForLiveClaim = (c: Call, r: string) => isLedgerRead(c) && !c.head
        && c.preds.some((p) => p.col === 'related_entry_id' && p.val === r) && c.preds.some((p) => p.op === 'in' && p.col === 'status');
    /** A read of the receivable itself (mark paid reads it before its insert, after it, and once more
     *  after taking its claim back). */
    const readsReceivable = (c: Call, r: string) => isLedgerRead(c) && String(c.columns).startsWith('id, account_id,')
        && c.preds.some((p) => p.op === 'eq' && p.col === 'id' && p.val === r);
    const isSwap = (c: Call) => c.verb === 'update' && c.table === 'treasury_ledger_entries' && c.patch?.status === 'rejected';
    const isUndo = (c: Call) => c.verb === 'update' && c.table === 'treasury_ledger_entries' && c.preds.some((p) => p.col === 'status' && p.val === 'rejected');
    const isClaimReject = (c: Call) => c.verb === 'rpc' && c.table === 'finance_reject_entry';

    /** Mark paid's insert, committed (as markReceivablePaid writes it). */
    const landClaim = (r: string): Row => {
        const c = ledgerRow({
            organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: SALE, status: 'pending', category: 'contract',
            source: 'marketplace', source_id: 'contract:42', related_entry_id: r, created_by_user_id: MEMBER,
        });
        h.db.tables.treasury_ledger_entries.push(c);
        return c;
    };
    /** The desk's verdicts, committed through the fake's finance_* functions (their 010 trigger
     *  included). Each approval's answer is kept, so a test can show 010 refused it. */
    let answers: Array<{ data: unknown; error: unknown }> = [];
    beforeEach(() => { answers = []; });
    const approveNow = (id: unknown) => {
        void h.db.client.rpc('finance_approve_entry', { p_entry_id: id, p_approver_id: ACTOR }).then((a) => { answers.push(a); });
    };
    const rejectNow = (id: unknown) => { void h.db.client.rpc('finance_reject_entry', { p_entry_id: id, p_approver_id: ACTOR, p_reason: 'no' }); };
    /** withdraw's swap, committed. */
    const withdrawNow = (r: string) => Object.assign(row(r) ?? {}, { status: 'rejected', notes: '[withdrawn] gone', approved_by_user_id: ACTOR });
    /** withdraw's undo (its second look met a live claim), committed. */
    const undoNow = (r: string) => Object.assign(row(r) ?? {}, { status: 'receivable', notes: null, approved_by_user_id: null, approved_at: null });

    /** Once, at the first call that matches. */
    const once = (match: (c: Call) => boolean, act: () => void) => {
        let done = false;
        return (c: Call) => { if (!done && match(c)) { done = true; act(); } return null; };
    };
    const onceWrite = (match: (c: Call) => boolean, act: () => void) => {
        const f = once(match, act);
        return (c: Call) => { f(c); };
    };

    describe('withdraw re-checks after its swap', () => {
        it('a claim written between its count and its swap undoes the withdrawal: refused, and the sale books once', async () => {
            const r = await raise();
            h.db.beforeWrite = onceWrite(isSwap, () => landClaim(r));

            const err = await withdrawReceivable(ORG, ACTOR, r, 'Buyer backed out').catch((e: unknown) => e);
            h.db.beforeWrite = () => {};

            expect(err).toBeInstanceOf(RenderableDenial);
            expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLAIMED', httpStatus: 409, message: 'A payment for this is waiting on the desk. Confirm or reject it first.' });
            expect(row(r)).toMatchObject({ status: 'receivable', notes: null, approved_by_user_id: null, approved_at: null });
            const [claim] = claimsOn(r);
            expect(claim.status).toBe('pending');
            // The sale's source key is still held: the module cannot raise it a second time.
            expect((await postLedgerEntry(base())).status).toBe('exists');
            expect(await approveLedgerEntry(ORG, ACTOR, String(claim.id))).toBe(true);
            expect(row(r)?.status).toBe('collected');
            expect(h.db.account(1)?.balance_cached).toBe(SALE);
            expect(h.db.ledger()).toHaveLength(2);
        });

        it('The withdrawal is undone, the claim still waits, and the sale books once', async () => {
            const r = await raise();
            let claim = null as Row | null;
            h.db.beforeWrite = onceWrite(isSwap, () => { claim = landClaim(r); });
            h.db.fail = once((c) => looksForLiveClaim(c, r), () => approveNow(claim?.id));

            const err = await withdrawReceivable(ORG, ACTOR, r, 'gone').catch((e: unknown) => e);
            h.db.fail = () => null;
            h.db.beforeWrite = () => {};

            expect(answers).toEqual([NOT_WAITING]);
            expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLAIMED', httpStatus: 409, message: 'A payment for this is waiting on the desk. Confirm or reject it first.' });
            expect(row(r)).toMatchObject({ status: 'receivable', notes: null, approved_by_user_id: null, approved_at: null });
            expect(row(claim?.id)).toMatchObject({ status: 'pending', approved_by_user_id: null, approved_at: null });
            expect(h.db.account(1)?.balance_cached).toBe(0);
            expect(await approveLedgerEntry(ORG, ACTOR, String(claim?.id))).toBe(true);
            expect(row(r)?.status).toBe('collected');
            expect(h.db.account(1)?.balance_cached).toBe(SALE);
            expect(bookedForSale()).toBe(1);
        });

        it('the desk approving it between the second look and the undo is refused too: the undo puts R back, and the claim still waits', async () => {
            const r = await raise();
            let claim = null as Row | null;
            let approved = false;
            h.db.beforeWrite = (c) => {
                if (isSwap(c) && !claim) claim = landClaim(r);
                else if (isUndo(c) && claim && !approved) { approved = true; approveNow(claim.id); }
            };

            const err = await withdrawReceivable(ORG, ACTOR, r, 'gone').catch((e: unknown) => e);

            expect(answers).toEqual([NOT_WAITING]);
            expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLAIMED', message: 'A payment for this is waiting on the desk. Confirm or reject it first.' });
            expect(row(r)).toMatchObject({ status: 'receivable', notes: null });
            expect(claimsOn(r).map((c) => c.status)).toEqual(['pending']);
            expect(h.db.account(1)?.balance_cached).toBe(0);
        });

        it('a claim approved just after the undo is collected by the approval itself: the withdrawal says it was collected', async () => {
            const r = await raise();
            let claim = null as Row | null;
            let looks = 0;
            h.db.beforeWrite = onceWrite(isSwap, () => { claim = landClaim(r); });
            h.db.fail = once((c) => looksForLiveClaim(c, r) && ++looks === 2, () => approveNow(claim?.id));

            const err = await withdrawReceivable(ORG, ACTOR, r, 'gone').catch((e: unknown) => e);
            h.db.fail = () => null;

            expect(answers).toEqual([APPROVED]);
            expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLOSED', httpStatus: 409, message: 'This payment has already been collected.' });
            expect(row(r)).toMatchObject({ status: 'collected', notes: null, approved_by_user_id: null });
            expect(claimsOn(r).map((c) => c.status)).toEqual(['confirmed']);
            expect(h.db.account(1)?.balance_cached).toBe(SALE);
            expect((await postLedgerEntry(base())).status).toBe('exists');
        });

        it('a claim rejected between the second look and the undo: nothing waits any more, and it says the receivable changed', async () => {
            const r = await raise();
            let claim = null as Row | null;
            h.db.beforeWrite = (c) => {
                if (isSwap(c) && !claim) claim = landClaim(r);
                else if (isUndo(c) && claim?.status === 'pending') rejectNow(claim.id);
            };

            const err = await withdrawReceivable(ORG, ACTOR, r, 'gone').catch((e: unknown) => e);

            expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CHANGED', httpStatus: 409, message: 'This receivable changed while you were withdrawing it. Refresh the desk.' });
            expect(row(r)).toMatchObject({ status: 'receivable', notes: null });
            expect(claimsOn(r).map((c) => c.status)).toEqual(['rejected']);
        });

        it('a claim rejected before the second look leaves nothing live: the withdrawal stands', async () => {
            const r = await raise();
            let claim = null as Row | null;
            h.db.beforeWrite = onceWrite(isSwap, () => { claim = landClaim(r); });
            h.db.fail = once((c) => looksForLiveClaim(c, r), () => rejectNow(claim?.id));

            const out = await withdrawReceivable(ORG, ACTOR, r, 'gone');

            expect(out.status).toBe('rejected');
            expect(row(r)).toMatchObject({ status: 'rejected', notes: '[withdrawn] gone' });
            expect(claimsOn(r).map((c) => c.status)).toEqual(['rejected']);
        });

        it('the sale raised again before the undo: the withdrawal stands and the waiting claim is rejected, so it books once', async () => {
            const r = await raise();
            let claim = null as Row | null;
            h.db.beforeWrite = onceWrite(isSwap, () => { claim = landClaim(r); });
            h.db.fail = once((c) => looksForLiveClaim(c, r), () => {
                // The module raises the same sale again, now its key is free: the undo will hit 23505.
                h.db.tables.treasury_ledger_entries.push(ledgerRow({
                    organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: SALE, status: 'receivable', category: 'contract',
                    source: 'marketplace', source_id: 'contract:42', created_by_user_id: ACTOR,
                }));
            });

            const out = await withdrawReceivable(ORG, ACTOR, r, 'gone');
            h.db.fail = () => null;

            expect(out.status).toBe('rejected');
            expect(row(r)?.status).toBe('rejected');
            const c = row(claim?.id);
            expect(c?.status).toBe('rejected');
            expect(String(c?.notes)).toContain(REASON_WITHDRAWN);
            expect(h.resolves).toContainEqual({ organizationId: ORG, source: 'finance', sourceId: String(claim?.id), scope: 'group', resolvedBy: { by: 'system', reason: 'withdrawn' } });
            expect(await approveLedgerEntry(ORG, ACTOR, String(claim?.id))).toBe(false);
            const again = h.db.ledger().find((x) => x.status === 'receivable');
            const { claim: c2 } = await markReceivablePaid(ORG, MEMBER, String(again?.id));
            expect(await approveLedgerEntry(ORG, ACTOR, c2.id)).toBe(true);
            expect(h.db.account(1)?.balance_cached).toBe(SALE);
        });

        it('the sale raised again, and the claim rejected elsewhere before the undo: nothing is live, so the withdrawal stands', async () => {
            const r = await raise();
            let claim = null as Row | null;
            h.db.beforeWrite = (c) => {
                if (isSwap(c) && !claim) claim = landClaim(r);
                else if (isUndo(c) && claim?.status === 'pending') rejectNow(claim.id);
            };
            h.db.fail = once((c) => looksForLiveClaim(c, r), () => {
                h.db.tables.treasury_ledger_entries.push(ledgerRow({
                    organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: SALE, status: 'receivable', category: 'contract',
                    source: 'marketplace', source_id: 'contract:42', created_by_user_id: ACTOR,
                }));
            });

            const out = await withdrawReceivable(ORG, ACTOR, r, 'gone');

            expect(out.status).toBe('rejected');
            expect(row(r)?.status).toBe('rejected');
            expect(row(claim?.id)?.status).toBe('rejected');
        });

        it('the sale raised again and the desk approving the claim before the undo: 010 refuses the approval, so the withdrawal stands, the claim is rejected, and the sale books once', async () => {
            const r = await raise();
            let claim = null as Row | null;
            h.db.beforeWrite = onceWrite(isSwap, () => { claim = landClaim(r); });
            h.db.fail = once((c) => looksForLiveClaim(c, r), () => {
                approveNow(claim?.id);
                h.db.tables.treasury_ledger_entries.push(ledgerRow({
                    organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: SALE, status: 'receivable', category: 'contract',
                    source: 'marketplace', source_id: 'contract:42', created_by_user_id: ACTOR,
                }));
            });

            const out = await withdrawReceivable(ORG, ACTOR, r, 'gone');
            h.db.fail = () => null;

            expect(answers).toEqual([NOT_WAITING]);
            expect(out.status).toBe('rejected');
            expect(row(r)?.status).toBe('rejected');
            expect(row(claim?.id)).toMatchObject({ status: 'rejected' });
            expect(String(row(claim?.id)?.notes)).toContain(REASON_WITHDRAWN);
            expect(h.db.account(1)?.balance_cached).toBe(0);
            expect(await approveLedgerEntry(ORG, ACTOR, String(claim?.id))).toBe(false);
            // The sale raised again is marked paid and approved: booked once, not twice.
            const again = h.db.ledger().find((x) => x.status === 'receivable');
            const { claim: c2 } = await markReceivablePaid(ORG, MEMBER, String(again?.id));
            expect(await approveLedgerEntry(ORG, ACTOR, c2.id)).toBe(true);
            expect(h.db.account(1)?.balance_cached).toBe(SALE);
            expect(bookedForSale()).toBe(1);
        });
    });

    describe('mark paid re-checks after its insert', () => {
        it.each([
            ['between its read and its insert', 'insert'],
            ['between its insert and its second read', 'reread'],
        ])('withdrawn %s: the claim is taken back through the normal path, with a neutral reason, and mark paid is told it was withdrawn', async (_l, where) => {
            const r = await raise();
            h.pushPerm = [];
            if (where === 'insert') h.db.beforeWrite = onceWrite((c) => c.verb === 'insert' && c.table === 'treasury_ledger_entries', () => withdrawNow(r));
            else {
                let reads = 0;
                h.db.fail = once((c) => readsReceivable(c, r) && ++reads === 2, () => withdrawNow(r));
            }

            const err = await markReceivablePaid(ORG, MEMBER, r).catch((e: unknown) => e);

            expect(err).toBeInstanceOf(RenderableDenial);
            expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLOSED', httpStatus: 409, message: 'This receivable was withdrawn.' });
            expect(row(r)?.status).toBe('rejected');
            const [claim] = claimsOn(r);
            expect(claim).toMatchObject({ status: 'rejected', approved_by_user_id: MEMBER });
            expect(String(claim.notes)).toContain(REASON_CHANGED);
            expect(h.db.rpcs('finance_reject_entry').map((c) => c.args)).toEqual([{ p_entry_id: claim.id, p_approver_id: MEMBER, p_reason: 'The receivable changed while this payment was being recorded.' }]);
            expect(h.pushPerm).toEqual([]);
            expect(await approveLedgerEntry(ORG, ACTOR, String(claim.id))).toBe(false);
            expect(h.db.account(1)?.balance_cached).toBe(0);
        });

        it('withdrawn, and the desk approving the claim inside that gap: 010 refuses the approval, the claim is taken back, and nothing is booked', async () => {
            const r = await raise();
            h.pushPerm = [];
            let reads = 0;
            h.db.fail = once((c) => readsReceivable(c, r) && ++reads === 2, () => {
                withdrawNow(r);
                approveNow(claimsOn(r)[0]?.id);
            });

            const err = await markReceivablePaid(ORG, MEMBER, r).catch((e: unknown) => e);
            h.db.fail = () => null;

            expect(answers).toEqual([NOT_WAITING]);
            expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CLOSED', httpStatus: 409, message: 'This receivable was withdrawn.' });
            expect(row(r)?.status).toBe('rejected');
            expect(claimsOn(r).map((c) => c.status)).toEqual(['rejected']);
            expect(h.db.account(1)?.balance_cached).toBe(0);
            expect(h.pushPerm).toEqual([]);
            // The sale raised again books once.
            const r2 = await raise();
            const { claim: c2 } = await markReceivablePaid(ORG, MEMBER, r2);
            expect(await approveLedgerEntry(ORG, ACTOR, c2.id)).toBe(true);
            expect(h.db.account(1)?.balance_cached).toBe(SALE);
            expect(bookedForSale()).toBe(1);
        });

        it('the desk approving the claim inside that gap while R still waits: 010 collects R with it, so mark paid returns the confirmed claim', async () => {
            const r = await raise();
            h.pushPerm = [];
            h.broadcasts = [];
            let reads = 0;
            h.db.fail = once((c) => readsReceivable(c, r) && ++reads === 2, () => approveNow(claimsOn(r)[0]?.id));

            const out = await markReceivablePaid(ORG, MEMBER, r);
            h.db.fail = () => null;

            expect(answers).toEqual([APPROVED]);
            expect(out.existed).toBe(false);
            expect(out.claim.status).toBe('confirmed');
            expect(row(r)?.status).toBe('collected');
            expect(h.db.rpcs('finance_reject_entry')).toHaveLength(0);
            expect(h.pushPerm).toEqual([]);
            expect(h.broadcasts.map((b) => b.payload)).toContainEqual({ entryId: r });
            expect(h.db.account(1)?.balance_cached).toBe(SALE);
        });

        it.each([
            ['just before mark paid takes its claim back', 'reject'],
            ['after mark paid took its claim back, before its last read', 'reread'],
        ])('a withdrawal that undoes itself %s: mark paid says the receivable changed, never "withdrawn", and can mark it again', async (_l, when) => {
            const r = await raise();
            let reads = 0;
            // withdraw's swap lands before mark paid's second read of R …
            h.db.fail = (c) => {
                if (readsReceivable(c, r)) {
                    reads++;
                    if (reads === 2) withdrawNow(r);
                    if (reads === 3 && when === 'reread') undoNow(r);
                }
                return null;
            };
            // … and withdraw's second look saw this claim pending, so it undoes the swap.
            if (when === 'reject') h.db.beforeWrite = onceWrite(isClaimReject, () => undoNow(r));

            const err = await markReceivablePaid(ORG, MEMBER, r).catch((e: unknown) => e);
            h.db.fail = () => null;
            h.db.beforeWrite = () => {};

            expect(err).toBeInstanceOf(RenderableDenial);
            expect(err).toMatchObject({ clientCode: 'RECEIVABLE_CHANGED', httpStatus: 409, message: TOLD_CHANGED });
            expect(row(r)).toMatchObject({ status: 'receivable', notes: null });
            const [claim] = claimsOn(r);
            expect(claim.status).toBe('rejected');
            expect(String(claim.notes)).toContain(REASON_CHANGED);
            expect(String(claim.notes)).not.toContain('withdrawn');
            // What it says to do works: R waits, and a new mark writes a new claim.
            h.pushPerm = [];
            const again = await markReceivablePaid(ORG, MEMBER, r);
            expect(again.existed).toBe(false);
            expect(row(again.claim.id)?.status).toBe('pending');
            expect(h.pushPerm).toHaveLength(1);
        });

        it("mark paid's re-read failing leaves its claim pending on a withdrawn receivable, where 010 refuses the approval: the sale is raised again and books once", async () => {
            const r = await raise();
            // The whole withdrawal commits between mark paid's first read and its insert (its second
            // look ran before the claim existed, so it stood); then mark paid's re-read of R fails once.
            h.db.beforeWrite = onceWrite((c) => c.verb === 'insert' && c.table === 'treasury_ledger_entries', () => withdrawNow(r));
            let reads = 0;
            h.db.fail = (c) => (readsReceivable(c, r) && ++reads === 2 ? { code: '08006', message: 'connection failure' } : null);

            const err = await markReceivablePaid(ORG, MEMBER, r).catch((e: unknown) => e);
            h.db.fail = () => null;
            h.db.beforeWrite = () => {};

            expect((err as Error).message).toBe('Failed to load entry');
            const [claim] = claimsOn(r);
            expect(claim.status).toBe('pending');
            expect(row(r)?.status).toBe('rejected');
            // The desk approves the claim it sees: refused, nothing booked.
            await expect(approveLedgerEntry(ORG, ACTOR, String(claim.id))).rejects.toThrow();
            expect(h.db.rpcs('finance_approve_entry').map((c) => c.args?.p_entry_id)).toEqual([claim.id]);
            expect(row(claim.id)).toMatchObject({ status: 'pending', approved_by_user_id: null });
            expect(row(r)?.status).toBe('rejected');
            expect(h.db.account(1)?.balance_cached).toBe(0);
            // The module raises the sale again; it is marked paid and approved: one sale, booked once.
            const r2 = await raise();
            const { claim: c2 } = await markReceivablePaid(ORG, MEMBER, r2);
            expect(await approveLedgerEntry(ORG, ACTOR, c2.id)).toBe(true);
            expect(h.db.account(1)?.balance_cached).toBe(SALE);
            expect(bookedForSale()).toBe(1);
            // The stale claim still comes off the desk the normal way.
            expect(await rejectLedgerEntry(ORG, ACTOR, String(claim.id), 'stale')).toBe(true);
        });
    });

    it.each([
        ['the desk approves', 'approves'],
        ['the desk rejects', 'rejects'],
        ['the desk approves and the module raises the sale again', 'reraise'],
        ['two marks and two withdrawals, the desk approving', 'crowd'],
    ] as const)('all at once, over 300 random schedules (%s): nothing live on a withdrawn receivable, and one sale books at most once', async (_label, mode) => {
        const fired = { withdrawUndone: 0, markTookClaimBack: 0, withdrawStood: 0, markStood: 0, approvalRefused: 0, markToldChanged: 0 };
        for (let seed = 1; seed <= 300; seed++) {
            h.db = world();
            const r = await raise();
            // A seeded schedule: every database call waits 0–7 microtask turns first, so the actors
            // interleave at call granularity, the way concurrent PostgREST requests do.
            let s = seed;
            const rand = () => { s = (s * 1_103_515_245 + 12_345) % 2_147_483_648; return s / 2_147_483_648; };
            const turns = async () => { for (let i = Math.floor(rand() * 8); i > 0; i--) await Promise.resolve(); };
            const client = h.db.client as unknown as Record<string, (...a: any[]) => any>;
            const from = client.from;
            const rpc = client.rpc;
            client.from = (table: string) => {
                const b = from(table);
                const { then, maybeSingle, single } = b;
                b.then = (ok: any, ko: any) => turns().then(() => then(ok, ko));
                b.maybeSingle = () => turns().then(() => maybeSingle());
                b.single = () => turns().then(() => single());
                return b;
            };
            client.rpc = (fn: string, args: Row) => turns().then(() => rpc(fn, args));
            let refused = 0;
            const desk = async () => {
                for (let i = 0; i < 3; i++) {
                    await turns(); await turns(); await turns();
                    const waiting = claimsOn(r).find((c) => c.status === 'pending');
                    if (!waiting) continue;
                    if (mode === 'rejects') await rejectLedgerEntry(ORG, ACTOR, String(waiting.id), 'no');
                    else await approveLedgerEntry(ORG, ACTOR, String(waiting.id)).catch(() => { refused++; return false; });
                }
            };
            const reraise = async () => {
                for (let i = 0; i < 4; i++) { await turns(); await turns(); await postLedgerEntry(base()).catch(() => null); }
            };

            // Each actor also starts after its own random wait, so any may get well ahead.
            const later = async <T>(act: () => Promise<T>): Promise<T> => { for (let i = Math.floor(rand() * 40); i > 0; i--) await Promise.resolve(); return act(); };
            const withdraws = [later(() => withdrawReceivable(ORG, ACTOR, r, 'gone'))];
            const marks = [later(() => markReceivablePaid(ORG, MEMBER, r))];
            if (mode === 'crowd') {
                marks.push(later(() => markReceivablePaid(ORG, ACTOR, r)));
                withdraws.push(later(() => withdrawReceivable(ORG, ACTOR, r, 'again')));
            }
            const [ws, ms] = await Promise.all([
                Promise.allSettled(withdraws),
                Promise.allSettled(marks),
                later(desk),
                mode === 'reraise' ? later(reraise) : Promise.resolve(),
            ]);

            const R = row(r);
            const claims = claimsOn(r);
            const live = claims.filter((c) => c.status === 'pending' || c.status === 'confirmed');
            const confirmed = claims.filter((c) => c.status === 'confirmed');
            const told = (x: PromiseSettledResult<unknown>) => (x.status === 'fulfilled' ? 'OK' : `${(x.reason as RenderableDenial).clientCode} "${(x.reason as Error).message}"`);
            const at = `seed ${seed}: R ${String(R?.status)}, claims ${claims.map((c) => `${c.status}${String(c.notes ?? '')}`).join('/')}, withdraw ${ws.map(told).join(' + ')}, mark ${ms.map(told).join(' + ')}`;
            // Money.
            expect(live.length, at).toBeLessThanOrEqual(1);
            if (R?.status === 'rejected') expect(live, at).toEqual([]);
            if (confirmed.length > 0) expect(R?.status, at).toBe('collected');
            if (R?.status === 'collected') expect(confirmed, at).toHaveLength(1);
            if (R?.status !== 'rejected') expect(R?.notes, at).toBeNull();
            expect(bookedForSale(), at).toBe(confirmed.length);
            expect(h.db.account(1)?.balance_cached, at).toBe(SALE * confirmed.length);
            // What each caller was told.
            for (const res of [...ws, ...ms]) {
                if (res.status === 'rejected') {
                    // Two marks: the other mark's claim held the key at the insert and was gone by the read.
                    if (mode === 'crowd' && (res.reason as Error).message === 'This payment changed while you were marking it. Refresh the desk.') continue;
                    expect(res.reason, at).toBeInstanceOf(RenderableDenial);
                    expect(['RECEIVABLE_CLAIMED', 'RECEIVABLE_CLOSED', 'RECEIVABLE_CHANGED'], at).toContain((res.reason as RenderableDenial).clientCode);
                }
            }
            // A withdrawal that stood is never undone, and no approval collects a withdrawn receivable.
            if (ws.some((x) => x.status === 'fulfilled')) expect(R?.status, at).toBe('rejected');
            // "The receivable was withdrawn." is written on a claim only by a withdrawal that stands.
            if (claims.some((c) => String(c.notes ?? '').includes('The receivable was withdrawn.'))) expect(R?.status, at).toBe('rejected');
            if (mode !== 'crowd') {
                // "Mark it paid again" is only said of a receivable that waits.
                if (ms.some((x) => x.status === 'rejected' && (x.reason as RenderableDenial).clientCode === 'RECEIVABLE_CHANGED')) expect(R?.status, at).toBe('receivable');
            }
            if (mode === 'approves' || mode === 'reraise') {
                for (const x of ms) if (x.status === 'fulfilled') expect(['pending', 'confirmed'], at).toContain(row(x.value.claim.id)?.status);
            }

            if (h.db.writes('treasury_ledger_entries').some(isUndo)) fired.withdrawUndone++;
            if (h.db.rpcs('finance_reject_entry').some((c) => c.args?.p_approver_id === MEMBER)) fired.markTookClaimBack++;
            if (ws.some((x) => x.status === 'fulfilled')) fired.withdrawStood++;
            if (ms.some((x) => x.status === 'fulfilled')) fired.markStood++;
            if (refused > 0) fired.approvalRefused++;
            if (ms.some((x) => x.status === 'rejected' && (x.reason as Error).message === TOLD_CHANGED)) fired.markToldChanged++;
        }
        // The schedules reached both re-checks and both outcomes of the race; where the desk
        // approves, 010's refusal and mark paid's "changed" words were reached too.
        expect(fired.withdrawUndone).toBeGreaterThan(0);
        expect(fired.markTookClaimBack).toBeGreaterThan(0);
        expect(fired.withdrawStood).toBeGreaterThan(0);
        expect(fired.markStood).toBeGreaterThan(0);
        if (mode !== 'rejects') expect(fired.approvalRefused).toBeGreaterThan(0);
        if (mode === 'approves') expect(fired.markToldChanged).toBeGreaterThan(0);
    });
});

// ---------------------------------------------------------------------------
// A Marketplace stage's line answered on a cancel (lib/db/marketplace/money.ts answerStageLineOnCancel), through the
// spine's own mechanism on 010's checks and indexes: never a delete, never confirmed, fixed words only.
describe('A stage line answered by the spine\'s own mechanism', () => {
    const C = 'cc000000-0000-4000-8000-0000000000ee';
    const line = async (stage: number, over: Partial<PostLedgerEntryInput> = {}): Promise<string> => {
        const { stageMoneySourceId } = await import('../lib/marketplace');
        const res = await postLedgerEntry(base({ sourceId: stageMoneySourceId(C, stage), category: 'cargo_sale', counterpartyUserId: MEMBER, ...over }));
        if (res.status === 'finances_off') throw new Error('unreachable');
        return res.entry.id;
    };

    it('expected: withdrawn in fixed words and its pair freed; collected: one pending payout to the member on :refund', async () => {
        const { answerStageLineOnCancel } = await import('../lib/db/marketplace/money');
        const { stageMoneySourceId, contractRef } = await import('../lib/marketplace');
        const ref = contractRef(C);
        const r1 = await line(1, { notes: ref });
        expect(await answerStageLineOnCancel(C, 1, ACTOR, ORG)).toBe('done');
        expect(h.db.ledger().find((x) => x.id === r1)).toMatchObject({ status: 'rejected', notes: `${ref}\n[withdrawn] Contract cancelled · ${ref}` });
        expect((await postLedgerEntry(base({ sourceId: stageMoneySourceId(C, 1) }))).status).toBe('written');

        const r2 = await line(2, { amount: 300 });
        const { claim } = await markReceivablePaid(ORG, MEMBER, r2);
        expect(await approveLedgerEntry(ORG, ACTOR, claim.id)).toBe(true);
        expect(await answerStageLineOnCancel(C, 2, ACTOR, ORG)).toBe('done');
        expect(await answerStageLineOnCancel(C, 2, ACTOR, ORG)).toBe('done');
        expect(h.db.ledger().filter((x) => x.source_id === stageMoneySourceId(C, 2, 'refund'))).toEqual([expect.objectContaining({
            entry_type: 'payout', amount: -300, status: 'pending', category: 'payout', counterparty_user_id: MEMBER, notes: `Marketplace refund · ${ref}`,
        })]);
        expect(h.db.ledger().find((x) => x.id === r2)?.status).toBe('collected');
        expect(h.db.writes('treasury_ledger_entries').filter((c) => c.verb === 'delete')).toEqual([]);
    });

    it('a claim or a withdrawal pending waits on the desk, nothing written; a confirmed withdrawal raises the money owed back once', async () => {
        const { answerStageLineOnCancel } = await import('../lib/db/marketplace/money');
        const { stageMoneySourceId, contractRef } = await import('../lib/marketplace');
        const r3 = await line(3);
        await markReceivablePaid(ORG, MEMBER, r3);
        const w4 = await line(4, { direction: 'out', category: 'kit_supply', amount: 150 });
        const before = h.db.ledger().length;
        expect(await answerStageLineOnCancel(C, 3, ACTOR, ORG)).toBe('waiting_desk');
        expect(await answerStageLineOnCancel(C, 4, ACTOR, ORG)).toBe('waiting_desk');
        expect(h.db.ledger()).toHaveLength(before);
        expect(h.db.ledger().find((x) => x.id === r3)?.status).toBe('receivable');

        h.db.ledger().find((x) => x.id === w4)!.status = 'confirmed';
        expect(await answerStageLineOnCancel(C, 4, ACTOR, ORG)).toBe('done');
        expect(await answerStageLineOnCancel(C, 4, ACTOR, ORG)).toBe('done');
        expect(h.db.ledger().filter((x) => x.source_id === stageMoneySourceId(C, 4, 'refund_due'))).toEqual([expect.objectContaining({
            entry_type: 'deposit', amount: 150, status: 'receivable', category: 'contract', counterparty_user_id: MEMBER, notes: `Refund due · ${contractRef(C)}`,
        })]);
        expect(h.db.ledger().some((x) => String(x.source_id).startsWith(`contract:${C}`) && x.status === 'confirmed' && x.id !== w4)).toBe(false);
    });
});

// ---------------------------------------------------------------------------
describe('closeFinanceWork — the treasury owed work, closed by the system', () => {
    it("closes every open desk action (source finance) and the settled ops' payouts-owed actions", async () => {
        expect(await closeFinanceWork(ORG)).toEqual({ resolved: 2 });
        expect(h.resolves).toEqual([
            { organizationId: ORG, source: 'finance', scope: 'group', resolvedBy: { by: 'system', reason: 'closed' } },
            { organizationId: ORG, source: 'operation', scope: 'group', resolvedBy: { by: 'system', reason: 'closed' }, types: ['finance_payouts_owed'] },
        ]);
    });

    it('never an unscoped close', async () => {
        await expect(closeFinanceWork('')).rejects.toThrow('organizationId is required');
        expect(h.resolves).toEqual([]);
    });
});
