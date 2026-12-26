// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';
import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';
import { capturedRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// A member takes back their own waiting deposit or withdrawal request (finance:withdraw_entry), through the whole
// dispatcher and the real writer over the treasury fake: only the member's own hand-made request, only while it waits,
// once, with one 404 for every row that is not theirs; a crossing verdict wins or loses cleanly; and every read of the
// row afterwards says the member withdrew it, told by the row's facts and never by its text.
// =============================================================================

const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER_ORG = '00000000-0000-4000-8000-000000000002';
const OFFICER = 4;
const MEMBER = 10;
const MATE = 11;
const CLIENT = 12;

const h = vi.hoisted(() => ({
    db: null as unknown as TreasuryDb,
    user: null as unknown,
    financesOn: true,
    resolves: [] as unknown[],
    notices: [] as unknown[],
    audits: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    supabase: new Proxy({}, { get: (_t, k) => (h.db.client as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
}));
vi.mock('../lib/db/notifications.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    notify: vi.fn(async (n: unknown) => { h.notices.push(n); return { recipientIds: [], notificationIds: [] }; }),
    createNotification: vi.fn(async (...a: unknown[]) => { h.notices.push(a); return null; }),
    resolveNotifications: vi.fn(async (i: unknown) => { h.resolves.push(i); return 1; }),
}));
vi.mock('../lib/push.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    sendPushToPermission: vi.fn(async (...a: unknown[]) => { h.notices.push(a); }),
    sendPushToUsers: vi.fn(async (...a: unknown[]) => { h.notices.push(a); }),
}));
vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' }) }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<object>()), verifyToken: () => ({ userId: (h.user as { id: number }).id }), tokenIssuedAt: () => new Date(Date.now()),
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    getUserByAuthId: async () => h.user,
    resolveActingUser: async (u: Record<string, unknown>) => u,
    hasFeature: async () => h.financesOn,
    isModuleOn: async () => h.financesOn,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => (h.user as { id: number }).id === 12,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null }),
    commsUnitLeadCovers: async () => false,
}));

const { makeTreasuryDb, ledgerRow } = await import('./fixtures/treasuryLedgerDb');
const handler = (await import('../api/services')).default;
const { getLedgerEntry, exportLedgerCsv, approveLedgerEntry, withdrawOwnLedgerEntry, ENTRY_DECIDED_WORDS, ENTRY_WITHDRAWN_WORDS } = await import('../lib/db/finances');
const { financesActions } = await import('../api/actions/finances');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');
const { ledgerEntryTitle, ledgerStatusWord } = await import('../lib/ledgerSourceLine');

/** The member's own waiting request; `over` turns it into somebody else's, a module's, a decided one. */
const own = (over: Row = {}): Row => ledgerRow({
    organization_id: ORG, account_id: 1, entry_type: 'withdrawal', amount: -4_321, status: 'pending', notes: 'Fuel',
    counterparty_user_id: MEMBER, created_by_user_id: MEMBER, ...over,
});
const deposit = (over: Row = {}): Row => own({ entry_type: 'deposit', amount: 4_321, memo: 'LYRA-8F2KQ', notes: null, ...over });

function seed(...rows: Row[]) {
    h.db = makeTreasuryDb({
        users: [OFFICER, MEMBER, MATE, CLIENT].map((id) => ({ id, organization_id: ORG, name: `U${id}`, deleted_at: null })),
        treasury_accounts: [
            { id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 50_000, is_active: true },
            { id: 2, organization_id: OTHER_ORG, name: 'Theirs', type: 'general', balance_cached: 0, is_active: true },
        ],
        treasury_ledger_entries: rows,
    });
}

async function withdraw(entryId: unknown, { as = MEMBER, permissions = ['finance:withdraw_request'], extra = {} as Record<string, unknown> } = {}) {
    h.user = { id: as, organizationId: ORG, roleId: as === CLIENT ? 1 : 2, role: 'Member', permissions, tokensValidFrom: null, discordId: null, auth_user_id: null };
    const res = mockRes();
    await handler({ method: 'POST', headers: { cookie: 'myrsi_session=tok' }, body: { action: 'finance:withdraw_entry', payload: { entryId, ...extra } } } as never, res);
    return { status: res.statusCode as number, body: res.body as { message?: string } };
}
const rowOf = (id: unknown) => h.db.ledger().find((r) => r.id === id) as Row;
const DESK = { id: OFFICER, permissions: ['finance:view', 'finance:approve'] };

beforeEach(() => {
    h.financesOn = true;
    h.resolves = [];
    h.notices = [];
    h.audits = [];
});

describe('a member takes back their own waiting request', () => {
    it.each([
        ['a withdrawal, on finance:withdraw_request', own(), ['finance:withdraw_request']],
        ['a deposit, on finance:deposit', deposit(), ['finance:deposit']],
        ['a withdrawal, holding only finance:deposit now', own(), ['finance:deposit']],
    ])('%s: the row stays, turned back by them; no balance moves; the approvers owe nothing and nobody is told it was declined', async (_l, row, permissions) => {
        seed(row);
        const got = await withdraw(row.id, { permissions });
        expect(got.status).toBe(200);
        expect(rowOf(row.id)).toMatchObject({ status: 'rejected', approved_by_user_id: MEMBER });
        expect(h.db.ledger()).toHaveLength(1);
        expect(h.db.account(1)?.balance_cached).toBe(50_000);
        expect(h.resolves).toEqual([{ organizationId: ORG, source: 'finance', sourceId: row.id, resolvedBy: { by: 'user', userId: MEMBER }, scope: 'group' }]);
        expect(h.notices).toEqual([]);
        const signals = capturedRealtimeSignals().filter((s) => s.event === 'finances:ledger_update');
        expect(signals.at(-1)?.payload).toEqual({ entryId: row.id });
    });

    it('a second press is told it was already withdrawn, and nothing runs again', async () => {
        const row = own();
        seed(row);
        await withdraw(row.id);
        const again = await withdraw(row.id);
        expect([again.status, again.body.message]).toEqual([409, ENTRY_WITHDRAWN_WORDS]);
        expect(h.db.rpcs('finance_reject_entry')).toHaveLength(1);
        expect(h.resolves).toHaveLength(1);
    });
});

describe('every other row is the one 404, and nothing is written', () => {
    const ANOTHER = own({ created_by_user_id: MATE, counterparty_user_id: MATE });
    const cases: Array<[string, Row]> = [
        ["another member's request", ANOTHER],
        ['one an officer recorded in the member\'s name', own({ created_by_user_id: OFFICER })],
        ['one the member recorded in someone else\'s name', own({ counterparty_user_id: MATE })],
        ['another org\'s row', own({ organization_id: OTHER_ORG, account_id: 2 })],
        ['a module\'s withdrawal', own({ source: 'fleet', source_id: 'repair:1' })],
        ['a receivable\'s payment claim', deposit({ related_entry_id: ANOTHER.id })],
        ['a transfer leg', own({ entry_type: 'transfer', transfer_group_id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' })],
        ['a payout', own({ entry_type: 'payout' })],
        ['an adjustment', own({ entry_type: 'adjustment' })],
        ["another member's, already decided", own({ created_by_user_id: MATE, counterparty_user_id: MATE, status: 'confirmed' })],
    ];
    it.each(cases)('%s', async (_l, row) => {
        seed(row);
        const got = await withdraw(row.id, { permissions: ['finance:withdraw_request', 'finance:deposit', 'finance:approve', 'finance:manage'] });
        expect([got.status, got.body.message]).toEqual([404, RECORD_GONE_WORDS]);
        expect(h.db.rpcs()).toHaveLength(0);
        expect(h.resolves).toEqual([]);
    });
    it.each([['an id that is no entry', 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'], ['an id of the wrong shape', 7], ['no id', undefined]])('%s', async (_l, id) => {
        seed(own());
        const got = await withdraw(id);
        expect([got.status, got.body.message]).toEqual([404, RECORD_GONE_WORDS]);
    });
    it('the member is the session\'s, never the payload\'s', async () => {
        seed(ANOTHER);
        expect((await withdraw(ANOTHER.id, { extra: { userId: MATE, organizationId: OTHER_ORG, user: { id: MATE } } })).status).toBe(404);
        expect(rowOf(ANOTHER.id).status).toBe('pending');
    });
    it('a Client is refused before the row is read, their own included; so is everyone with Finances off', async () => {
        const row = own({ created_by_user_id: CLIENT, counterparty_user_id: CLIENT });
        seed(row);
        const client = await withdraw(row.id, { as: CLIENT });
        expect([client.status, client.body.message]).toEqual([403, 'This area is not available to clients.']);
        h.financesOn = false;
        const mine = own();
        seed(mine);
        expect((await withdraw(mine.id)).status).toBe(403);
        expect(rowOf(mine.id).status).toBe('pending');
    });
    it('fails closed without an org', async () => {
        await expect(withdrawOwnLedgerEntry('', MEMBER, String(ANOTHER.id))).rejects.toThrow('organizationId is required');
    });
});

describe('an officer decides first', () => {
    it.each(['confirmed', 'rejected', 'reversed'])('already %s: said in words, nothing written', async (status) => {
        const row = own({ status, approved_by_user_id: OFFICER });
        seed(row);
        const got = await withdraw(row.id);
        expect([got.status, got.body.message]).toEqual([409, ENTRY_DECIDED_WORDS]);
        expect(h.db.rpcs()).toHaveLength(0);
    });
    it('an approve that lands between the read and the write wins: the money moved once, the member is told, no owed row is cleared here', async () => {
        const row = deposit();
        seed(row);
        h.db.beforeWrite = (call) => {
            if (call.table !== 'finance_reject_entry') return;
            h.db.beforeWrite = () => {};
            void h.db.client.rpc('finance_approve_entry', { p_entry_id: row.id, p_approver_id: OFFICER });
        };
        const got = await withdraw(row.id, { permissions: ['finance:deposit'] });
        expect([got.status, got.body.message]).toEqual([409, ENTRY_DECIDED_WORDS]);
        expect(rowOf(row.id)).toMatchObject({ status: 'confirmed', approved_by_user_id: OFFICER });
        expect(h.db.account(1)?.balance_cached).toBe(54_321);
        expect(h.resolves).toEqual([]);
    });
    it('an approve after the withdraw books nothing', async () => {
        const row = deposit();
        seed(row);
        await withdraw(row.id);
        expect(await approveLedgerEntry(ORG, OFFICER, String(row.id))).toBe(false);
        expect(h.db.account(1)?.balance_cached).toBe(50_000);
        // The approver is told whose act it was: they may have sent the money already.
        for (const action of ['finance:approve_entry', 'finance:reject_entry'] as const) {
            expect(await (financesActions[action] as (p: unknown) => Promise<unknown>)({ organizationId: ORG, userId: OFFICER, entryId: String(row.id), reason: 'x' })).toEqual({ applied: false, withdrawn: true });
        }
    });
});

describe('how the row reads afterwards', () => {
    it('withdrawn, naming no approver, its own words kept and the server\'s line dropped', async () => {
        const row = own();
        seed(row);
        await withdraw(row.id);
        const entry = await getLedgerEntry(ORG, String(row.id));
        expect(entry).toMatchObject({ withdrawnByMember: true, approvedByUserId: null, notes: 'Fuel' });
        expect(entry?.approvedBy).toBeUndefined();
        expect(entry && ledgerStatusWord(entry)).toBe('Withdrawn');
    });
    it('a deposit with no note still reads by its reference', async () => {
        const row = deposit();
        seed(row);
        await withdraw(row.id);
        const entry = await getLedgerEntry(ORG, String(row.id));
        expect(entry?.notes).toBeNull();
        expect(entry && ledgerEntryTitle(entry)).toBe('LYRA-8F2KQ');
    });
    it('the export says withdrawn, with no approver', async () => {
        const row = own();
        seed(row);
        await withdraw(row.id);
        const line = (await exportLedgerCsv(ORG, DESK, {})).split('\n').find((l) => l.includes(String(row.id))) ?? '';
        const cells = line.split(',').map((c) => c.replace(/^"|"$/g, ''));
        expect(cells[4]).toBe('withdrawn');
        expect(cells[8]).toBe(`U${MEMBER}`);
        expect(cells[9]).toBe('');
        expect(line).not.toMatch(/rejected/);
    });
    it.each([
        ['an officer\'s decline whose reason is the server\'s own words', own({ status: 'rejected', approved_by_user_id: OFFICER, notes: 'Fuel\n[rejected] Withdrawn by the member.' })],
        ['a waiting request whose note says so', own({ notes: 'x\n[rejected] Withdrawn by the member.' })],
        ['a claim an officer recorded for someone and turned down themselves', own({ status: 'rejected', created_by_user_id: OFFICER, approved_by_user_id: OFFICER })],
        ['a module\'s line its writer turned down', own({ status: 'rejected', approved_by_user_id: MEMBER, source: 'fleet', source_id: 'repair:1' })],
    ])('never told from text: %s', async (_l, row) => {
        seed(row);
        const entry = await getLedgerEntry(ORG, String(row.id));
        expect(entry?.withdrawnByMember).toBeUndefined();
        expect(entry?.notes).toBe(row.notes);
        expect(entry?.approvedByUserId).toBe(row.approved_by_user_id);
    });
});
