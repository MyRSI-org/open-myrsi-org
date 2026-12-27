import { describe, it, expect, vi, beforeEach } from 'vitest';

// Regression tests for the GET /api/query authorization gate. These assert, at
// the handler level.
//   1. Non-tenant contexts (apex / manage / unknown host) get NO org data.
//   2. Sensitive subsets (warrants/intel/hr) require the matching permission —
//      a Client-tier member is rejected; a Member-tier member is allowed.
//   3. initial-state never reaches getState() without an authenticated same-org user.

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: null as any,
    user: null as any,
    // Org enforcement (suspend / lock) as the feed path reads it; the boot/state
    // paths key on ctx.suspended instead. Set by the suspended-org cases below.
    enforcement: { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null } as any,
    enforcementThrows: false,
    /** Extra brandingConfig keys the suspended-boot cases mix in (see getAllSettings). */
    brandingExtra: {} as Record<string, unknown>,
    /** The stored themeConfig blob, when a case sets one. */
    themeBlob: undefined as Record<string, unknown> | undefined,
    /** Every audience getActiveTenantNotices was asked for, in order. */
    noticeAudiences: [] as string[],
    /** The org's system Client role cannot be placed (the two Client readings differ only then). */
    unplaced: false,
    /** Every (org, audience) the `platform_notices` subset reader was asked for. */
    subsetAsks: [] as Array<{ organizationId: string; audience: string }>,
    /** Platform settings blob every read sees (maintenance cases switch it on). */
    platformSettings: {} as Record<string, unknown>,
    /** passesMaintenance's answer, and every token it was asked about. */
    bypass: false as boolean,
    bypassAsked: [] as unknown[],
    /** A settings row named `maintenance` riding the bundle (it must never stand in for the server's answer). */
    strayMaintenance: false,
    /** getActiveTenantNotices fails. */
    noticesFail: false,
    /** A settings row named `platformNotices` riding the bundle (it must never stand in for the server's answer). */
    strayNotices: false,
    calls: { getWarrantsState: 0, getState: 0, getMainState: 0, getAllSettings: 0, getPublicFeedData: 0, getDutyBoard: 0, getPersonnelRecord: 0 },
    /** Every reader the Index was handed (the reader is the server's: the caller as resolved). */
    intelIndexReaders: [] as unknown[],
    /** Every (organizationId, viewer) getDutyBoard was asked for — the viewer-shaping is INSIDE it. */
    dutyBoardCalls: [] as Array<{ organizationId: unknown; viewerId: unknown }>,
    /** Every Wiki reader called (name and the id it was asked for), and what the page and previews answer. */
    wikiCalls: [] as Array<[string, unknown]>,
    wikiPage: null as unknown,
    wikiPreview: null as unknown,
    wikiClassify: { kind: 'ok', preview: { readers: 3 } } as unknown,
    /** The stored wiki home config (rides main and initial-state from the settings blob), and every reader it was projected for. */
    wikiHome: null as Record<string, unknown> | null,
    wikiHomeReaders: [] as unknown[],
    /** The projection's read fails (the bundle's fail-closed branch). */
    wikiHomeFails: false,
    /** Every query the public /orgs reader was asked (the session never rides it). */
    publicOrgsAsks: [] as unknown[],
}));

// Chainable, awaitable Supabase stub so handleInitialState's admin-count probe
// resolves (count > 0 → "system is set up", so we exercise the real auth gate
// rather than the needsSetup short-circuit).
function sbBuilder() {
    const b: any = {};
    for (const m of ['from', 'select', 'eq', 'is', 'not', 'order', 'limit', 'gt', 'in', 'single', 'maybeSingle']) {
        b[m] = () => b;
    }
    b.then = (resolve: any) => resolve({ count: 1, data: { id: 4 }, error: null });
    return b;
}

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => h.decoded, tokenIssuedAt: () => new Date(0) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
// The Index's reader (its own gates are pinned in tests/intelIndexMarkerGate.test.ts); here only whether the READ PATH
// lets a caller reach it, and with which reader.
vi.mock('../lib/db/intel/reads/index', () => ({
    readIntelIndex: async (_oid: string, reader: unknown) => {
        h.intelIndexReaders.push(reader);
        return { intelIndex: [], intelIndexMeta: { cap: 25, returned: 0, saturated: false, oldestIncludedAt: null }, intelIndexNext: null,
            intelIndexCounts: {}, intelIndexFigures: {}, intelIndexAbove: 2 };
    },
}));
vi.mock('../lib/db/wiki', () => ({
    getWikiPageDetail: async (_o: string, _v: unknown, id: unknown) => { h.wikiCalls.push(['page', id]); return h.wikiPage; },
    signWikiPageMedia: async (_o: string, page: unknown) => page,
}));
vi.mock('../lib/db/wikiLinks', () => ({
    WIKI_PICKER_KINDS: ['operation', 'member', 'unit', 'hull', 'subject', 'record', 'request', 'course', 'ship', 'blueprint', 'item'],
    readWikiLinkTargets: async (_o: string, _v: unknown, q: unknown) => { h.wikiCalls.push(['targets', q]); return { targets: { member: [] }, narrow: ['member'] }; },
    readWikiDeletePreview: async (_o: string, _v: unknown, id: unknown) => { h.wikiCalls.push(['delete', id]); return h.wikiPreview; },
    // The home config as the reader may read it: 'feat-hidden' stands for a featured page this reader may not read.
    wikiHomeForReader: async (_o: string, reader: unknown, config: { featuredPageIds?: string[] }) => {
        h.wikiHomeReaders.push(reader);
        if (h.wikiHomeFails) throw new Error('the readable-ids read failed');
        return { ...config, featuredPageIds: (config.featuredPageIds ?? []).filter((id) => id !== 'feat-hidden') };
    },
}));
vi.mock('../lib/db/wikiClassify', () => ({
    WIKI_CLASSIFY_CAVEATS_MAX: 20,
    readWikiClassifyPreview: async (_o: string, _v: unknown, input: unknown) => { h.wikiCalls.push(['classify', input]); return h.wikiClassify; },
}));
// The home and search, each recording the reader it was asked for.
vi.mock('../lib/db/wikiHome', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    readWikiHome: async (_o: string, v: { id?: number }) => { h.wikiCalls.push(['home', v?.id]); return { writers: { state: 'unavailable' } }; },
}));
vi.mock('../lib/db/wikiSearch', () => ({
    searchWikiPages: async (_o: string, v: { id?: number }, q: unknown, opts: { limit?: unknown }) => {
        h.wikiCalls.push(['search', [v?.id, q, opts?.limit]]);
        return { pages: [], truncated: false, cap: 25, queryUsed: String(q) };
    },
}));
vi.mock('../lib/maintenanceAdmin', () => ({
    MAINTENANCE_READ_BOUND_MS: 2000,
    passesMaintenance: async (token: unknown) => {
        h.bypassAsked.push(token);
        return h.bypass;
    },
}));
vi.mock('../lib/db', async () => (await import('./helpers/settingsReadsMock')).withSettingsReads({
    // Gate helper; its own logic is unit-tested in tests/clientRoleLock.test.ts. Fail closed: unplaced, everyone is a Client.
    isClientCaller: async (_o: any, u: any) => h.unplaced || u?.role === 'Client',
    // The fail-open reading, for platform text only: unplaced, a staff view permission reads as staff.
    isClientCallerFailOpen: async (_o: any, u: any) => (h.unplaced ? !(u?.permissions ?? []).some((p: string) => p.endsWith(':view')) : u?.role === 'Client'),
    supabase: sbBuilder(),
    getPlatformSettings: async () => h.platformSettings,
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    // The portal account's own watermark (a failed read now refuses the session, so the double must answer it).
    getPlatformUserTokensValidFrom: async () => null,
    getPlatformUserSessionFacts: async () => ({ tokensValidFrom: null, suspended: false }),
    getLandingStats: async () => ({}),
    getUserById: async () => h.user,
    // The record's and user_detail's subject statement, started beside the gates and finished past them.
    startUserDetailRead: () => ({ finish: async () => h.user }),
    startUserForRecord: () => ({ finish: async () => null }),
    recordPlanFor: () => ({ select: '', base: '' }),
    resolveActingUser: async (u: any) => u,
    // Not-banned by default; the org-ban gate runs on the read path too.
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    // The settings blob is merged wholesale into `main` (`{ ...mainState, ...settings }`),
    // so anything getAllSettings overlays is a candidate leak on an UNGATED subset.
    // hrConfig must be removed by GATED_BUNDLE_SLICES (hr:view) and intelSharingConfig
    // by stripSecrets' unconditional delete; brandingConfig must survive both.
    getAllSettings: async () => {
        h.calls.getAllSettings++;
        return {
            // The suspended-boot cases add loginTitle (a PUBLIC_BRANDING_KEY) and
            // eamSoundUrl (not one) to prove pickPublicBranding is applied there.
            brandingConfig: { name: 'Lyra Org', iconUrl: '/icon.svg', ...h.brandingExtra },
            ...(h.themeBlob ? { themeConfig: h.themeBlob } : {}),
            hrConfig: { probationDays: 30 },
            intelSharingConfig: { maxShareableClearance: 3 },
            ...(h.wikiHome ? { wikiHomeConfig: h.wikiHome } : {}),
            ...(h.strayMaintenance ? { maintenance: 'forged-by-a-settings-row' } : {}),
            ...(h.strayNotices ? { platformNotices: [{ id: 'forged-by-a-settings-row' }] } : {}),
        };
    },
    // client: the system Client ROLE ID the roster strip keys reputation on.
    getSystemRoles: async () => ({ client: { id: 1 }, admin: { id: 4 } }),
    // Org enforcement + tenant notices (the operator Phase 2). The dispatcher-side
    // gate is pinned in tests/orgEnforcementGate.test.ts; here only the READ-path
    // consequences are exercised.
    getOrgEnforcement: async () => {
        if (h.enforcementThrows) throw new Error('db down');
        return h.enforcement;
    },
    getActiveTenantNotices: async (_organizationId: string, audience: string) => {
        h.noticeAudiences.push(audience);
        if (h.noticesFail) throw new Error('getActiveTenantNotices: the live platform notices could not be read');
        return [{ id: 'n1', title: 'Hello', content: 'World', type: 'info', audience, createdAt: '2026-09-11T00:00:00.000Z', expiresAt: null }];
    },
    getPlatformNoticesSubset: async (organizationId: string, audience: string) => {
        h.subsetAsks.push({ organizationId, audience });
        return {
            platformNotices: [{ id: 'n1', title: 'Hello', content: 'World', type: 'info', audience, kind: 'incident', component: 'voice', stillWorks: 'Text works.', startsAt: null, endsAt: null, policyPath: null, createdAt: null, expiresAt: null, updatedAt: null }],
            platformIncidents: [{ id: 'r1', title: 'Voice works again', stillWorks: 'It was down.', startsAt: '2026-09-10T00:00:00Z', endsAt: '2026-09-10T02:00:00Z', component: 'voice' }],
            platformNoticesStamp: '0123456789abcdef',
        };
    },
    verifyApiKey: async () => ({ id: 'key-1', organization_id: 'org-1' }),
    getPublicFeedData: async () => { h.calls.getPublicFeedData++; return { reports: [], warrants: [], bulletins: [], _meta: {} }; },
    getWarrantsState: async (_oid: string) => { h.calls.getWarrantsState++; return { warrants: [{ id: 'w1' }] }; },
    // Mirrors production getMainState (lib/db.ts): a REAL roster plus the onDutyCount
    // scalar. Both matter. An empty `users` here made the ?subset=main roster-projection
    // assertions pass whether the projection ran or not — and `main` is the very subset
    // the Client-tier leak hid behind, so that was the one place the pin had to bite.
    getMainState: async (_oid: string) => {
        h.calls.getMainState++;
        return {
            // roleId / reputation: a Client subject's reputation rides to staff; a member's does not.
            users: [{ id: 5, name: 'Client Five', roleId: 1, reputation: 12 }, { id: 6, name: 'Member Six', roleId: 2, reputation: 90 }, { id: 7, name: 'Admin Seven', roleId: 4, reputation: 70 }],
            // The roster's honesty rides beside it — `returned` is the member count, so it must
            // leave with the roster for a Client.
            usersMeta: { cap: 10_000, returned: 3, saturated: false, oldestIncludedAt: null },
            onDutyCount: 2,
            // getMainState carries the org's duty mode beside the count (both from
            // getDutyReading) — a Client reads it to know whether the org runs shifts at all.
            dutyMode: 'availability',
        };
    },
    // THE duty board, viewer-shaped inside the db layer (shifts stripped for a
    // viewer without user:toggle_duty). The read path must call it for every authed
    // member — never 403 — and pass the viewer through, so the shaping can happen.
    getDutyBoard: async (organizationId: string, viewer: any) => {
        h.calls.getDutyBoard++;
        h.dutyBoardCalls.push({ organizationId, viewerId: viewer?.id });
        return { mode: 'availability', onDutyCount: 2, shifts: [] };
    },
    // Academy is ON for this org — the point of the Client-denial tests below is
    // that the feature toggle being on is not what decides whether a Client gets in.
    hasFeature: async () => true,
    // Every module ON here so the key pins below are about PERMISSION, not module state.
    isModuleOn: async () => true,
    isGovernmentEnabled: async () => true,
    // The academy_my subset also carries the learner's upcoming cohort schedule.
    getMyAcademySchedule: async () => [],
    getMyEnrollmentRequests: async () => [],
    getWikiPages: async () => { h.wikiCalls.push(['tree', null]); return { pages: [{ id: 'p1', title: 'T' }], meta: { cap: 10_000, returned: 1, saturated: false, oldestIncludedAt: null } }; },
    // The member record's reader (its own gates are pinned in tests/personnelRecordGate.test.ts); here
    // only whether the READ PATH lets a caller reach it.
    getPersonnelRecord: async (_oid: string, targetId: number) => { h.calls.getPersonnelRecord++; return { subject: { id: targetId } }; },
    // Representative getState() bundle: a mix of ungated baseline slices and the
    // permission-gated slices that stripUnpermittedBundleSlices() must remove for a
    // low-privilege Client (warrants / intel* / hr / operations*). The initial-state
    // top-level-key snapshot below pins exactly what survives, so adding a NEW slice
    // to this bundle forces a conscious gate decision in review.
    getState: async (_oid: string) => {
        h.calls.getState++;
        return {
            // A REAL roster, not []. The Client-tier projection reduces this to the
            // caller's own row; with an empty array that assertion would pass
            // vacuously whether the projection ran or not. id 5 is clientUser.
            // id 8 is the owner fixture. The caller is always IN the org roster in
            // production (they are an org member), so a fixture whose own row is missing
            // would make the projection return [] and misrepresent what it does.
            users: [
                { id: 5, name: 'Client Five' }, { id: 6, name: 'Member Six' },
                { id: 7, name: 'Admin Seven' }, { id: 8, name: 'Owner Eight' },
            ],
            // The roster's meta (its `returned` is the org's member count) — dropped with
            // `users` for a non-staff caller, so it is NOT in the Client key pin below.
            usersMeta: { cap: 10_000, returned: 4, saturated: false, oldestIncludedAt: null },
            // getState spreads getMainState, which carries this scalar — so it rides the
            // real initial-state payload and belongs in the key pin below. It is the
            // rosterless caller's ONLY answer to "can I raise a request?", so it is
            // deliberately NOT gated: a Client must keep receiving it.
            onDutyCount: 2,
            // The mode rides beside it.
            dutyMode: 'availability',
            // Org reference taxonomy. Ungated until the Client-tier fix: an external
            // customer received the org's rank structure, unit tree, clearance ladder
            // and caveat vocabulary. Now gated on STAFF_VIEW_PERMS (any-of).
            ranks: [],
            roles: [],
            units: [],
            securityClearances: [{ id: 1, level: 3, name: 'SECRET' }],
            limitingMarkers: [{ id: 3, code: 'NOFORN' }],
            radioChannels: [],
            requests: [],
            requestCounts: { open: 0, needs_triage: 0, accepted: 0, en_route: 0, queued: 0, closed_today: 0, all: 0 },
            requestsMeta: { cap: 200, returned: 0, saturated: false, oldestIncludedAt: null, oldestIncludedId: null },
            // gated slices — a Client (no warrant/intel/hr/operations:view) must NOT
            // receive these in the initial-state payload:
            warrants: [{ id: 'w1' }],
            // Warrant volume + the oldest warrant's date — gated with `warrants`.
            warrantsMeta: { cap: 200, returned: 1, saturated: false, oldestIncludedAt: '2026-09-01T00:00:00Z' },
            intelTargetIndex: [],
            intelHubStats: {},
            activeBulletins: [],
            hr: { applications: [] },
            // hrConfig is an HR-domain SETTINGS key that rides the same bundle —
            // the `settings`/`discord` SUBSET gates never saw it because the data
            // travels on `main` + initial-state, not on ?subset=settings.
            hrConfig: { probationDays: 30 },
            operations: [],
            operationTemplates: [],
            // The Discord-role → in-app rank/role escalation map. getState() spreads
            // getDiscordState() into this bundle, so `discord: 'admin:access'` never
            // applied to it and any member could read "hold Discord role X, get in-app
            // role Y".
            syncedDiscordRoles: [{ id: 'dr1', name: 'Officer' }],
            rankMappings: { dr1: 'rank-3' },
            roleMappings: { dr1: 'role-admin' },
            // The org's OUTBOUND intel-federation clearance ceiling. Not a bundle
            // slice — no permission tier reads it from here, so stripSecrets deletes
            // it unconditionally for EVERY caller (owner and admin included).
            intelSharingConfig: { maxShareableClearance: 3 },
            ...(h.wikiHome ? { wikiHomeConfig: h.wikiHome } : {}),
            // A settings row of the boot key's name (getAllSettings overlays every row into the bundle)
            // — present only in the cases that prove it never stands in for the server's answer.
            ...(h.strayMaintenance ? { maintenance: 'forged-by-a-settings-row' } : {}),
            ...(h.strayNotices ? { platformNotices: [{ id: 'forged-by-a-settings-row' }] } : {}),
        };
    },
}));

import handler from '../api/query';
import { GATED_BUNDLE_SLICES, SUSPENDED_BOOT_KEYS, MAINTENANCE_BOOT_KEYS, RETIRED_BUNDLE_KEYS } from '../api/query';

// Track the PRODUCTION gate list (now exported) rather than a hand-copied array, so a
// newly-gated slice is automatically checked against the Client boot payload below.
const ALL_GATED_KEYS = GATED_BUNDLE_SLICES.flatMap(s => s.keys);

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
function mockReq(query: any, token?: string) {
    return { method: 'GET', query, headers: token ? { cookie: `myrsi_session=${token}` } : {} } as any;
}

const TENANT = { type: 'TENANT', organizationId: 'org-1', ownerId: 'owner-auth-id', slug: 'lyra' };
// On the system Client ROLE ID (getSystemRoles below: client 1), as a real Client is: the boot's EAM keys tell a Client
// from an unplaceable Client role by it.
const clientUser = { id: 5, organizationId: 'org-1', role: 'Client', roleId: 1, permissions: [], auth_user_id: 'u5' };
const memberUser = { id: 6, organizationId: 'org-1', role: 'Member', permissions: ['warrant:view', 'intel:view', 'hr:view'], auth_user_id: 'u6' };
// Counter-parties for the admin:access / hr:view bundle gates: an admin-console
// member who legitimately reads them, and the org OWNER, who reaches them through
// callerHasSubsetPermission's ownerId bypass while holding NO permissions at all.
const adminUser = { id: 7, organizationId: 'org-1', role: 'Member', permissions: ['admin:access', 'hr:view'], auth_user_id: 'u7' };
const ownerUser = { id: 8, organizationId: 'org-1', role: 'Member', permissions: [], auth_user_id: 'owner-auth-id' };

beforeEach(() => {
    h.ctx = null; h.decoded = null; h.user = null;
    h.enforcement = { suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null };
    h.enforcementThrows = false;
    h.brandingExtra = {};
    h.themeBlob = undefined;
    h.noticeAudiences = [];
    h.unplaced = false;
    h.subsetAsks = [];
    h.platformSettings = {};
    h.bypass = false;
    h.bypassAsked = [];
    h.strayMaintenance = false;
    h.noticesFail = false;
    h.strayNotices = false;
    h.calls = { getWarrantsState: 0, getState: 0, getMainState: 0, getAllSettings: 0, getPublicFeedData: 0, getDutyBoard: 0, getPersonnelRecord: 0 };
    h.intelIndexReaders = [];
    h.dutyBoardCalls = [];
    h.wikiCalls = [];
    h.wikiPage = null;
    h.wikiPreview = null;
    h.wikiClassify = { kind: 'ok', preview: { readers: 3 } };
    h.wikiHome = null;
    h.wikiHomeReaders = [];
    h.wikiHomeFails = false;
    h.publicOrgsAsks = [];
});

describe('GET /api/query — non-tenant contexts get no org data', () => {
    it('LANDING + subset=warrants with no token → 403 and no DB read', async () => {
        h.ctx = { type: 'LANDING' };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'warrants' }), res);
        expect(res.statusCode).toBe(403);
        expect(h.calls.getWarrantsState).toBe(0);
    });

    it('PORTAL + subset=main with no token → 403 and no DB read', async () => {
        h.ctx = { type: 'PORTAL' };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }), res);
        expect(res.statusCode).toBe(403);
        expect(h.calls.getMainState).toBe(0);
    });
});

describe('GET /api/query — per-subset permission gate', () => {
    it('TENANT + Client + subset=warrants → 410 in words (retired), the old board never read', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = clientUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'warrants' }, 'tok'), res);
        expect(res.statusCode).toBe(410);
        expect(res.body.message).toBe('Caution notes are advisories in Intelligence now. Reload to open them.');
        expect(h.calls.getWarrantsState).toBe(0);
    });

    it('TENANT + Member (warrant:view) + subset=warrants → the same 410, never a board', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'warrants' }, 'tok'), res);
        expect(res.statusCode).toBe(410);
        expect(res.body).not.toHaveProperty('warrants');
        expect(h.calls.getWarrantsState).toBe(0);
    });

    it('TENANT + Client + subset=intel_index → 403 (Client ROLE), the Index never read', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = { ...clientUser, permissions: ['intel:view'] };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'intel_index' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(h.intelIndexReaders).toEqual([]);
    });

    it('TENANT + a member without intel:view (warrant:view is not enough) + subset=intel_index → 403', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = { ...memberUser, permissions: ['warrant:view', 'hr:view'] };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'intel_index' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(h.intelIndexReaders).toEqual([]);
    });

    it('TENANT + Member (intel:view) + subset=intel_index → 200 through the reader, as the caller (no admin bypass)', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = { ...memberUser, permissions: ['intel:view', 'admin:access'], clearanceLevel: { level: 2 }, limitingMarkers: [{ id: 4 }] };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'intel_index' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.intelIndexAbove).toBe(2);
        expect(h.intelIndexReaders).toEqual([{ id: 6, level: 2, held: [4], bypass: false, board: false }]);
    });

    it('TENANT + Client + subset=main (non-sensitive) → 200 (membership is enough)', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = clientUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.getMainState).toBe(1);
    });
});

// The Academy is the org's INTERNAL training programme, so it is denied to
// Clients by ROLE, not by permission. That distinction is the whole bug:
// `academy_my` was deliberately absent from SUBSET_REQUIRED_PERMISSION ("My
// Academy self-service needs no academy permission"), which made it readable by
// any authenticated org member — and a Client is one. It served them the org's
// entire published course catalogue.
describe('GET /api/query — Client-denied subsets (Academy)', () => {
    // The v15 member bundle is RETIRED: a stale tab is told in words (410), before any gate, whoever asks (a Client, a
    // member without academy:view, a member with it, a Learning Manager), and nothing is read. Learning, the Catalogue
    // and me › Learning read their own subsets (tests/retiredSubsets.test.ts holds the words).
    it.each([
        ['a Client', 5, null],
        ['a member with no academy permission', 6, []],
        ['a member with academy:view', 6, ['academy:view']],
        ['a Learning Manager', 6, ['academy:manage']],
    ] as const)('TENANT + %s + subset=academy_my → 410 in words, the catalogue never fetched', async (_who, id, permissions) => {
        h.ctx = TENANT; h.decoded = { userId: id }; h.user = permissions === null ? clientUser : { ...memberUser, permissions: [...permissions] };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'academy_my' }, 'tok'), res);
        expect(res.statusCode).toBe(410);
        expect(res.body).toEqual({ code: 'SUBSET_RETIRED', message: 'The Academy has been updated. Reload the page.' });
    });

    // The v15 STAFF bundle (every course, drafts included, and every run) is RETIRED too: 410 in the same words, before any
    // gate, whoever asks. The shell's in-review count reads academy_courses, People in flight the course's staff side.
    it.each([
        ['a Client', 5, null],
        ['a member with academy:view', 6, ['academy:view']],
        ['an instructor', 6, ['academy:instruct']],
        ['a Learning Manager', 6, ['academy:manage']],
    ] as const)('TENANT + %s + subset=academy → 410 in words', async (_who, id, permissions) => {
        h.ctx = TENANT; h.decoded = { userId: id }; h.user = permissions === null ? clientUser : { ...memberUser, permissions: [...permissions] };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'academy' }, 'tok'), res);
        expect(res.statusCode).toBe(410);
        expect(res.body).toEqual({ code: 'SUBSET_RETIRED', message: 'The Academy has been updated. Reload the page.' });
    });
});

// The member record and the member detail, on the READ path. A Client never reads a member
// record, whatever their role was granted; and a caller on the Client ROLE is refused another
// member's user_detail even with a drifted staff grant.
describe('GET /api/query — the member record and the Client role', () => {
    it('TENANT + Client + subset=personnel_record (their own id) → 403, reader never called', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = clientUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'personnel_record', id: '5' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(h.calls.getPersonnelRecord).toBe(0);
    });

    it('TENANT + Client holding a drifted staff view perm + personnel_record → still 403', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = { ...clientUser, permissions: ['user:view:roster', 'hr:view'] };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'personnel_record', id: '6' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(h.calls.getPersonnelRecord).toBe(0);
    });

    it('TENANT + Member (staff view perm) + personnel_record → 200 through the reader', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'personnel_record', id: '7' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.getPersonnelRecord).toBe(1);
    });

    // A plain member (hr:view, intel:view, warrant:view) read every Client's score off the roster. A
    // Client's score now reaches only client-facing staff (CLIENT_REPUTATION_PERMS).
    it('the main roster gives a plain member NO Client\'s reputation and no other member\'s; the caller keeps their own', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        const byId = new Map((res.body.users as Array<{ id: number; reputation?: number }>).map((u) => [u.id, u]));
        expect(byId.get(5), 'vacuity: the Client row is on the roster').toBeDefined();
        expect(byId.get(5)).not.toHaveProperty('reputation');
        expect(byId.get(7)).not.toHaveProperty('reputation');
        // …and the caller keeps their own (self re-add).
        expect(byId.get(6)?.reputation).toBe(90);
    });

    it('the main roster keeps a CLIENT subject\'s reputation for a request:dispatch holder (the MDT) and drops every other member\'s (the strip gets the Client role id)', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = { ...memberUser, permissions: [...memberUser.permissions, 'request:dispatch'] };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        const byId = new Map((res.body.users as Array<{ id: number; reputation?: number }>).map((u) => [u.id, u]));
        expect(byId.get(5)?.reputation).toBe(12);
        expect(byId.get(7)).not.toHaveProperty('reputation');
        expect(byId.get(6)?.reputation).toBe(90);
    });

    it('TENANT + Client holding a drifted staff view perm + user_detail of another → 403 before the lookup', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = { ...clientUser, permissions: ['user:view:roster'] };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'user_detail', id: '6' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
    });

    it('…and their own user_detail still answers (SessionContext hydrates self through it)', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = { ...clientUser, permissions: ['user:view:roster'] };
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'user_detail', id: '5' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
    });

    it('TENANT + Client with a drifted staff view perm → the boot bundle carries no roster', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = { ...clientUser, permissions: ['user:view:roster'] };
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toHaveProperty('users');
        expect(res.body).not.toHaveProperty('usersMeta');
    });
});

describe('GET /api/query?target=initial-state — never dumps full state without auth', () => {
    it('PORTAL + no token → getState is never called', async () => {
        h.ctx = { type: 'PORTAL' };
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }), res);
        expect(h.calls.getState).toBe(0);
        expect(res.body?.warrants).toBeUndefined();
    });

    it('TENANT + no token (system set up) → boot-only, getState never called', async () => {
        h.ctx = TENANT; h.decoded = null; h.user = null;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }), res);
        expect(h.calls.getState).toBe(0);
        expect(res.body?.warrants).toBeUndefined();
    });

    it('TENANT + authenticated same-org member → getState is called', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(h.calls.getState).toBe(1);
        expect(res.statusCode).toBe(200);
    });

    // POSITIVE FIELD ALLOWLIST PIN: snapshot the EXACT top-level keys initial-state
    // ships to a low-privilege (Client-role, no *:view perms, not the org owner)
    // authed user. This is an explicit, in-line `toEqual` on the sorted key list —
    // NOT a `.snap` file — so a newly-added getState() slice (or a new top-level
    // field on the boot payload) forces a CONSCIOUS gate decision in review rather
    // than silently shipping.
    //
    // The Client must receive the four ungated baseline slices (users/ranks/roles/
    // requests) plus the boot scaffolding (config/needsSetup/currentUser/
    // organizationId/platformSettings/discordConfig) — and NONE of the gated slices
    // (warrants / intelTargetIndex / intelHubStats / activeBulletins / hr /
    // operations / operationTemplates), which stripUnpermittedBundleSlices() removes.
    //
    // LOAD-BEARING: this fails the moment someone (a) adds a new slice to getState()
    // without gating it — the new key appears here and breaks the toEqual; or
    // (b) regresses stripUnpermittedBundleSlices so a gated slice (e.g. `warrants`)
    // leaks back into a Client's boot payload — `warrants` reappears in the key set.
    // I confirmed it can fail by tracing the mock: the mocked getState returns
    // `warrants`/`hr`/`operations`/intel slices; if the strip were removed, the
    // sorted key list would gain those 7 keys and diverge from EXPECTED below.
    it('low-privilege Client authed user → initial-state top-level keys match the pinned allowlist', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = clientUser;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);

        const EXPECTED_CLIENT_INITIAL_STATE_KEYS = [
            // boot scaffolding (always present)
            'config',
            'needsSetup',
            'currentUser',
            'organizationId',
            'platformSettings',
            'discordConfig',
            // ungated baseline org slices a Client legitimately sees.
            // `users` is NOT here: the roster slice is dropped outright for a
            // non-staff caller (not their own row, not an empty array).
            // ranks/roles/units/securityClearances/limitingMarkers/radioChannels are
            // likewise absent — the Client-tier boundary in GATED_BUNDLE_SLICES.
            // The scalar that replaces the roster for a rosterless caller. Present by
            // design — projecting `users` away without it would take the Client request
            // form offline, which is their only entitled flow.
            'onDutyCount',
            // The org's duty mode beside it and the duty board itself (`{ mode,
            // onDutyCount, shifts: [] }` for a Client — getDutyBoard strips the rows for
            // a viewer without user:toggle_duty, so the KEY is present and the list is
            // empty; the header chip paints from it on boot).
            'dutyMode',
            'duty',
            'requests',
            // The requests window's head counts under the CLIENT'S OWN scope and the window's cap;
            // never an org-wide total for a row-scoped viewer.
            'requestCounts',
            'requestsMeta',
            // Platform-operator notices for THIS caller's audience. Not a getState()
            // slice: api/query.ts appends it after the bundle spread,
            // audience-selected server-side on the system Client role id. Delivered on
            // the authed boot + the `settings` subset only — never the unauth boot.
            'platformNotices',
        ].sort();

        expect(Object.keys(res.body).sort()).toEqual(EXPECTED_CLIENT_INITIAL_STATE_KEYS);
        // A Client's notices are the CLIENT audience — never the members' set.
        expect(h.noticeAudiences).toEqual(['clients']);
        expect(res.body.platformNotices).toEqual([expect.objectContaining({ id: 'n1', audience: 'clients' })]);

        // The roster. A Client is an authenticated org member, so every member-scoped
        // gate passed for them — this is the one that does not. The key is GONE, not
        // emptied and not projected to their own row: an empty array is
        // indistinguishable from "an org with no members", so absent means absent.
        // The mocked bundle carries ids 5/6/7/8, so this cannot pass by accident.
        expect(res.body).not.toHaveProperty('users');
        // …and its size goes with it: usersMeta.returned is the member count.
        expect(res.body).not.toHaveProperty('usersMeta');

        // Driven off the real exported GATED_BUNDLE_SLICES, so adding a new gated
        // slice in api/query.ts automatically extends this check.
        for (const gated of ALL_GATED_KEYS) {
            expect(res.body[gated], `gated slice "${gated}" leaked to Client`).toBeUndefined();
        }
        // The retired keys (the mocked getState below still emits them) leave for EVERY caller.
        for (const retired of RETIRED_BUNDLE_KEYS) {
            expect(res.body[retired], `retired key "${retired}" leaked`).toBeUndefined();
        }
        // Sanity: the mocked getState() bundle below must actually emit the gated slices
        // this asserts against (so the check can't pass vacuously). The mock returns
        // warrants/intel*/hr*/operations* plus the Discord escalation map, which are
        // exactly today's GATED_BUNDLE_SLICES.
        expect(ALL_GATED_KEYS).toEqual(
            expect.arrayContaining([
                'hr', 'operations', 'operationTemplates',
                // The settings/discord admin:access subset gates were no-ops because
                // this identical data rode `main` + initial-state instead.
                'hrConfig', 'syncedDiscordRoles', 'rankMappings', 'roleMappings',
            ]),
        );

        // intelSharingConfig is NOT a bundle slice — it is deleted unconditionally by
        // stripSecrets, so it is absent from the pinned key list above for a reason
        // ALL_GATED_KEYS can never explain. Pin that here so a reader doesn't "fix"
        // the omission by adding it to GATED_BUNDLE_SLICES (which would hand it to
        // any admin:access holder).
        expect(ALL_GATED_KEYS).not.toContain('intelSharingConfig');
        expect(res.body.intelSharingConfig).toBeUndefined();
    });

    // The gates must be a permission boundary, not a blanket removal — otherwise the Admin console's Discord sync +
    // probation UIs render empty and the "fix" is a functional regression that only the humans notice. The Discord
    // rank/role map is read on admin:config:discord, the Discord page's own permission — not admin:access, a seeded
    // Dispatcher default that never had a screen for it.
    it('admin (admin:access + hr:view + admin:config:discord) → still receives hrConfig and the Discord rank/role map', async () => {
        h.ctx = TENANT; h.decoded = { userId: 7 }; h.user = { ...adminUser, permissions: [...adminUser.permissions, 'admin:config:discord'] };
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.hr).toEqual({ applications: [] });
        expect(res.body.hrConfig).toEqual({ probationDays: 30 });
        expect(res.body.syncedDiscordRoles).toEqual([{ id: 'dr1', name: 'Officer' }]);
        expect(res.body.rankMappings).toEqual({ dr1: 'rank-3' });
        expect(res.body.roleMappings).toEqual({ dr1: 'role-admin' });
        // …but the federation ceiling is withheld even from admin:access — the Admin
        // console reads it through the admin:config:api-gated RPC, not the boot bundle.
        expect(res.body.intelSharingConfig).toBeUndefined();
    });

    // The role NAMES are the EAM composer's ping list (components/eam/EamComposer.tsx). The seeded Dispatcher sends
    // EAMs (admin:broadcast:eam) without admin:config:discord: it keeps the names and never gets the mapping.
    it('the seeded Dispatcher (admin:broadcast:eam, no admin:config:discord) keeps the synced role names for the EAM ping list, never the mapping', async () => {
        const { DISPATCHER_DEFAULT_PERMS } = await import('../lib/db/seeder');
        expect(DISPATCHER_DEFAULT_PERMS).toContain('admin:broadcast:eam');
        expect(DISPATCHER_DEFAULT_PERMS).not.toContain('admin:config:discord');
        h.ctx = TENANT; h.decoded = { userId: 7 }; h.user = { ...adminUser, permissions: [...DISPATCHER_DEFAULT_PERMS] };
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.syncedDiscordRoles).toEqual([{ id: 'dr1', name: 'Officer' }]);
        expect(res.body.rankMappings).toBeUndefined();
        expect(res.body.roleMappings).toBeUndefined();
    });

    it('admin:access alone (the seeded Dispatcher default) no longer receives the Discord rank/role map', async () => {
        h.ctx = TENANT; h.decoded = { userId: 7 }; h.user = adminUser;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        // vacuity: the same caller still gets the slices admin:access and hr:view do open
        expect(res.body.hrConfig).toEqual({ probationDays: 30 });
        expect(res.body.syncedDiscordRoles).toBeUndefined();
        expect(res.body.rankMappings).toBeUndefined();
        expect(res.body.roleMappings).toBeUndefined();
    });

    // There is no org-owner bypass. The fixture sets `auth_user_id` equal to the org's owner id (no code path writes the column;
    // were it ever written, it would still grant nothing): holding no permissions, the owner gets no gated slice.
    it('org OWNER fixture (auth_user_id equal to the owner id) → gets NO bypass; gated slices are stripped', async () => {
        h.ctx = TENANT; h.decoded = { userId: 8 }; h.user = ownerUser;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.hrConfig).toBeUndefined();
        expect(res.body.syncedDiscordRoles).toBeUndefined();
        expect(res.body.rankMappings).toBeUndefined();
        expect(res.body.roleMappings).toBeUndefined();
        expect(res.body.intelSharingConfig).toBeUndefined();
    });

    // The production shape of the same user: owner of the org, no permissions, and
    // auth_user_id ABSENT (because no code path writes it and USER_BASE_COLS does not
    // select it). This is what an org owner on the tenant dashboard actually looks like,
    // so this is the real entitlement: none, as for the fixture above.
    it('org OWNER, production shape (no auth_user_id) → gets NO bypass; gated slices are stripped', async () => {
        h.ctx = TENANT; h.decoded = { userId: 8 };
        h.user = { id: 8, organizationId: 'org-1', role: 'Member', permissions: [] };
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.hrConfig).toBeUndefined();
        expect(res.body.syncedDiscordRoles).toBeUndefined();
        expect(res.body.rankMappings).toBeUndefined();
        expect(res.body.roleMappings).toBeUndefined();
        // Holding no staff view perm, they are Client-tier for the roster too — an
        // owner with no permissions does not get one.
        expect(res.body).not.toHaveProperty('users');
        expect(res.body).not.toHaveProperty('usersMeta');
    });
});

// `main` is the subset the whole bug hid behind: it is UNGATED (absent from
// SUBSET_REQUIRED_PERMISSION, any authed member may fetch it) and it merges the
// entire settings blob — `state = { ...mainState, ...settings }`. So the
// `settings: 'admin:access'` / `discord: 'admin:access'` subset entries only ever
// fail-closed a direct ?subset=settings probe the client never makes; the real
// boundary is stripUnpermittedBundleSlices + stripSecrets running on this response.
describe('GET /api/query?subset=main — settings blob is filtered, not shipped whole', () => {
    it('TENANT + Client → brandingConfig survives, hrConfig and intelSharingConfig do not', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = clientUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.calls.getMainState).toBe(1);
        // Benign branding still rides `main` — the gate must not nuke the blob wholesale.
        expect(res.body.brandingConfig).toEqual({ name: 'Lyra Org', iconUrl: '/icon.svg' });
        expect(res.body.hrConfig).toBeUndefined();
        expect(res.body.intelSharingConfig).toBeUndefined();

        // The roster drop on `main`, not just on initial-state. These are two different
        // routes into projectBundleForViewer and only the initial-state one was pinned.
        // The mock returns a 3-person roster, so a projection that silently stopped
        // running fails here.
        expect(res.body).not.toHaveProperty('users');
        // Nor the roster's size, via its meta.
        expect(res.body).not.toHaveProperty('usersMeta');
        // …and the scalar that stands in for the roster they no longer get. This is the
        // whole reason dropping `users` does not take request creation offline.
        expect(res.body.onDutyCount).toBe(2);
    });

    it('TENANT + member with hr:view → hrConfig rides main, intelSharingConfig still does not', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.hrConfig).toEqual({ probationDays: 30 });
        expect(res.body.intelSharingConfig).toBeUndefined();
        // The other direction of the same gate: a staff caller keeps the WHOLE roster.
        // Without this, over-blocking (dropping the slice for everyone) would look
        // identical to a passing test.
        expect(res.body.users).toHaveLength(3);
        // …with its meta.
        expect(res.body.usersMeta).toEqual({ cap: 10_000, returned: 3, saturated: false, oldestIncludedAt: null });
    });
});

// =============================================================================
// ORG SUSPENSION on the read path + tenant notices
// =============================================================================
// Each pin was PROVEN RED by mutating api/query.ts in memory and restoring it from
// a byte-checked backup (never git checkout):
//   * the initial-state suspended branch removed (`if (false && ctx.type…`)
//       -> 3 red: the unauth envelope, the authed envelope, "token never consulted"
//   * the handleState suspended branch removed
//       -> 2 red: subset=main refused, no-token subset refused
//   * the feed suspended branch removed (`if (false && enforcement.suspended)`)
//       -> 1 red: feed 403
//   * SUSPENDED_BOOT_KEYS envelope widened (`{ suspended: true, brandingConfig, slug: ctx.slug }`)
//       -> 1 red: the exact-keys pin
//   * settings subset drops platformNotices
//       -> 1 red: "settings subset carries platformNotices"
//   * audience flipped (`? 'members' : 'clients'`)
//       -> 2 red: the Client boot pin above + "a member gets the members audience"
describe('GET /api/query — suspended org', () => {
    const SUSPENDED_TENANT = { ...TENANT, suspended: true };

    it('initial-state, no token → 200 with EXACTLY { suspended, brandingConfig, themeConfig }; public branding + public theme only; no org data read', async () => {
        h.ctx = SUSPENDED_TENANT; h.decoded = null; h.user = null;
        // loginTitle is a PUBLIC_BRANDING_KEY; eamSoundUrl is not.
        h.brandingExtra = { loginTitle: 'Welcome', eamSoundUrl: '/eam.mp3' };
        // The ORG OFFLINE door wears the org: the theme rides through the SAME public picker
        // as the login boot — accent normalised, surface only as a ground literal, anything
        // else in the blob dropped.
        h.themeBlob = { enabled: true, accent: '#7C3AED', surface: 'light', internalRampCache: 'x' };
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }), res);
        expect(res.statusCode).toBe(200);
        expect(Object.keys(res.body).sort()).toEqual([...SUSPENDED_BOOT_KEYS].sort());
        expect(res.body.suspended).toBe(true);
        // pickPublicBranding: the login-screen keys survive, the operational key does not.
        expect(res.body.brandingConfig).toEqual({ name: 'Lyra Org', iconUrl: '/icon.svg', loginTitle: 'Welcome' });
        expect(res.body.themeConfig).toEqual({ enabled: true, accent: '#7c3aed', surface: 'light' });
        expect(res.body).not.toHaveProperty('discordConfig');
        expect(res.body).not.toHaveProperty('config');
        expect(res.body).not.toHaveProperty('currentUser');
        expect(JSON.stringify(res.body)).not.toMatch(/reason/i);
        expect(h.calls.getState).toBe(0);
        expect(h.calls.getMainState).toBe(0);
    });

    it('initial-state, valid same-org session → the SAME payload; the token is never consulted and no bundle is built', async () => {
        h.ctx = SUSPENDED_TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(Object.keys(res.body).sort()).toEqual([...SUSPENDED_BOOT_KEYS].sort());
        expect(res.body).not.toHaveProperty('currentUser');
        expect(res.body).not.toHaveProperty('platformNotices');
        // no stored theme ⇒ the picker's { enabled: false }, never an absent key (the client's slice setter needs the object)
        expect(res.body.themeConfig).toEqual({ enabled: false });
        expect(h.calls.getState).toBe(0);
        expect(h.noticeAudiences).toEqual([]);
    });

    it('state?subset=main, valid session → 403 { suspended, notice } and the subset is never read', async () => {
        h.ctx = SUSPENDED_TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), res);
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ suspended: true, notice: expect.any(String) });
        expect(res.body.notice).toMatch(/closed/i);
        expect(res.body.force_logout).toBeUndefined();
        expect(h.calls.getMainState).toBe(0);
    });

    it('state?subset=main, no token → the same 403 envelope (refused before the token is resolved)', async () => {
        h.ctx = SUSPENDED_TENANT;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }), res);
        expect(res.statusCode).toBe(403);
        expect(res.body.suspended).toBe(true);
        expect(h.calls.getMainState).toBe(0);
    });

    it('feed with a valid key for a suspended org → 403 { suspended, notice } and no intel is read', async () => {
        h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra' };
        h.enforcement = { ...h.enforcement, suspended: true, suspendedAt: '2026-09-10T00:00:00.000Z' };
        const res = mockRes();
        await handler({ method: 'GET', query: { target: 'feed' }, headers: { 'x-api-key': 'k' } } as any, res);
        expect(res.statusCode).toBe(403);
        expect(res.body).toEqual({ suspended: true, notice: expect.any(String) });
        expect(h.calls.getPublicFeedData).toBe(0);
    });

    it('feed: an enforcement read failure is a 503, never a suspension and never intel', async () => {
        h.ctx = { type: 'TENANT', organizationId: 'org-1', slug: 'lyra' };
        h.enforcementThrows = true;
        const res = mockRes();
        await handler({ method: 'GET', query: { target: 'feed' }, headers: { 'x-api-key': 'k2' } } as any, res);
        expect(res.statusCode).toBe(503);
        expect(res.body.suspended).toBeUndefined();
        expect(h.calls.getPublicFeedData).toBe(0);
    });

    it('a NON-suspended org is untouched: the boot still carries the bundle', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.suspended).toBeUndefined();
        expect(h.calls.getState).toBe(1);
    });
});

describe('GET /api/query — tenant notices ride the settings reads (main + settings) and the boot', () => {
    it('state?subset=settings carries platformNotices for a member (members audience)', async () => {
        // `settings` is admin:access-gated (SUBSET_REQUIRED_PERMISSION); the admin
        // fixture holds it and is not a Client, so the audience is members.
        h.ctx = TENANT; h.decoded = { userId: 7 }; h.user = adminUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'settings' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.noticeAudiences).toEqual(['members']);
        expect(res.body.platformNotices).toEqual([expect.objectContaining({ id: 'n1', audience: 'members' })]);
        // Alongside, not instead of, the settings blob.
        expect(res.body.brandingConfig).toBeDefined();
    });

    it('a member gets the members audience on the boot bundle too', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(h.noticeAudiences).toEqual(['members']);
        expect(res.body.platformNotices).toHaveLength(1);
    });

    // A reading for the owner: the platform notices' audience is the ONE Client pick left on the fail-open form.
    // Platform text, not org data: failing closed would hide an incident notice from every member of a broken org.
    it('while the Client role cannot be placed, a staff member still reads the members set; a member with no staff permission the Clients set', async () => {
        h.unplaced = true;
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'platform_notices' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.subsetAsks).toEqual([{ organizationId: 'org-1', audience: 'members' }]);
        h.user = { ...memberUser, permissions: [] };
        await handler(mockReq({ target: 'state', subset: 'platform_notices' }, 'tok'), mockRes());
        expect(h.subsetAsks.map((a) => a.audience)).toEqual(['members', 'clients']);
    });

    it('the unauthenticated boot never carries notices and never asks for them', async () => {
        h.ctx = TENANT; h.decoded = null; h.user = null;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toHaveProperty('platformNotices');
        expect(h.noticeAudiences).toEqual([]);
    });

    // `main` is the settings read every member actually makes (on reconnect and on
    // settings_update); the admin-gated `settings` subset is not. Delivery that only
    // rode the latter was boot-only in practice.
    it('a main refresh carries platformNotices for a member (members audience)', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body).toHaveProperty('platformNotices');
        expect(h.noticeAudiences).toEqual(['members']);
    });

    // `[]` on a failed read told an open tab that nothing was live, and its setter took it as the answer; an incident
    // the member could not dismiss vanished mid-fault, and the stamp, unchanged, never asked again. A failed read is
    // now an ABSENT key, so the tab keeps what it shows; the boot still never fails on notices; and no settings row
    // of that name ever stands in for the server's answer.
    it('a notices read that fails leaves the key OFF the boot, `main` and `settings` — never `[]`, never a settings row', async () => {
        h.noticesFail = true; h.strayNotices = true;
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const boot = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), boot);
        expect(boot.statusCode).toBe(200);
        expect(boot.body.currentUser).toBeDefined();
        expect(boot.body).not.toHaveProperty('platformNotices');
        const main = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), main);
        expect(main.statusCode).toBe(200);
        expect(main.body).not.toHaveProperty('platformNotices');
        h.decoded = { userId: 7 }; h.user = adminUser;
        const settings = mockRes();
        await handler(mockReq({ target: 'state', subset: 'settings' }, 'tok'), settings);
        expect(settings.statusCode).toBe(200);
        expect(settings.body).not.toHaveProperty('platformNotices');
        expect(settings.body.brandingConfig).toBeDefined();
        expect(h.noticeAudiences).toEqual(['members', 'members', 'members']);
    });

    it('a notices read that lands is the server\'s answer on all three, whatever a settings row of that name holds', async () => {
        h.strayNotices = true;
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        for (const query of [{ target: 'initial-state' }, { target: 'state', subset: 'main' }]) {
            const res = mockRes();
            await handler(mockReq(query, 'tok'), res);
            expect(res.body.platformNotices, JSON.stringify(query)).toEqual([expect.objectContaining({ id: 'n1' })]);
        }
        h.decoded = { userId: 7 }; h.user = adminUser;
        const settings = mockRes();
        await handler(mockReq({ target: 'state', subset: 'settings' }, 'tok'), settings);
        expect(settings.body.platformNotices).toEqual([expect.objectContaining({ id: 'n1' })]);
    });
});

// The duty board is the ONE reading. DataContext re-pulls the `duty` subset on EVERY
// duty_update broadcast, which every org member receives, so a 403 for a Client would be
// an unhandled rejection on every flip for the whole session — and the Client is exactly
// who needs `{ mode, onDutyCount }`. The viewer-shaping (shifts stripped, presence
// bucketed) lives INSIDE getDutyBoard, so the read path's whole job is: always 200 for an
// authed member, and pass the viewer through.
describe('GET /api/query?subset=duty — always 200 for an authed member, shaped by the db layer', () => {
    it('TENANT + Client → 200 with the board; getDutyBoard is asked with THIS viewer', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = clientUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'duty' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body).toEqual({ mode: 'availability', onDutyCount: 2, shifts: [] });
        // The viewer reaches the db layer — that is where "no shifts for a Client" is decided.
        expect(h.dutyBoardCalls).toEqual([{ organizationId: 'org-1', viewerId: 5 }]);
    });

    it('TENANT + Member → 200, same shape, same viewer pass-through', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'duty' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.dutyBoardCalls).toEqual([{ organizationId: 'org-1', viewerId: 6 }]);
    });

    it('no token → 403 and the board is never read', async () => {
        h.ctx = TENANT; h.decoded = null; h.user = null;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'duty' }), res);
        expect(res.statusCode).toBe(403);
        expect(h.calls.getDutyBoard).toBe(0);
    });

    it('the old users_presence subset is gone — an unknown subset is a 400, not a bundle', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'users_presence' }, 'tok'), res);
        expect(res.statusCode).toBe(400);
        expect(h.calls.getState).toBe(0);
    });

    it('rides `main` for a Client too, so the header chip repaints on reconnect', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = clientUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.duty).toEqual({ mode: 'availability', onDutyCount: 2, shifts: [] });
        expect(res.body.dutyMode).toBe('availability');
        expect(h.dutyBoardCalls).toEqual([{ organizationId: 'org-1', viewerId: 5 }]);
    });

    it('the unauthenticated boot carries NOTHING about duty and never reads the board', async () => {
        h.ctx = TENANT; h.decoded = null; h.user = null;
        h.brandingExtra = { dutyMode: 'availability', dutyTimeoutMinutes: 30 };
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }), res);
        expect(res.statusCode).toBe(200);
        expect(res.body).not.toHaveProperty('duty');
        expect(res.body).not.toHaveProperty('dutyMode');
        expect(res.body).not.toHaveProperty('onDutyCount');
        expect(res.body.brandingConfig).not.toHaveProperty('dutyMode');
        expect(res.body.brandingConfig).not.toHaveProperty('dutyTimeoutMinutes');
        expect(h.calls.getDutyBoard).toBe(0);
    });
});

// The `platform_notices` subset (the release_notices precedent): 200 for EVERY authed member, Clients
// included, the audience chosen on the server by the system Client ROLE ID; never unauthenticated.
describe('GET /api/query?subset=platform_notices — every authed member, the audience by the Client ROLE ID', () => {
    it('a member reads the members set: the slot\'s notices and the changelog\'s lines, nothing else', async () => {
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'platform_notices' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.subsetAsks).toEqual([{ organizationId: 'org-1', audience: 'members' }]);
        expect(Object.keys(res.body).sort()).toEqual(['platformIncidents', 'platformNotices', 'platformNoticesStamp']);
        expect(res.body.platformIncidents).toHaveLength(1);
    });

    it('a Client reads the clients set — a 200, never a 403: a Client is an audience of its own', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = clientUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'platform_notices' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(h.subsetAsks).toEqual([{ organizationId: 'org-1', audience: 'clients' }]);
    });

    it('nothing on the query string reaches the reader (the audience and the org are the server\'s)', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = clientUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'platform_notices', audience: 'members', organizationId: 'org-2' }, 'tok'), res);
        expect(h.subsetAsks).toEqual([{ organizationId: 'org-1', audience: 'clients' }]);
    });

    it('no session, or a session for another org → 403, and the reader is never asked', async () => {
        h.ctx = TENANT; h.decoded = null; h.user = null;
        const anon = mockRes();
        await handler(mockReq({ target: 'state', subset: 'platform_notices' }), anon);
        expect(anon.statusCode).toBe(403);
        h.decoded = { userId: 6 }; h.user = { ...memberUser, organizationId: 'org-2' };
        const foreign = mockRes();
        await handler(mockReq({ target: 'state', subset: 'platform_notices' }, 'tok'), foreign);
        expect(foreign.statusCode).toBe(403);
        expect(h.subsetAsks).toEqual([]);
    });

    it('during maintenance a member who does not pass reads nothing (the 503 gate covers it)', async () => {
        h.platformSettings = { maintenance_mode: true };
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'state', subset: 'platform_notices' }, 'tok'), res);
        expect(res.statusCode).toBe(503);
        expect(h.subsetAsks).toEqual([]);
    });
});

// Maintenance on the boot. The server decides who passes and says so; a member who does not pass is sent
// the maintenance boot and nothing is read for them beyond the branding.
describe('GET /api/query?target=initial-state — maintenance in the boot', () => {
    const MAINT = { maintenance_mode: true, maintenance_message: 'Moving the database', maintenance_scope: 'tenants_only', maintenance_started_at: '2026-10-02T03:00:00Z' };
    /** A bare close seen by a caller it holds: no window, so nothing to draw but the operator's words. */
    const HELD = { on: true, bypass: false, phase: 'closed', window: null };

    it('a member who does not pass gets the maintenance boot and NOTHING read for it: no state, no notices, no duty', async () => {
        h.platformSettings = MAINT; h.bypass = false;
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(Object.keys(res.body).sort()).toEqual([...MAINTENANCE_BOOT_KEYS].sort());
        expect(res.body.maintenance).toEqual(HELD);
        expect(res.body).not.toHaveProperty('currentUser');
        // The tenant picker: the message reaches the screen; the scope and the start never do.
        expect(res.body.platformSettings).toEqual({ maintenance_mode: true, maintenance_message: 'Moving the database' });
        expect(res.body.brandingConfig).toEqual({ name: 'Lyra Org', iconUrl: '/icon.svg' });
        expect(h.calls.getState).toBe(0);
        expect(h.calls.getDutyBoard).toBe(0);
        expect(h.noticeAudiences).toEqual([]);
        expect(h.bypassAsked).toEqual(['tok']);
    });

    it('a Dispatcher-shaped member whose role READS "Admin" is held at maintenance when the server says they do not pass', async () => {
        h.platformSettings = MAINT; h.bypass = false;
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = { ...memberUser, role: 'Admin', permissions: ['admin:access', 'request:dispatch'] };
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.body.maintenance).toEqual(HELD);
        expect(h.calls.getState).toBe(0);
    });

    it('a member who passes gets the full bundle and is told so', async () => {
        h.platformSettings = MAINT; h.bypass = true;
        h.ctx = TENANT; h.decoded = { userId: 7 }; h.user = adminUser;
        const res = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), res);
        expect(res.statusCode).toBe(200);
        expect(res.body.maintenance).toEqual({ ...HELD, bypass: true });
        expect(h.calls.getState).toBe(1);
        expect(res.body.currentUser).toBeDefined();
        expect(res.body.platformNotices).toHaveLength(1);
    });

    it('the maintenance boot is never more than the signed-out boot: its keys are the public boot\'s plus `maintenance`', async () => {
        h.platformSettings = MAINT; h.bypass = false;
        h.ctx = TENANT; h.decoded = null; h.user = null;
        const pub = mockRes();
        await handler(mockReq({ target: 'initial-state' }), pub);
        // A visitor is told maintenance is on, and nothing is asked to find out whether they pass.
        expect(pub.body.maintenance).toEqual(HELD);
        expect(h.bypassAsked).toEqual([]);
        h.decoded = { userId: 6 }; h.user = memberUser;
        const shed = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), shed);
        const publicKeys = new Set(Object.keys(pub.body));
        for (const key of Object.keys(shed.body)) expect(publicKeys.has(key), `the maintenance boot adds "${key}"`).toBe(true);
    });

    it('maintenance off: no key and nothing asked — and a settings row of that name never stands in for the answer', async () => {
        h.strayMaintenance = true;
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
        const off = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), off);
        expect(off.body).not.toHaveProperty('maintenance');
        expect(h.bypassAsked).toEqual([]);

        h.platformSettings = MAINT; h.bypass = true;
        const on = mockRes();
        await handler(mockReq({ target: 'initial-state' }, 'tok'), on);
        expect(on.body.maintenance).toEqual({ ...HELD, bypass: true });

        h.platformSettings = {};
        const main = mockRes();
        await handler(mockReq({ target: 'state', subset: 'main' }, 'tok'), main);
        expect(main.statusCode).toBe(200);
        expect(main.body).not.toHaveProperty('maintenance');
    });
});

// The window on the read path. `passesMaintenance` is stubbed (its logic: tests/maintenanceAdmin.test.ts); the settings read,
// the phase and the boot's branches are real. Mutation-proved: the closed boot moved below resolveContext (the moving-database
// cases go red); the pause gated here (the reads case).
describe('GET /api/query — the maintenance window', () => {
    const HOUR = 3_600_000;
    const windowIn = (phase: 'announced' | 'paused' | 'closed', over: Record<string, unknown> = {}) => {
        const offset = { announced: 2 * HOUR, paused: -HOUR, closed: -3 * HOUR }[phase];
        const now = Date.now();
        return {
            v: 1, id: 'win-1', rev: 3, notice_id: 'notice-9', scope: 'platform_wide', pause_at: new Date(now + offset).toISOString(), close_at: new Date(now + offset + 2 * HOUR).toISOString(),
            expected_end: new Date(now + offset + 4 * HOUR).toISOString(), first_expected_end: new Date(now + offset + 4 * HOUR).toISOString(), paused_at: null, closed_at: null,
            title: 'Moving the database', still_works: 'Nothing else changes.', update: null, created_at: null, created_by: 'operator-uid', ...over,
        };
    };
    const hostReq = (query: Record<string, string>, host: string, token?: string) => ({ ...mockReq(query, token), headers: { ...(token ? { cookie: `myrsi_session=${token}` } : {}), host } });

    describe('the pause leaves reads alone', () => {
        it('a member reads as usual, and the boot tells them it is paused', async () => {
            h.platformSettings = { maintenance_window: windowIn('paused') }; h.bypass = false;
            h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
            const read = mockRes();
            await handler(mockReq({ target: 'state', subset: 'platform_notices' }, 'tok'), read);
            expect(read.statusCode).toBe(200);
            const boot = mockRes();
            await handler(mockReq({ target: 'initial-state' }, 'tok'), boot);
            expect(boot.statusCode).toBe(200);
            expect(h.calls.getState).toBe(1);
            expect(boot.body.maintenance).toMatchObject({ on: false, bypass: false, phase: 'paused' });
            expect(boot.body.maintenance.window.title).toBe('Moving the database');
        });
    });

    describe('announced', () => {
        it('the boot carries the key for a member, and asks nothing to find out who passes', async () => {
            h.platformSettings = { maintenance_window: windowIn('announced') };
            h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
            const boot = mockRes();
            await handler(mockReq({ target: 'initial-state' }, 'tok'), boot);
            expect(boot.body.maintenance).toMatchObject({ on: false, bypass: false, phase: 'announced' });
            expect(h.calls.getState).toBe(1);
            expect(h.bypassAsked).toEqual([]);
        });

        it('the unauthenticated boot carries the same: the door shows the strips', async () => {
            h.platformSettings = { maintenance_window: windowIn('announced') };
            h.ctx = TENANT; h.decoded = null; h.user = null;
            const boot = mockRes();
            await handler(mockReq({ target: 'initial-state' }), boot);
            expect(boot.body.maintenance).toMatchObject({ on: false, bypass: false, phase: 'announced' });
            const text = JSON.stringify(boot.body);
            for (const leak of ['operator-uid', 'notice-9', 'win-1']) expect(text, leak).not.toContain(leak);
        });

        it('a platform-wide window does: the landing page shows it too', async () => {
            h.platformSettings = { maintenance_window: windowIn('announced') };
            h.ctx = { type: 'LANDING' }; h.decoded = null; h.user = null;
            const boot = mockRes();
            await handler(hostReq({ target: 'initial-state' }, 'myrsi.org'), boot);
            expect(boot.body.maintenance).toMatchObject({ on: false, phase: 'announced' });
        });
    });

    describe('closed by the clock', () => {
        it('a held member: the closed boot and nothing read for them; maintenance_mode is false and it still holds', async () => {
            h.platformSettings = { maintenance_window: windowIn('closed') }; h.bypass = false;
            h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
            const boot = mockRes();
            await handler(mockReq({ target: 'initial-state' }, 'tok'), boot);
            expect(boot.statusCode).toBe(200);
            expect(Object.keys(boot.body).sort()).toEqual([...MAINTENANCE_BOOT_KEYS].sort());
            expect(boot.body.maintenance).toMatchObject({ on: true, bypass: false, phase: 'closed' });
            expect(boot.body.maintenance.window.reference).toMatch(/^MNT-/);
            expect(h.calls.getState).toBe(0);
        });

        it('a member who passes gets the bundle, told so', async () => {
            h.platformSettings = { maintenance_window: windowIn('closed') }; h.bypass = true;
            h.ctx = TENANT; h.decoded = { userId: 7 }; h.user = adminUser;
            const boot = mockRes();
            await handler(mockReq({ target: 'initial-state' }, 'tok'), boot);
            expect(boot.body.maintenance).toMatchObject({ on: true, bypass: true, phase: 'closed' });
            expect(h.calls.getState).toBe(1);
        });

        it('state reads: 503 PLATFORM_CLOSED with the window, the reader never runs', async () => {
            h.platformSettings = { maintenance_window: windowIn('closed') }; h.bypass = false;
            h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
            const res = mockRes();
            await handler(mockReq({ target: 'state', subset: 'platform_notices' }, 'tok'), res);
            expect(res.statusCode).toBe(503);
            expect(res.body.code).toBe('PLATFORM_CLOSED');
            expect(res.body.window.title).toBe('Moving the database');
            expect(h.subsetAsks).toEqual([]);
        });
    });

    // The landing page's and the portal's walls read the pair off these settings, and the stored scope is the last bare close's. The portal's Help chip reads
    // the pair too. Mutation-proved: pickPlatformHostSettings back to the raw pick (the first two go red); its maintenanceScopeOf pinned to tenants_only (the
    // bypass case).
    describe('a window closed by hand, beside the scope of an old bare close', () => {
        const wallUp = (ps: any) => !!(ps?.maintenance_mode && ps?.maintenance_scope === 'platform_wide');
        const closedByHand = (scope: string, oldScope: string) => ({
            maintenance_mode: true, maintenance_scope: oldScope, maintenance_message: 'Back by 03:00 UTC on Oct 5.',
            maintenance_window: windowIn('announced', { scope, closed_at: new Date().toISOString() }),
        });

        it('the switch off says nothing new: the settings go out as stored', async () => {
            h.platformSettings = { maintenance_mode: false, maintenance_scope: 'platform_wide' }; h.bypass = false;
            h.ctx = { type: 'LANDING' } as never; h.decoded = null; h.user = null;
            const boot = mockRes();
            await handler(hostReq({ target: 'initial-state' }, 'myrsi.org'), boot);
            expect(boot.body.platformSettings).toEqual({ maintenance_mode: false, maintenance_scope: 'platform_wide' });
        });

        it('the tenant host is closed by the tenants-only one all the same', async () => {
            h.platformSettings = closedByHand('tenants_only', 'platform_wide'); h.bypass = false;
            h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = memberUser;
            const boot = mockRes();
            await handler(mockReq({ target: 'initial-state' }, 'tok'), boot);
            expect(boot.body.maintenance).toMatchObject({ on: true, bypass: false, phase: 'closed' });
            expect(h.calls.getState).toBe(0);
        });
    });

    describe('a database that is moving: decided from the settings read alone', () => {
        const withContext = async (ctx: unknown) => {
            h.platformSettings = { maintenance_window: windowIn('closed') }; h.bypass = false;
            h.ctx = ctx as never; h.decoded = { userId: 6 }; h.user = memberUser;
        };

        it('an org lookup that fails (resolves to nothing) still draws the closed page, not "org not found"', async () => {
            await withContext({ type: 'UNKNOWN', slug: 'lyra' });
            const boot = mockRes();
            await handler(mockReq({ target: 'initial-state' }, 'tok'), boot);
            expect(boot.statusCode).toBe(200);
            expect(boot.body.maintenance).toMatchObject({ on: true, phase: 'closed' });
            expect(boot.body).not.toHaveProperty('orgNotFound');
            expect(boot.body.brandingConfig).toEqual({});
            expect(boot.body.organizationId).toBeUndefined();
        });

        it('nothing beyond the settings is needed: no member, no bundle, no duty, no notices', async () => {
            await withContext(TENANT);
            h.user = null;
            const boot = mockRes();
            await handler(mockReq({ target: 'initial-state' }, 'tok'), boot);
            expect(boot.statusCode).toBe(200);
            expect(boot.body.maintenance.on).toBe(true);
            expect(h.calls.getState).toBe(0);
            expect(h.calls.getDutyBoard).toBe(0);
            expect(h.noticeAudiences).toEqual([]);
        });

        it('a context read that hangs: the closed page answers at the bound, without the org', async () => {
            await withContext(TENANT);
            const context = await import('../lib/context');
            const hung = vi.spyOn(context, 'resolveContext').mockReturnValue(new Promise(() => undefined));
            vi.useFakeTimers();
            try {
                const boot = mockRes();
                const answered = handler(mockReq({ target: 'initial-state' }, 'tok'), boot);
                await vi.advanceTimersByTimeAsync(2_000);
                await answered;
                expect(boot.statusCode).toBe(200);
                expect(boot.body.maintenance.on).toBe(true);
                expect(boot.body.brandingConfig).toEqual({});
            } finally {
                vi.useRealTimers();
                hung.mockRestore();
            }
        });
    });
});

// ── The Wiki's reads ───────────────────────────────────────────────────────────────────────────────────
describe('GET /api/query — the Wiki reads', () => {
    const PAGE = '5a000000-0000-4000-8000-000000000001';
    const asMember = (permissions: string[]) => { h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = { ...memberUser, permissions }; };
    const get = async (query: Record<string, string>) => { const res = mockRes(); await handler(mockReq({ target: 'state', ...query }, 'tok'), res); return res; };

    it('a Client is refused every Wiki read by the Client ROLE, whatever the role holds, and no reader runs', async () => {
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = { ...clientUser, permissions: ['wiki:view', 'wiki:edit_page', 'wiki:delete_page'] };
        for (const subset of ['wiki', 'wiki_page', 'wiki_link_targets', 'wiki_delete_preview', 'wiki_classify_preview', 'wiki_home', 'wiki_search']) {
            const res = await get({ subset, id: PAGE, q: 'a' });
            expect(res.statusCode, subset).toBe(403);
        }
        expect(h.wikiCalls).toEqual([]);
    });

    it('without wiki:view no Wiki read runs', async () => {
        asMember(['hr:view']);
        for (const subset of ['wiki', 'wiki_page', 'wiki_link_targets', 'wiki_classify_preview', 'wiki_home', 'wiki_search']) expect((await get({ subset, id: PAGE, q: 'a' })).statusCode, subset).toBe(403);
        expect(h.wikiCalls).toEqual([]);
    });

    it('the tree rides with its meta', async () => {
        asMember(['wiki:view']);
        const res = await get({ subset: 'wiki' });
        expect(res.statusCode).toBe(200);
        expect(res.body.wikiPages).toEqual([{ id: 'p1', title: 'T' }]);
        expect(res.body.wikiPagesMeta).toEqual({ cap: 10_000, returned: 1, saturated: false, oldestIncludedAt: null });
    });

    it('a page: a malformed id is refused unread; a page the reader may not see (missing, foreign or unreadable) is ONE 404 in words', async () => {
        asMember(['wiki:view']);
        expect((await get({ subset: 'wiki_page', id: '../x' })).statusCode).toBe(400);
        expect(h.wikiCalls).toEqual([]);
        const res = await get({ subset: 'wiki_page', id: PAGE.toUpperCase() });
        expect(res.statusCode).toBe(404);
        expect(res.body).toEqual({ message: 'That page is not available.' });
        h.wikiPage = { id: PAGE, title: 'Page' };
        const ok = await get({ subset: 'wiki_page', id: PAGE });
        expect(ok.statusCode).toBe(200);
        expect(ok.body.wikiPage).toEqual({ id: PAGE, title: 'Page' });
    });

    it('the delete preview sits on wiki:delete_page, then the page\'s one 404', async () => {
        asMember(['wiki:view', 'wiki:edit_page']);
        expect((await get({ subset: 'wiki_delete_preview', id: PAGE })).statusCode).toBe(403);
        expect(h.wikiCalls).toEqual([]);
        asMember(['wiki:view', 'wiki:delete_page']);
        const gone = await get({ subset: 'wiki_delete_preview', id: PAGE });
        expect(gone.statusCode).toBe(404);
        expect(gone.body).toEqual({ message: 'That page is not available.' });
    });

    it('the classify preview is a writer\'s tool (wiki:add_page or wiki:edit_page), its values shape-checked, its unreadable page one 404', async () => {
        asMember(['wiki:view']);
        expect((await get({ subset: 'wiki_classify_preview', level: '2' })).statusCode).toBe(403);
        expect(h.wikiCalls).toEqual([]);
        asMember(['wiki:view', 'wiki:add_page']);
        expect((await get({ subset: 'wiki_classify_preview', level: '-1' })).statusCode).toBe(400);
        expect((await get({ subset: 'wiki_classify_preview', level: '1', caveats: '1,x' })).statusCode).toBe(400);
        expect((await get({ subset: 'wiki_classify_preview', level: '1', from: 'nope' })).statusCode).toBe(400);
        expect(h.wikiCalls).toEqual([]);
        const ok = await get({ subset: 'wiki_classify_preview', level: '2', caveats: '3,4', from: PAGE });
        expect(ok.statusCode).toBe(200);
        expect(ok.body.wikiClassifyPreview).toEqual({ readers: 3 });
        expect(h.wikiCalls).toEqual([['classify', { level: 2, caveatIds: [3, 4], sourcePageId: PAGE, targetPageId: null }]]);
        h.wikiClassify = { kind: 'gone' };
        const gone = await get({ subset: 'wiki_classify_preview', level: '2', from: PAGE });
        expect(gone.statusCode).toBe(404);
        expect(gone.body).toEqual({ message: 'That page is not available.' });
    });

    it('The home is read for the acting member; search takes one q and one limit, as sent, for the acting member', async () => {
        asMember(['wiki:view']);
        const home = await get({ subset: 'wiki_home' });
        expect(home.statusCode).toBe(200);
        expect(home.body.wikiHome).toEqual({ writers: { state: 'unavailable' } });
        expect((await get({ subset: 'wiki_search', q: ['a', 'b'] as unknown as string })).statusCode).toBe(400);
        expect((await get({ subset: 'wiki_search', q: 'a', limit: ['1', '2'] as unknown as string })).statusCode).toBe(400);
        const ok = await get({ subset: 'wiki_search', q: '  quantum fuel ', limit: '7' });
        expect(ok.statusCode).toBe(200);
        expect(ok.body.wikiSearch).toEqual({ pages: [], truncated: false, cap: 25, queryUsed: '  quantum fuel ' });
        expect(h.wikiCalls).toEqual([['home', 6], ['search', [6, '  quantum fuel ', '7']]]);
    });

    it('the picker answers the other kinds only (pages come from the tree)', async () => {
        asMember(['wiki:view']);
        expect((await get({ subset: 'wiki_link_targets', q: 'a', kinds: 'page' })).statusCode).toBe(400);
        const ok = await get({ subset: 'wiki_link_targets', q: 'ab', kinds: 'member' });
        expect(ok.statusCode).toBe(200);
        expect(ok.body.wikiLinkTargets).toEqual({ member: [] });
        expect(ok.body.wikiLinkTargetsNarrow).toEqual(['member']);
    });
});

// The wiki home config rides `main` and initial-state from the settings blob. A Client never reads the Wiki, so it
// leaves for a caller on the Client ROLE whatever their role holds; every other wiki:view holder gets it projected for
// them (wikiHomeForReader: a featured page they may not read leaves no id).
describe('GET /api/query — the wiki home config', () => {
    const HOME = { welcomeContent: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Org doctrine welcome' }] }] }, featuredPageIds: ['feat-open', 'feat-hidden'] };
    const read = async (query: Record<string, string>) => { const res = mockRes(); await handler(mockReq(query, 'tok'), res); return res; };
    const MAIN = { target: 'state', subset: 'main' };
    const BOOT = { target: 'initial-state' };

    it('a Client whose role holds wiki:view gets no wiki home config on main or initial-state (and the wiki subset stays 403)', async () => {
        h.wikiHome = HOME;
        h.ctx = TENANT; h.decoded = { userId: 5 }; h.user = { ...clientUser, permissions: ['wiki:view'] };
        expect((await read({ target: 'state', subset: 'wiki' })).statusCode).toBe(403);
        for (const q of [MAIN, BOOT]) {
            const res = await read(q);
            expect(res.statusCode, q.target).toBe(200);
            expect(res.body, q.target).not.toHaveProperty('wikiHomeConfig');
            expect(JSON.stringify(res.body), q.target).not.toContain('Org doctrine welcome');
        }
    });

    it('a member with wiki:view gets it on main and initial-state, projected for THEM: no id of a featured page they may not read', async () => {
        h.wikiHome = HOME;
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = { ...memberUser, permissions: ['wiki:view'] };
        for (const q of [MAIN, BOOT]) {
            h.wikiHomeReaders = [];
            const res = await read(q);
            expect(res.statusCode, q.target).toBe(200);
            expect(res.body.wikiHomeConfig?.featuredPageIds, q.target).toEqual(['feat-open']);
            expect(JSON.stringify(res.body), q.target).not.toContain('feat-hidden');
            expect(h.wikiHomeReaders, q.target).toEqual([expect.objectContaining({ id: 6 })]);
            // The welcome words ride the home's own read (signed there), never this hot path.
            expect(res.body.wikiHomeConfig, q.target).not.toHaveProperty('welcomeContent');
            expect(JSON.stringify(res.body), q.target).not.toContain('Org doctrine welcome');
            expect(res.body.wikiHomeConfig, q.target).not.toHaveProperty('pagesUnchecked');
        }
    });

    it('The projection failing sends neither page key (featured nor Start here), and the rest of the config still leaves', async () => {
        h.wikiHome = { ...HOME, startHerePageId: 'start-hidden' };
        h.wikiHomeFails = true;
        h.ctx = TENANT; h.decoded = { userId: 6 }; h.user = { ...memberUser, permissions: ['wiki:view'] };
        for (const q of [MAIN, BOOT]) {
            const res = await read(q);
            expect(res.statusCode, q.target).toBe(200);
            expect(res.body.wikiHomeConfig, q.target).toBeDefined();
            expect(res.body.wikiHomeConfig, q.target).not.toHaveProperty('featuredPageIds');
            expect(res.body.wikiHomeConfig, q.target).not.toHaveProperty('startHerePageId');
            // And says so, so Edit home never saves "none" over the stored list.
            expect(res.body.wikiHomeConfig.pagesUnchecked, q.target).toBe(true);
            expect(JSON.stringify(res.body), q.target).not.toContain('start-hidden');
            expect(JSON.stringify(res.body), q.target).not.toContain('feat-hidden');
            expect(JSON.stringify(res.body), q.target).not.toContain('Org doctrine welcome');
        }
    });
});
