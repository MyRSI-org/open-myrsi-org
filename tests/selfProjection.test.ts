import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A member's OWN record, handed back to them — what it may carry
// =============================================================================
// THE LEAK: the boot payload's `currentUser` (GET /api/query?target=initial-state),
// the auth:discord_callback login result (reactivation included) and the account
// auth:finalize_setup creates were all the RAW toUser() object. USER_BASE_COLS
// selects admin_notes and tokens_valid_from, so every member — and every Client —
// received the notes admins write ABOUT them ("Internal notes visible only to
// admins") plus their session-revocation watermark, on every page load. The other
// self path, user_detail?id=self, already stripped both: the two disagreed.
//
// These drive the REAL handlers (api/query.ts, api/actions/auth.ts) with the db
// layer mocked, over a record built by the REAL toUser() from a row that has every
// sensitive column populated — so a field toUser adds tomorrow is exercised too.
//
// What the subject keeps, deliberately: personnel notes (the admin editor labels
// them "Visible to member & command"), conduct record, limiting markers, clearance,
// permissions, discordId and the RSI verification pair — the same set
// user_detail?id=self has always returned — and their own timezone, date format and
// reputation, which left every OTHER member's row but stay on self. adminNotes
// survives only for a subject holding admin:user:update, the permission that reads
// them on anyone.
//
// Ported from the main hotfix (fix/self-projection, 56d6a3d) and adapted to v16's
// boot (the duty board, the release briefing, the module strip, the Client-role
// belt and the strip's Client-role context all run on this path now).

const ORG = 'org-1';
const DISCORD_ID = '123456789012345';
const ADMIN_NOTE = 'ADMIN-NOTE-about-this-member';
const PERSONNEL_NOTE = 'PERSONNEL-NOTE-shared-with-member';
const WATERMARK = '2026-09-01T00:00:00.000Z';
const ZONE = 'Europe/London';

const h = vi.hoisted(() => ({
    ctx: null as any,
    decoded: null as any,
    /** What every user read returns: getUserById, findUserByDiscordId, reactivateUser, createUser. */
    user: null as any,
    /** Overrides findUserByDiscordId only — the soft-deleted row the login reactivates. */
    deletedRow: null as any,
    stateThrows: false,
    calls: [] as string[],
    /** The roster getState returns. */
    stateUsers: [] as any[],
}));

// No link read runs in this harness (the db is mocked): the reader's projection of a staff note fails here, so a site
// that projects withholds every link, and a site that does not would send the stored token as it is.
vi.mock('../lib/db/wikiTextLinks', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    projectTextsForReader: async () => { throw new Error('no link reads in this harness'); },
}));

// Chainable, awaitable Supabase stub so handleInitialState's admin-count probe says
// "system is set up" and the REAL auth gate runs (mirrors tests/queryAuthGate.test.ts).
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
    return {
        ...actual,
        // Boot path: the token decodes, and was issued AFTER the watermark, so the
        // REAL evaluateSessionRevocation lets the session through.
        verifyToken: () => h.decoded,
        tokenIssuedAt: () => new Date('2026-09-20T00:00:00.000Z'),
        // Auth actions.
        signToken: (c: { userId: number }) => `tok-for-${c.userId}`,
        verifyRsiCodeToken: () => ({ nonce: 'nonce-1' }),
        verifyAdminSetupToken: () => null,
        issueRsiVerification: () => ({ code: 'RSI-1', token: 'rsi-token' }),
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined }));
vi.mock('../lib/radio', () => ({}));
vi.mock('../lib/rsi', () => ({ verifyRsiHandle: async () => true }));
vi.mock('../lib/discord', () => ({
    exchangeCodeForToken: async () => ({ access_token: 'at' }),
    getDiscordUser: async () => ({ id: DISCORD_ID, username: 'nova', global_name: 'Nova' }),
    // Same URL the fixture carries, so the login does not take the avatar-refresh
    // spread — the projection has to be what removes the fields.
    buildGlobalAvatarUrl: () => 'https://cdn.example/avatar.png',
}));
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => (await import('./helpers/settingsReadsMock')).withSettingsReads({
    supabase: sbBuilder(),
    // The system Client ROLE ID is 1 here; the subject sits on role 3.
    isClientCaller: async (_o: any, u: any) => u?.roleId === 1,
    getPlatformSettings: async () => ({}),
    getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
    getLandingStats: async () => ({}),
    getAllSettings: async () => ({ brandingConfig: { name: 'Org', iconUrl: '/icon.svg' } }),
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 3, name: 'Member' }, admin: { id: 4, name: 'Admin' } }),
    getActiveTenantNotices: async () => [],
    getDutyBoard: async () => ({ mode: 'availability', onDutyCount: 0, shifts: [] }),
    getReleaseBriefing: async () => ({ seen: true, notices: [] }),
    isModuleOn: async () => true,
    findActiveBan: async () => null,
    getBanNotice: async () => null,
    isDiscordIdBanned: async () => false,
    getUserById: async () => { h.calls.push('getUserById'); return h.user; },
    // user_detail's member read, its statement started beside the gates and finished past them.
    startUserDetailRead: () => ({ finish: async () => { h.calls.push('getUserById'); return h.user; } }),
    resolveActingUser: async (u: any) => u,
    getState: async () => {
        h.calls.push('getState');
        if (h.stateThrows) throw new Error('db down');
        return { users: h.stateUsers, onDutyCount: 0, requests: [] };
    },
    findUserByDiscordId: async () => { h.calls.push('findUserByDiscordId'); return h.deletedRow ?? h.user; },
    reactivateUser: async () => { h.calls.push('reactivateUser'); return h.user; },
    refreshUserAvatar: async () => undefined,
    createUser: async () => { h.calls.push('createUser'); return h.user; },
    // The handle's hold and check are tests/rsiHandleOncePerOrg.test.ts's: here the work runs as held.
    withRsiHandleHeld: async (_org: string, _user: number | null, _handle: string, work: () => Promise<unknown>) => work(),
    // The org is live (finalize and a reactivating sign-in ask its status: a suspended org takes no member).
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false }),
}));

import handler from '../api/query';
import { authActions } from '../api/actions/auth';
import { toUser } from '../lib/db/mappers';
import { projectSelf, stripSensitiveUserFields } from '../lib/db/userFilters';

/** The member's own record as the server holds it: every sensitive column set. */
function rawSelf(permissionNames: string[]) {
    const u = toUser({
        id: 42,
        organization_id: ORG,
        discord_id: DISCORD_ID,
        name: 'Nova',
        avatar_url: 'https://cdn.example/avatar.png',
        rsi_handle: 'NovaRSI',
        created_at: '2026-01-01T00:00:00.000Z',
        role_id: 3,
        role: { id: 3, name: 'Member', role_permissions: permissionNames.map(name => ({ permission: { name } })) },
        reputation: 77,
        timezone: ZONE,
        date_format: 'iso_24h',
        admin_notes: ADMIN_NOTE,
        personnel_notes: PERSONNEL_NOTE,
        tokens_valid_from: WATERMARK,
        rsi_verification_code: 'RSI-CODE-SELF',
        rsi_handle_pending: 'NovaNew',
        clearance_level: { id: 1, level: 2, name: 'CONFIDENTIAL', description: null },
        limiting_markers: [{ marker: { id: 3, code: 'NOFORN', name: 'No foreign', description: null, sync_restricted: false } }],
        conductRecord: [{ id: 'c1', type: 'Positive', reason: 'Good work', created_at: '2026-02-01T00:00:00.000Z', enteredBy: { id: 1, name: 'Cmdr' } }],
    } as unknown as Parameters<typeof toUser>[0]);
    if (!u) throw new Error('fixture: toUser returned nothing');
    // Guard the fixture itself: if toUser ever stops mapping these, every "absent"
    // assertion below would pass vacuously.
    expect(u.adminNotes).toBe(ADMIN_NOTE);
    expect(u.tokensValidFrom).toBe(WATERMARK);
    expect(u.personnelNotes).toBe(PERSONNEL_NOTE);
    return u;
}

/** What went over the wire — undefined keys vanish, exactly as res.json does it. */
const wire = (x: unknown) => JSON.parse(JSON.stringify(x));

/** The fields the subject is entitled to about themselves, and must not lose. */
function expectSelfEntitlementsKept(self: any) {
    expect(self.id).toBe(42);
    expect(self.discordId).toBe(DISCORD_ID);
    expect(self.personnelNotes).toBe(PERSONNEL_NOTE);
    expect(self.conductRecord).toHaveLength(1);
    expect(self.limitingMarkers).toHaveLength(1);
    expect(self.clearanceLevel?.id).toBe(1);
    expect(self.rsiVerificationCode).toBe('RSI-CODE-SELF');
    expect(self.rsiHandlePending).toBe('NovaNew');
    expect(Array.isArray(self.permissions)).toBe(true);
    expect(self.organizationId).toBe(ORG);
    // Off every other member's row, still on the member's own.
    expect(self.timezone).toBe(ZONE);
    expect(self.dateFormat).toBe('iso_24h');
    expect(self.reputation).toBe(77);
}

function expectNoStaffOnlyFields(payload: unknown, self: any) {
    expect(self).not.toHaveProperty('adminNotes');
    expect(self).not.toHaveProperty('tokensValidFrom');
    // Anywhere in the response, not only on the object under test.
    const text = JSON.stringify(payload);
    expect(text).not.toContain(ADMIN_NOTE);
    expect(text).not.toContain(WATERMARK);
}

function mockRes() {
    const res: any = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: any) => { res.body = b; return res; };
    res.setHeader = (k: string, v: string) => { res.headers[k] = v; return res; };
    return res;
}
const mockReq = (query: any) => ({ method: 'GET', query, headers: { cookie: 'myrsi_session=tok' } }) as any;
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth-id', slug: 'acme' };

async function boot() {
    const res = mockRes();
    await handler(mockReq({ target: 'initial-state' }), res);
    return res;
}

beforeEach(() => {
    h.ctx = TENANT;
    h.decoded = { userId: 42 };
    h.user = null;
    h.deletedRow = null;
    h.stateThrows = false;
    h.calls = [];
    h.stateUsers = [];
});

// Every read that carries a staff note sends the reader's projection, never the stored token (which names the
// target's id): the boot self, the degraded boot, user_detail, the roster and the login result.
describe("A staff note's stored token never leaves as its characters", () => {
    const TARGET = '5a000000-0000-4000-8000-000000000003';
    const STORED = `See [[page:${TARGET}#nidAAAA0001]].`;
    const GIVEN = 'See [[page#nidAAAA0001]].';
    const withNotes = (perms: string[]) => ({ ...rawSelf(perms), personnelNotes: STORED, adminNotes: STORED });

    it('the boot self and the degraded boot', async () => {
        h.user = withNotes(['request:accept']);
        const self = wire((await boot()).body).currentUser;
        expect(self.personnelNotes).toBe(GIVEN);
        expect(self.staffNoteLinksUnavailable).toBe(true);
        h.stateThrows = true;
        const degraded = await boot();
        expect(degraded.body.error).toBe('Database Connection Error');
        expect(wire(degraded.body).currentUser.personnelNotes).toBe(GIVEN);
        expect(JSON.stringify(degraded.body)).not.toContain(TARGET);
    });

    it('user_detail and the roster', async () => {
        h.user = withNotes(['admin:user:update', 'user:view:roster']);
        const detailRes = mockRes();
        await handler(mockReq({ target: 'state', subset: 'user_detail', id: '42' }), detailRes);
        expect(wire(detailRes.body).adminNotes).toBe(GIVEN);
        h.stateUsers = [{ ...withNotes([]), id: 43 }];
        const res = await boot();
        expect(wire(res.body).users[0].adminNotes).toBe(GIVEN);
        expect(JSON.stringify(res.body)).not.toContain(TARGET);
        expect(JSON.stringify(detailRes.body)).not.toContain(TARGET);
        // The `state` read's own roster (the default bundle; `main` ends in the same strip).
        h.stateUsers = [{ ...withNotes([]), id: 43 }];
        const stateRes = mockRes();
        await handler(mockReq({ target: 'state' }), stateRes);
        expect(stateRes.statusCode).toBe(200);
        expect(wire(stateRes.body).users[0].adminNotes).toBe(GIVEN);
        expect(JSON.stringify(stateRes.body)).not.toContain(TARGET);
    });

    it('the login result', async () => {
        h.user = withNotes(['request:accept']);
        const result = await authActions['auth:discord_callback']({ code: 'oauth-code', redirectUri: 'https://acme.myrsi.org', organizationId: ORG } as never) as any;
        expect(wire(result).user.personnelNotes).toBe(GIVEN);
        expect(JSON.stringify(result)).not.toContain(TARGET);
    });
});

describe('initial-state: the boot currentUser is the projected self', () => {
    it('a plain member receives no admin notes and no revocation watermark', async () => {
        h.user = rawSelf(['request:accept', 'user:toggle_duty']);
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect(h.calls).toContain('getState');           // the bundle branch, not a fallback
        const self = wire(res.body).currentUser;
        expectNoStaffOnlyFields(res.body, self);
        expectSelfEntitlementsKept(self);
    });

    it('a Client (no permissions at all) receives no admin notes and no watermark', async () => {
        h.user = rawSelf([]);
        const res = await boot();
        expect(res.statusCode).toBe(200);
        const self = wire(res.body).currentUser;
        expectNoStaffOnlyFields(res.body, self);
        expectSelfEntitlementsKept(self);
    });

    it('a self holding admin:user:update keeps their admin notes — but never the watermark', async () => {
        h.user = rawSelf(['admin:user:update']);
        const res = await boot();
        const self = wire(res.body).currentUser;
        expect(self.adminNotes).toBe(ADMIN_NOTE);
        expect(self).not.toHaveProperty('tokensValidFrom');
        expect(JSON.stringify(res.body)).not.toContain(WATERMARK);
    });

    it('the degraded catch branch (getState throws) is projected too', async () => {
        h.user = rawSelf(['request:accept']);
        h.stateThrows = true;
        const res = await boot();
        expect(res.statusCode).toBe(200);
        expect(res.body.error).toBe('Database Connection Error');   // proves this IS the catch branch
        const self = wire(res.body).currentUser;
        expectNoStaffOnlyFields(res.body, self);
        expectSelfEntitlementsKept(self);
    });

    // The two self paths must give ONE answer. user_detail?id=self was already right;
    // the boot path now has to match it exactly, field for field.
    it('matches user_detail?id=self exactly', async () => {
        h.user = rawSelf(['request:accept']);
        const bootRes = await boot();
        const detailRes = mockRes();
        await handler(mockReq({ target: 'state', subset: 'user_detail', id: '42' }), detailRes);
        expect(detailRes.statusCode).toBe(200);
        expect(wire(bootRes.body).currentUser).toEqual(wire(detailRes.body));
    });
});

describe('auth:discord_callback: the login result carries the projected self', () => {
    const callback = () => authActions['auth:discord_callback']({
        code: 'oauth-code', redirectUri: 'https://acme.myrsi.org', organizationId: ORG,
    } as never) as Promise<any>;

    it('a returning member logs in without their admin notes or watermark', async () => {
        h.user = rawSelf(['request:accept']);
        const result = await callback();
        expect(result.isNewUser).toBe(false);
        expect(result.token).toBe('tok-for-42');
        const self = wire(result).user;
        expectNoStaffOnlyFields(result, self);
        expectSelfEntitlementsKept(self);
    });

    it('a reactivated (soft-deleted) member is projected too', async () => {
        h.user = rawSelf(['request:accept']);
        h.deletedRow = { ...rawSelf(['request:accept']), deletedAt: '2026-08-01T00:00:00.000Z' };
        const result = await callback();
        expect(h.calls).toContain('reactivateUser');    // the reactivation branch ran
        expect(result.token).toBe('tok-for-42');
        const self = wire(result).user;
        expectNoStaffOnlyFields(result, self);
        expectSelfEntitlementsKept(self);
    });

    it('an admin:user:update holder keeps their own admin notes on login', async () => {
        h.user = rawSelf(['admin:user:update']);
        const result = await callback();
        expect(result.user.adminNotes).toBe(ADMIN_NOTE);
        expect(result.user).not.toHaveProperty('tokensValidFrom');
    });
});

describe('auth:finalize_setup: the created account comes back projected', () => {
    it('carries the session token and the projected self, nothing more', async () => {
        h.user = rawSelf([]);
        const result: any = await authActions['auth:finalize_setup']({
            discordId: DISCORD_ID, rsiHandle: 'NovaRSI', isAdmin: false, organizationId: ORG, rsiCodeToken: 'rsi-token',
        });
        expect(h.calls).toContain('createUser');
        // The handler still returns the session token: the dispatcher sets it as the cookie and takes it
        // out of the answer (withoutSessionToken), and the page never stores it.
        expect(result.token).toBe('tok-for-42');
        const self = wire(result);
        expectNoStaffOnlyFields(result, self);
        expectSelfEntitlementsKept(self);
    });
});

describe('projectSelf', () => {
    it('is stripSensitiveUserFields with the subject as their own requester', () => {
        for (const perms of [[], ['request:accept'], ['admin:user:update']]) {
            const u = rawSelf(perms);
            expect(projectSelf(u)).toEqual(stripSensitiveUserFields(u, { id: u.id, role: u.role, permissions: u.permissions }));
        }
    });

    it('whatever the Client-role context says, the member keeps their own reputation', () => {
        const u = rawSelf(['request:accept']);
        const requester = { id: u.id, role: u.role, permissions: u.permissions };
        expect(stripSensitiveUserFields(u, requester, { clientRoleId: null }).reputation).toBe(77);
        expect(stripSensitiveUserFields(u, requester, { clientRoleId: 1 }).reputation).toBe(77);
        expect(projectSelf(u).reputation).toBe(77);
    });
});
