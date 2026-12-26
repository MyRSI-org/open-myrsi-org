import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The upload endpoints are the THIRD copy of the security spine
// =============================================================================
// POST /api/org/upload is served outside the RPC dispatcher (raw image bytes, not
// a JSON action) and re-implements the spine by hand. It had the hard parts right
// — context resolve, same-origin, tenant auth, write-parity permission gate,
// per-user throttle — and was missing the two NAMESPACE-level gates its siblings
// enforce:
//
//   1. the optional-module feature gate. The dispatcher refuses a disabled
//      module's whole write namespace (OPTIONAL_FEATURE_NAMESPACES) and
//      api/query.ts refuses its read subsets (SUBSET_REQUIRED_FEATURE), but the
//      upload endpoint had neither — so a qm:admin / gov:admin / academy:instruct
//      holder (and every Admin, who holds every permission) could push files into
//      a module the org had switched OFF, burning the org's storage quota on media
//      the dispatcher would then refuse to attach to anything.
//
//   2. the Client-tier namespace denial. api/services.ts CLIENT_DENIED_NAMESPACES
//      and api/query.ts SUBSET_DENIED_TO_CLIENTS both refuse Clients the academy
//      surfaces (tests/academyClientGate.test.ts pins those two halves). The upload
//      endpoint had no `role` reference at all, so an org that granted
//      academy:instruct to its Client role handed a client a write into the
//      PUBLIC-read org media bucket.
//
// Both gates are enforced with the dispatcher's OWN exported registries rather than
// copies, so the three surfaces cannot disagree; the only new fact is
// FEATURE_NAMESPACE (upload feature → owning action namespace), pinned below.
//
// The platform-side sibling (POST /api/portal/upload) had the same class of gap in
// its auth half: it validated the Supabase token but never consulted the session
// revocation watermarks the portal dispatcher checks, so a killed admin session
// kept its write into the public platform-media bucket. Covered at the bottom.

const h = vi.hoisted(() => ({
    ctx: null as any,
    user: null as any,
    features: {} as Record<string, boolean>,
    govEnabled: false,
    audits: [] as any[],
    orgUploads: [] as any[],
    // portal-side state
    portalAuth: { data: { user: { id: 'admin-uid' } }, error: null } as any,
    platformSettings: {} as any,
    tokensValidFrom: null as string | null,
    platformUploads: [] as any[],
    adminActions: [] as any[],
    // Whether the uploader holds a live seat with the power a seat-decided upload needs (legislation: propose).
    seatHolds: true,
    /** The seat read fails (it throws, as readLiveSeatsOf does on a read error or a full page). */
    seatThrows: false,
    seatAsks: [] as Array<{ organizationId: string; userId: number; power: string }>,
    /** The org's system Client role cannot be placed (the fail-closed reading answers "Client" for everyone). */
    clientRoleUnplaced: false,
    /** The store refuses with this message (the picture cap, the hourly limit). */
    uploadThrows: null as string | null,
}));

vi.mock('../lib/db/government/seatAuthority', async (importOriginal) => {
    const actual = await importOriginal<Record<string, unknown>>();
    return {
        ...actual,
        holdsSeatPower: async (organizationId: string, userId: number, power: string) => {
            h.seatAsks.push({ organizationId, userId, power });
            if (h.seatThrows) throw new Error('Could not read your offices.');
            return h.seatHolds;
        },
    };
});

vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({
    securityAudit: (r: any) => { h.audits.push(r); },
    registerSecurityEventSink: vi.fn(),
}));
// Only the token-shape helpers are stubbed: the revocation/watermark logic under
// test stays REAL (evaluateSessionRevocation).
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date() };
});
vi.mock('../lib/db', async () => {
    const { moduleOn } = await import('../lib/modules');
    return {
    // The gate under test calls this; its own logic (system Client ROLE ID, failing closed) is unit-tested in
    // tests/clientRoleLock.test.ts. Here we only care that the gate consults it and acts on the answer.
    // The readings differ only when the Client role cannot be placed (h.clientRoleUnplaced): the fail-open one (platform
    // text only) falls back to staff permissions (a Member is not a Client), the fail-closed one answers true for
    // everyone; here the difference shows which one the gate chose.
    isClientCaller: async (_o: any, u: any) => h.clientRoleUnplaced || u?.role === 'Client',
    isClientCallerFailOpen: async (_o: any, u: any) => u?.role === 'Client',
    isClientCallerFailClosed: async (_o: any, u: any) => h.clientRoleUnplaced || u?.role === 'Client',
    supabase: { auth: { getUser: async () => h.portalAuth } },
    getUserById: async () => h.user,
    resolveActingUser: async (u: any) => u,
    getUserByAuthId: async () => h.user,
    findActiveBan: async () => null,
    // The enforcement gate reads this on every authed request and fails closed (503) when
    // it is missing — a clear org here keeps these cases about what they test.
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 0, memberLimit: null, graceUntil: null }),
    getPlatformSettings: async () => h.platformSettings,
    getSessionRevocationWatermark: async () => ({ timestamp: h.platformSettings?.force_logout_timestamp ?? null, degraded: false }),
    getPlatformUserTokensValidFrom: async () => h.tokensValidFrom,
    isPlatformUserSuspended: async () => false,
    getPlatformUserSessionFacts: async () => ({ tokensValidFrom: h.tokensValidFrom, suspended: false }),
    recordAdminAction: async (r: any) => { h.adminActions.push(r); },
    // The two feature-flag helpers the dispatcher and the read path use. Kept as SEPARATE
    // sources so a gate that reaches for the wrong one is caught: the government tests set
    // the features-JSONB flag ON and the settings flag OFF. An explicit entry in h.features
    // decides, an ABSENT key answers the registry's default (ON for the six default-ON keys;
    // OFF for the older ones). hasFeature is deliberately NOT stubbed; a gate that reaches
    // for it fails loudly.
    isModuleOn: async (_org: string, feature: string) => feature in h.features ? h.features[feature] === true : moduleOn({}, feature),
    getOrgFeatures: async () => ({}),
    isGovernmentEnabled: async () => h.govEnabled,
    getFullOperationDetails: async () => null,
    };
});
// A document image (wiki, government, legislation) is uploaded named for its uploader, the session's member; nothing else is.
const recorded = (feature: string) => ({ organizationId: ORG, feature, ...(['wiki', 'government', 'legislation'].includes(feature) ? { uploaderId: h.user.id } : {}) });

// Real feature allowlist (isOrgMediaFeature / ORG_MEDIA_FEATURES); only the byte
// path is stubbed, so a gate that leaks through is visible as a recorded write.
vi.mock('../lib/storage', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/storage')>();
    return {
        ...actual,
        uploadOrgMedia: async (organizationId: string, feature: string, _buf: unknown, opts?: { uploaderId?: number }) => {
            if (h.uploadThrows) throw new Error(h.uploadThrows);
            h.orgUploads.push({ organizationId, feature, ...(opts?.uploaderId !== undefined ? { uploaderId: opts.uploaderId } : {}) });
            return { url: 'https://media.test/x.webp', key: `org/${organizationId}/${feature}/x.webp`, visibility: 'public' as const };
        },
        uploadMedia: async (prefix: string) => {
            h.platformUploads.push({ prefix });
            return `https://media.test/${prefix}/x.png`;
        },
    };
});

const orgUploadHandler = (await import('../api/orgUpload')).default;
const dispatch = (await import('../api/services')).default;
const { OPTIONAL_FEATURE_NAMESPACES, CLIENT_DENIED_NAMESPACES } = await import('../api/services');
const { FEATURE_NAMESPACE, FEATURE_UPLOAD_PERMS, FEATURE_WRITE_ACTION } = await import('../api/orgUploadPerms');
const { ORG_MEDIA_FEATURES } = await import('../lib/storage');

const ORG = 'org-1';
const OWNER_AUTH = 'owner-auth';

type Res = { statusCode: number; body: any; headers: Record<string, any> };
function mockRes(): any {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: any) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}

function user(role: string, id: number, authId: string, permissions: string[]) {
    return { id, auth_user_id: authId, organizationId: ORG, role, permissions, tokensValidFrom: null, discordId: null };
}
const asMember = (perms: string[]) => user('Member', 6, 'member-auth', perms);
const asClient = (perms: string[]) => user('Client', 5, 'client-auth', perms);
const asOwner = (perms: string[]) => user('Admin', 1, OWNER_AUTH, perms);

/** First (any-of) upload permission for a feature. */
const permsFor = (feature: string): string[] => {
    const v = FEATURE_UPLOAD_PERMS[feature as keyof typeof FEATURE_UPLOAD_PERMS];
    return Array.isArray(v) ? [...v] : [v];
};

async function upload(feature: string): Promise<Res> {
    const res = mockRes();
    await orgUploadHandler({
        method: 'POST',
        query: { for: feature },
        headers: { cookie: 'myrsi_session=tok', host: 'org.myrsi.org', origin: 'https://org.myrsi.org' },
        body: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    } as any, res);
    return res;
}

async function rpc(action: string): Promise<Res> {
    const res = mockRes();
    await dispatch({
        method: 'POST',
        body: { action, payload: {} },
        headers: { cookie: 'myrsi_session=tok' },
    } as any, res);
    return res;
}

beforeEach(() => {
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: OWNER_AUTH, slug: 'org', suspended: false };
    h.user = asMember([]);
    h.seatHolds = true;
    h.seatThrows = false;
    h.seatAsks = [];
    h.clientRoleUnplaced = false;
    h.uploadThrows = null;
    h.features = {};
    h.govEnabled = false;
    h.audits = [];
    h.orgUploads = [];
    h.portalAuth = { data: { user: { id: 'admin-uid' } }, error: null };
    h.platformSettings = {};
    h.tokensValidFrom = null;
    h.platformUploads = [];
    h.adminActions = [];
});

// ---------------------------------------------------------------------------
// 1. Optional-module feature gate
// ---------------------------------------------------------------------------

describe('the upload endpoint refuses a module the org has disabled', () => {
    // Derived from the maps, not hand-listed: an upload feature added into a gated
    // namespace later is covered automatically — the drift this file exists to stop.
    const gated = (Object.keys(ORG_MEDIA_FEATURES) as string[])
        .filter(f => OPTIONAL_FEATURE_NAMESPACES[FEATURE_NAMESPACE[f as keyof typeof FEATURE_NAMESPACE]]);

    it('has gated upload features to test (guards against an empty-loop pass)', () => {
        // Alliance and wiki joined — their modules gained a switch (default-ON, so an org that never touched it keeps
        // uploading; only an explicit OFF refuses).
        expect(gated.sort()).toEqual(['academy', 'government', 'legislation', 'quartermaster', 'wiki']);
    });

    it.each(gated)('403s ?for=%s while its module is OFF, and nothing is written', async (feature) => {
        // Fully permitted for the upload — the ONLY thing refusing it is the module gate.
        h.user = asMember(permsFor(feature));
        const gate = OPTIONAL_FEATURE_NAMESPACES[FEATURE_NAMESPACE[feature as keyof typeof FEATURE_NAMESPACE]];
        // Explicit OFF: for the default-ON module (wiki) absence would mean ON.
        h.features[gate.feature] = false;
        const res = await upload(feature);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe(`${gate.label} is not enabled for this organization.`);
        expect(h.orgUploads).toEqual([]);
    });

    it.each(gated)('accepts ?for=%s once the module is ON (the gate is the only change)', async (feature) => {
        h.user = asMember(permsFor(feature));
        const gate = OPTIONAL_FEATURE_NAMESPACES[FEATURE_NAMESPACE[feature as keyof typeof FEATURE_NAMESPACE]];
        h.features[gate.feature] = true;
        h.govEnabled = true;
        const res = await upload(feature);
        expect(res.statusCode).toBe(200);
        expect(h.orgUploads).toEqual([recorded(feature)]);
    });

    it('reads Government from the settings toggle, not the features JSONB', async () => {
        // isGovernmentEnabled (settings.governmentsConfig) is the authority for gov:.
        // A gate that reached for hasFeature('government') would pass here — it must not.
        h.user = asMember(['gov:admin']);
        h.features.government = true;
        h.govEnabled = false;
        const res = await upload('government');
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Government is not enabled for this organization.');
        expect(h.orgUploads).toEqual([]);
    });

    it('does NOT exempt the org owner (parity with the dispatcher gate)', async () => {
        // The dispatcher's owner bypass covers the PERMISSION gate only; a disabled
        // module refuses the owner too (they re-enable it first, then upload).
        h.user = asOwner([]);
        const res = await upload('academy');
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Academy is not enabled for this organization.');
        expect(h.orgUploads).toEqual([]);
    });

    // OVER-BLOCKING GUARD. Everything outside an optional namespace (branding, ranks,
    // units, awards …) must be completely unaffected with every module switched off —
    // those tiers never had a module to enable.
    const ungated = (Object.keys(ORG_MEDIA_FEATURES) as string[])
        .filter(f => !OPTIONAL_FEATURE_NAMESPACES[FEATURE_NAMESPACE[f as keyof typeof FEATURE_NAMESPACE]]);

    it('has ungated upload features to test (the admin: tier never had a module)', () => {
        expect(ungated).toContain('branding');
        expect(ungated).toContain('rank');
    });

    it.each(ungated)('still accepts ?for=%s with every optional module OFF', async (feature) => {
        h.user = asMember(permsFor(feature));
        const res = await upload(feature);
        expect(res.statusCode).toBe(200);
        expect(h.orgUploads).toMatchObject([{ organizationId: ORG, feature }]);
    });

    // THE DEPLOY-DAY GUARD: wiki uploads sit in a DEFAULT-ON module. Every existing org has `features = {}`, so with NOTHING
    // set the upload must still land — a gate that read hasFeature's absent-means-OFF would have refused every wiki image on
    // the platform the moment this shipped.
    it.each(['wiki'])('accepts ?for=%s with the module UNSET (default-ON — an existing org at features = {})', async (feature) => {
        h.user = asMember(permsFor(feature));
        expect(feature in h.features).toBe(false);
        const res = await upload(feature);
        expect(res.statusCode).toBe(200);
        expect(h.orgUploads).toEqual([recorded(feature)]);
    });

    it('still refuses an unpermitted uploader once the module is ON', async () => {
        // The module gate is additive — it must not have replaced the permission gate.
        h.features.academy = true;
        h.user = asMember(['wiki:edit_page']);
        const res = await upload('academy');
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Forbidden: you do not have permission to upload here.');
        expect(h.audits.map(a => a.event)).toContain('authz.upload.denied');
        expect(h.orgUploads).toEqual([]);
    });
});

// ---------------------------------------------------------------------------
// 2. Client-tier namespace denial
// ---------------------------------------------------------------------------

describe('the upload endpoint refuses a Client the client-denied namespaces', () => {
    const clientDeniedFeatures = (Object.keys(ORG_MEDIA_FEATURES) as string[])
        .filter(f => CLIENT_DENIED_NAMESPACES.includes(FEATURE_NAMESPACE[f as keyof typeof FEATURE_NAMESPACE]));

    it('has client-denied upload features to test (guards against an empty-loop pass)', () => {
        // `alliance:` is Client-denied (the org's diplomacy is never a Client's).
        expect(clientDeniedFeatures).toEqual(['quartermaster', 'wiki', 'government', 'legislation', 'academy']);
    });

    // A bill's images are uploaded by someone who can write a bill — a live seat that can propose, the same seat
    // read the bill writers use. gov:view (the write-parity permission) is only the floor.
    it('refuses ?for=legislation to a member without a proposing seat, in words, and writes nothing', async () => {
        h.features.government = true;
        h.govEnabled = true;
        h.seatHolds = false;
        h.user = asMember(['gov:view']);
        const res = await upload('legislation');
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('You need a seat that can propose bills to do that.');
        expect(h.seatAsks).toEqual([{ organizationId: ORG, userId: h.user.id, power: 'propose' }]);
        expect(h.orgUploads).toEqual([]);
    });

    // The seat read failing refuses (fail closed), in the same words, with nothing written; it never lets the upload
    // through, gov:admin included.
    it('refuses ?for=legislation when the seat read fails, and writes nothing', async () => {
        h.features.government = true;
        h.govEnabled = true;
        h.seatThrows = true;
        h.user = asMember(['gov:view', 'gov:admin']);
        const res = await upload('legislation');
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('You need a seat that can propose bills to do that.');
        expect(h.seatAsks).toHaveLength(1);
        expect(h.orgUploads).toEqual([]);
    });

    it('accepts ?for=legislation from a member in a proposing seat; no other upload asks about a seat', async () => {
        h.features.government = true;
        h.govEnabled = true;
        h.seatHolds = true;
        h.user = asMember(['gov:view', 'gov:admin']);
        expect((await upload('legislation')).statusCode).toBe(200);
        expect((await upload('government')).statusCode).toBe(200);
        expect(h.seatAsks.map((a) => a.power)).toEqual(['propose']);
    });

    it.each(clientDeniedFeatures)('403s ?for=%s for a Client that HOLDS the upload perm', async (feature) => {
        // The exact misconfiguration the gate exists for: the org granted the
        // academy write perm to its Client role, so the permission gate below would
        // wave them through. Role is the boundary, not the permission.
        const gate = OPTIONAL_FEATURE_NAMESPACES[FEATURE_NAMESPACE[feature as keyof typeof FEATURE_NAMESPACE]];
        if (gate) { h.features[gate.feature] = true; h.govEnabled = true; }
        h.user = asClient(permsFor(feature));
        const res = await upload(feature);
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.orgUploads).toEqual([]);
    });

    it('audits the denial once, with ids only', async () => {
        h.features.academy = true;
        h.user = asClient(['academy:instruct']);
        await upload('academy');
        const rec = h.audits.filter(a => a.event === 'authz.client_namespace.denied');
        expect(rec).toHaveLength(1);
        expect(rec[0]).toMatchObject({
            outcome: 'denied',
            organizationId: ORG,
            actorUserId: 5,
            action: 'org:upload:academy',
        });
        // Data-minimisation: no token, no bytes, no PII on the audit record.
        expect(Object.keys(rec[0]).sort()).toEqual(
            ['action', 'actorIp', 'actorUserId', 'event', 'organizationId', 'outcome'],
        );
    });

    // OVER-BLOCKING GUARDS: the denial is namespace-scoped, exactly like the
    // dispatcher's. It is not "clients may never upload".
    it('lets a Member with the same permission through', async () => {
        h.features.academy = true;
        h.user = asMember(['academy:instruct']);
        const res = await upload('academy');
        expect(res.statusCode).toBe(200);
        expect(h.orgUploads).toEqual([{ organizationId: ORG, feature: 'academy' }]);
    });

    it('does not touch a Client in a namespace that is not client-denied', async () => {
        // admin: carries no flat client denial — if an org grants a Client admin:config:branding that
        // is the org's call, and it must keep working.
        h.user = asClient(['admin:config:branding']);
        const res = await upload('branding');
        expect(res.statusCode).toBe(200);
        expect(h.audits.filter(a => a.event === 'authz.client_namespace.denied')).toEqual([]);
    });

    // Every Client-denied upload fails CLOSED, as the dispatcher does: an org whose Client role cannot be placed
    // refuses everyone there.
    it('a wiki upload by a wiki editor is refused while the Client role cannot be placed', async () => {
        h.clientRoleUnplaced = true;
        h.user = asMember(permsFor('wiki'));
        const res = await upload('wiki');
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(h.orgUploads).toEqual([]);
        expect(h.audits.filter(a => a.event === 'authz.client_namespace.denied')).toHaveLength(1);
    });

    it('the contrast: the same holder uploads once the role is placed, and a quartermaster upload fails closed too', async () => {
        h.user = asMember(permsFor('wiki'));
        expect((await upload('wiki')).statusCode).toBe(200);
        h.features.quartermaster = true;
        h.user = asMember(permsFor('quartermaster'));
        expect((await upload('quartermaster')).statusCode).toBe(200);
        h.clientRoleUnplaced = true;
        const refused = await upload('quartermaster');
        expect(refused.statusCode).toBe(403);
        expect(refused.body.message).toBe('This area is not available to clients.');
        // A placed Client is refused there as before.
        h.clientRoleUnplaced = false;
        h.user = asClient(permsFor('wiki'));
        expect((await upload('wiki')).statusCode).toBe(403);
        expect(h.orgUploads).toEqual([{ organizationId: ORG, feature: 'wiki', uploaderId: 6 }, { organizationId: ORG, feature: 'quartermaster' }]);
    });
});

// ---------------------------------------------------------------------------
// 3. Three-copy parity — the upload endpoint must not drift from the dispatcher
// ---------------------------------------------------------------------------

describe('upload gates stay in step with the dispatcher', () => {
    it('FEATURE_NAMESPACE covers exactly the upload features, with no stale keys', () => {
        expect(Object.keys(FEATURE_NAMESPACE).sort()).toEqual(Object.keys(ORG_MEDIA_FEATURES).sort());
    });

    it("each feature's namespace is the namespace of its own write action", () => {
        // The upload rides the same namespace as the write it feeds, so it inherits
        // that namespace's module + client gates. A new feature pointed at the wrong
        // namespace would silently inherit the wrong (or no) gate.
        for (const feature of Object.keys(ORG_MEDIA_FEATURES) as (keyof typeof FEATURE_WRITE_ACTION)[]) {
            const actions = FEATURE_WRITE_ACTION[feature];
            const prefixes = new Set((Array.isArray(actions) ? actions : [actions]).map(a => `${a.split(':')[0]}:`));
            expect(prefixes.size, `${feature}'s write actions span several namespaces`).toBe(1);
            expect(FEATURE_NAMESPACE[feature], `FEATURE_NAMESPACE[${feature}] must match its write namespace`)
                .toBe([...prefixes][0]);
        }
    });

    it('no upload feature lives in a namespace with a Client VISIBILITY sub-toggle', () => {
        // marketplace: and blueprint: are client-facing by org choice, gated by a
        // `client_visible` sub-flag that lives in a non-exported const in
        // api/services.ts and is therefore NOT mirrored on this endpoint. If an
        // upload target is ever added there, mirror that sub-toggle too.
        const namespaces = new Set(Object.values(FEATURE_NAMESPACE));
        expect(namespaces.has('marketplace:')).toBe(false);
        expect(namespaces.has('blueprint:')).toBe(false);
    });

    it('a disabled module produces the IDENTICAL message on the write and upload paths', async () => {
        h.user = asMember(['academy:instruct']);
        const viaDispatcher = await rpc('academy:update_course');
        const viaUpload = await upload('academy');
        expect(viaDispatcher.statusCode).toBe(403);
        expect(viaUpload.statusCode).toBe(403);
        expect(viaUpload.body.message).toBe(viaDispatcher.body.message);
        expect(h.orgUploads).toEqual([]);
    });

    it('a Client denial produces the IDENTICAL message and audit event on both paths', async () => {
        // One event name across all three surfaces so the abuse detector sees a single
        // signal whether the probe came through /api/services, /api/query or the upload.
        h.features.academy = true;
        h.user = asClient(['academy:instruct']);

        const viaDispatcher = await rpc('academy:self_enroll');
        const dispatcherAudits = h.audits.filter(a => a.event === 'authz.client_namespace.denied');
        h.audits = [];
        const viaUpload = await upload('academy');
        const uploadAudits = h.audits.filter(a => a.event === 'authz.client_namespace.denied');

        expect(viaDispatcher.statusCode).toBe(403);
        expect(viaUpload.statusCode).toBe(403);
        expect(viaUpload.body.message).toBe(viaDispatcher.body.message);
        expect(dispatcherAudits).toHaveLength(1);
        expect(uploadAudits).toHaveLength(1);
        expect(uploadAudits[0].event).toBe(dispatcherAudits[0].event);
        expect(h.orgUploads).toEqual([]);
    });
});

describe("the org upload door honours the platform's force-logout watermark (authenticateTenantRequest reads it)", () => {
    it('a token issued before the watermark is refused 401 and nothing is stored; one issued after it passes', async () => {
        h.user = asMember(permsFor('rank'));
        // The tokens here are issued now (tokenIssuedAt above): a watermark a minute ahead is after them.
        h.platformSettings = { force_logout_timestamp: new Date(Date.now() + 60_000).toISOString() };
        const before = await upload('rank');
        expect(before.statusCode).toBe(401);
        expect(before.body).toMatchObject({ force_logout: true });
        expect(h.orgUploads).toEqual([]);
        expect(h.audits.map((a) => a.event)).toContain('session.force_logout');
        h.platformSettings = { force_logout_timestamp: new Date(Date.now() - 3_600_000).toISOString() };
        const after = await upload('rank');
        expect(after.statusCode).toBe(200);
        expect(h.orgUploads).toMatchObject([{ organizationId: ORG, feature: 'rank' }]);
    });
});

// ---------------------------------------------------------------------------
// A report's picture (?for=support)
// ---------------------------------------------------------------------------

describe("a report's picture: any member, the Client too, for their own report", () => {
    it('a Member holding nothing and a Client both upload, and the key is named for the uploader', async () => {
        h.user = asMember([]);
        expect((await upload('support')).statusCode).toBe(200);
        h.user = asClient([]);
        expect((await upload('support')).statusCode).toBe(200);
        expect(h.orgUploads).toEqual([{ organizationId: ORG, feature: 'support', uploaderId: 6 }, { organizationId: ORG, feature: 'support', uploaderId: 5 }]);
    });

    it('The same Member is refused an org image', async () => {
        h.user = asMember([]);
        expect((await upload('branding')).statusCode).toBe(403);
        expect(h.orgUploads).toEqual([]);
    });

    it("a full picture space and the hourly limit answer in the sheet's words (the report still goes without it)", async () => {
        const { FRAME_WORDS } = await import('../lib/support/frames');
        const { FRAME_UPLOAD_REFUSALS } = await import('../lib/storage');
        h.uploadThrows = FRAME_UPLOAD_REFUSALS.full;
        expect(await upload('support')).toMatchObject({ statusCode: 507, body: { message: FRAME_WORDS.capFull } });
        h.uploadThrows = FRAME_UPLOAD_REFUSALS.limit;
        expect(await upload('support')).toMatchObject({ statusCode: 429, body: { message: FRAME_WORDS.uploadLimit } });
        h.uploadThrows = 'Image too large';
        expect(await upload('support')).toMatchObject({ statusCode: 413, body: { message: FRAME_WORDS.tooLarge } });
    });

    // A picture over the 24 MP bound and one whose re-encode outgrows 750KB are each told so in words.
    it('a picture over the pixel bound, and one too large once converted, answer 413 in their own words', async () => {
        const { PLATFORM_MEDIA_PIXELS_WORDS, REENCODED_TOO_LARGE_WORDS } = await import('../lib/storage');
        h.user = asMember(permsFor('branding'));
        h.uploadThrows = PLATFORM_MEDIA_PIXELS_WORDS;
        expect(await upload('branding')).toMatchObject({ statusCode: 413, body: { message: 'Image dimensions too large (max 24 megapixels).' } });
        h.uploadThrows = REENCODED_TOO_LARGE_WORDS;
        expect(await upload('branding')).toMatchObject({ statusCode: 413, body: { message: 'That image is over 5 MB once converted. Try a smaller one.' } });
    });
});
