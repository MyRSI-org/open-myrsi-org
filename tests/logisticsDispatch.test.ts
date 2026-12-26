import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The logistics actions end to end through the REAL dispatcher (api/services.ts).
//   - every new action sits on its own permission: without it 403 and the writer never runs; with it the writer gets
//     the SERVER's org and caller (a forged org / caller in the payload never reaches it);
//   - a Client is refused the `logistics:` and `qm:` namespaces BY THE SYSTEM CLIENT ROLE ID, whatever the role holds;
//   - the era actions sit under the Logistics parent switch (OPTIONAL_FEATURE_NAMESPACES);
//   - The org-wide issuance and overdue lists need qm:manage; qm:view (a Member default) is refused.
//   - A decline resolves the managers' owed row ONLY when a row moved, and tells the requester (bell only).
//   - the retired actions are gone: no map entry, no handler.
// =============================================================================

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    modules: {} as Record<string, boolean>,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
    resolves: [] as any[],
    notifies: [] as any[],
    declineApplied: true,
    overdue: null as any,
    eraHolders: [] as number[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/notifications.js', () => ({
    notify: vi.fn(async (input: unknown) => { h.notifies.push(input); return { recipientIds: [], notificationIds: [] }; }),
    resolveNotifications: vi.fn(async (input: unknown) => { h.resolves.push(input); return 1; }),
    createNotification: vi.fn(async () => null),
}));
const spy = (name: string, result: unknown) => async (...args: unknown[]) => { h.calls.push([name, args]); return typeof result === 'function' ? (result as () => unknown)() : result; };
vi.mock('../lib/db/eras.js', () => ({
    startEra: spy('startEra', () => ({ eraId: 11, number: 2, kitLines: 0, stockLines: 0, issuancesWiped: 0, listingsPaused: 0, holders: h.eraHolders, withdrawalsDenied: [], requesters: [], unitAsksWiped: 0, unitAskers: [], supplyAsksClosed: 0, supplyOfferers: [] })),
    undoEra: spy('undoEra', () => ({ eraId: 11, number: 2, kitLines: 0, stockLines: 0, issuancesReopened: 0, holders: h.eraHolders })),
}));
vi.mock('../lib/db/stockLevels.js', () => ({
    setKitLevel: spy('setKitLevel', { placeId: 1, minLevel: 4 }),
    setStockLevel: spy('setStockLevel', { stockId: 60, minLevel: 4 }),
}));
// The suspension gates and the sanctionId answers (lib/db/sanctions.ts) are proved in their own tests
// (tests/suspensionGates.test.ts, tests/sanctionTrackerOneList.test.ts); here they pass.
vi.mock('../lib/db/sanctions.js', () => ({
    assertNotSuspended: async () => undefined, assertIssuanceNotSuspended: async () => undefined,
    assertListingReopenNotSuspended: async () => undefined, assertSanctionAnswerable: async () => ({ id: 'sanction-1' }),
    answerSanctionAction: async () => undefined, answerMatchingSanctions: async () => 0,
}));
vi.mock('../lib/db', () => ({
    // The harness's stand-in for the system Client ROLE ID check.
    isClientCaller: async (_o: any, u: any) => u?.role === 'Client',
    supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
    getFullOperationDetails: async () => null,
    isGovernmentEnabled: async () => false,
    isModuleOn: async (_oid: string, key: string) => h.modules[key] !== false,
    getOrgFeatures: async () => ({}),
    declineIssuance: spy('declineIssuance', () => (h.declineApplied ? { applied: true, issuedToUserId: 7 } : { applied: false })),
    chaseIssuance: spy('chaseIssuance', { applied: true, issuedToUserId: 7 }),
    listIssuances: spy('listIssuances', []),
    listOverdueIssuances: spy('listOverdueIssuances', () => h.overdue ?? { rows: [], total: 0 }),
    requestIssuance: spy('requestIssuance', { id: 31 }),
    fulfilWithdrawalRequest: spy('fulfilWithdrawalRequest', 'mv-1'),
    getWithdrawalRequester: spy('getWithdrawalRequester', { requestedByUserId: 7, quantity: 25 }),
    getQuartermasterOverview: spy('getQuartermasterOverview', { recentIssuances: [] }),
    setWarehouseStockNote: spy('setWarehouseStockNote', undefined),
    setWarehousePrice: spy('setWarehousePrice', undefined),
    linkWarehouseCommodity: spy('linkWarehouseCommodity', undefined),
    approveWithdrawalRequest: spy('approveWithdrawalRequest', { applied: true, requestedByUserId: 7, requested: 40, approved: 25 }),
    denyWithdrawalRequest: spy('denyWithdrawalRequest', { applied: true, requestedByUserId: 7, requested: 40, approved: 0 }),
    usersHoldingPermission: async () => ({ ids: [], saturated: false }),
}));

const services = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_NAMESPACES, OPTIONAL_FEATURE_NAMESPACES, perUserActionLimiter } = await import('../api/services');
const { CLIENT_DEFAULT_PERMS } = await import('../lib/clientRolePermissions');
const { MEMBER_DEFAULT_PERMS } = await import('../lib/db/seeder');
const { isNeverOfficeGrantable } = await import('../lib/officeGrants');
const { permissionSatisfied } = await import('../lib/permissionImplications');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const member = (permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role: 'Member', permissions, tokensValidFrom: null });
const client = (permissions: string[]) => ({ id: 5, auth_user_id: 'client-auth', organizationId: ORG, role: 'Client', permissions, tokensValidFrom: null });

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as any, res);
    return res;
}

/** Each new action, its permission, a well-formed payload, and the writer it reaches. */
const CASES: ReadonlyArray<readonly [string, string, Record<string, unknown>, string]> = [
    ['logistics:start_era', 'admin:data:era', { name: 'Wipe', phrase: 'START ERA 2', expected: {} }, 'startEra'],
    ['logistics:undo_era', 'admin:data:era', { eraId: 11, phrase: 'UNDO ERA 2' }, 'undoEra'],
    ['qm:decline_issuance', 'qm:manage', { issuanceId: 31, reason: 'Not for this op' }, 'declineIssuance'],
    ['qm:chase_issuance', 'qm:manage', { issuanceId: 31 }, 'chaseIssuance'],
    ['qm:set_level', 'qm:manage', { placeId: 1, catalogId: 500, minLevel: 4 }, 'setKitLevel'],
    ['warehouse:set_level', 'warehouse:manage', { stockId: 60, minLevel: 4 }, 'setStockLevel'],
    ['warehouse:set_note', 'warehouse:manage', { stockId: 60, notes: 'Bay 3' }, 'setWarehouseStockNote'],
    ['warehouse:set_price', 'warehouse:admin', { catalogId: 50, price: 1200 }, 'setWarehousePrice'],
    ['warehouse:link_commodity', 'warehouse:admin', { catalogId: 50, platformCommodityId: 9 }, 'linkWarehouseCommodity'],
];

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member([]);
    h.modules = {};
    h.audits = [];
    h.calls = [];
    h.resolves = [];
    h.notifies = [];
    h.declineApplied = true;
    h.overdue = null;
    h.eraHolders = [];
    perUserActionLimiter._reset();
});

describe('the map', () => {
    it.each(CASES)('%s sits on %s', (action, permission) => {
        expect(fullPermissionMap[action]).toBe(permission);
    });

    it('the era permission: never a Client default, never office-grantable', () => {
        expect(CLIENT_DEFAULT_PERMS).not.toContain('admin:data:era');
        expect(isNeverOfficeGrantable('admin:data:era')).toBe(true);
    });

    it('the retired actions are gone (the stores reset, the four warehouse place aliases, the board and the threshold card)', () => {
        for (const a of ['admin:db:reset_quartermaster', 'warehouse:list_locations', 'warehouse:create_location', 'warehouse:update_location',
            'warehouse:delete_location', 'qm:list_member_records', 'qm:list_low_stock']) {
            expect(fullPermissionMap[a], a).toBeUndefined();
        }
    });

    it('`logistics:` is Client-denied and gated on the Logistics parent switch; `qm:` is Client-denied', () => {
        expect(CLIENT_DENIED_NAMESPACES).toEqual(expect.arrayContaining(['logistics:', 'qm:']));
        expect(OPTIONAL_FEATURE_NAMESPACES['logistics:']).toMatchObject({ feature: 'logistics', source: 'features' });
    });
});

describe('the permission gate', () => {
    it.each(CASES)('%s: 403 without %s, and the writer never runs', async (action, _permission, payload) => {
        h.user = member(['qm:view', 'warehouse:view', 'org:places:view']);
        const res = await dispatch(action, payload);
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it.each(CASES)('%s: with %s the writer runs once, with the server\'s org and caller', async (action, permission, payload, writer) => {
        h.user = member([permission]);
        const res = await dispatch(action, { ...payload, organizationId: 'forged-org', userId: 999 });
        expect(res.statusCode).toBe(200);
        expect(h.calls.map(([n]) => n)).toEqual([writer]);
        const args = h.calls[0][1];
        expect(args[0]).toBe(ORG);
        if (!['setWarehouseStockNote', 'setWarehousePrice', 'linkWarehouseCommodity', 'chaseIssuance'].includes(writer)) expect(args[1]).toBe(6);
        expect(JSON.stringify(args)).not.toContain('forged-org');
        expect(JSON.stringify(args)).not.toContain('999');
    });

    it('a stock note is refused to the Client role by id, whatever its role holds', async () => {
        h.user = client(['warehouse:view', 'warehouse:manage']);
        const res = await dispatch('warehouse:set_note', { stockId: 60, notes: 'Bay 3' });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });

    it('The org-wide issuance and overdue lists need qm:manage; a Member\'s qm:view is refused', async () => {
        expect(MEMBER_DEFAULT_PERMS).toContain('qm:view');
        expect(permissionSatisfied(MEMBER_DEFAULT_PERMS, 'qm:manage')).toBe(false);
        h.user = member([...MEMBER_DEFAULT_PERMS]);
        for (const action of ['qm:list_issuances', 'qm:list_overdue']) {
            expect((await dispatch(action, {})).statusCode, action).toBe(403);
        }
        h.user = member(['qm:manage']);
        for (const action of ['qm:list_issuances', 'qm:list_overdue']) {
            expect((await dispatch(action, {})).statusCode, action).toBe(200);
        }
        expect(h.calls.map(([n]) => n)).toEqual(['listIssuances', 'listOverdueIssuances']);
    });

    it('The overview\'s latest issuances ride only for qm:manage', async () => {
        h.user = member(['qm:view']);
        await dispatch('qm:get_overview', {});
        h.user = member(['qm:view', 'qm:manage']);
        await dispatch('qm:get_overview', {});
        expect(h.calls.map(([, args]) => args[1])).toEqual([{ withRecent: false }, { withRecent: true }]);
    });
});

describe('the Client belt — the system Client ROLE ID, whatever the role holds', () => {
    it('a Client holding every permission is refused every new action, one audit line each, no writer', async () => {
        h.user = client(['admin:data:era', 'qm:manage', 'qm:view', 'warehouse:manage', 'warehouse:admin']);
        for (const [action, , payload] of CASES.filter(([a]) => a.startsWith('logistics:') || a.startsWith('qm:'))) {
            const res = await dispatch(action, payload);
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
        expect(h.audits.filter((a) => a.event === 'authz.client_namespace.denied')).toHaveLength(5);
    });
});

describe('the Logistics parent switch gates the era actions', () => {
    it('Logistics off: refused before the writer', async () => {
        h.user = member(['admin:data:era']);
        h.modules = { logistics: false };
        const res = await dispatch('logistics:start_era', { name: 'Wipe', phrase: 'START ERA 2', expected: {} });
        expect(res.statusCode).toBe(403);
        expect(h.calls).toEqual([]);
    });
});

describe('The era notices to kit holders open their Q-Record', () => {
    it('start and undo each tell the holders with a link to quartermaster-record (a member without qm:view can open it)', async () => {
        h.user = member(['admin:data:era']);
        h.eraHolders = [7];
        await dispatch('logistics:start_era', { name: 'Wipe', phrase: 'START ERA 2', expected: {} });
        await dispatch('logistics:undo_era', { eraId: 11, phrase: 'UNDO ERA 2' });
        const kit = h.notifies.filter((n) => n.to?.users?.includes(7));
        expect(kit.map((n) => [n.title, n.link])).toEqual([['Kit closed by the wipe', 'quartermaster-record'], ['Kit is back on your record', 'quartermaster-record']]);
    });
});

describe('A decline resolves the owed row only when a row moved, and tells the requester (bell only)', () => {
    it('applied: one group resolve on qm:<id> by the decliner, and one FYI to the requester, no push', async () => {
        h.user = member(['qm:manage']);
        const res = await dispatch('qm:decline_issuance', { issuanceId: 31, reason: '  Not for this op  ' });
        expect(res.body.data).toEqual({ applied: true });
        expect(h.calls[0]).toEqual(['declineIssuance', [ORG, 6, 31, 'Not for this op']]);
        expect(h.resolves).toEqual([expect.objectContaining({ organizationId: ORG, source: 'qm', sourceId: '31', scope: 'group', resolvedBy: { by: 'user', userId: 6 } })]);
        // The notice opens the member's own Q-Record, where the reason is (a member may hold no qm:view).
        expect(h.notifies).toEqual([expect.objectContaining({ to: { users: [7] }, kind: 'fyi', push: false, body: 'Your kit request was declined. Open it to read why.', link: 'quartermaster-record' })]);
        expect(JSON.stringify(h.notifies)).not.toContain('Not for this op');
    });

    it('nothing moved (a second decline, a fulfilled or foreign id): nothing resolved, nobody told', async () => {
        h.user = member(['qm:manage']);
        h.declineApplied = false;
        const res = await dispatch('qm:decline_issuance', { issuanceId: 31, reason: 'x' });
        expect(res.body.data).toEqual({ applied: false });
        expect(h.resolves).toEqual([]);
        expect(h.notifies).toEqual([]);
    });

    it('no reason: refused in words before the writer', async () => {
        h.user = member(['qm:manage']);
        const res = await dispatch('qm:decline_issuance', { issuanceId: 31, reason: '   ' });
        expect(res.statusCode).not.toBe(200);
        expect(JSON.stringify(res.body)).toContain('Say why the request is declined.');
        expect(h.calls).toEqual([]);
    });
});

describe('the review', () => {
    it('06: a fulfil resolves the managers\' owed rows (a pending request fulfilled directly never leaves them open)', async () => {
        h.user = member(['warehouse:manage']);
        expect((await dispatch('warehouse:fulfil_withdrawal', { requestId: 'wr-1' })).statusCode).toBe(200);
        expect(h.resolves).toEqual([{ organizationId: ORG, source: 'warehouse', sourceId: 'wr-1', resolvedBy: { by: 'user', userId: 6 }, scope: 'group' }]);
    });

    it('07: a member asks for kit for themselves only; naming another member needs qm:manage', async () => {
        h.user = member(['qm:request']);
        const refused = await dispatch('qm:request_issuance', { inventoryId: 80, quantity: 1, issuedToUserId: 99 });
        expect(refused.statusCode, JSON.stringify(refused.body)).toBe(403);
        expect(refused.body.code).toBe('KIT_FOR_SELF');
        expect(refused.body.message).toBe('You can ask for kit for yourself only.');
        expect(h.calls).toEqual([]);
        expect((await dispatch('qm:request_issuance', { inventoryId: 80, quantity: 1 })).statusCode).toBe(200);
        expect((await dispatch('qm:request_issuance', { inventoryId: 80, quantity: 1, issuedToUserId: 6 })).statusCode).toBe(200);
        h.user = member(['qm:request', 'qm:manage']);
        expect((await dispatch('qm:request_issuance', { inventoryId: 80, quantity: 1, issuedToUserId: 99 })).statusCode).toBe(200);
        expect(h.calls.map(([n, args]) => [n, (args[2] as { issuedToUserId?: number }).issuedToUserId])).toEqual([
            ['requestIssuance', undefined], ['requestIssuance', 6], ['requestIssuance', 99],
        ]);
    });

    it('The overdue list withholds an operation the quartermaster may not see', async () => {
        h.user = member(['qm:manage']);
        h.overdue = { rows: [{ id: 31, operationId: '33333333-3333-4333-8333-333333333333', issuedToUserId: 7 }], total: 1 };
        const res = await dispatch('qm:list_overdue', {});
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(res.body.data.rows[0]).toMatchObject({ id: 31, operationId: null, operationWithheld: true });
        expect(JSON.stringify(res.body)).not.toContain('33333333-3333-4333-8333-333333333333');
    });
});

describe('Every withdrawal decision tells the requester (bell only, generic)', () => {
    it('a part approval resolves the owed row and says "in part"; a denial says denied', async () => {
        h.user = member(['warehouse:manage']);
        await dispatch('warehouse:approve_withdrawal', { requestId: 'wr-1', approvedQuantity: 25, reason: 'Keeping some' });
        expect(h.calls[0]).toEqual(['approveWithdrawalRequest', [ORG, 'wr-1', 6, { approvedQuantity: 25, reason: 'Keeping some' }]]);
        await dispatch('warehouse:deny_withdrawal', { requestId: 'wr-1', denialReason: 'No' });
        expect(h.resolves).toHaveLength(2);
        expect(h.notifies.map((n) => [n.title, n.push])).toEqual([['Withdrawal approved in part', false], ['Withdrawal denied', false]]);
        expect(JSON.stringify(h.notifies)).not.toContain('Keeping some');
    });
});
