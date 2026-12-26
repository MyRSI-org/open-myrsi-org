// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';
import type { TreasuryDb, Row } from './fixtures/treasuryLedgerDb';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// Approving a withdrawal or a payout whose member is the approver is refused in words ("Someone else needs to approve a
// payout to you.") unless nobody else in the org holds finance:approve; a holders read that fails, or answers only in part,
// refuses too. Through the whole dispatcher (api/services.ts, dispatchAsMember), the real finance:approve_entry, the real
// approveLedgerEntry and the real usersHoldingPermission: the ledger rows live in the treasury fake, the roles, grants and
// members in the PostgREST fake. Only the dispatcher's own member reads, the notices and the push are stood in.
// =============================================================================

const ORG = '00000000-0000-4000-8000-000000000001';
const APPROVER = 4;
const OTHER = 5;
const PILOT = 10;
const MEMBER_ROLE = 2;
const TREASURER_ROLE = 3;

const h = vi.hoisted(() => ({
    treasury: null as unknown as TreasuryDb,
    holders: null as unknown as FakePostgrest,
    user: null as unknown,
    audits: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.holders = makeFakePostgrest();
    const route = (table: string) => (table.startsWith('treasury_') ? h.treasury.client : h.holders.supabase) as unknown as { from: (t: string) => unknown };
    return {
        ...(await importOriginal<object>()),
        supabase: {
            from: (table: string) => route(table).from(table),
            rpc: (...args: unknown[]) => (h.treasury.client as unknown as { rpc: (...a: unknown[]) => unknown }).rpc(...args),
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw Object.assign(new Error(message), { cause: error }); },
    };
});
vi.mock('../lib/db/notifications.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    createNotification: vi.fn(async () => null),
    resolveNotifications: vi.fn(async () => 1),
}));
vi.mock('../lib/push.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    sendPushToPermission: vi.fn(async () => undefined),
    sendPushToUsers: vi.fn(async () => undefined),
}));
// The dispatcher's own reads (tests/dispatchAsMemberParity.test.ts's stand-ins): a member of this org, nothing banned or locked.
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
    hasFeature: async () => true,
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async () => false,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 10, memberLimit: 20, graceUntil: null }),
    commsUnitLeadCovers: async () => false,
}));

const { makeTreasuryDb, ledgerRow } = await import('./fixtures/treasuryLedgerDb');
const { cache } = await import('../lib/cache');
const handler = (await import('../api/services')).default;
const { SELF_PAYOUT_WORDS, SELF_PAYOUT_UNREAD_WORDS, SELF_FINE_WORDS, SELF_FINE_UNREAD_WORDS } = await import('../lib/db/finances');

const entry = (over: Row): Row => ledgerRow({
    organization_id: ORG, account_id: 1, entry_type: 'payout', amount: -1_000, status: 'pending', category: 'payout',
    created_by_user_id: PILOT, ...over,
});

/** The org: Client (1), Member (2), Treasurer (3, holds finance:approve). `treasurers` are the members on role 3. */
function seed(treasurers: number[], entries: Row[]) {
    cache.clear();
    h.holders.reset();
    h.holders.children = { roles: 'role_id' };
    const members = [APPROVER, OTHER, PILOT];
    h.holders.tables = {
        permissions: [{ id: 1, name: 'finance:approve' }, { id: 2, name: 'finance:view' }],
        roles: [
            { id: 1, organization_id: ORG, name: 'Client', is_system: true },
            { id: MEMBER_ROLE, organization_id: ORG, name: 'Member', is_system: true },
            { id: TREASURER_ROLE, organization_id: ORG, name: 'Treasurer', is_system: false },
        ],
        role_permissions: [
            { role_id: TREASURER_ROLE, permission_id: 1, permission: { name: 'finance:approve' } },
            { role_id: MEMBER_ROLE, permission_id: 2, permission: { name: 'finance:view' } },
        ],
        users: members.map((id) => ({ id, organization_id: ORG, role_id: treasurers.includes(id) ? TREASURER_ROLE : MEMBER_ROLE, deleted_at: null })),
        office_grant_policy: [],
        organization_bans: [],
    };
    h.treasury = makeTreasuryDb({
        users: members.map((id) => ({ id, organization_id: ORG, name: `U${id}`, deleted_at: null })),
        treasury_accounts: [{ id: 1, organization_id: ORG, name: 'General', type: 'general', balance_cached: 50_000, is_active: true }],
        treasury_ledger_entries: entries,
    });
}

async function approveAs(userId: number, entryId: unknown, more: string[] = []) {
    h.user = { id: userId, organizationId: ORG, roleId: TREASURER_ROLE, role: 'Member', permissions: ['finance:approve', 'finance:view', ...more], tokensValidFrom: null, discordId: null, auth_user_id: null };
    const res = mockRes();
    await handler({ method: 'POST', headers: { cookie: 'myrsi_session=tok' }, body: { action: 'finance:approve_entry', payload: { entryId: String(entryId) } } } as never, res);
    return { status: res.statusCode as number, body: res.body as { message?: string } };
}

const statusOf = (id: unknown) => h.treasury.ledger().find((r) => r.id === id)?.status;

beforeEach(() => { h.audits = []; });

describe('A payout to the approver needs someone else', () => {
    it('a payout to yourself is refused in words while another member holds the approval, and nothing moves', async () => {
        const own = entry({ counterparty_user_id: APPROVER });
        seed([APPROVER, OTHER], [own]);
        const { status, body } = await approveAs(APPROVER, own.id);
        expect(status).toBe(403);
        expect(body.message).toBe(SELF_PAYOUT_WORDS);
        expect(body.message).toBe('Someone else needs to approve a payout to you.');
        expect(statusOf(own.id)).toBe('pending');
        expect(h.treasury.account(1)?.balance_cached).toBe(50_000);
        expect(h.treasury.rpcs()).toHaveLength(0);
        expect(h.audits.filter((a) => a.event === 'finance.approve.self_refused')).toHaveLength(1);
    });

    it('a withdrawal the approver filed (its member is them unless they name another) is refused the same way', async () => {
        const own = entry({ entry_type: 'withdrawal', category: 'operations', counterparty_user_id: APPROVER, counterparty_text: 'Shop', created_by_user_id: APPROVER });
        seed([APPROVER, OTHER], [own]);
        const { status, body } = await approveAs(APPROVER, own.id);
        expect(status).toBe(403);
        expect(body.message).toBe(SELF_PAYOUT_WORDS);
        expect(statusOf(own.id)).toBe('pending');
    });

    it('the other member approves it', async () => {
        const own = entry({ counterparty_user_id: APPROVER });
        seed([APPROVER, OTHER], [own]);
        const { status, body } = await approveAs(OTHER, own.id);
        expect(status).toBe(200);
        expect(body).toEqual({ success: true, data: { applied: true } });
        expect(statusOf(own.id)).toBe('confirmed');
    });

    it('with nobody else holding the approval, the approver may approve their own payout', async () => {
        const own = entry({ counterparty_user_id: APPROVER });
        seed([APPROVER], [own]);
        const { status, body } = await approveAs(APPROVER, own.id);
        expect(status).toBe(200);
        expect(body).toEqual({ success: true, data: { applied: true } });
        expect(statusOf(own.id)).toBe('confirmed');
        expect(h.treasury.account(1)?.balance_cached).toBe(49_000);
    });

    it('another holder under an active ban cannot approve, so they are not "someone else"', async () => {
        const own = entry({ counterparty_user_id: APPROVER });
        seed([APPROVER, OTHER], [own]);
        h.holders.tables.organization_bans = [{ organization_id: ORG, user_id: OTHER, lifted_at: null, expires_at: null }];
        expect((await approveAs(APPROVER, own.id)).body).toEqual({ success: true, data: { applied: true } });
    });

    it('a holders read that fails refuses, in words, never "nobody else"', async () => {
        const own = entry({ counterparty_user_id: APPROVER });
        seed([APPROVER], [own]);
        h.holders.failOn('users', 1, '57014');
        const { status, body } = await approveAs(APPROVER, own.id);
        expect(status).toBe(503);
        expect(body.message).toBe(SELF_PAYOUT_UNREAD_WORDS);
        expect(statusOf(own.id)).toBe('pending');
    });

    it('a payout to someone else, and a deposit naming the approver, are approved as before (no holders read)', async () => {
        const theirs = entry({ counterparty_user_id: PILOT });
        const deposit = entry({ entry_type: 'deposit', amount: 500, category: 'donation', counterparty_user_id: APPROVER });
        seed([APPROVER, OTHER], [theirs, deposit]);
        expect((await approveAs(APPROVER, theirs.id)).body).toEqual({ success: true, data: { applied: true } });
        expect((await approveAs(APPROVER, deposit.id)).body).toEqual({ success: true, data: { applied: true } });
        expect(h.holders.calls.filter((c) => c.table === 'roles')).toHaveLength(0);
    });
});

describe('the payment of a fine you owe needs someone else, the same way (lib/ownRecord.ts)', () => {
    const fine = (over: Row = {}) => entry({ entry_type: 'deposit', category: 'fine', amount: 1_000, counterparty_user_id: APPROVER, created_by_user_id: APPROVER, ...over });

    it('refused in its own words while another member holds the approval, and nothing moves; the other member confirms it', async () => {
        const own = fine();
        seed([APPROVER, OTHER], [own]);
        const { status, body } = await approveAs(APPROVER, own.id);
        expect(status).toBe(403);
        expect(body.message).toBe(SELF_FINE_WORDS);
        expect(statusOf(own.id)).toBe('pending');
        expect(h.treasury.rpcs()).toHaveLength(0);
        expect((await approveAs(OTHER, own.id)).status).toBe(200);
        expect(statusOf(own.id)).toBe('confirmed');
    });

    it('with nobody else holding the approval, they may; an admin may with others about', async () => {
        const alone = fine();
        seed([APPROVER], [alone]);
        expect((await approveAs(APPROVER, alone.id)).status).toBe(200);
        const admin = fine();
        seed([APPROVER, OTHER], [admin]);
        expect((await approveAs(APPROVER, admin.id, ['admin:config:roles'])).status).toBe(200);
        expect(statusOf(admin.id)).toBe('confirmed');
    });

    it('an admin still needs someone else for a payout to themselves', async () => {
        const own = entry({ counterparty_user_id: APPROVER });
        seed([APPROVER, OTHER], [own]);
        const { status, body } = await approveAs(APPROVER, own.id, ['admin:config:roles']);
        expect([status, body.message]).toEqual([403, SELF_PAYOUT_WORDS]);
    });

    it('a deposit of their own that is no fine, and another member\'s fine, are confirmed as ever', async () => {
        const [dues, theirs] = [fine({ category: 'dues' }), fine({ counterparty_user_id: PILOT })];
        seed([APPROVER, OTHER], [dues, theirs]);
        for (const e of [dues, theirs]) expect((await approveAs(APPROVER, e.id)).status).toBe(200);
    });

    it('a holders read that fails refuses in words', async () => {
        const own = fine();
        seed([APPROVER, OTHER], [own]);
        h.holders.failOn('users', 1, '57014');
        const { status, body } = await approveAs(APPROVER, own.id);
        expect(status).toBe(503);
        expect(body.message).toBe(SELF_FINE_UNREAD_WORDS);
        expect(statusOf(own.id)).toBe('pending');
    });
});
