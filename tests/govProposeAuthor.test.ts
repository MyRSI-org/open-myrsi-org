import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';

// =============================================================================
// Proposing a Draft is its AUTHOR's alone, from a live proposing seat.
// =============================================================================
// Driven through the REAL dispatcher (api/services.ts -> api/actions/government.ts -> lib/db/government/legislation.ts)
// over a row-store fake: only the session, the member lookup, the module switch, the Client check and the notices are
// stubbed. Another member's Draft is a 403 in words (NOT_AUTHOR); a missing or foreign bill ONE 404; a bill that is no
// longer a Draft a 409; an author with no proposing seat a 403 SEAT_REQUIRED. Every refusal writes nothing.

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const CLIENT_ROLE = 99;
const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    user: null as Record<string, unknown> | null,
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    users: {} as Record<number, Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: {
        from: (t: string) => h.db.client.from(t),
        rpc: async () => ({ data: null, error: { code: 'XX000', message: 'not modelled' } }),
        auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no session' } }) },
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/auth')>()),
    verifyToken: () => ({ userId: h.user?.id }),
    tokenIssuedAt: () => new Date(Date.now()),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined, sendPushToRoles: async () => undefined }));
vi.mock('../lib/db/notifications', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/notifications')>()),
    notify: async () => ({ recipientIds: [], notificationIds: [] }),
    resolveNotifications: async () => 0,
    createNotification: async () => null,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => h.users[id] ?? null,
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async () => undefined,
    isModuleOn: async () => true,
    getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' } }),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
}));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db')>()),
    resolveActingUser: async (u: any) => u,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    isGovernmentEnabled: async () => true,
    isModuleOn: async () => true,
    getOrgFeatures: async () => ({}),
    isClientCaller: async (_org: string, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
}));

const services = (await import('../api/services')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { SEAT_POWER_WORDS } = await import('../lib/db/government/seatAuthority');
const { PROPOSE_WORDS } = await import('../lib/db/government/legislation');

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

const VIEW = ['gov:view', 'gov:participate'];
const ADMIN_PERMS = ['gov:view', 'gov:participate', 'gov:manage', 'gov:admin', 'gov:electoral_officer'];
// 101 the author, in a proposing seat; 108 another member in a proposing seat; 102 an Admin with no seat; 109 an author
// whose only seat cannot propose.
const USERS: Record<number, Row> = {
    101: { id: 101, name: 'Senator (author)', organizationId: ORG, roleId: 3, permissions: VIEW },
    102: { id: 102, name: 'Admin, no seat', organizationId: ORG, roleId: 2, permissions: ADMIN_PERMS },
    108: { id: 108, name: 'Senator two', organizationId: ORG, roleId: 3, permissions: VIEW },
    109: { id: 109, name: 'Clerk', organizationId: ORG, roleId: 3, permissions: VIEW },
};
const POS = { senate: 1, clerk: 2 };
const position = (id: number, over: Row): Row => ({
    id, organization_id: ORG, name: `Office ${id}`, icon: null, branch_id: null, fill_method: 'Elected', max_holders: 5,
    archived_at: null, permissions_granted: [], can_propose_legislation: false, can_vote_legislation: false,
    can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, term_length_days: null, ...over,
});
const seat = (id: number, positionId: number, userId: number): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(NOW - 30 * DAY), ended_at: null, term_ends_at: null,
});
const bill = (id: number, over: Row): Row => ({ id, organization_id: ORG, title: `Bill ${id}`, body: '', status: 'Draft', author_id: 101, sponsor_position_id: null, ...over });

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> | undefined } = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.getHeader = () => undefined;
    return res;
}
async function as(userId: number, action: string, payload: Record<string, unknown> = {}) {
    const u = USERS[userId];
    h.user = { ...u, auth_user_id: `auth-${userId}`, role: 'Member', tokensValidFrom: null };
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'portal-owner', slug: 'org' };
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}

beforeEach(() => {
    h.db = makeGovDb({
        government_positions: [position(POS.senate, { can_propose_legislation: true, can_vote_legislation: true }), position(POS.clerk, {})],
        government_position_holders: [seat(1, POS.senate, 101), seat(2, POS.senate, 108), seat(3, POS.clerk, 109)],
        government_legislation: [
            bill(10, {}),                                             // 101's Draft
            bill(11, { status: 'Proposed' }),                         // 101's bill, already on the floor
            bill(12, { author_id: 109 }),                             // 109's Draft (no proposing seat)
            bill(13, { organization_id: 'bbbbbbbb-0000-4000-8000-000000000002', author_id: 108 }), // another org's
        ],
        government_legislation_votes: [],
        government_elections: [],
        government_motions: [],
        government_orders: [],
        users: Object.values(USERS).map((u) => ({ id: u.id, organization_id: ORG, role_id: u.roleId, deleted_at: null, name: u.name })),
        organization_bans: [],
    });
    h.users = Object.fromEntries(Object.entries(USERS).map(([k, u]) => [k, { ...u }]));
    h.audits = [];
    cache.clear();
    perUserActionLimiter._reset();
});

const refusedIn = (res: ReturnType<typeof mockRes>, status: number, code: string, words: string) => {
    expect(res.statusCode, String(res.body?.message)).toBe(status);
    expect(res.body?.code).toBe(code);
    expect(res.body?.message).toBe(words);
    expect(res.body?.success).toBe(false);
};
const status = (id: number) => rowsWhere(h.db, 'government_legislation', { id })[0]?.status;

describe('a Draft is proposed by its author alone (Kestrel 2026-10-08, veto 2), through the real dispatcher', () => {
    it('another member in a proposing seat is refused: 403 NOT_AUTHOR in words, one audit, nothing written', async () => {
        refusedIn(await as(108, 'gov:propose_legislation', { legislationId: 10 }), 403, 'NOT_AUTHOR', PROPOSE_WORDS.notAuthor);
        expect(h.audits.filter((a) => a.event === 'authz.ownership.denied')).toHaveLength(1);
        expect(h.db.writes()).toEqual([]);
        expect(status(10)).toBe('Draft');
    });

    it('gov:admin is no exception: another member\'s Draft is the author\'s to propose', async () => {
        refusedIn(await as(102, 'gov:propose_legislation', { legislationId: 10 }), 403, 'NOT_AUTHOR', PROPOSE_WORDS.notAuthor);
        expect(h.db.writes()).toEqual([]);
    });

    it('the author in a proposing seat puts it on the floor (200)', async () => {
        const res = await as(101, 'gov:propose_legislation', { legislationId: 10 });
        expect(res.statusCode, String(res.body?.message)).toBe(200);
        expect(status(10)).toBe('Proposed');
    });

    it('an author with no proposing seat is refused: 403 SEAT_REQUIRED, nothing written', async () => {
        refusedIn(await as(109, 'gov:propose_legislation', { legislationId: 12 }), 403, 'SEAT_REQUIRED', SEAT_POWER_WORDS.propose);
        expect(h.db.writes()).toEqual([]);
        expect(status(12)).toBe('Draft');
    });

    it('a missing bill and another org\'s are ONE 404 in words, the same answer', async () => {
        const missing = await as(108, 'gov:propose_legislation', { legislationId: 999 });
        const foreign = await as(108, 'gov:propose_legislation', { legislationId: 13 });
        refusedIn(missing, 404, 'BILL_GONE', PROPOSE_WORDS.gone);
        refusedIn(foreign, 404, 'BILL_GONE', PROPOSE_WORDS.gone);
        expect(h.db.writes()).toEqual([]);
        expect(rowsWhere(h.db, 'government_legislation', { id: 13 })[0].status).toBe('Draft');
    });

    it('a bill no longer a Draft says so: 409 BILL_NOT_DRAFT, nothing written', async () => {
        refusedIn(await as(101, 'gov:propose_legislation', { legislationId: 11 }), 409, 'BILL_NOT_DRAFT', PROPOSE_WORDS.notDraft);
        expect(h.db.writes()).toEqual([]);
    });

    it('the write itself carries the author: a Draft whose author changed in between is not proposed, and the answer says so', async () => {
        // A racer between the read and the write (modelled by the fake's `after`): the author moves; the guarded write misses,
        // and the caller hears the 409 in words, never a 200 that changed nothing.
        h.db.after = (call) => {
            if (call.table === 'government_legislation' && call.verb === 'select' && call.preds.some((p) => p.col === 'id' && p.val === 10)) {
                rowsWhere(h.db, 'government_legislation', { id: 10 })[0].author_id = 108;
            }
        };
        refusedIn(await as(101, 'gov:propose_legislation', { legislationId: 10 }), 409, 'BILL_NOT_DRAFT', PROPOSE_WORDS.notDraft);
        expect(status(10)).toBe('Draft');
    });

    it('a Draft proposed by a racer in between is a 409 in words, not a 200 (no "Bill proposed" for nothing)', async () => {
        h.db.after = (call) => {
            if (call.table === 'government_legislation' && call.verb === 'select' && call.preds.some((p) => p.col === 'id' && p.val === 10)) {
                rowsWhere(h.db, 'government_legislation', { id: 10 })[0].status = 'Proposed';
            }
        };
        refusedIn(await as(101, 'gov:propose_legislation', { legislationId: 10 }), 409, 'BILL_NOT_DRAFT', PROPOSE_WORDS.notDraft);
        expect(status(10)).toBe('Proposed');
    });
});

describe('a comment on a Draft is its author\'s alone (a Draft is the author\'s on every path), through the real dispatcher', () => {
    const comments = () => h.db.tables.government_legislation_comments ?? [];

    it('another member (gov:view) commenting on 101\'s Draft is ONE 404 in the record\'s words: nothing written', async () => {
        refusedIn(await as(108, 'gov:add_legislation_comment', { legislationId: 10, content: 'Saw your draft.' }), 404, 'BILL_GONE', PROPOSE_WORDS.gone);
        expect(comments()).toEqual([]);
        expect(h.db.writes()).toEqual([]);
    });

    it('gov:admin is no exception', async () => {
        refusedIn(await as(102, 'gov:add_legislation_comment', { legislationId: 10, content: 'Admin note.' }), 404, 'BILL_GONE', PROPOSE_WORDS.gone);
        expect(comments()).toEqual([]);
    });

    it('a missing bill, another org\'s, and another member\'s Draft answer the same: the Draft\'s existence is never confirmed', async () => {
        const draft = await as(108, 'gov:add_legislation_comment', { legislationId: 10, content: 'x' });
        const missing = await as(108, 'gov:add_legislation_comment', { legislationId: 999, content: 'x' });
        const foreign = await as(108, 'gov:add_legislation_comment', { legislationId: 13, content: 'x' });
        for (const res of [draft, missing, foreign]) refusedIn(res, 404, 'BILL_GONE', PROPOSE_WORDS.gone);
        expect(comments()).toEqual([]);
    });

    it('the author comments on their own Draft, and anyone comments on a bill on the floor (200, the row written)', async () => {
        const own = await as(101, 'gov:add_legislation_comment', { legislationId: 10, content: 'Note to self.' });
        expect(own.statusCode, String(own.body?.message)).toBe(200);
        const floor = await as(108, 'gov:add_legislation_comment', { legislationId: 11, content: 'On the floor.' });
        expect(floor.statusCode, String(floor.body?.message)).toBe(200);
        expect(comments().map((c) => [c.legislation_id, c.user_id, c.content])).toEqual([[10, 101, 'Note to self.'], [11, 108, 'On the floor.']]);
    });
});
