// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The REAL lib/db code, PostgREST's 1,000-row cut, the or() logic tree.
//
//   - The preset is the Member set's finance:view plus one settings key, three values, unavailable on a failed read.
//   - A member under Summary only reads the org's figures and categories, never another person's amount or name.
//     "Mine" narrows to their own lines and the claims they typed, in the rows AND the sums. A member of another set
//     without finance:view narrows the same and gets no summary. Officers only narrows every reader the same and no
//     one gets a summary. A finance:view holder and Open books read what they read today. A failed read narrows and
//     says so.
//   - The desk's filter runs in SQL: the payee's lines, never the settler's; exact totals and an honest meta; ONE null.
//   - The treasurers: capped, "more" when there may be others, unavailable on a failure, never nobody for "could not tell".
// =============================================================================

import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/treasuryLedgerDb').TreasuryDb,
    rpc: {} as Record<string, (args: Record<string, unknown>) => { data: unknown; error: unknown }>,
    holders: { ids: [] as number[], saturated: false, count: 3 },
    holdersThrow: false,
    setRoles: [] as number[],
    setRolesThrow: false,
    roles: { member: { id: 2 }, client: { id: 9 } } as { member: { id: number } | null; client: { id: number } | null },
    asked: [] as Array<[string, Record<string, unknown>]>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, {
        get: (_t, k) => {
            if (k === 'channel') return () => ({ httpSend: async () => ({ success: true }) });
            if (k === 'rpc') {
                return (fn: string, args: Record<string, unknown>, opts?: { count?: string }) => (h.rpc[fn] ? h.rpc[fn](args) : h.db.client.rpc(fn, args, opts));
            }
            return (h.db.client as unknown as Record<string | symbol, unknown>)[k];
        },
    }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    getSystemRoles: async () => h.roles,
}));
vi.mock('../lib/db/permissionHolders.js', () => ({
    usersHoldingPermission: async (_org: string, perm: string, opts: Record<string, unknown>) => {
        h.asked.push([perm, opts]);
        if (h.holdersThrow) throw new Error('holders down');
        return h.holders;
    },
    rolesHoldingPermission: async () => {
        if (h.setRolesThrow) throw new Error('roles down');
        return { roleIds: h.setRoles, saturated: false };
    },
}));

import { makeTreasuryDb, ledgerRow } from './fixtures/treasuryLedgerDb';
const P = await import('../lib/db/financePosition');
const { summaryBooksOf } = await import('../lib/db/financeBooks');
const F = await import('../lib/db/finances');

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER_ORG = '00000000-0000-4000-8000-000000000002';
const MEMBER_ROLE = 2, OFFICER_ROLE = 7;
const MOSS = 20, BEA = 11, COLE = 12, FORMER_OFFICER = 13, FOREIGN = 30;
const T0 = Date.UTC(2026, 8, 1);
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

const entry = (over: Row): Row => ledgerRow({
    organization_id: ORG, account_id: 1, entry_type: 'deposit', amount: 1_000, status: 'confirmed', category: 'dues_gifts',
    created_at: at(1), updated_at: at(1), approved_at: at(1), ...over,
});
const OWN_DEPOSIT = 41_111, OWN_CLAIM = 42_222, BEAS_PAYOUT = -73_333, COLES_DUES = 75_555, GUEST_PAYOUT = -76_666;

function world(summaryBooks: unknown = true): TreasuryDb {
    return makeTreasuryDb({
        organizations: [{ id: ORG, name: 'Org', slug: 'org', features: { finances: { enabled: true } } }],
        users: [
            [MOSS, 'Moss Pell'], [BEA, 'Bea Quill'], [COLE, 'Cole Dray'], [FORMER_OFFICER, 'Sato Renn'],
        ].map(([id, name]) => ({ id, organization_id: ORG, name, avatar_url: null, rsi_handle: `h${id}`, deleted_at: null, role_id: MEMBER_ROLE }))
            .concat([{ id: FOREIGN, organization_id: OTHER_ORG, name: 'Elsewhere', avatar_url: null, rsi_handle: null, deleted_at: null, role_id: 2 }] as never[]),
        settings: summaryBooks === 'no row' ? [] : [{ organization_id: ORG, key: 'financesConfig', value: { summaryBooks } }],
        treasury_accounts: [
            { id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 9_000_000, is_active: true, updated_at: at(0) },
            { id: 2, organization_id: ORG, name: 'Reserve', type: 'reserve', balance_cached: 1_000_000, is_active: true, updated_at: at(0) },
        ],
        treasury_ledger_entries: [
            // Moss's own: a confirmed deposit, a claim waiting, and an adjustment they wrote that names nobody.
            entry({ amount: OWN_DEPOSIT, counterparty_user_id: MOSS, created_by_user_id: MOSS, memo: 'OWN-1', created_at: at(10) }),
            entry({ amount: OWN_CLAIM, status: 'pending', approved_at: null, counterparty_user_id: MOSS, created_by_user_id: MOSS, memo: 'OWN-2', created_at: at(11) }),
            entry({ entry_type: 'adjustment', amount: 500, category: 'correction', created_by_user_id: MOSS, notes: 'typed by them', created_at: at(12) }),
            // Others'. Moss SETTLED Bea's payout (a former officer): their name on it as its writer does not make it theirs.
            entry({ entry_type: 'payout', amount: BEAS_PAYOUT, status: 'pending', approved_at: null, category: 'payout', counterparty_user_id: BEA, created_by_user_id: MOSS, created_at: at(20) }),
            entry({ amount: COLES_DUES, counterparty_user_id: COLE, created_by_user_id: COLE, memo: 'COLE-1', created_at: at(21) }),
            // A guest's payout Moss also settled: free-text party, still not theirs.
            entry({ entry_type: 'payout', amount: GUEST_PAYOUT, status: 'pending', approved_at: null, category: 'payout', counterparty_text: 'Sparrow · CV', created_by_user_id: MOSS, created_at: at(22) }),
            // A withdrawal Moss requested for someone else, waiting: typed by Moss, so it is on Moss's own read and sums.
            entry({ entry_type: 'withdrawal', amount: -7_777, status: 'pending', approved_at: null, category: 'kit_supply', counterparty_user_id: COLE, created_by_user_id: MOSS, created_at: at(23) }),
            // Another org's, which must never count.
            entry({ organization_id: OTHER_ORG, account_id: 99, amount: 88_888, counterparty_user_id: FOREIGN, created_by_user_id: FOREIGN }),
        ],
    });
}

const ROLLUP = [
    { bucket: '2026-09-07', category: 'payout', money_in: 0, money_out: 400_000, entries: 3 },
    { bucket: '2026-09-07', category: null, money_in: 50_000, money_out: 0, entries: 1 },
];

beforeEach(() => {
    h.db = world();
    h.holders = { ids: [], saturated: false, count: 3 };
    h.holdersThrow = false;
    h.setRoles = [OFFICER_ROLE];
    h.setRolesThrow = false;
    h.roles = { member: { id: MEMBER_ROLE }, client: { id: 9 } };
    h.asked = [];
    h.rpc = {
        finance_commitments: () => ({ data: [{ entry_type: 'payout', source: 'operation', source_id: 'x', operation_uuid: null, entries: 2, total: 2_500_000, oldest: at(1) }], error: null }),
        finance_rollup: () => ({ data: ROLLUP, error: null }),
    };
});

const member = (over: Record<string, unknown> = {}) => ({ id: MOSS, roleId: MEMBER_ROLE, permissions: ['finance:deposit', 'finance:withdraw_request'], clearanceLevel: { level: 0 }, limitingMarkers: [], ...over });
const rowsOf = (m: { entries: { state: string; data?: { rows: Array<{ amount: number }> } } }) => (m.entries.state === 'ok' ? (m.entries.data as { rows: Array<{ amount: number }> }).rows.map((r) => r.amount) : null);
/** What "mine" reads for Moss when it narrows: their own lines and the withdrawal they typed for Cole, no payout they settled. */
const MOSS_NARROWED = [OWN_DEPOSIT, OWN_CLAIM, 500, -7_777];

describe('the preset: the Member set\'s finance:view and one switch', () => {
    it.each([
        [[MEMBER_ROLE, OFFICER_ROLE], true, 'open_books'],
        [[MEMBER_ROLE, OFFICER_ROLE], false, 'open_books'],
        [[OFFICER_ROLE], true, 'summary_only'],
        [[OFFICER_ROLE], false, 'officers_only'],
        [[OFFICER_ROLE], 'no row', 'officers_only'],
    ] as const)('sets %j, switch %s: %s', async (sets, on, preset) => {
        h.setRoles = [...sets];
        h.db = world(on);
        const books = await P.getFinanceBooks(ORG, member({ permissions: ['finance:manage'] }));
        expect(books.memberSet).toEqual({ state: 'ok', data: { roleId: MEMBER_ROLE, preset } });
    });

    it('A switch that could not be read leaves the preset unavailable, never Officers only', async () => {
        h.db.fail = (c) => (c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
        expect((await P.getFinanceBooks(ORG, member({ permissions: ['finance:manage'] }))).memberSet).toEqual({ state: 'unavailable' });
    });

    it('only exactly true turns it on', () => {
        expect([{ summaryBooks: true }, { summaryBooks: 'true' }, { summaryBooks: 1 }, {}, null, undefined, 'true', [true]].map(summaryBooksOf))
            .toEqual([true, false, false, false, false, false, false, false]);
    });
});

describe('a member under Summary only (the system Member set by role id, no finance:view, the switch on)', () => {
    it('reads the org\'s figures and categories, and how many entries are not theirs', async () => {
        const my = await P.getMyMoney(ORG, member());
        expect(my.booksSummary?.state).toBe('ok');
        if (my.booksSummary?.state !== 'ok') return;
        const s = my.booksSummary.data;
        expect(s.held).toEqual({ state: 'ok', data: 10_000_000 });
        expect(s.committed).toEqual({ state: 'ok', data: 2_500_000 });
        expect(s.available).toEqual({ state: 'ok', data: 7_500_000 });
        expect(s.thirtyDayNet).toEqual({ state: 'ok', data: -350_000 });
        expect(s.whereItWent.state).toBe('ok');
        if (s.whereItWent.state === 'ok') expect(s.whereItWent.data.lines).toEqual([
            { category: 'payout', moneyIn: 0, moneyOut: 400_000, entries: 3 },
            { category: 'unsorted', moneyIn: 50_000, moneyOut: 0, entries: 1 },
        ]);
        // Seven of this org's entries, four of them Moss's own or typed by Moss: the other org's never counts.
        expect(s.otherEntries).toEqual({ state: 'ok', data: 3 });
    });

    it('the whole answer carries no other person\'s name, amount, memo or account, whatever Moss once settled', async () => {
        const wire = JSON.stringify(await P.getMyMoney(ORG, member()));
        for (const hidden of ['Bea Quill', 'Sparrow', 'COLE-1', '9000000', String(Math.abs(BEAS_PAYOUT)), String(COLES_DUES), String(Math.abs(GUEST_PAYOUT))]) {
            expect(wire, hidden).not.toContain(hidden);
        }
    });

    it('their own lines stay theirs, in the rows, the total and the sums', async () => {
        const my = await P.getMyMoney(ORG, member());
        expect(rowsOf(my)).toEqual(expect.arrayContaining(MOSS_NARROWED));
        expect(rowsOf(my)).toHaveLength(4);
        expect(my.entries.state === 'ok' && my.entries.data.total).toBe(4);
        expect(my.paidIn).toEqual({ state: 'ok', data: { amount: OWN_DEPOSIT, entries: 1 } });
        expect(my.waiting.state === 'ok' && my.waiting.data.claims).toEqual({ amount: OWN_CLAIM, entries: 1 });
        expect(my.waiting.state === 'ok' && my.waiting.data.requests).toEqual({ amount: 7_777, entries: 1 });
    });

    it('a claim they record for someone else stays on their own read, in the rows, the total and the waiting sum', async () => {
        const row = await F.submitDeposit(ORG, MOSS, { accountId: 1, amount: 12_345, reference: 'own', memo: 'FOR-COLE', counterpartyUserId: COLE });
        expect(row.status).toBe('pending');
        const my = await P.getMyMoney(ORG, member());
        expect(rowsOf(my)).toContain(12_345);
        expect(my.entries.state === 'ok' && my.entries.data.total).toBe(5);
        expect(my.waiting.state === 'ok' && my.waiting.data.claims).toEqual({ amount: OWN_CLAIM + 12_345, entries: 2 });
        if (my.booksSummary?.state !== 'ok') throw new Error('summary');
        expect(my.booksSummary.data.otherEntries).toEqual({ state: 'ok', data: 3 });
    });

    it('declined, its reason is on their own read: the notice sends them there', async () => {
        h.db.ledger().push(entry({ amount: 54_321, status: 'rejected', approved_at: null, counterparty_user_id: COLE, created_by_user_id: MOSS, notes: 'No such transfer on the alt', created_at: at(30) }));
        expect(JSON.stringify(await P.getMyMoney(ORG, member()))).toContain('No such transfer on the alt');
    });

    it('a claim typed for a guest is theirs too; a line with a source or of another kind that names someone is not', async () => {
        h.db.ledger().push(
            entry({ amount: 61_001, status: 'pending', approved_at: null, counterparty_text: 'Sparrow', created_by_user_id: MOSS, created_at: at(40) }),
            entry({ amount: 61_002, source: 'marketplace', source_id: 'm-1', counterparty_user_id: BEA, created_by_user_id: MOSS, created_at: at(41) }),
            entry({ entry_type: 'withdrawal', amount: -61_003, source: 'court', source_id: 'c-1', counterparty_user_id: BEA, created_by_user_id: MOSS, created_at: at(42) }),
            entry({ entry_type: 'adjustment', amount: 61_004, category: 'correction', counterparty_user_id: BEA, created_by_user_id: MOSS, created_at: at(43) }),
            entry({ entry_type: 'payout', amount: -61_005, category: 'payout', counterparty_user_id: BEA, created_by_user_id: MOSS, created_at: at(44) }),
        );
        const rows = rowsOf(await P.getMyMoney(ORG, member()));
        expect(rows).toContain(61_001);
        for (const out of [61_002, -61_003, 61_004, -61_005]) expect(rows).not.toContain(out);
    });

    it('the desk still reads a claim as its party\'s, never its writer\'s', async () => {
        const DESK = { id: 5, roleId: OFFICER_ROLE, permissions: ['finance:view', 'finance:approve'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
        const amounts = async (who: number) => (await P.getDeskForMember(ORG, DESK, who))?.deskPending.entries.map((e) => e.amount);
        expect(await amounts(MOSS)).toEqual([OWN_CLAIM]);
        expect(await amounts(COLE)).toEqual([-7_777]);
    });

    it('an older page carries no summary: only its entries', async () => {
        const my = await P.getMyMoney(ORG, member(), { before: at(100), beforeId: 'ffffffff-ffff-4fff-8fff-ffffffffffff' });
        expect(my.booksSummary).toBeNull();
        expect(rowsOf(my)).toHaveLength(4);
    });

    it('A block that failed is unavailable on its own, never 0, and the rest still read', async () => {
        h.rpc.finance_commitments = () => ({ data: null, error: { code: '57014', message: 'timeout' } });
        const my = await P.getMyMoney(ORG, member());
        if (my.booksSummary?.state !== 'ok') throw new Error('summary');
        expect(my.booksSummary.data.committed).toEqual({ state: 'unavailable' });
        expect(my.booksSummary.data.available).toEqual({ state: 'unavailable' });
        expect(my.booksSummary.data.held.state).toBe('ok');
    });
});

describe('a member of another set without finance:view, under Summary only', () => {
    it('no summary, and "mine" narrows the same: a demoted treasurer keeps no payout they settled', async () => {
        const my = await P.getMyMoney(ORG, member({ roleId: OFFICER_ROLE }));
        expect(my.booksSummary).toBeNull();
        expect(rowsOf(my)).toEqual(expect.arrayContaining(MOSS_NARROWED));
        expect(rowsOf(my)).toHaveLength(4);
        expect(my.entries.state === 'ok' && my.entries.data.total).toBe(4);
        expect(my.waiting.state === 'ok' && my.waiting.data.claims).toEqual({ amount: OWN_CLAIM, entries: 1 });
        const wire = JSON.stringify(my);
        for (const hidden of ['Bea Quill', 'Sparrow', String(Math.abs(BEAS_PAYOUT)), String(Math.abs(GUEST_PAYOUT))]) expect(wire, hidden).not.toContain(hidden);
    });

    it('a viewer with no role id is not the Member set: no summary, narrowed all the same', async () => {
        const my = await P.getMyMoney(ORG, member({ roleId: undefined }));
        expect(my.booksSummary).toBeNull();
        expect(rowsOf(my)).toHaveLength(4);
    });

    it('a switch that could not be read narrows; the summary is still not theirs, so no "unavailable" for one they never get', async () => {
        h.db.fail = (c) => (c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
        const my = await P.getMyMoney(ORG, member({ roleId: OFFICER_ROLE }));
        expect(my.booksSummary).toBeNull();
        expect(rowsOf(my)).toHaveLength(4);
    });

    it('a Member set that could not be read narrows and says unavailable: whose set it is could not be told', async () => {
        h.setRolesThrow = true;
        const my = await P.getMyMoney(ORG, member({ roleId: OFFICER_ROLE }));
        expect(my.booksSummary).toEqual({ state: 'unavailable' });
        expect(rowsOf(my)).toHaveLength(4);
    });
});

describe('Officers only: "mine" narrows as it does under Summary only, and no one gets a summary', () => {
    beforeEach(() => { h.db = world(false); });

    it.each([
        ['the Member set', MEMBER_ROLE],
        ['another set', OFFICER_ROLE],
    ])('a demoted treasurer on %s keeps no payout they settled: rows, total, waiting sums and the wire', async (_set, roleId) => {
        const my = await P.getMyMoney(ORG, member({ roleId }));
        expect(my.booksSummary).toBeNull();
        expect(my.ledgerOpenToMembers).toEqual({ state: 'ok', data: false });
        expect(rowsOf(my)).toEqual(expect.arrayContaining(MOSS_NARROWED));
        expect(rowsOf(my)).toHaveLength(4);
        expect(my.entries.state === 'ok' && my.entries.data.total).toBe(4);
        expect(my.waiting.state === 'ok' && my.waiting.data.claims).toEqual({ amount: OWN_CLAIM, entries: 1 });
        const wire = JSON.stringify(my);
        for (const hidden of ['Bea Quill', 'Sparrow', String(Math.abs(BEAS_PAYOUT)), String(Math.abs(GUEST_PAYOUT))]) expect(wire, hidden).not.toContain(hidden);
    });

    it('so the stricter preset never reads more of other people\'s money than Summary only does', async () => {
        const officersOnly = rowsOf(await P.getMyMoney(ORG, member()));
        h.db = world(true);
        const summaryOnly = rowsOf(await P.getMyMoney(ORG, member()));
        expect(officersOnly?.slice().sort()).toEqual(summaryOnly?.slice().sort());
    });

    it('with no switch written at all, the state of an org that never chose: the same', async () => {
        h.db = world('no row');
        const my = await P.getMyMoney(ORG, member());
        expect(my.booksSummary).toBeNull();
        expect(rowsOf(my)).toHaveLength(4);
    });

    it('a finance:view holder is not narrowed by it', async () => {
        const rows = rowsOf(await P.getMyMoney(ORG, member({ permissions: ['finance:view'] })));
        expect(rows).toContain(BEAS_PAYOUT);
        expect(rows).toHaveLength(6);
    });
});

describe('everyone else reads what they read today', () => {
    const ALL_MOSS = [OWN_DEPOSIT, OWN_CLAIM, 500, BEAS_PAYOUT, GUEST_PAYOUT, -7_777];

    it('a finance:view holder, even on the Member set: no summary, and every line they wrote or are named on', async () => {
        const my = await P.getMyMoney(ORG, member({ permissions: ['finance:view'] }));
        expect(my.booksSummary).toBeNull();
        expect(rowsOf(my)).toEqual(expect.arrayContaining(ALL_MOSS));
        expect(my.entries.state === 'ok' && my.entries.data.total).toBe(6);
    });

    it('a member of another set holding finance:view, under Summary only: no summary, nothing narrowed', async () => {
        const my = await P.getMyMoney(ORG, member({ roleId: OFFICER_ROLE, permissions: ['finance:view'] }));
        expect(my.booksSummary).toBeNull();
        expect(rowsOf(my)).toEqual(expect.arrayContaining(ALL_MOSS));
    });

    it('a member of another set without finance:view under Open books: nothing narrowed', async () => {
        h.setRoles = [MEMBER_ROLE];
        expect(rowsOf(await P.getMyMoney(ORG, member({ roleId: OFFICER_ROLE })))).toEqual(expect.arrayContaining(ALL_MOSS));
    });

    it('Open books with a stale switch: the switch means nothing while the Member set reads the ledger', async () => {
        h.setRoles = [MEMBER_ROLE];
        const my = await P.getMyMoney(ORG, member());
        expect(my.booksSummary).toBeNull();
        expect(rowsOf(my)).toEqual(expect.arrayContaining(ALL_MOSS));
        expect(my.ledgerOpenToMembers).toEqual({ state: 'ok', data: true });
    });
});

describe('could not tell fails closed', () => {
    it('a switch that could not be read: unavailable, and "mine" narrows', async () => {
        h.db.fail = (c) => (c.table === 'settings' ? { code: '57014', message: 'timeout' } : null);
        const my = await P.getMyMoney(ORG, member());
        expect(my.booksSummary).toEqual({ state: 'unavailable' });
        expect(rowsOf(my)).toHaveLength(4);
    });

    it('a Member set that could not be read: the same, and the visibility line unavailable', async () => {
        h.setRolesThrow = true;
        const my = await P.getMyMoney(ORG, member());
        expect(my.booksSummary).toEqual({ state: 'unavailable' });
        expect(my.ledgerOpenToMembers).toEqual({ state: 'unavailable' });
        expect(rowsOf(my)).toHaveLength(4);
    });

    it('a finance:view holder needs neither: nothing narrowed, no summary', async () => {
        h.setRolesThrow = true;
        const my = await P.getMyMoney(ORG, member({ permissions: ['finance:view'] }));
        expect(my.booksSummary).toBeNull();
        expect(rowsOf(my)).toHaveLength(6);
    });
});

describe('the desk\'s filter by member (finance_desk_member): in SQL', () => {
    const DESK = { id: 5, roleId: OFFICER_ROLE, permissions: ['finance:view', 'finance:approve'], clearanceLevel: { level: 0 }, limitingMarkers: [] };

    it('a payout is the payee\'s, never its settler\'s; a line naming nobody is its writer\'s', async () => {
        const bea = await P.getDeskForMember(ORG, DESK, BEA);
        expect(bea?.deskPending.entries.map((e) => e.amount)).toEqual([BEAS_PAYOUT]);
        expect(bea?.deskPending.total).toBe(1);
        const moss = await P.getDeskForMember(ORG, DESK, MOSS);
        expect(moss?.deskPending.entries.map((e) => e.amount)).toEqual([OWN_CLAIM]);
        expect(moss?.deskPending.total).toBe(1);
    });

    it('receivables are filtered the same, on their own count', async () => {
        h.db.ledger().push(
            entry({ status: 'receivable', approved_at: null, amount: 900, counterparty_user_id: COLE, created_by_user_id: 5 }),
            entry({ status: 'receivable', approved_at: null, amount: 901, counterparty_user_id: BEA, created_by_user_id: 5 }),
        );
        const cole = await P.getDeskForMember(ORG, DESK, COLE);
        expect(cole?.deskReceivables.entries.map((e) => e.amount)).toEqual([900]);
        expect(cole?.deskReceivables.total).toBe(1);
        expect(cole?.deskReceivablesMeta).toMatchObject({ cap: 200, returned: 1, saturated: false });
    });

    it('someone not of this org, or no such member, is ONE null; nothing of another org\'s is read', async () => {
        expect(await P.getDeskForMember(ORG, DESK, FOREIGN)).toBeNull();
        expect(await P.getDeskForMember(ORG, DESK, 999)).toBeNull();
        expect(await P.getDeskForMember(ORG, DESK, 0)).toBeNull();
    });

    it('Past the window the total stays exact and the meta says it was cut; under it, whole', async () => {
        const under = await P.getDeskForMember(ORG, DESK, BEA);
        expect(under?.deskPendingMeta).toEqual({ cap: 500, returned: 1, saturated: false, oldestIncludedAt: null });
        for (let i = 0; i < 501; i++) h.db.ledger().push(entry({ status: 'pending', approved_at: null, amount: 1, counterparty_user_id: COLE, created_by_user_id: COLE, created_at: at(1000 + i) }));
        const over = await P.getDeskForMember(ORG, DESK, COLE);
        expect(over?.deskPending.entries).toHaveLength(500);
        // The 501 and the withdrawal Moss wrote naming Cole.
        expect(over?.deskPending.total).toBe(502);
        expect(over?.deskPendingMeta).toEqual({ cap: 500, returned: 500, saturated: true, oldestIncludedAt: null });
    });

    it('a failed read throws (the screen says so), never an empty list', async () => {
        h.db.fail = (c) => (c.table === 'treasury_ledger_entries' ? { code: '57014', message: 'timeout' } : null);
        await expect(P.getDeskForMember(ORG, DESK, BEA)).rejects.toThrow();
    });
});

describe('who keeps the treasury (finance_treasurers)', () => {
    it('asks the gate\'s answer for finance:manage, banned out, capped; names them', async () => {
        h.holders = { ids: [BEA, COLE], saturated: false, count: 2 };
        const { treasurers } = await P.getFinanceTreasurers(ORG);
        expect(h.asked).toEqual([['finance:manage', { excludeBanned: true, cap: P.TREASURERS_NAMED }]]);
        expect(treasurers).toEqual({ state: 'ok', data: { people: [{ id: BEA, name: 'Bea Quill', avatarUrl: null }, { id: COLE, name: 'Cole Dray', avatarUrl: null }], more: false } });
    });

    it('over the cap says there may be more; a holder who could not be named too', async () => {
        h.holders = { ids: [BEA, COLE], saturated: true, count: 2 };
        expect((await P.getFinanceTreasurers(ORG)).treasurers).toMatchObject({ state: 'ok', data: { more: true } });
        h.holders = { ids: [BEA, FOREIGN], saturated: false, count: 2 };
        expect((await P.getFinanceTreasurers(ORG)).treasurers).toEqual({ state: 'ok', data: { people: [{ id: BEA, name: 'Bea Quill', avatarUrl: null }], more: true } });
    });

    it('Could not tell is never nobody: a failed read is unavailable, an empty list from a cut walk says more', async () => {
        h.holdersThrow = true;
        expect((await P.getFinanceTreasurers(ORG)).treasurers).toEqual({ state: 'unavailable' });
        h.holdersThrow = false;
        h.holders = { ids: [], saturated: true, count: 0 };
        expect((await P.getFinanceTreasurers(ORG)).treasurers).toEqual({ state: 'ok', data: { people: [], more: true } });
        h.holders = { ids: [], saturated: false, count: 0 };
        expect((await P.getFinanceTreasurers(ORG)).treasurers).toEqual({ state: 'ok', data: { people: [], more: false } });
    });
});
