import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Switching Marketplace off, or its Client sub-toggle, stops new activity and never strands a contract under
// way. Through the REAL dispatcher (api/services.ts).
//   - Marketplace off: every act on a live contract (MARKETPLACE_LIVE_WORK_ACTIONS) reaches its writer; every other
//     marketplace action, the org's new ones included, is 403 in words and its writer never runs;
//   - the Client sub-toggle off: a Client finishes a live contract the same way, and is refused everything else;
//   - an exempt act still passes the permission map (a member without marketplace:contract is refused).
// The writers are spies: whether a contract is live, and the caller one of its sides, is the writers' (lib/db/marketplace.ts,
// tests/marketplaceOrgParty.test.ts). This suite pins the gate.
// =============================================================================

const CLIENT_ROLE = 101;
const MEMBER_ROLE = 102;

const h = vi.hoisted(() => ({
    ctx: null as unknown,
    user: null as null | { id: number; roleId: number; role: string; permissions: string[] },
    modules: {} as Record<string, boolean>,
    features: {} as Record<string, unknown>,
    calls: [] as string[],
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/push', async (o) => ({ ...(await o<Record<string, unknown>>()), sendPushToUsers: async () => undefined }));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/sanctions', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    assertNotSuspended: async () => undefined,
    assertListingReopenNotSuspended: async () => undefined,
}));
vi.mock('../lib/db/marketplace/orgListings', () => ({
    createOrgListing: async () => { h.calls.push('createOrgListing'); return { id: 'lst-org' }; },
    updateOrgListing: async () => { h.calls.push('updateOrgListing'); },
}));
// The reports and the desk (lib/db/marketplace/moderation.ts, imported directly by the handlers). The
// reads, as spies (their rules: marketplaceCrossOrgReads, marketplaceTraderRecord).
vi.mock('../lib/db/marketplace/reads/shelf', () => ({ readShelf: async () => { h.calls.push('readShelf'); return { rows: [], next: null }; } }));
vi.mock('../lib/db/marketplace/reads/listing', () => ({ readListing: async () => { h.calls.push('readListing'); return null; } }));
vi.mock('../lib/db/marketplace/reads/traderRecord', () => ({ readTraderRecord: async () => { h.calls.push('readTraderRecord'); return null; } }));
vi.mock('../lib/db/marketplace/reads/contracts', () => ({ readContracts: async () => { h.calls.push('readContracts'); return null; } }));
vi.mock('../lib/db/marketplace/reads/contractPage', () => ({ readContractPage: async () => { h.calls.push('readContractPage'); return null; } }));
vi.mock('../lib/db/marketplace/reads/thread', () => ({ readThread: async () => { h.calls.push('readThread'); return null; } }));
vi.mock('../lib/db/marketplace/reads/orgTrades', () => ({ readOrgTrades: async () => { h.calls.push('readOrgTrades'); return null; } }));
// The viewer's own listings, a spy (its rules; marketplaceCrossOrgReads).
vi.mock('../lib/db/marketplace/reads/myListings', () => ({ readMyListings: async () => { h.calls.push('readMyListings'); return { rows: [], more: false }; } }));
// The conversation's writer, a spy (its rules: marketplacePostMessage).
vi.mock('../lib/db/marketplace/thread', () => ({ postMessage: async () => { h.calls.push('postMessage'); return null; } }));
vi.mock('../lib/db/marketplace/moderation', () => {
    const spy = (name: string, result: unknown = null) => async () => { h.calls.push(name); return result; };
    return {
        reportListing: spy('reportListing', { reportId: 1, desk: 'org' }),
        reportContract: spy('reportContract', { reportId: 1, desk: 'org' }),
        myReports: spy('myReports', { reports: [], next: null }),
        reportDesk: spy('reportDesk', { reports: [], next: null }),
        putUnderReview: spy('putUnderReview'),
        decideReport: spy('decideReport'),
        reportContractView: spy('reportContractView'),
    };
});
vi.mock('../lib/db', () => {
    const spy = (name: string, result: unknown = null) => async () => { h.calls.push(name); return result; };
    return {
        // The harness's stand-in for the system Client ROLE ID check (the real one: tests/marketplaceClientGate.test.ts).
        isClientCaller: async (_o: unknown, u: { roleId?: number } | null) => u?.roleId === CLIENT_ROLE,
        supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: unknown) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        getFullOperationDetails: async () => null,
        isGovernmentEnabled: async () => false,
        isModuleOn: async (_o: string, key: string) => h.modules[key] !== false,
        getOrgFeatures: async () => h.features,
        // every writer and reader the marketplace handlers reach, as spies
        getMarketplaceCategories: spy('getMarketplaceCategories', []),
        createMarketplaceListing: spy('createMarketplaceListing', { id: 'lst-1' }),
        updateMarketplaceListing: spy('updateMarketplaceListing'),
        deleteMarketplaceListing: spy('deleteMarketplaceListing'),
        proposeMarketplaceContract: spy('proposeMarketplaceContract', { id: 'c-1' }),
        toggleContractMilestone: spy('toggleContractMilestone'),
        deleteContractMilestone: spy('deleteContractMilestone'),
        acceptMarketplaceContract: spy('acceptMarketplaceContract'),
        confirmContractReceived: spy('confirmContractReceived'),
        // The stage acts.
        deliverContractStage: spy('deliverContractStage'),
        receiveContractStage: spy('receiveContractStage'),
        retryStageMoney: spy('retryStageMoney'),
        cancelMarketplaceContract: spy('cancelMarketplaceContract'),
        rateMarketplaceContract: spy('rateMarketplaceContract'),
        createMarketplaceReport: spy('createMarketplaceReport'),
    };
});

const services = (await import('../api/services')).default;
const { MARKETPLACE_LIVE_WORK_ACTIONS, OPTIONAL_FEATURE_NAMESPACES, CLIENT_DENIED_ACTIONS, perUserActionLimiter } = await import('../api/services');
const { marketplaceActions } = await import('../api/actions/marketplace');
const { CLIENT_DEFAULT_PERMS } = await import('../lib/clientRolePermissions');

const ORG = '11111111-1111-4111-8111-111111111111';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const EVERY_MARKETPLACE_PERM = ['marketplace:view', 'marketplace:list', 'marketplace:contract', 'marketplace:admin', 'marketplace:sell_as_org'];
const member = (permissions = EVERY_MARKETPLACE_PERM) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, roleId: MEMBER_ROLE, role: 'Member', permissions, tokensValidFrom: null });
const client = () => ({ id: 5, auth_user_id: 'client-auth', organizationId: ORG, roleId: CLIENT_ROLE, role: 'Client', permissions: [...CLIENT_DEFAULT_PERMS], tokensValidFrom: null });

// One payload every handler can read (the writers are spies; the ids are well formed).
const PAYLOAD = {
    contractId: '22222222-2222-4222-8222-222222222222', listingId: '33333333-3333-4333-8333-333333333333', milestoneId: 4,
    stars: 5, feedback: null, reason: 'Changed our plans.', targetUserId: 7, reasonCategory: 'spam',
    kind: 'item', listingType: 'sell', title: 'Hull plating', visibility: 'internal', quantity: 1,
    reportId: 7, decision: 'leave_up', words: 'Left up: the listing is fine.',
};

function mockRes() {
    const res: { statusCode: number; body: { message?: string } | undefined; headers: Record<string, unknown>; [k: string]: unknown } = { statusCode: 200, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: { message?: string }) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
async function dispatch(action: string) {
    h.calls = [];
    perUserActionLimiter._reset();
    const res = mockRes();
    // trader_record names exactly one trader: the listing's seller here, never the contract's other side as well.
    const payload = action === 'marketplace:trader_record' ? { ...PAYLOAD, contractId: undefined } : { ...PAYLOAD };
    await services({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return { status: res.statusCode, message: res.body?.message, reached: h.calls.length > 0 };
}

const ALL = Object.keys(marketplaceActions);
const LIVE = new Set(MARKETPLACE_LIVE_WORK_ACTIONS);
const STARTERS = ALL.filter(a => !LIVE.has(a));
// The desk is live work, but never a Client's (CLIENT_DENIED_ACTIONS, above the switch): a Client finishes the rest.
const CLIENT_LIVE = MARKETPLACE_LIVE_WORK_ACTIONS.filter(a => !CLIENT_DENIED_ACTIONS.has(a));

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member();
    h.modules = {};
    h.features = { marketplace: { enabled: true } };
});

describe('the exempt list is the live work, and nothing else', () => {
    it('is exactly the acts that finish a contract under way (each later slice adds its own)', () => {
        expect([...MARKETPLACE_LIVE_WORK_ACTIONS].sort()).toEqual([
            'marketplace:cancel_contract', 'marketplace:confirm_received', 'marketplace:deliver_stage',
            'marketplace:rate_contract', 'marketplace:receive_stage', 'marketplace:retry_stage_money', 'marketplace:toggle_milestone',
            // The reporter's own reports, and the desk finishing the reports already filed.
            'marketplace:decide_report', 'marketplace:my_reports', 'marketplace:put_under_review',
            'marketplace:report_contract_view', 'marketplace:report_desk',
            // A party reads its contracts, a contract and its conversation.
            'marketplace:contract_page', 'marketplace:contracts', 'marketplace:thread',
            // A party writes on that conversation.
            'marketplace:post_message',
        ].sort());
        expect(OPTIONAL_FEATURE_NAMESPACES['marketplace:'].exempt).toBe(MARKETPLACE_LIVE_WORK_ACTIONS);
        for (const a of MARKETPLACE_LIVE_WORK_ACTIONS) expect(ALL, a).toContain(a);
        // The new org actions are new activity: never exempt.
        expect(STARTERS).toEqual(expect.arrayContaining(['marketplace:create_org_listing', 'marketplace:update_org_listing', 'marketplace:propose_contract', 'marketplace:accept_contract']));
        // The org's trading desk is the org's work, stopped with the switch (its contracts read through `contracts`).
        expect(STARTERS).toContain('marketplace:org_trades');
        // Filing a report is new activity; the desk is never a Client's.
        expect(STARTERS).toEqual(expect.arrayContaining(['marketplace:report_listing', 'marketplace:report_contract']));
        expect(CLIENT_LIVE).not.toContain('marketplace:report_desk');
        expect(CLIENT_LIVE).toContain('marketplace:my_reports');
    });
});

describe('Marketplace off: the live work runs, everything new is 403', () => {
    beforeEach(() => { h.modules.marketplace = false; });

    it.each(MARKETPLACE_LIVE_WORK_ACTIONS)('%s reaches its writer', async (action) => {
        const r = await dispatch(action);
        expect(r.status, `${action}: ${r.message}`).toBe(200);
        expect(r.reached).toBe(true);
    });

    it.each(STARTERS)('%s is refused in words and its writer never runs', async (action) => {
        const r = await dispatch(action);
        expect(r).toEqual({ status: 403, message: 'Marketplace is not enabled for this organization.', reached: false });
    });

    it('an exempt act still passes the map: without marketplace:contract it is refused', async () => {
        h.user = member(['marketplace:view']);
        for (const action of ['marketplace:cancel_contract', 'marketplace:confirm_received', 'marketplace:contract_page']) {
            const r = await dispatch(action);
            expect(r.status, action).toBe(403);
            expect(r.reached, action).toBe(false);
        }
    });

    it('a Client finishes a live contract too', async () => {
        h.user = client();
        for (const action of CLIENT_LIVE) expect((await dispatch(action)).status, action).toBe(200);
        expect((await dispatch('marketplace:propose_contract')).status).toBe(403);
    });
});

describe('Marketplace on: the control', () => {
    it.each(ALL)('%s reaches its writer for a member holding every marketplace permission', async (action) => {
        const r = await dispatch(action);
        expect(r.status, `${action}: ${r.message}`).toBe(200);
        expect(r.reached).toBe(true);
    });
});

describe('the Client sub-toggle off: a Client finishes a live contract and starts nothing', () => {
    beforeEach(() => { h.features = { marketplace: { enabled: true, client_visible: false } }; });

    it.each(CLIENT_LIVE)('%s reaches its writer for a Client', async (action) => {
        h.user = client();
        const r = await dispatch(action);
        expect(r.status, `${action}: ${r.message}`).toBe(200);
        expect(r.reached).toBe(true);
    });

    it.each(['marketplace:shelf', 'marketplace:listing', 'marketplace:propose_contract', 'marketplace:accept_contract', 'marketplace:report_listing'])(
        '%s is refused to a Client in words', async (action) => {
            h.user = client();
            expect(await dispatch(action)).toEqual({ status: 403, message: 'Marketplace is not available to clients in this organization.', reached: false });
        },
    );

    it('a member is not touched by it', async () => {
        for (const action of ['marketplace:shelf', 'marketplace:propose_contract', 'marketplace:create_org_listing']) {
            expect((await dispatch(action)).status, action).toBe(200);
        }
    });
});

// The nine retired v15 names answer in the Marketplace's words to every caller, whatever the switches say; the retired
// check runs after authentication and before the map, the Client denial and the feature gate. Moving it below any of
// them turns a cell of this grid into a 403 (or a reached writer), so the grid fails.
describe('The retired names answer the same to every caller under every switch', () => {
    it('Marketplace on or off, the Client sub-toggle off; a Client, a member with no permission, a member with all: 400 in words, nothing reached', async () => {
        const { RETIRED_ACTION_WORDS, MARKETPLACE_RETIRED_WORDS } = await import('../api/services');
        const nine = Object.keys(RETIRED_ACTION_WORDS).filter((n) => RETIRED_ACTION_WORDS[n] === MARKETPLACE_RETIRED_WORDS);
        expect(nine).toHaveLength(9);
        const callers = { client, 'no permission': () => member([]), 'every permission': () => member() };
        const switches = {
            on: () => undefined,
            off: () => { h.modules.marketplace = false; },
            'client sub-toggle off': () => { h.features = { marketplace: { enabled: true, client_visible: false } }; },
        };
        const answers = new Set<string>();
        for (const set of Object.values(switches)) for (const mk of Object.values(callers)) for (const action of nine) {
            h.modules = {};
            h.features = { marketplace: { enabled: true } };
            set();
            h.user = mk();
            answers.add(JSON.stringify(await dispatch(action)));
        }
        expect([...answers]).toEqual([JSON.stringify({ status: 400, message: MARKETPLACE_RETIRED_WORDS, reached: false })]);
        // The control: a live neighbour answers differently by caller and switch, so the grid can tell.
        h.modules = { marketplace: false };
        h.user = member([]);
        expect((await dispatch('marketplace:shelf')).status).toBe(403);
    });
});
