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
const { allianceOrgGone } = await import('../lib/db/alliances/gone');
const { ALLIANCE_NOTICE_WORDS } = await import('../lib/db/alliances/notices');
const { warehouseActions } = await import('../api/actions/warehouse');
const { logisticsActions } = await import('../api/actions/logistics');
const wh = await import('../lib/db/warehouse');
const decided = () => rowsOf('alliance_kit_decided');
type Act = (p: Record<string, unknown>) => Promise<unknown>;
const act = (name: keyof typeof warehouseActions) => warehouseActions[name] as unknown as Act;

beforeEach(() => {
    resetAllianceWorld();
    seedKit();
    era.denied = [];
});

describe('every path that resolves it', () => {
    const onlyAsk = () => world.store.tables.warehouse_requests[0];

    it('a decision on a member\'s own withdrawal is unchanged: the member is told, the asking-org notice never sent', async () => {
        const { id } = await wh.createWithdrawalRequest(ORG_B, U.bClaimer, { stockId: STOCK.inScope, requestedQuantity: 2, reasonCategory: 'other' });
        await act('warehouse:deny_withdrawal')({ organizationId: ORG_B, userId: U.bManager, requestId: id, denialReason: 'Not today' });
        expect(rowsOf('warehouse_request').map((r) => `${r.organization_id === ORG_B ? 'B' : 'A'}:${r.user_id}`)).toEqual([`B:${U.bClaimer}`]);
        expect(decided()).toEqual([]);
    });
});
