import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Selling for the org is never a Client's, whatever a custom grant says. Through the REAL dispatcher and the REAL
// isClientCaller (lib/db/common.ts: the system Client ROLE ID, read from the org's system roles), with Marketplace
// and its Client sub-toggle both on.
//   - a member on the system Client role, holding every marketplace permission by a custom grant and carrying the
//     tier name "Member", is refused create_org_listing and update_org_listing above the permission gate, with one
//     `authz.client_namespace.denied` line, and the writer never runs;
//   - a custom role whose tier reads "Client" but whose id is not the Client role's reaches the writer: the name is
//     not the discriminator;
//   - the Client still reaches its own marketplace (browse, offer, contract): the denial is the org's actions alone.
// lib/db/marketplace/sides.ts refuses the Client role by id again in the db layer (tests/marketplaceOrgParty.test.ts).
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const ROLES = { client: 101, member: 102, dispatcher: 103, admin: 104, custom: 150 } as const;

const h = vi.hoisted(() => ({
    ctx: null as unknown,
    user: null as unknown,
    audits: [] as Array<{ event: string; action?: string }>,
    calls: [] as string[],
    /** The org has no roles to read: its system Client role cannot be placed. */
    noRoles: false,
}));

// The system roles the real getSystemRoles reads (is_system, in id order: Client, Member, Dispatcher, Admin).
vi.mock('../lib/supabaseServer', () => {
    const rows = [
        { id: 101, name: 'Client', is_system: true }, { id: 102, name: 'Member', is_system: true },
        { id: 103, name: 'Dispatcher', is_system: true }, { id: 104, name: 'Admin', is_system: true },
    ];
    const builder = (table: string) => {
        const b: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'order', 'limit', 'in', 'is']) b[m] = () => b;
        b.maybeSingle = async () => ({ data: null, error: null });
        b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
            Promise.resolve({ data: table === 'roles' && !h.noRoles ? rows : [], error: null }).then(onF, onR);
        return b;
    };
    return {
        supabase: { from: (t: string) => builder(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: { event: string; action?: string }) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: (h.user as { id?: number } | null)?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/push', async (o) => ({ ...(await o<Record<string, unknown>>()), sendPushToUsers: async () => undefined }));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db/sanctions', async (o) => ({ ...(await o<Record<string, unknown>>()), assertNotSuspended: async () => undefined }));
vi.mock('../lib/db/marketplace/orgListings', () => ({
    createOrgListing: async () => { h.calls.push('createOrgListing'); return { id: 'lst-org' }; },
    updateOrgListing: async () => { h.calls.push('updateOrgListing'); },
}));
// The org's trading desk (lib/db/marketplace/reads/orgTrades.ts, imported directly by its handler). v15's
// browse is retired; a Client reads the shelf.
vi.mock('../lib/db/marketplace/reads/shelf', () => ({ readShelf: async () => { h.calls.push('readShelf'); return { rows: [], next: null }; } }));
vi.mock('../lib/db/marketplace/reads/orgTrades', () => ({ readOrgTrades: async () => { h.calls.push('readOrgTrades'); return { counts: { state: 'unavailable' } }; } }));
vi.mock('../lib/db', async () => {
    const common = await import('../lib/db/common');
    const spy = (name: string, result: unknown = null) => async () => { h.calls.push(name); return result; };
    return {
        isClientCaller: common.isClientCaller,
        isClientCallerFailOpen: common.isClientCallerFailOpen,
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
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({ marketplace: { enabled: true, client_visible: true, org_selling: true } }),
        proposeMarketplaceContract: spy('proposeMarketplaceContract', { id: 'c-1' }),
        cancelMarketplaceContract: spy('cancelMarketplaceContract'),
        // The fifth and fourth arguments are canModerate: who may edit or delete another member's listing.
        updateMarketplaceListing: async (...a: unknown[]) => { h.calls.push(`updateMarketplaceListing:${String(a[4])}`); return null; },
        deleteMarketplaceListing: async (...a: unknown[]) => { h.calls.push(`deleteMarketplaceListing:${String(a[3])}`); return null; },
    };
});
// The report desk's writers (lib/db/marketplace/moderation.ts, imported directly by the handlers).
vi.mock('../lib/db/marketplace/moderation', () => {
    const spy = (name: string) => async () => { h.calls.push(name); return null; };
    return {
        reportListing: spy('reportListing'), reportContract: spy('reportContract'), myReports: spy('myReports'),
        reportDesk: spy('reportDesk'), putUnderReview: spy('putUnderReview'), decideReport: spy('decideReport'),
        reportContractView: spy('reportContractView'),
    };
});

const services = (await import('../api/services')).default;
const { CLIENT_DENIED_ACTIONS, fullPermissionMap, perUserActionLimiter } = await import('../api/services');

const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
// Every marketplace permission there is: the map's, plus marketplace:admin (the moderator's, read in the handlers).
const EVERY_MARKETPLACE_PERM = ['marketplace:view', 'marketplace:list', 'marketplace:contract', 'marketplace:admin', 'marketplace:sell_as_org'];
const ORG_ACTIONS = ['marketplace:create_org_listing', 'marketplace:update_org_listing'] as const;
const PAYLOAD = {
    listingId: '33333333-3333-4333-8333-333333333333', contractId: '22222222-2222-4222-8222-222222222222',
    kind: 'item', listingType: 'sell', title: 'Hull plating', reason: 'Changed our plans.',
    reportId: 7, decision: 'take_down', words: 'Taken down: a scam.', reasonCategory: 'scam',
};
// The org's report desk (marketplace:admin), each with its writer.
const DESK_ACTIONS = [
    ['marketplace:report_desk', 'reportDesk'], ['marketplace:put_under_review', 'putUnderReview'],
    ['marketplace:decide_report', 'decideReport'],
    ['marketplace:report_contract_view', 'reportContractView'],
] as const;
const { cache } = await import('../lib/cache');
const caller = (id: number, roleId: number, role: string) =>
    ({ id, auth_user_id: `auth-${id}`, organizationId: ORG, roleId, role, permissions: EVERY_MARKETPLACE_PERM, tokensValidFrom: null });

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
    h.audits = [];
    perUserActionLimiter._reset();
    const res = mockRes();
    await services({ method: 'POST', body: { action, payload: { ...PAYLOAD } }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return { status: res.statusCode, message: res.body?.message, calls: [...h.calls], audits: h.audits.map(a => a.event) };
}

beforeEach(() => { h.ctx = { ...TENANT }; h.noRoles = false; cache.clear(); });

describe('the org-side actions are refused to the system Client role by id', () => {
    it('both are named in CLIENT_DENIED_ACTIONS and sit on marketplace:sell_as_org', () => {
        for (const a of ORG_ACTIONS) {
            expect(CLIENT_DENIED_ACTIONS.has(a), a).toBe(true);
            expect(fullPermissionMap[a], a).toBe('marketplace:sell_as_org');
        }
        const mapped = new Set(Object.values(fullPermissionMap).filter(p => p.startsWith('marketplace:')));
        for (const p of mapped) expect(EVERY_MARKETPLACE_PERM, p).toContain(p);
    });

    it.each(ORG_ACTIONS)('%s: a Client with a custom grant of every marketplace permission, tier name "Member", is refused', async (action) => {
        h.user = caller(5, ROLES.client, 'Member');
        const r = await dispatch(action);
        expect(r.status).toBe(403);
        expect(r.message).toBe('This area is not available to clients.');
        expect(r.calls).toEqual([]);
        expect(r.audits).toEqual(['authz.client_namespace.denied']);
    });

    it.each(ORG_ACTIONS)('%s: a custom role whose tier reads "Client" but is not the Client role reaches the writer', async (action) => {
        h.user = caller(9, ROLES.custom, 'Client');
        const r = await dispatch(action);
        expect(r.status, r.message).toBe(200);
        expect(r.calls).toEqual([action === 'marketplace:create_org_listing' ? 'createOrgListing' : 'updateOrgListing']);
    });

    it('the Client still reaches its own marketplace: the shelf, offer, cancel', async () => {
        h.user = caller(5, ROLES.client, 'Client');
        for (const [action, writer] of [['marketplace:shelf', 'readShelf'], ['marketplace:propose_contract', 'proposeMarketplaceContract'], ['marketplace:cancel_contract', 'cancelMarketplaceContract']] as const) {
            const r = await dispatch(action);
            expect(r.status, `${action}: ${r.message}`).toBe(200);
            expect(r.calls, action).toContain(writer);
        }
    });
});

describe('the report desk is refused to the system Client role by id', () => {
    it.each(DESK_ACTIONS)('%s: a Client holding marketplace:admin by a custom grant, tier name "Member", is refused above the gate', async (action) => {
        h.user = caller(5, ROLES.client, 'Member');
        const r = await dispatch(action);
        expect(r.status).toBe(403);
        expect(r.message).toBe('This area is not available to clients.');
        expect(r.calls).toEqual([]);
        expect(r.audits).toEqual(['authz.client_namespace.denied']);
    });

    it.each(DESK_ACTIONS)('%s: a member role holding marketplace:admin, and a custom role tiered "Client", reach the desk', async (action, writer) => {
        for (const [id, roleId, tier] of [[7, ROLES.member, 'Member'], [9, ROLES.custom, 'Client']] as const) {
            h.user = caller(id, roleId, tier);
            const r = await dispatch(action);
            expect(r.status, `${roleId}: ${r.message}`).toBe(200);
            expect(r.calls).toEqual([writer]);
        }
        expect(fullPermissionMap[action]).toBe('marketplace:admin');
    });

    it('a Client still files a report and reads its own reports', async () => {
        h.user = caller(5, ROLES.client, 'Client');
        for (const [action, writer] of [['marketplace:report_listing', 'reportListing'], ['marketplace:report_contract', 'reportContract'], ['marketplace:my_reports', 'myReports']] as const) {
            const r = await dispatch(action);
            expect(r.status, `${action}: ${r.message}`).toBe(200);
            expect(r.calls).toEqual([writer]);
        }
    });
});

describe('a Client never moderates member listings (canModerateListings refuses the Client role by id)', () => {
    it('a Client holding marketplace:admin by a custom grant edits and deletes as a seller, not a moderator', async () => {
        h.user = caller(5, ROLES.client, 'Member');
        const up = await dispatch('marketplace:update_listing');
        expect(up.status, up.message).toBe(200);
        expect(up.calls).toEqual(['updateMarketplaceListing:false']);
        const del = await dispatch('marketplace:delete_listing');
        expect(del.status, del.message).toBe(200);
        expect(del.calls).toEqual(['deleteMarketplaceListing:false']);
    });

    it('a member role holding marketplace:admin still moderates; a custom role tiered "Client" is judged by its id', async () => {
        for (const [id, roleId, tier] of [[7, ROLES.member, 'Member'], [9, ROLES.custom, 'Client']] as const) {
            h.user = caller(id, roleId, tier);
            expect((await dispatch('marketplace:update_listing')).calls, `${roleId}`).toEqual(['updateMarketplaceListing:true']);
            expect((await dispatch('marketplace:delete_listing')).calls, `${roleId}`).toEqual(['deleteMarketplaceListing:true']);
        }
    });
});

describe('a Client role that cannot be placed: nobody moderates (fails closed)', () => {
    it('a member holding marketplace:admin and a staff view permission edits and deletes as a seller; moderates again once the role is placed', async () => {
        const staff = { ...caller(7, ROLES.member, 'Member'), permissions: [...EVERY_MARKETPLACE_PERM, 'operations:view'] };
        h.noRoles = true;
        h.user = staff;
        expect((await dispatch('marketplace:update_listing')).calls).toEqual(['updateMarketplaceListing:false']);
        expect((await dispatch('marketplace:delete_listing')).calls).toEqual(['deleteMarketplaceListing:false']);
        h.noRoles = false;
        cache.clear();
        h.user = caller(5, ROLES.client, 'Member');
        expect((await dispatch('marketplace:delete_listing')).calls).toEqual(['deleteMarketplaceListing:false']);
        h.user = staff;
        expect((await dispatch('marketplace:delete_listing')).calls).toEqual(['deleteMarketplaceListing:true']);
    });
});

describe('the org\'s trading desk is refused to the system Client role by id', () => {
    it('org_trades sits on marketplace:sell_as_org and in CLIENT_DENIED_ACTIONS', () => {
        expect(fullPermissionMap['marketplace:org_trades']).toBe('marketplace:sell_as_org');
        expect(CLIENT_DENIED_ACTIONS.has('marketplace:org_trades')).toBe(true);
    });

    it('a Client holding every marketplace permission by a custom grant, tier name "Member", is refused above the gate', async () => {
        h.user = caller(5, ROLES.client, 'Member');
        const r = await dispatch('marketplace:org_trades');
        expect(r.status).toBe(403);
        expect(r.message).toBe('This area is not available to clients.');
        expect(r.calls).toEqual([]);
        expect(r.audits).toEqual(['authz.client_namespace.denied']);
    });

    it('a custom role whose tier reads "Client" but is not the Client role reaches the reader', async () => {
        h.user = caller(9, ROLES.custom, 'Client');
        const r = await dispatch('marketplace:org_trades');
        expect(r.status, r.message).toBe(200);
        expect(r.calls).toEqual(['readOrgTrades']);
    });
});
