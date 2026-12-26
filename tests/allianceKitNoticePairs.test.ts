// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The kit ask's owed row and its decision notice (an action row is written ONLY together with every path that resolves
// it)
// =============================================================================
// The REAL ask (lib/db/alliances/kit.ts), the REAL queue handlers (api/actions/warehouse.ts over lib/db/warehouse.ts), the
// REAL term and org-gone writers, on the two-org row store: ORG_B grants ORG_A kit on request. An ask is owed to ORG_B's
// warehouse managers (the ONE writer, lib/db/warehouseOwed.ts), in ORG_B only, and resolved there by every path: approve,
// deny, fulfil, the asker's withdrawal, the term dropped, the alliance ended, the asking org gone. A decision tells ORG_A's
// alliance:manage holders (alliance_kit_decided, fixed words), in ORG_A, never a member id the request does not carry.

vi.mock('../lib/supabaseServer.js', async () =>
    (await import('./fixtures/allianceKitWorld')).kitSupabaseMock((await import('./fixtures/allianceWorld')).supabaseServerMock()));
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    ...(await import('./fixtures/allianceWorld')).commonOverrides(),
    getOrgFeatures: (await import('./fixtures/allianceTermsWorld')).termFeatures,
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/db/permissionHolders', async (importOriginal) => {
    const w = await import('./fixtures/allianceWorld');
    return {
        ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
        usersHoldingPermission: w.holdersOf,
        userHoldsPermission: w.holdsPermission,
        liveMembersOnRoles: w.membersOnRoles,
    };
});
vi.mock('../lib/push.js', async (importOriginal) => {
    const k = await import('./fixtures/allianceKitWorld');
    return { ...(await importOriginal<typeof import('../lib/push.js')>()), sendPushToPermission: k.fakePushToPermission, sendPushToUsers: k.fakePushToUsers };
});
// The queue's handlers reach the warehouse writers through the barrel: the real ones.
vi.mock('../lib/db.js', async () => import('../lib/db/warehouse'));
vi.mock('../lib/crypto.js', () => ({
    encryptSecret: (v: string) => `enc:${v}`,
    decryptSecret: (v: string) => (v.startsWith('enc:') ? v.slice(4) : v),
    SENSITIVE_FIELDS: {},
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
// The era (logistics:start_era, the REAL handler): its SQL function's answer as 036 step 8 returns it. An ally's ask the
// era denied carries no member requester, so `requesters` never names it.
const era = vi.hoisted(() => ({ denied: [] as string[] }));
vi.mock('../lib/db/eras.js', () => ({
    startEra: async () => ({
        eraId: 1, number: 2, kitLines: 0, stockLines: 0, issuancesWiped: 0, listingsPaused: 0, holders: [],
        withdrawalsDenied: era.denied, requesters: [], unitAsksWiped: 0, unitAskers: [], supplyAsksClosed: 0, supplyOfferers: [],
    }),
    undoEra: async () => ({}),
}));

const { resetAllianceWorld, world, rowsOf, openOwed, owedTo, ORG_A, ORG_B, U } = await import('./fixtures/allianceWorld');
const { PAIR } = await import('./fixtures/allianceTermsWorld');
const { seedKit, kitWorld, KIT_TERM, STOCK } = await import('./fixtures/allianceKitWorld');
const kit = await import('../lib/db/alliances/kit');
const terms = await import('../lib/db/alliances/terms');
const alliances = await import('../lib/db/alliances');
const { allianceOrgGone } = await import('../lib/db/alliances/gone');
const { ALLIANCE_NOTICE_WORDS } = await import('../lib/db/alliances/notices');
const { warehouseActions } = await import('../api/actions/warehouse');
const { logisticsActions } = await import('../api/actions/logistics');
const wh = await import('../lib/db/warehouse');

const WH = 'warehouse';
const tag = (r: Record<string, unknown>) => `${r.organization_id === ORG_A ? 'A' : 'B'}:${String(r.resolved_by)}`;
const resolvedAs = (id: string) => [...new Set(rowsOf(WH, id).map(tag))];
const decided = () => rowsOf('alliance_kit_decided');
type Act = (p: Record<string, unknown>) => Promise<unknown>;
const act = (name: keyof typeof warehouseActions) => warehouseActions[name] as unknown as Act;

/** ORG_A's manager asks: owed to ORG_B's warehouse managers, in ORG_B only. Returns the request's id. */
async function asked(): Promise<string> {
    const { requestId } = await kit.requestKit(ORG_A, { partnerOrgId: ORG_B, stockId: STOCK.inScope, quantity: 5, reason: 'For the Pyro run' }, U.aSender);
    expect(owedTo(WH, requestId)).toEqual([`B:${U.bManager}`, `B:${U.bSigner2}`]);
    return requestId;
}

beforeEach(() => {
    resetAllianceWorld();
    seedKit();
    era.denied = [];
});

describe('the ask is owed to the GRANTOR\'s warehouse managers, from the one writer', () => {
    it('an action row per ORG_B manager, generic words, nothing owed or told in ORG_A', async () => {
        const id = await asked();
        expect(rowsOf(WH, id).every((r) => r.organization_id === ORG_B && r.kind === 'action' && r.category === 'work')).toBe(true);
        expect(rowsOf(WH, id).map((r) => [r.title, r.body])).toEqual([
            ['Withdrawal request', 'A stock withdrawal has been requested.'], ['Withdrawal request', 'A stock withdrawal has been requested.'],
        ]);
        expect(world.store.tables.notifications.filter((n) => n.organization_id === ORG_A)).toEqual([]);
    });
});

describe('every path that resolves it', () => {
    it.each([
        ['approve', 'warehouse:approve_withdrawal', { approvedQuantity: 5 }, 'approved'],
        ['deny', 'warehouse:deny_withdrawal', { denialReason: 'Needed here' }, 'denied'],
        ['fulfil (from pending)', 'warehouse:fulfil_withdrawal', {}, 'fulfilled'],
    ] as const)('%s resolves it in ORG_B, named to the decider, and tells ORG_A\'s alliance:manage holders, never user 0', async (_w, action, extra, outcome) => {
        const id = await asked();
        await act(action)({ organizationId: ORG_B, userId: U.bManager, requestId: id, ...extra });
        expect(openOwed(WH, id)).toEqual([]);
        expect(resolvedAs(id)).toEqual([`B:user:${U.bManager}`]);
        // The asking org: its manage holders (never the Client), in its own tenant, fixed words, the outcome in metadata.
        expect(decided().map((r) => `${r.organization_id === ORG_A ? 'A' : 'B'}:${r.user_id}`)).toEqual([`A:${U.aSender}`, `A:${U.aSigner}`]);
        expect(decided().every((r) => r.title === ALLIANCE_NOTICE_WORDS.alliance_kit_decided.title && r.body === ALLIANCE_NOTICE_WORDS.alliance_kit_decided.body && r.kind === 'fyi')).toBe(true);
        expect(world.notifies.find((n) => n.type === 'alliance_kit_decided')?.metadata).toEqual({ requestId: id, outcome });
        // Never a member of ORG_B by a null or 0 id: no member notice, no push to anyone named.
        expect(rowsOf('warehouse_request')).toEqual([]);
        expect(kitWorld.userPushes).toEqual([]);
        expect(world.notifies.flatMap((n) => (n.to as { users?: unknown[] }).users ?? []).filter((u) => !(typeof u === 'number' && u > 0))).toEqual([]);
    });

    it('approve then fulfil: ORG_B\'s own line moves, and ORG_A hears each decision once', async () => {
        const id = await asked();
        await act('warehouse:approve_withdrawal')({ organizationId: ORG_B, userId: U.bManager, requestId: id, approvedQuantity: 3, reason: 'Keeping two' });
        await act('warehouse:fulfil_withdrawal')({ organizationId: ORG_B, userId: U.bSigner2, requestId: id });
        expect(world.store.tables.warehouse_movements).toEqual([expect.objectContaining({ organization_id: ORG_B, stock_id: STOCK.inScope, delta: -3 })]);
        expect(world.notifies.filter((n) => n.type === 'alliance_kit_decided').map((n) => (n.metadata as { outcome: string }).outcome)).toEqual(['approved', 'fulfilled']);
        expect(kitWorld.userPushes).toEqual([]);
    });

    it('the asking org withdrawing it resolves it in ORG_B, system:withdrawn; nobody is told', async () => {
        const id = await asked();
        await kit.cancelKitRequest(ORG_A, id, U.aSender);
        expect(resolvedAs(id)).toEqual(['B:system:withdrawn']);
        expect(decided()).toEqual([]);
    });

    it('the grantor dropping the term withdraws the open ask and resolves it, named to the dropper', async () => {
        const id = await asked();
        await terms.dropTerm(ORG_B, KIT_TERM, U.bSigner);
        expect(world.store.tables.warehouse_requests[0].status).toBe('cancelled');
        expect(resolvedAs(id)).toEqual([`B:user:${U.bSigner}`]);
    });

    it('a drop landing while the ask is filed (after its checks, before its write) leaves nothing open: refused, withdrawn, resolved', async () => {
        kitWorld.onAskInsert = () => { Object.assign(world.store.tables.alliance_terms.find((r) => r.id === KIT_TERM)!, { state: 'dropped' }); };
        await expect(kit.requestKit(ORG_A, { partnerOrgId: ORG_B, stockId: STOCK.inScope, quantity: 5, reason: 'Late' }, U.aSender))
            .rejects.toMatchObject({ clientCode: 'TERM_NOT_IN_FORCE' });
        const [ask] = world.store.tables.warehouse_requests;
        expect(ask.status).toBe('cancelled');
        expect(rowsOf(WH, String(ask.id)).length).toBeGreaterThan(0);
        expect(openOwed(WH, String(ask.id))).toEqual([]);
        expect(resolvedAs(String(ask.id))).toEqual(['B:system:closed']);
    });

    // A closer or a decision landing AFTER the ask's insert committed and BEFORE its owed rows exist resolved nothing (there
    // was nothing yet); the ask's own read-back after its rows are written closes them, whatever moved it.
    const lateAsk = () => kit.requestKit(ORG_A, { partnerOrgId: ORG_B, stockId: STOCK.inScope, quantity: 5, reason: 'Late' }, U.aSender);
    const onlyAsk = () => world.store.tables.warehouse_requests[0];

    it('the grantor dropping the term between the ask\'s insert and its owed rows: refused, withdrawn, nothing left open', async () => {
        kitWorld.beforeOwe = () => terms.dropTerm(ORG_B, KIT_TERM, U.bSigner);
        await expect(lateAsk()).rejects.toMatchObject({ clientCode: 'TERM_NOT_IN_FORCE' });
        expect(onlyAsk().status).toBe('cancelled');
        expect(rowsOf(WH, String(onlyAsk().id)).length).toBeGreaterThan(0);
        expect(openOwed(WH, String(onlyAsk().id))).toEqual([]);
    });

    it('the alliance reclassified off Alliance in that window: refused, withdrawn, nothing left open', async () => {
        kitWorld.beforeOwe = () => alliances.updateAllianceType(PAIR, ORG_A, 'Neutral', U.aSigner);
        await expect(lateAsk()).rejects.toMatchObject({ clientCode: 'TERM_NOT_IN_FORCE' });
        expect(onlyAsk().status).toBe('cancelled');
        expect(rowsOf(WH, String(onlyAsk().id)).length).toBeGreaterThan(0);
        expect(openOwed(WH, String(onlyAsk().id))).toEqual([]);
    });

    it('the grantor denying the ask in that window: it stands denied, its owed rows closed', async () => {
        kitWorld.beforeOwe = () => act('warehouse:deny_withdrawal')({ organizationId: ORG_B, userId: U.bManager, requestId: onlyAsk().id, denialReason: 'No' });
        const { requestId } = await lateAsk();
        expect(onlyAsk().id).toBe(requestId);
        expect(onlyAsk().status).toBe('denied');
        expect(rowsOf(WH, requestId).length).toBeGreaterThan(0);
        expect(openOwed(WH, requestId)).toEqual([]);
    });

    it('the grantor approving the ask in that window: it stands approved, its owed rows closed', async () => {
        kitWorld.beforeOwe = () => act('warehouse:approve_withdrawal')({ organizationId: ORG_B, userId: U.bManager, requestId: onlyAsk().id, approvedQuantity: 5 });
        const { requestId } = await lateAsk();
        expect(onlyAsk().status).toBe('approved');
        expect(rowsOf(WH, requestId).length).toBeGreaterThan(0);
        expect(openOwed(WH, requestId)).toEqual([]);
    });

    it('the grantor fulfilling the ask and then dropping the term in that window: it stands fulfilled and is returned, nothing left open', async () => {
        kitWorld.beforeOwe = async () => {
            await act('warehouse:fulfil_withdrawal')({ organizationId: ORG_B, userId: U.bManager, requestId: onlyAsk().id });
            await terms.dropTerm(ORG_B, KIT_TERM, U.bSigner);
        };
        const { requestId } = await lateAsk();
        expect(onlyAsk().id).toBe(requestId);
        expect(onlyAsk().status).toBe('fulfilled');
        expect(world.store.tables.warehouse_movements.length).toBe(1);
        expect(openOwed(WH, requestId)).toEqual([]);
    });

    it('the asking org gone in that window: withdrawn, nothing left open', async () => {
        kitWorld.beforeOwe = () => allianceOrgGone(ORG_A);
        await lateAsk().catch(() => undefined);
        expect(onlyAsk().status).toBe('cancelled');
        expect(rowsOf(WH, String(onlyAsk().id)).length).toBeGreaterThan(0);
        expect(openOwed(WH, String(onlyAsk().id))).toEqual([]);
    });

    it('a decided ask is never touched by a later drop: fulfilled stays fulfilled, denied stays denied', async () => {
        const a = await asked();
        await act('warehouse:fulfil_withdrawal')({ organizationId: ORG_B, userId: U.bManager, requestId: a });
        const b = await asked();
        await act('warehouse:deny_withdrawal')({ organizationId: ORG_B, userId: U.bManager, requestId: b, denialReason: 'No' });
        await terms.dropTerm(ORG_B, KIT_TERM, U.bSigner);
        const status = (id: string) => world.store.tables.warehouse_requests.find((r) => r.id === id)?.status;
        expect([status(a), status(b)]).toEqual(['fulfilled', 'denied']);
    });

    it('the alliance ending (either side) withdraws it: named to the actor in ORG_B, else system:closed', async () => {
        const id = await asked();
        await alliances.updateAllianceType(PAIR, ORG_A, 'Neutral', U.aSigner);
        expect(world.store.tables.warehouse_requests[0].status).toBe('cancelled');
        expect(resolvedAs(id)).toEqual(['B:system:closed']);
    });

    it('the asking org gone withdraws it in ORG_B, system:closed', async () => {
        const id = await asked();
        await allianceOrgGone(ORG_A);
        expect(world.store.tables.warehouse_requests[0].status).toBe('cancelled');
        expect(resolvedAs(id)).toEqual(['B:system:closed']);
    });

    it('the grantor\'s era denying the open ask resolves it in ORG_B, system:era, and tells ORG_A\'s alliance:manage holders, denied', async () => {
        const id = await asked();
        const { id: own } = await wh.createWithdrawalRequest(ORG_B, U.bClaimer, { stockId: STOCK.inScope, requestedQuantity: 2, reasonCategory: 'other' });
        for (const r of world.store.tables.warehouse_requests) Object.assign(r, { status: 'denied', denial_reason: 'Era 2 began and the stock was reset.' });
        // Another tenant's ask, named by id, is never read: the asks are read in ORG_B's own queue.
        const foreign = '44444444-4444-4444-8444-444444444444';
        world.store.tables.warehouse_requests.push({ id: foreign, organization_id: ORG_A, requester_org_id: ORG_B, status: 'denied' });
        era.denied = [id, String(own), foreign];
        await (logisticsActions['logistics:start_era'] as unknown as Act)({ organizationId: ORG_B, userId: U.bManager, name: 'Wipe', phrase: 'START ERA 2', expected: {} });
        expect(openOwed(WH, id)).toEqual([]);
        expect(resolvedAs(id)).toEqual(['B:system:era']);
        // The ally's ask only (the member's own withdrawal is the member's notice), in ORG_A, the outcome denied.
        expect(decided().map((r) => `${r.organization_id === ORG_A ? 'A' : 'B'}:${r.user_id}`)).toEqual([`A:${U.aSender}`, `A:${U.aSigner}`]);
        expect(world.notifies.filter((n) => n.type === 'alliance_kit_decided').map((n) => n.metadata)).toEqual([{ requestId: id, outcome: 'denied' }]);
    });

    it('a decision on a member\'s own withdrawal is unchanged: the member is told, the asking-org notice never sent', async () => {
        const { id } = await wh.createWithdrawalRequest(ORG_B, U.bClaimer, { stockId: STOCK.inScope, requestedQuantity: 2, reasonCategory: 'other' });
        await act('warehouse:deny_withdrawal')({ organizationId: ORG_B, userId: U.bManager, requestId: id, denialReason: 'Not today' });
        expect(rowsOf('warehouse_request').map((r) => `${r.organization_id === ORG_B ? 'B' : 'A'}:${r.user_id}`)).toEqual([`B:${U.bClaimer}`]);
        expect(decided()).toEqual([]);
    });
});
