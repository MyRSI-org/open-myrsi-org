import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeGovDb, rowsWhere, type Row } from './fixtures/govClockDb';

// =============================================================================
// A Government refusal reaches the member as a 403 (or ONE 404) in words, never a 500
// =============================================================================
// The dispatcher renders only a RenderableDenial with its status, code and words; every other SecurityDenial answers 500
// with its message (api/services.ts). So the seat, author, revoke and apex refusals are RenderableDenials, and this
// drives them through the REAL dispatcher (api/services.ts → api/actions/government.ts → lib/db/government/*) over a
// row-store fake: only the session, the member lookup, the module switch, the Client check and the notices are stubbed.
// Each refusal leaves ONE audit record and writes nothing.

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const CLIENT_ROLE = 99;
const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/govClockDb').GovDb,
    user: null as Record<string, unknown> | null,
    ctx: null as Record<string, unknown> | null,
    audits: [] as Array<Record<string, unknown>>,
    users: {} as Record<number, Record<string, unknown>>,
    signals: [] as unknown[][],
    /** What reached the spine's resolve path. */
    resolves: [] as Array<Record<string, unknown>>,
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
    resolveNotifications: async (i: Record<string, unknown>) => { h.resolves.push(i); return 0; },
    createNotification: async () => null,
}));
vi.mock('../lib/db/users', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number) => h.users[id] ?? null,
}));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: async (...a: unknown[]) => { h.signals.push(a); },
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
const { fullPermissionMap } = await import('../api/services');
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { SEAT_POWER_WORDS, RAISE_MOTION_WORDS } = await import('../lib/db/government/seatAuthority');
const { REVOKE_REFUSED_WORDS, ORDER_GONE_WORDS } = await import('../lib/db/government/orders');
const { APEX_SEAT_WORDS, NOT_ELECTABLE_WORDS } = await import('../lib/db/government/internal');

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

const VIEW = ['gov:view', 'gov:participate'];
const ADMIN_PERMS = ['gov:view', 'gov:participate', 'gov:manage', 'gov:admin', 'gov:electoral_officer'];
const USERS: Record<number, Row> = {
    101: { id: 101, name: 'Senator', organizationId: ORG, roleId: 3, permissions: VIEW },
    102: { id: 102, name: 'Admin, no seat', organizationId: ORG, roleId: 2, permissions: ADMIN_PERMS },
    103: { id: 103, name: 'Minister', organizationId: ORG, roleId: 3, permissions: VIEW },
    104: { id: 104, name: 'Dispatcher', organizationId: ORG, roleId: 4, permissions: ['gov:view', 'gov:participate', 'gov:manage', 'gov:electoral_officer'] },
    107: { id: 107, name: 'Member', organizationId: ORG, roleId: 3, permissions: VIEW },
};
const POS = { senate: 1, ministry: 2, council: 3 };
const position = (id: number, over: Row): Row => ({
    id, organization_id: ORG, name: `Office ${id}`, icon: null, branch_id: null, fill_method: 'Elected', max_holders: 5,
    archived_at: null, permissions_granted: [], can_propose_legislation: false, can_vote_legislation: false,
    can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, term_length_days: null, ...over,
});
const seat = (id: number, positionId: number, userId: number): Row => ({
    id, organization_id: ORG, position_id: positionId, user_id: userId, started_at: iso(NOW - 30 * DAY), ended_at: null, term_ends_at: null,
});
const order = (id: string, over: Row = {}): Row => ({
    id, organization_id: ORG, title: `Order ${id}`, body: 'Body', status: 'active', issuer_user_id: 103, issuer_position_id: POS.ministry,
    effective_at: iso(NOW - DAY), expires_at: null, issued_at: iso(NOW - DAY), created_at: iso(NOW - DAY), ...over,
});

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
        government_positions: [
            position(POS.senate, { can_propose_legislation: true, can_vote_legislation: true }),
            position(POS.ministry, { can_issue_orders: true, fill_method: 'Appointed' }),
            // A Merit council seat that can vote (the widened apex): only gov:admin seats it, and no ballot fills it.
            position(POS.council, { fill_method: 'Merit', can_vote_legislation: true }),
        ],
        government_position_holders: [seat(1, POS.senate, 101), seat(2, POS.ministry, 103)],
        government_legislation: [
            { id: 10, organization_id: ORG, title: 'Bill 10', body: '', status: 'Draft', author_id: 101, sponsor_position_id: null },
            { id: 11, organization_id: ORG, title: 'Bill 11', body: '', status: 'Voting', author_id: 101, sponsor_position_id: null },
            // The Admin's own Draft (proposing is its author's alone, from a proposing seat).
            { id: 12, organization_id: ORG, title: 'Bill 12', body: '', status: 'Draft', author_id: 102, sponsor_position_id: null },
        ],
        government_legislation_votes: [],
        government_orders: [order('o-mine'), order('o-foreign', { organization_id: 'bbbbbbbb-0000-4000-8000-000000000002' })],
        government_elections: [],
        government_motions: [],
        users: Object.values(USERS).map((u) => ({ id: u.id, organization_id: ORG, role_id: u.roleId, deleted_at: null, name: u.name })),
        organization_bans: [],
    });
    h.users = Object.fromEntries(Object.entries(USERS).map(([k, u]) => [k, { ...u }]));
    h.audits = [];
    h.signals = [];
    cache.clear();
    perUserActionLimiter._reset();
});

const refusedIn = (res: ReturnType<typeof mockRes>, status: number, code: string, words: string) => {
    expect(res.statusCode, String(res.body?.message)).toBe(status);
    expect(res.body?.code).toBe(code);
    expect(res.body?.message).toBe(words);
    expect(res.body?.success).toBe(false);
};

describe('seat refusals are a 403 in words through the dispatcher', () => {
    it.each([
        ['propose a bill', 102, 'gov:propose_legislation', { legislationId: 12 }, SEAT_POWER_WORDS.propose],
        ['vote on a bill', 102, 'gov:cast_legislation_vote', { legislationId: 11, positionId: POS.senate, vote: 'for' }, SEAT_POWER_WORDS.vote],
        ['issue an order', 102, 'gov:create_order', { input: { issuerPositionId: POS.ministry, title: 'Curfew', body: 'Lights out.' } }, SEAT_POWER_WORDS.issue],
        ['call an election', 107, 'gov:create_election', { electionData: { title: 'Senate', positionId: POS.senate } }, SEAT_POWER_WORDS.call],
        ['raise a motion', 107, 'gov:create_motion', { motionData: { title: 'No' } }, RAISE_MOTION_WORDS],
    ] as const)('%s with no seat: 403 SEAT_REQUIRED, one audit, nothing written', async (_label, who, action, payload, words) => {
        refusedIn(await as(who, action, payload as Record<string, unknown>), 403, 'SEAT_REQUIRED', words);
        expect(h.audits.filter((a) => a.event === 'authz.permission_denied')).toHaveLength(1);
        expect(h.db.writes()).toEqual([]);
    });

    it('revoke by someone with no claim on the order: 403 REVOKE_REFUSED', async () => {
        refusedIn(await as(101, 'gov:revoke_order', { orderId: 'o-mine', reason: 'x' }), 403, 'REVOKE_REFUSED', REVOKE_REFUSED_WORDS);
        expect(h.audits.filter((a) => a.event === 'authz.ownership.denied')).toHaveLength(1);
        expect(h.db.writes()).toEqual([]);
    });

    it('editing another member\'s bill: 403 NOT_AUTHOR', async () => {
        refusedIn(await as(107, 'gov:update_legislation', { legislationId: 10, updates: { title: 'Hijack' } }), 403, 'NOT_AUTHOR', 'Only the author can edit this bill.');
        expect(rowsWhere(h.db, 'government_legislation', { id: 10 })[0].title).toBe('Bill 10');
    });

    it('another org\'s order is ONE 404 in words, for gov:admin too, and is never touched', async () => {
        refusedIn(await as(102, 'gov:revoke_order', { orderId: 'o-foreign', reason: 'x' }), 404, 'ORDER_GONE', ORDER_GONE_WORDS);
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-foreign' })[0].status).toBe('active');
        expect(h.db.writes()).toEqual([]);
    });

    // A draft is its author's alone, so revoking, editing or deleting another member's draft answers exactly what a missing
    // id answers: the same status, code and words, for gov:admin too. A different answer would say a draft is there.
    it.each([
        ['revoke', 'gov:revoke_order', { reason: 'x' }],
        ['edit', 'gov:update_order', { patch: { title: 'Hijack' } }],
        ['delete', 'gov:delete_order', {}],
    ] as const)('%s another member\'s draft: the same ONE 404 as a missing order, and the draft is never touched', async (_label, action, extra) => {
        h.db.tables.government_orders.push(order('o-draft', { status: 'draft', issued_at: null, issuer_user_id: 103 }));
        for (const who of [102, 107]) {
            const missing = await as(who, action, { orderId: 'o-none', ...extra });
            refusedIn(missing, 404, 'ORDER_GONE', ORDER_GONE_WORDS);
            const draft = await as(who, action, { orderId: 'o-draft', ...extra });
            refusedIn(draft, 404, 'ORDER_GONE', ORDER_GONE_WORDS);
            const { requestId: _a, ...draftBody } = draft.body ?? {};
            const { requestId: _b, ...missingBody } = missing.body ?? {};
            expect(draftBody).toEqual(missingBody);
        }
        expect(rowsWhere(h.db, 'government_orders', { id: 'o-draft' })[0]).toMatchObject({ status: 'draft', title: 'Order o-draft' });
        expect(h.db.writes()).toEqual([]);
    });

    it('calling an election for an abolished office: 409 OFFICE_ARCHIVED in words, for the electoral officer too, and none is written', async () => {
        h.db.tables.government_positions.push(position(9, { fill_method: 'Elected', archived_at: iso(NOW - DAY) }));
        refusedIn(await as(102, 'gov:create_election', { electionData: { title: 'Ghost', positionId: 9 } }), 409, 'OFFICE_ARCHIVED',
            'This office was abolished. Nobody can be seated in it.');
        expect(h.db.writes()).toEqual([]);
        // The same call for a live Elected office goes through: the refusal is the abolition, not the caller.
        rowsWhere(h.db, 'government_positions', { id: 9 })[0].archived_at = null;
        const res = await as(102, 'gov:create_election', { electionData: { title: 'Ghost', positionId: 9 } });
        expect(res.statusCode, String(res.body?.message)).toBe(200);
        expect(rowsWhere(h.db, 'government_elections', { position_id: 9 })).toHaveLength(1);
    });

    it('a Dispatcher seating a voting council seat: 403 APEX_OFFICE; calling an election for it: 403 NOT_ELECTABLE', async () => {
        refusedIn(await as(104, 'gov:appoint_holder', { positionId: POS.council, targetUserId: 104 }), 403, 'APEX_OFFICE', APEX_SEAT_WORDS);
        refusedIn(await as(104, 'gov:create_election', { electionData: { title: 'Council', positionId: POS.council } }), 403, 'NOT_ELECTABLE', NOT_ELECTABLE_WORDS);
        expect(h.db.writes()).toEqual([]);
    });

    it('the member in the seat is let through: the same dispatcher, the same action, a 200', async () => {
        const res = await as(101, 'gov:propose_legislation', { legislationId: 10 });
        expect(res.statusCode, String(res.body?.message)).toBe(200);
        expect(rowsWhere(h.db, 'government_legislation', { id: 10 })[0].status).toBe('Proposed');
    });
});

// A bill's author discards their own Draft, as an order's author deletes a draft order.
describe('gov:discard_legislation: the author’s own Draft, and nothing else', () => {
    const BILL_GONE = 'That bill is no longer available.';
    const NOT_DRAFT = 'Only a draft can be discarded. Once a bill is proposed it stays on the record.';

    it('sits on gov:view, as gov:delete_order does', () => {
        expect(fullPermissionMap['gov:discard_legislation']).toBe('gov:view');
    });

    it('the author discards their Draft: the row is gone and one signal with no id (a Draft never rides the staff topic)', async () => {
        const res = await as(101, 'gov:discard_legislation', { legislationId: 10 });
        expect(res.statusCode, String(res.body?.message)).toBe(200);
        expect(rowsWhere(h.db, 'government_legislation', { id: 10 })).toEqual([]);
        expect(rowsWhere(h.db, 'government_legislation', { id: 12 })).toHaveLength(1);
        expect(h.signals).toEqual([[ORG, 'government_update', { kind: 'bill' }]]);
    });

    it('another member’s Draft, a missing id, another org’s Draft or an id of the wrong type: the ONE 404, for gov:admin too, nothing deleted', async () => {
        h.db.tables.government_legislation.push({ id: 20, organization_id: 'bbbbbbbb-0000-4000-8000-000000000002', title: 'Foreign', body: '', status: 'Draft', author_id: 101, sponsor_position_id: null });
        for (const [who, id] of [[102, 10], [107, 10], [101, 12], [101, 999], [101, 20], [101, '10']] as const) {
            refusedIn(await as(who, 'gov:discard_legislation', { legislationId: id }), 404, 'BILL_GONE', BILL_GONE);
        }
        expect(h.db.writes()).toEqual([]);
        expect(h.signals).toEqual([]);
    });

    it('a bill no longer a Draft is 409 BILL_NOT_DRAFT, its author or not, and stays as it was', async () => {
        refusedIn(await as(101, 'gov:discard_legislation', { legislationId: 11 }), 409, 'BILL_NOT_DRAFT', NOT_DRAFT);
        refusedIn(await as(107, 'gov:discard_legislation', { legislationId: 11 }), 409, 'BILL_NOT_DRAFT', NOT_DRAFT);
        expect(rowsWhere(h.db, 'government_legislation', { id: 11 })[0].status).toBe('Voting');
        expect(h.db.writes()).toEqual([]);
    });

    it('the author and the Draft status ride the DELETE: a Draft proposed between the read and the delete is never deleted (409)', async () => {
        h.db.fail = (call) => {
            if (call.table === 'government_legislation' && call.verb === 'delete') rowsWhere(h.db, 'government_legislation', { id: 10 })[0].status = 'Proposed';
            return null;
        };
        refusedIn(await as(101, 'gov:discard_legislation', { legislationId: 10 }), 409, 'BILL_NOT_DRAFT', NOT_DRAFT);
        expect(rowsWhere(h.db, 'government_legislation', { id: 10 })).toHaveLength(1);
        expect(h.signals).toEqual([]);
    });

    it('a Draft that became another member’s between the read and the delete is never deleted: the ONE 404', async () => {
        h.db.fail = (call) => {
            if (call.table === 'government_legislation' && call.verb === 'delete') rowsWhere(h.db, 'government_legislation', { id: 10 })[0].author_id = 102;
            return null;
        };
        refusedIn(await as(101, 'gov:discard_legislation', { legislationId: 10 }), 404, 'BILL_GONE', BILL_GONE);
        const kept = rowsWhere(h.db, 'government_legislation', { id: 10 });
        expect(kept).toHaveLength(1);
        expect(kept[0]).toMatchObject({ status: 'Draft', author_id: 102 });
        expect(h.signals).toEqual([]);
    });
});

// A bill's author withdraws their own Proposed bill; it stays on the record as Withdrawn.
describe('gov:withdraw_legislation: the author’s own Proposed bill, and nothing else', () => {
    const BILL_GONE = 'That bill is no longer available.';
    const NOT_PROPOSED = 'Only a proposed bill can be withdrawn. Once its debate or vote has opened it stays with the chamber.';
    beforeEach(() => {
        h.resolves = [];
        h.db.tables.government_legislation.push(
            { id: 13, organization_id: ORG, title: 'Bill 13', body: '', status: 'Proposed', author_id: 101, sponsor_position_id: null },
            { id: 14, organization_id: ORG, title: 'Bill 14', body: '', status: 'Proposed', author_id: 103, sponsor_position_id: null },
            { id: 15, organization_id: ORG, title: 'Bill 15', body: '', status: 'Debate', author_id: 101, sponsor_position_id: null },
        );
    });

    it("sits on gov:view, as gov:discard_legislation does (the author is the db layer’s check)", () => {
        expect(fullPermissionMap['gov:withdraw_legislation']).toBe('gov:view');
    });

    it('the author withdraws their Proposed bill: Withdrawn, kept, its owed votes closed by the resolve path, one id-only signal', async () => {
        const res = await as(101, 'gov:withdraw_legislation', { legislationId: 13 });
        expect(res.statusCode, String(res.body?.message)).toBe(200);
        expect(rowsWhere(h.db, 'government_legislation', { id: 13 })[0]).toMatchObject({ status: 'Withdrawn', author_id: 101 });
        expect(rowsWhere(h.db, 'government_legislation', { id: 14 })[0].status).toBe('Proposed');
        expect(h.resolves).toEqual([expect.objectContaining({ organizationId: ORG, source: 'government', sourceId: 'bill:13', types: ['bill_vote_open'], scope: 'group' })]);
        expect(h.signals).toEqual([[ORG, 'government_update', { kind: 'bill', id: 13 }]]);
    });

    it('another member’s Proposed bill, a missing id, another org’s or an id of the wrong type: the ONE 404, for gov:admin too, nothing written', async () => {
        h.db.tables.government_legislation.push({ id: 21, organization_id: 'bbbbbbbb-0000-4000-8000-000000000002', title: 'Foreign', body: '', status: 'Proposed', author_id: 101, sponsor_position_id: null });
        for (const [who, id] of [[102, 13], [107, 13], [101, 14], [101, 999], [101, 21], [101, '13']] as const) {
            refusedIn(await as(who, 'gov:withdraw_legislation', { legislationId: id }), 404, 'BILL_GONE', BILL_GONE);
        }
        expect(h.db.writes()).toEqual([]);
        expect(h.signals).toEqual([]);
        expect(h.resolves).toEqual([]);
    });

    it('the author’s bill in any other status (a Draft, in Debate, in Voting) is 409 BILL_NOT_PROPOSED and stays as it was', async () => {
        for (const id of [10, 15, 11]) refusedIn(await as(101, 'gov:withdraw_legislation', { legislationId: id }), 409, 'BILL_NOT_PROPOSED', NOT_PROPOSED);
        expect(rowsWhere(h.db, 'government_legislation', { id: 15 })[0].status).toBe('Debate');
        expect(h.db.writes()).toEqual([]);
        expect(h.signals).toEqual([]);
    });

    it('the author and the Proposed status ride the UPDATE: a bill taken to debate between the read and the write is never withdrawn (409)', async () => {
        h.db.fail = (call) => {
            if (call.table === 'government_legislation' && call.verb === 'update') rowsWhere(h.db, 'government_legislation', { id: 13 })[0].status = 'Debate';
            return null;
        };
        refusedIn(await as(101, 'gov:withdraw_legislation', { legislationId: 13 }), 409, 'BILL_NOT_PROPOSED', NOT_PROPOSED);
        expect(rowsWhere(h.db, 'government_legislation', { id: 13 })[0].status).toBe('Debate');
        expect(h.signals).toEqual([]);
        expect(h.resolves).toEqual([]);
    });

    it('a bill that became another member’s between the read and the write is never withdrawn: the ONE 404', async () => {
        h.db.fail = (call) => {
            if (call.table === 'government_legislation' && call.verb === 'update') rowsWhere(h.db, 'government_legislation', { id: 13 })[0].author_id = 103;
            return null;
        };
        refusedIn(await as(101, 'gov:withdraw_legislation', { legislationId: 13 }), 404, 'BILL_GONE', BILL_GONE);
        expect(rowsWhere(h.db, 'government_legislation', { id: 13 })[0]).toMatchObject({ status: 'Proposed', author_id: 103 });
        expect(h.signals).toEqual([]);
    });
});

// The member who raised a motion withdraws it before voting opens, as an author does a Proposed bill.
describe('gov:withdraw_motion: the mover’s own Open motion, and nothing else', () => {
    const GONE = 'That is no longer available.';
    const NOT_OPEN = 'A motion can only be withdrawn before voting opens. This one has moved on.';
    const OTHER_ORG = 'bbbbbbbb-0000-4000-8000-000000000002';
    const motion = (id: number, over: Row = {}): Row => ({
        id, organization_id: ORG, title: `Motion ${id}`, status: 'Open', created_by_id: 101, restricted_to_position_ids: null,
        concluded_at: null, concluded_by: null, closes_at: null, flagged_at: null, ...over,
    });
    const one = (id: number) => rowsWhere(h.db, 'government_motions', { id })[0];
    beforeEach(() => {
        h.resolves = [];
        h.db.tables.government_motions = [
            motion(30), motion(31, { created_by_id: 103 }), motion(32, { status: 'Voting' }), motion(33, { status: 'Passed' }),
            motion(34, { status: 'Cancelled' }), motion(35, { status: 'Withdrawn' }), motion(36, { organization_id: OTHER_ORG }),
        ];
    });

    it('sits on gov:view (the mover is the db layer’s check); the officer’s cancel stays on gov:manage', () => {
        expect(fullPermissionMap['gov:withdraw_motion']).toBe('gov:view');
        expect(fullPermissionMap['gov:cancel_motion']).toBe('gov:manage');
    });

    it('the mover withdraws it with no seat and no gov:manage: Withdrawn, kept, signed, its owed votes closed, one id-only signal', async () => {
        h.db.tables.government_position_holders = [];
        const res = await as(101, 'gov:withdraw_motion', { motionId: 30 });
        expect(res.statusCode, String(res.body?.message)).toBe(200);
        expect(one(30)).toMatchObject({ status: 'Withdrawn', created_by_id: 101, concluded_by: 'user:101', concluded_at: expect.any(String) });
        expect(one(31).status).toBe('Open');
        expect(h.resolves).toEqual([expect.objectContaining({ organizationId: ORG, source: 'government', sourceId: 'motion:30', types: ['motion_vote_open'], scope: 'group' })]);
        expect(h.signals).toEqual([[ORG, 'government_update', { kind: 'motion', id: 30 }]]);
    });

    it('another member’s motion (at the vote included), a missing one, another org’s or an id of the wrong type: the ONE 404, for gov:admin too', async () => {
        for (const [who, id] of [[102, 30], [107, 30], [102, 32], [101, 31], [101, 999], [101, 36], [101, '30'], [101, [30]], [101, null]] as const) {
            refusedIn(await as(who, 'gov:withdraw_motion', { motionId: id }), 404, 'RECORD_GONE', GONE);
        }
        expect(h.db.writes()).toEqual([]);
        expect(h.signals).toEqual([]);
        expect(h.resolves).toEqual([]);
    });

    it('the mover is the session’s, never the payload’s', async () => {
        refusedIn(await as(107, 'gov:withdraw_motion', { motionId: 30, userId: 101 }), 404, 'RECORD_GONE', GONE);
        expect(one(30).status).toBe('Open');
    });

    it('a Client is refused by role id and a member without gov:view by the map', async () => {
        const mover = h.users[101];
        for (const over of [{ roleId: CLIENT_ROLE }, { permissions: [] }]) {
            h.users[101] = { ...mover, ...over };
            expect((await as(101, 'gov:withdraw_motion', { motionId: 30 })).statusCode, JSON.stringify(over)).toBe(403);
        }
        expect(one(30).status).toBe('Open');
        expect(h.db.writes()).toEqual([]);
    });

    it('the mover’s motion once voting opened, or settled, is 409 MOTION_NOT_OPEN and stays as it was', async () => {
        for (const id of [32, 33, 34, 35]) refusedIn(await as(101, 'gov:withdraw_motion', { motionId: id }), 409, 'MOTION_NOT_OPEN', NOT_OPEN);
        expect(one(32).status).toBe('Voting');
        expect(h.db.writes()).toEqual([]);
        expect(h.signals).toEqual([]);
    });

    it.each([
        ['a vote that opened', { status: 'Voting' }, 409, 'MOTION_NOT_OPEN', NOT_OPEN],
        ['another mover', { created_by_id: 103 }, 404, 'RECORD_GONE', GONE],
    ] as const)('the mover and the Open status ride the UPDATE: %s between the read and the write is never overtaken', async (_label, moved, status, code, words) => {
        h.db.fail = (call) => {
            if (call.table === 'government_motions' && call.verb === 'update') Object.assign(one(30), moved);
            return null;
        };
        refusedIn(await as(101, 'gov:withdraw_motion', { motionId: 30 }), status, code, words);
        expect(one(30)).toMatchObject(moved);
        expect(one(30).status).not.toBe('Withdrawn');
        expect(h.signals).toEqual([]);
        expect(h.resolves).toEqual([]);
    });
});
