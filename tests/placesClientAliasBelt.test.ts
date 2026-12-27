import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Client belt over places covers the six legacy location actions too.
// =============================================================================
// `org:places:` is a Client-denied namespace (tests/placesDispatch.test.ts). The legacy
// `qm:*_location` / `warehouse:*_location` actions are aliases of the same place writers, but they
// live in namespaces a Client may otherwise reach, so the namespace list alone left them open to a
// Client whose role drifted to qm:manage / warehouse:manage. CLIENT_DENIED_ACTIONS names them, and
// the dispatcher refuses them on the same path: the system Client role, above the permission gate,
// one `authz.client_namespace.denied` audit each. Run end to end through the real dispatcher.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    modules: {} as Record<string, boolean>,
    audits: [] as any[],
    calls: [] as Array<[string, unknown[]]>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
const spy = (name: string, result: unknown) => async (...args: unknown[]) => { h.calls.push([name, args]); return result; };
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
    // The place writers the aliases route to, as spies.
    createPlace: spy('createPlace', { id: 1 }),
    updatePlace: spy('updatePlace', { id: 1 }),
    archivePlace: spy('archivePlace', { id: 1, archivedAt: 'now' }),
    restorePlace: spy('restorePlace', { id: 1 }),
}));

const services = (await import('../api/services')).default;
const { fullPermissionMap, CLIENT_DENIED_ACTIONS, CLIENT_DENIED_NAMESPACES, perUserActionLimiter } = await import('../api/services');
const { CONSOLE_ACTION_NAMES } = await import('../api/actions/console');
const { UPKEEP_ACTION_NAMES } = await import('../api/actions/upkeep');
const { MYRSI_LINK_ACTION_NAMES } = await import('../api/actions/myrsiLink');
const { ORG_IMPORT_ACTION_NAMES } = await import('../api/actions/orgImport');
const { CONNECTION_KEY_ACTION_NAMES } = await import('../api/actions/connectionKeys');
const { OPEN_ACTION_NAMES } = await import('../api/actions/open');
const { SAVED_KEY_ACTION_NAMES } = await import('../api/actions/savedKeys');

const ORG = 'org-1';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const STORE_MANAGER = ['qm:manage', 'warehouse:manage', 'qm:view', 'warehouse:view'];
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

// The warehouse:*_location aliases are deleted; the three qm:*_location ones stay until 16.1 and are refused to a
// Client by the `qm:` NAMESPACE now (kit is never a Client's), so they left CLIENT_DENIED_ACTIONS.
const ALIASES: ReadonlyArray<readonly [string, string]> = [
    ['qm:create_location', 'createPlace'], ['qm:update_location', 'updatePlace'], ['qm:delete_location', 'archivePlace'],
];

beforeEach(() => {
    h.ctx = { ...TENANT };
    h.user = member([]);
    h.modules = {};
    h.audits = [];
    h.calls = [];
    perUserActionLimiter._reset();
});

describe('CLIENT_DENIED_ACTIONS', () => {
    const RADIO_ACTIONS = ['admin:add_radio_channel', 'admin:update_radio_channel', 'admin:delete_radio_channel', 'admin:update_radio_config'];
    // tests/academyClientGate.test.ts pairs them with the console subsets).
    const CONSOLE_ACTIONS = [...CONSOLE_ACTION_NAMES, ...OPEN_ACTION_NAMES, ...SAVED_KEY_ACTION_NAMES, ...CONNECTION_KEY_ACTION_NAMES, ...UPKEEP_ACTION_NAMES, ...MYRSI_LINK_ACTION_NAMES, ...ORG_IMPORT_ACTION_NAMES];
    const VOICE_STAFF_ACTIONS = ['radio:reboot', 'radio:status', 'starcomms:status', 'starcomms:roster', 'starcomms:operation', 'starcomms:acars', 'starcomms:assign'];
    const OFFICE_POLICY_ACTIONS = ['admin:preview_office_grant_policy', 'admin:update_office_grant_policy'];
    // Tasking an element (request:manage_responders; `request:` cannot be denied whole, a Client files there).
    const TASKING_ACTIONS = ['request:task_element'];
    // The lead bypass's two crew actions (request:manage_responders, which no Client default carries).
    const LEAD_CREW_ACTIONS = ['request:add_responder', 'request:remove_responder'];
    // A crew member's own acts, on any signed-in session (tests/requestAsk.test.ts, "a responder's own acts").
    const OWN_CREW_ACTIONS = ['request:leave_crew', 'request:crew_note'];
    // A client's "Flies with" mark.
    const PARTNER_MARK_ACTIONS: string[] = [];
    // An awarder's "Still holds it" (admin:award:certification; its Client refusal is exercised in
    // tests/certReviewGate.test.ts).
    const CERT_REVIEW_ACTIONS = ['admin:review_certification'];
    // The Wiki home's config writer (an admin: action the wiki: namespace does not cover; tests/wikiClientBelt.test.ts).
    const WIKI_ACTIONS = ['admin:update_wiki_home_config'];
    // Selling for the org (marketplace:sell_as_org; `marketplace:` is a Client's, so they are named;
    // tests/marketplaceClientGate.test.ts). The org's trading desk (marketplace:sell_as_org) joined them.
    const MARKETPLACE_ORG_ACTIONS = ['marketplace:create_org_listing', 'marketplace:update_org_listing', 'marketplace:org_trades'];
    // The Modules row's Alliances setting (who answers diplomatic messages).
    const ALLIANCES_CONFIG_ACTIONS: string[] = [];
    // The operations settings move every open debrief's split and take its paid marks
    // (tests/opServerFollowups.test.ts 8c, the Client refused by role id).
    const OPERATIONS_CONFIG_ACTIONS = ['admin:update_operations_config'];
    // The bill of materials, the materials ask and the materials claim (`blueprint:` is a Client's: view, request;
    // tests/blueprintMaterials.test.ts, tests/blueprintReimbursement.test.ts).
    const BILL_OF_MATERIALS_ACTIONS = ['blueprint:set_materials', 'blueprint:get_materials', 'blueprint:craft_materials', 'blueprint:request_materials', 'blueprint:claim_materials'];
    // The org's report desk (marketplace:admin; tests/marketplaceClientGate.test.ts, and moderation.ts refuses the Client
    // role by id again).
    const REPORT_DESK_ACTIONS = ['marketplace:report_desk', 'marketplace:put_under_review', 'marketplace:decide_report', 'marketplace:report_contract_view'];
    // Test on member reads a member's office grants (the office line), withheld from a Client by role id.
    const ROLE_TEST_ACTIONS = ['admin:test_role_change'];
    // The request lock's key, never a Client's (tests/clientRequestLockDispatch.test.ts).
    const LOCK_LIFT_ACTIONS = ['admin:lift_request_lock'];
    // What each commendation is worth, for Admin's editor; never a Client's.
    const COMMENDATION_VALUE_ACTIONS = ['admin:list_commendation_values'];
    // The haul read and members' supply on `warehouse:`, which a Client may hold for its reads, so they are named
    // (their refusal by name: tests/logisticsSupply.test.ts; the `qm:` twins are the namespace's).
    const HAUL_AND_SUPPLY_ACTIONS = ['warehouse:get_haul', 'warehouse:ask_supply', 'warehouse:close_supply', 'warehouse:receive_supply', 'warehouse:decline_supply_offer', 'warehouse:offer_supply', 'warehouse:withdraw_supply_offer'];
    // A warehouse stock line's note (tests/logisticsDispatch.test.ts).
    const STOCK_NOTE_ACTIONS = ['warehouse:set_note'];
    // The org's answer to member reports (support:triage; `support:` is a Client's for filing; tests/supportTriageDispatch.test.ts).
    const SUPPORT_TRIAGE_ACTIONS = ['support:triage_move', 'support:triage_answer', 'support:triage_merge', 'support:triage_decline'];
    // A voice on What's coming is a Client's too, so it is NOT on the list; pinned off it below and through the real dispatcher
    // in tests/supportTriageDispatch.test.ts.
    const SUPPORT_VOICE_ACTIONS: string[] = [];
    // Clearing another member's shift and the Discord set-up (tests/consoleClientDenials.test.ts).
    const SHIFT_AND_DISCORD_ACTIONS = [
        'admin:clear_duty', 'admin:update_discord_config', 'admin:sync_discord_roles', 'admin:sync_all_member_roles', 'admin:member_sync_status',
        'admin:stop_member_sync', 'admin:sync_user_roles', 'admin:update_rank_mapping', 'discord:list_channels_admin',
    ];

    // The identity's one writer and the move's Undo and Done (admin:config:branding; tests/brandIdentitySave.test.ts).
    const BRANDING_IDENTITY_ACTIONS = ['admin:update_branding_identity', 'admin:undo_branding_move', 'admin:dismiss_branding_move'];

    it('names exactly the four radio actions, the console actions, the staff voice actions, the office policy actions, the tasking action, the two crew actions of the lead bypass, the certificate review, the Wiki home config and the org listing actions, each a real action (a typo would deny nothing)', () => {
        expect([...CLIENT_DENIED_ACTIONS].sort()).toEqual([...RADIO_ACTIONS, ...CONSOLE_ACTIONS, ...VOICE_STAFF_ACTIONS, ...OFFICE_POLICY_ACTIONS, ...TASKING_ACTIONS, ...LEAD_CREW_ACTIONS, ...OWN_CREW_ACTIONS, ...PARTNER_MARK_ACTIONS, ...CERT_REVIEW_ACTIONS, ...WIKI_ACTIONS, ...MARKETPLACE_ORG_ACTIONS, ...ALLIANCES_CONFIG_ACTIONS, ...OPERATIONS_CONFIG_ACTIONS, ...BILL_OF_MATERIALS_ACTIONS, ...REPORT_DESK_ACTIONS, ...ROLE_TEST_ACTIONS, ...LOCK_LIFT_ACTIONS, ...COMMENDATION_VALUE_ACTIONS, ...HAUL_AND_SUPPLY_ACTIONS, ...STOCK_NOTE_ACTIONS, ...SUPPORT_TRIAGE_ACTIONS, ...SHIFT_AND_DISCORD_ACTIONS, ...BRANDING_IDENTITY_ACTIONS].sort());
        for (const a of SUPPORT_VOICE_ACTIONS) {
            expect(fullPermissionMap[a], a).toBeDefined();
            expect(CLIENT_DENIED_ACTIONS.has(a), `${a} is a Client's (the owner, 2026-11-15)`).toBe(false);
        }
        for (const [a] of ALIASES) expect(CLIENT_DENIED_NAMESPACES.some((p) => a.startsWith(p)), `${a} is covered by its namespace`).toBe(true);
        for (const a of CLIENT_DENIED_ACTIONS) expect(fullPermissionMap[a], a).toBeDefined();
    });

    it('none of them is already covered by a denied namespace (the list is the only thing that catches them)', () => {
        for (const a of CLIENT_DENIED_ACTIONS) expect(CLIENT_DENIED_NAMESPACES.some((p) => a.startsWith(p)), a).toBe(false);
    });
});

describe('dispatcher — a Client is refused every legacy place write, however their role drifted', () => {
    it('a Client holding qm:manage and warehouse:manage, both modules on: 403, one audit each, and no place writer runs', async () => {
        h.user = client(STORE_MANAGER);
        for (const [action] of ALIASES) {
            const res = await dispatch(action, { locationId: 7, name: 'Bay', platformLocationId: 812 });
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(h.calls).toEqual([]);
        const denials = h.audits.filter((a) => a.event === 'authz.client_namespace.denied');
        expect(denials.map((a) => a.action)).toEqual(ALIASES.map(([a]) => a));
        for (const a of denials) expect(a).toMatchObject({ outcome: 'denied', actorUserId: 5, organizationId: ORG });
    });

    it('a member with the same grants still reaches all three (the belt is for Clients only)', async () => {
        h.user = member(STORE_MANAGER);
        for (const [action] of ALIASES) {
            const res = await dispatch(action, { locationId: 7, name: 'Bay' });
            expect(res.statusCode, action).toBe(200);
        }
        expect(h.calls.map(([n]) => n)).toEqual(ALIASES.map(([, fn]) => fn));
        expect(h.audits.filter((a) => a.event === 'authz.client_namespace.denied')).toEqual([]);
    });

    it('the rest of warehouse: is not caught by it: a Client meets the permission gate there, not the belt', async () => {
        h.user = client([]);
        for (const action of ['warehouse:list_stock', 'warehouse:request_withdrawal']) {
            const res = await dispatch(action, {});
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('Insufficient permissions');
        }
        expect(h.audits.filter((a) => a.event === 'authz.client_namespace.denied')).toEqual([]);
    });
});
