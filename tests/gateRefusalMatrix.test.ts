import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import ts from 'typescript';
import { FakeSink } from './helpers/liveSink';
import { timeBudget } from './helpers/timeBudget';
import type { FakePostgrest } from './helpers/fakePostgrest';

// =============================================================================
// Every refusal at every door, whole: its status, its words, its audit records, and the statements it costs. The REAL gates
// (lib/live/admit.ts through the dispatcher, the live door and the org upload; api/query.ts for a subset read and the boot) and
// the real readers behind them, on a fake PostgREST. RECORD was taken on 8e5717fe, before the ban and the acting user were read
// side by side: a verdict, a word, an audit or a statement that moves goes red here. The lines that moved since say what they
// were: a member the ban refuses on a subset READ now costs the acting user's reads beside the ban (what the dispatcher always
// paid), and on the boot the same; while grants are on with Government off, the member's seats are read beside its switch; and
// a verified caller's own row is read beside the boot's setup probe (recorded on 14ba8a3aa). What a throttled, revoked or
// wrong-org request costs never moved: no office read. A subset read the force-logout watermark or a suspended org refuses now
// costs its session read, begun beside the settings read and dropped unread. The `preview` door (the public page's preview, an
// authed read), the request with no token and the member read that fails were recorded on 14ba8a3a, before the read door's
// three resolvers became the one every door uses.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const ISSUED = new Date('2026-11-01T00:00:00Z');
const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4 };

const h = vi.hoisted(() => ({
    fake: null as unknown as FakePostgrest,
    ctx: null as any,
    tokenValid: true,
    token: true,
    signedOut: false,
    audits: [] as any[],
    ran: 0,
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    return { ...(await importOriginal<object>()), supabase: h.fake.supabase };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx, contextForOrg: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: any) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/maintenanceAdmin', async (o) => ({ ...(await o<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/auth', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/auth')>()),
    verifyToken: (t: string | undefined) => (t && h.tokenValid ? { userId: 5, memberCreatedAt: '2026-01-01T00:00:00+00:00', exp: Date.now() + 3_600_000 } : null),
    tokenIssuedAt: () => ISSUED,
}));
vi.mock('../api/actions/requests', () => ({ requestActions: { 'request:accept': async () => { h.ran++; return { ok: true }; } } }));

const { cache } = await import('../lib/cache');
const services = await import('../api/services');
const query = (await import('../api/query')).default;
const { handleLive } = await import('../api/live');
const { authenticateTenantRequest } = await import('../api/tenantAuth');
const { LiveHub } = await import('../lib/live/hub');

const headers = (): Record<string, string> => ({ ...(h.token && !h.signedOut ? { cookie: 'myrsi_session=tok' } : {}), host: 'org.myrsi.org' });

const doors = {
    async rpc() {
        const res = mockRes();
        await services.default({ method: 'POST', body: { action: 'request:accept', payload: {} }, headers: headers() } as never, res);
        return { status: res.statusCode, body: res.body };
    },
    async subset() {
        const res = mockRes();
        await query({ method: 'GET', query: { target: 'state', subset: 'warrants' }, headers: headers() } as never, res);
        return { status: res.statusCode, body: res.body };
    },
    async preview() {
        const res = mockRes();
        await query({ method: 'GET', query: { target: 'public-preview' }, headers: headers() } as never, res);
        return { status: res.statusCode, body: res.body };
    },
    async boot() {
        const res = mockRes();
        await query({ method: 'GET', query: { target: 'initial-state' }, headers: headers() } as never, res);
        return { status: res.statusCode, body: res.body };
    },
    async live() {
        const sink = new FakeSink();
        const hub = new LiveHub();
        const res: any = { ...mockRes(), writableLength: 0, headersSent: false };
        res.status = (c: number) => { res.statusCode = c; return res; };
        res.json = (b: unknown) => { res.body = b; return res; };
        res.setHeader = () => res;
        res.removeHeader = () => undefined;
        res.flushHeaders = () => { res.headersSent = true; };
        res.write = (c: string) => sink.write(c);
        res.end = () => sink.end();
        res.on = () => res;
        await handleLive({ method: 'GET', headers: { ...headers(), 'x-myrsi-live': '1' }, socket: { remoteAddress: '198.51.100.7' }, on: () => undefined } as never, res as never, hub);
        hub.resetForTests();
        return { status: res.statusCode, body: res.body };
    },
    async upload() {
        const r = await authenticateTenantRequest({ headers: headers(), socket: {} } as never, h.ctx, { auditAction: 'org:upload' });
        return r.ok ? { status: 200, body: undefined } : { status: r.status, body: r.body };
    },
};
type Door = keyof typeof doors;
const DOORS = Object.keys(doors) as Door[];

const GATE_TABLES: Record<string, string> = {
    users: 'U', organization_bans: 'B', organization_ban_appeals: 'A', office_grant_policy: 'P', settings: 'G', government_position_holders: 'S', organizations: 'E',
};

async function ask(door: Door) {
    h.audits = [];
    h.ran = 0;
    h.fake.calls = [];
    // What a door throws is its caller's 500.
    const { status, body } = await doors[door]().catch((e: unknown) => ({ status: 500, body: (e as Error).message as unknown }));
    // A read still out when the answer left counts too.
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    const asked = h.fake.calls.filter((c) => c.table in GATE_TABLES).map((c) => c.table);
    return { status, body, audits: h.audits.map((a) => a.event), asked };
}

beforeEach(() => {
    cache.clear();
    services.perUserActionLimiter._reset();
    h.tokenValid = true;
    h.token = true;
    h.signedOut = false;
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.fake.reset();
    h.fake.tables = {
        roles: Object.entries(ROLE).map(([name, id]) => ({ id, organization_id: ORG, name: name[0].toUpperCase() + name.slice(1), is_system: true })),
        users: [
            {
                id: 5, organization_id: ORG, created_at: '2026-01-01T00:00:00+00:00', name: 'Five', discord_id: '300000000000000003', role_id: ROLE.member, tokens_valid_from: null, auth_user_id: null,
                deleted_at: null, role: { id: ROLE.member, name: 'Member', role_permissions: [{ permission: { name: 'request:accept' } }] },
            },
            { id: 6, organization_id: ORG, name: 'Six', discord_id: '300000000000000004', role_id: ROLE.admin, deleted_at: null },
        ],
        organizations: [{ id: ORG, suspended_at: null, over_cap_grace_until: null, member_count: 2, pricing_tier: 'free' }],
        pricing_tiers: [{ tier_name: 'free', max_members: 25, is_active: true }],
        platform_settings: [],
        organization_bans: [],
        office_grant_policy: [],
        settings: [],
    };
});

const me = () => h.fake.tables.users[0];
const ban = () => { h.fake.tables.organization_bans = [{ id: 7, organization_id: ORG, user_id: 5, reason: 'Griefing', expires_at: null, banned_at: '2026-11-02T00:00:00Z', lifted_at: null }]; };
const grantsOn = (government: boolean) => {
    h.fake.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: ['request:dispatch'], updated_at: '2026-11-01' }];
    h.fake.tables.settings = [{ organization_id: ORG, key: 'governmentsConfig', value: { enabled: government } }];
    h.fake.tables.government_position_holders = [];
};

const SCENARIOS: Record<string, () => void> = {
    admitted: () => undefined,
    'the policy read failing': () => h.fake.failOn('office_grant_policy', 1),
    'no token': () => { h.token = false; },
    'a bad token': () => { h.tokenValid = false; },
    'the member read failing': () => h.fake.failEmbed('users', 'roles'),
    'an unknown member': () => { h.fake.tables.users = h.fake.tables.users.slice(1); },
    'another org': () => { me().organization_id = OTHER; },
    revoked: () => { me().tokens_valid_from = '2026-11-02T00:00:00Z'; },
    'force logout': () => { h.fake.tables.platform_settings = [{ key: 'force_logout_timestamp', value: '2026-11-02T00:00:00.000Z' }]; },
    banned: ban,
    'banned and revoked': () => { ban(); me().tokens_valid_from = '2026-11-02T00:00:00Z'; },
    'the ban read failing': () => h.fake.failOn('organization_bans', 1),
    'the ban and the policy reads failing': () => { h.fake.failOn('organization_bans', 1); h.fake.failOn('office_grant_policy', 1); },
    suspended: () => { h.fake.tables.organizations[0].suspended_at = '2026-11-02T00:00:00Z'; },
    'suspended, on the context': () => { h.ctx = { ...h.ctx, suspended: true }; },
    'over the plan and past the grace': () => { Object.assign(h.fake.tables.organizations[0], { member_count: 99, over_cap_grace_until: '2026-01-01T00:00:00Z' }); },
    'the enforcement read failing': () => h.fake.failOn('organizations', 1),
    'banned and suspended': () => { ban(); h.fake.tables.organizations[0].suspended_at = '2026-11-02T00:00:00Z'; },
    'admitted, offices granting': () => grantsOn(true),
    'admitted, offices granting but Government off': () => grantsOn(false),
    'banned, offices granting': () => { ban(); grantsOn(true); },
    'the ban read failing, offices granting': () => { h.fake.failOn('organization_bans', 1); grantsOn(true); },
    'another org, offices granting': () => { me().organization_id = OTHER; grantsOn(true); },
    'a Client, offices granting': () => { me().role_id = ROLE.client; grantsOn(true); },
    'signed out': () => { h.signedOut = true; },
    'no Admin yet': () => { h.fake.tables.users = h.fake.tables.users.slice(0, 1); },
    'no Admin yet, signed out': () => { h.signedOut = true; h.fake.tables.users = h.fake.tables.users.slice(0, 1); },
    'the setup probe failing': () => { for (let n = 1; n <= 4; n++) h.fake.failOn('roles', n); },
    'the setup probe failing, signed out': () => { h.signedOut = true; for (let n = 1; n <= 4; n++) h.fake.failOn('roles', n); },
};

/** A body, by the name RECORD uses for it. */
const WORDS: Record<string, unknown> = {
    'Unauthorized: Invalid token signature': {message: 'Unauthorized: Invalid token signature'},
    'Forbidden: You do not have access to this organization.': {message: 'Forbidden: You do not have access to this organization.'},
    'Unauthorized: Missing token': {message: 'Unauthorized: Missing token'},
    'Unauthorized: User account not found.': {message: 'Unauthorized: User account not found.'},
    'Session expired. Please log in again.': {message: 'Session expired. Please log in again.', force_logout: true},
    'ORG_BANNED': {success: false, code: 'ORG_BANNED', message: 'You are banned from this organization.', ban: {banId: 7, reason: 'Griefing', expiresAt: null, bannedAt: '2026-11-02T00:00:00Z'}},
    'ORG_BANNED (read)': {code: 'ORG_BANNED', message: 'You are banned from this organization.', ban: {banId: 7, reason: 'Griefing', expiresAt: null, bannedAt: '2026-11-02T00:00:00Z'}},
    'ORG_BANNED (preview)': {code: 'ORG_BANNED', message: 'You are banned from this organization.'},
    // The sign-in check is not retried, and a member read that failed says so.
    'SESSION_UNREAD': {message: "MyRSI couldn't check your sign-in just now. Try again in a moment.", code: 'SESSION_UNREAD'},
    'BAN_CHECK_UNAVAILABLE': {success: false, code: 'BAN_CHECK_UNAVAILABLE', message: 'Unable to verify account status. Please try again.'},
    'BAN_CHECK_UNAVAILABLE (read)': {code: 'BAN_CHECK_UNAVAILABLE', message: 'Unable to verify account status. Please try again.'},
    'ORG_SUSPENDED': {success: false, code: 'ORG_SUSPENDED', message: 'This organisation is closed. Ask whoever runs this server.'},
    'suspended read': {suspended: true, notice: 'This organisation is closed. Ask whoever runs this server.'},
    'ORG_LOCKED': {success: false, code: 'ORG_LOCKED', graceEndedAt: '2026-01-01T00:00:00Z', message: 'This organization is over its plan member limit and is read-only until an administrator reduces the member count or upgrades the plan.'},
    'Insufficient permissions': {message: 'Insufficient permissions'},
    'ENFORCEMENT_CHECK_UNAVAILABLE': {success: false, code: 'ENFORCEMENT_CHECK_UNAVAILABLE', message: 'Unable to verify organization status. Please try again.'},
};
const PUBLIC_BOOT = ['config', 'organizationId', 'slug', 'brandingConfig', 'discordConfig', 'themeConfig', 'platformSettings'];
const BOOT_KEYS: Record<string, string[]> = {
    'public boot': PUBLIC_BOOT,
    'public boot with their ban notice': [...PUBLIC_BOOT, 'banNotice'],
    'suspended boot': ['suspended', 'brandingConfig', 'themeConfig'],
    'setup boot': ['config', 'needsSetup', 'discordConfig', 'brandingConfig', 'themeConfig'],
    'unavailable boot': ['config', 'error'],
};

/**
 * [scenario, doors, status, words, audits, the gate statements: U the member (the boot's setup probe is one too, and an
 * unknown member is asked for twice), B the ban, A its appeal, P the office policy, G a settings read (Government's switch, or
 * a refused boot's branding), S the member's seats, E the org's enforcement].
 */
const RECORD: Array<[string, string, number, string, string, string]> = [
    ['admitted', 'rpc live', 200, 'admitted', '', 'BEPU'],
    ['admitted', 'subset upload', 200, 'admitted', '', 'BPU'],
    ['admitted', 'preview', 200, 'admitted', '', 'BPU'],
    ['the policy read failing', 'rpc live', 200, 'admitted', '', 'BEPU'],
    ['the policy read failing', 'subset upload', 200, 'admitted', '', 'BPU'],
    ['the policy read failing', 'preview', 200, 'admitted', '', 'BPU'],
    ['no token', 'rpc live upload', 401, 'Unauthorized: Missing token', '', ''],
    ['no token', 'subset preview', 403, 'Forbidden: You do not have access to this organization.', '', ''],
    ['no token', 'boot', 200, 'public boot', '', 'GU'],
    ['the member read failing', 'rpc live upload', 503, 'SESSION_UNREAD', '', 'UU'], // was 500, the bare error
    ['the member read failing', 'subset preview', 403, 'Forbidden: You do not have access to this organization.', '', 'UU'],
    ['the member read failing', 'boot', 200, 'unavailable boot', '', 'UUU'], // was the public boot (signed out), GUUU
    ['a bad token', 'rpc live upload', 401, 'Unauthorized: Invalid token signature', 'auth.token.invalid', ''],
    ['a bad token', 'subset preview', 403, 'Forbidden: You do not have access to this organization.', '', ''],
    ['a bad token', 'boot', 200, 'public boot', '', 'GU'],
    ['an unknown member', 'rpc live upload', 401, 'Unauthorized: User account not found.', 'auth.user.not_found', 'UU'],
    ['an unknown member', 'subset preview', 403, 'Forbidden: You do not have access to this organization.', '', 'UU'],
    ['an unknown member', 'boot', 200, 'public boot', '', 'GUUU'],
    ['another org', 'rpc live upload', 403, 'Forbidden: You do not have access to this organization.', 'authz.cross_org.denied', 'U'],
    ['another org', 'subset preview', 403, 'Forbidden: You do not have access to this organization.', '', 'U'],
    ['another org', 'boot', 200, 'public boot', '', 'GUU'],
    ['revoked', 'rpc live upload', 401, 'Session expired. Please log in again.', 'session.revoked', 'U'],
    ['revoked', 'subset preview', 401, 'Session expired. Please log in again.', '', 'U'],
    ['revoked', 'boot', 200, 'public boot', '', 'BGUU'],
    ['force logout', 'rpc', 401, 'Session expired. Please log in again.', 'session.force_logout', ''],
    ['force logout', 'subset', 401, 'Session expired. Please log in again.', '', 'U'], // was '' (the session read, dropped unread)
    ['force logout', 'preview', 401, 'Session expired. Please log in again.', '', ''],
    ['force logout', 'boot', 200, 'public boot', '', 'BGUU'],
    ['force logout', 'live upload', 401, 'Session expired. Please log in again.', 'session.force_logout', 'U'],
    ['banned', 'rpc live upload', 403, 'ORG_BANNED', 'authz.org_ban.denied', 'BPU'],
    ['banned', 'subset', 403, 'ORG_BANNED (read)', '', 'BPU'], // was BU
    ['banned', 'preview', 403, 'ORG_BANNED (preview)', '', 'BU'],
    ['banned', 'boot', 200, 'public boot with their ban notice', '', 'ABBGPUU'], // was ABBGUU
    ['banned and revoked', 'rpc live upload', 401, 'Session expired. Please log in again.', 'session.revoked', 'U'],
    ['banned and revoked', 'subset preview', 401, 'Session expired. Please log in again.', '', 'U'],
    ['banned and revoked', 'boot', 200, 'public boot with their ban notice', '', 'ABBGUU'],
    ['the ban read failing', 'rpc live upload', 503, 'BAN_CHECK_UNAVAILABLE', '', 'BPU'],
    ['the ban read failing', 'subset', 503, 'BAN_CHECK_UNAVAILABLE (read)', '', 'BPU'], // was BU
    ['the ban read failing', 'preview', 503, 'BAN_CHECK_UNAVAILABLE (read)', '', 'BU'],
    ['the ban read failing', 'boot', 200, 'unavailable boot', '', 'BPUU'], // was the public boot (signed out), BGPUU
    ['the ban and the policy reads failing', 'rpc live upload', 503, 'BAN_CHECK_UNAVAILABLE', '', 'BPU'],
    ['the ban and the policy reads failing', 'subset', 503, 'BAN_CHECK_UNAVAILABLE (read)', '', 'BPU'], // was BU
    ['the ban and the policy reads failing', 'preview', 503, 'BAN_CHECK_UNAVAILABLE (read)', '', 'BU'],
    ['the ban and the policy reads failing', 'boot', 200, 'unavailable boot', '', 'BPUU'], // was the public boot (signed out), BGPUU
    ['suspended', 'rpc live', 403, 'ORG_SUSPENDED', 'authz.org_suspended.denied', 'BEPU'],
    ['suspended', 'subset upload', 200, 'admitted', '', 'BPU'],
    ['suspended', 'preview', 200, 'admitted', '', 'BPU'],
    ['suspended, on the context', 'rpc live', 403, 'ORG_SUSPENDED', 'authz.org_suspended.denied', 'BEPU'],
    ['suspended, on the context', 'subset', 403, 'suspended read', '', 'U'], // was '' (the session read, dropped unread)
    ['suspended, on the context', 'preview', 403, 'suspended read', '', ''],
    ['suspended, on the context', 'boot', 200, 'suspended boot', '', 'G'],
    ['suspended, on the context', 'upload', 200, 'admitted', '', 'BPU'],
    ['over the plan and past the grace', 'rpc', 403, 'ORG_LOCKED', 'authz.org_locked.denied', 'BEPU'],
    ['over the plan and past the grace', 'subset upload', 200, 'admitted', '', 'BPU'],
    ['over the plan and past the grace', 'preview', 200, 'admitted', '', 'BPU'],
    ['over the plan and past the grace', 'live', 200, 'admitted', '', 'BEPU'],
    ['the enforcement read failing', 'rpc live', 503, 'ENFORCEMENT_CHECK_UNAVAILABLE', '', 'BEPU'],
    ['the enforcement read failing', 'subset upload', 200, 'admitted', '', 'BPU'],
    ['the enforcement read failing', 'preview', 200, 'admitted', '', 'BPU'],
    ['banned and suspended', 'rpc live upload', 403, 'ORG_BANNED', 'authz.org_ban.denied', 'BPU'],
    ['banned and suspended', 'subset', 403, 'ORG_BANNED (read)', '', 'BPU'], // was BU
    ['banned and suspended', 'preview', 403, 'ORG_BANNED (preview)', '', 'BU'],
    ['banned and suspended', 'boot', 200, 'public boot with their ban notice', '', 'ABBGPUU'], // was ABBGUU
    ['admitted, offices granting', 'rpc live', 200, 'admitted', '', 'BEGPSU'],
    ['admitted, offices granting', 'subset upload', 200, 'admitted', '', 'BGPSU'],
    ['admitted, offices granting', 'preview', 200, 'admitted', '', 'BGPSU'],
    ['admitted, offices granting but Government off', 'rpc live', 200, 'admitted', '', 'BEGPSU'], // was BEGPU
    ['admitted, offices granting but Government off', 'subset upload', 200, 'admitted', '', 'BGPSU'], // was BGPU
    ['admitted, offices granting but Government off', 'preview', 200, 'admitted', '', 'BGPSU'],
    ['banned, offices granting', 'rpc live upload', 403, 'ORG_BANNED', 'authz.org_ban.denied', 'BGPSU'],
    ['banned, offices granting', 'subset', 403, 'ORG_BANNED (read)', '', 'BGPSU'], // was BU
    ['banned, offices granting', 'preview', 403, 'ORG_BANNED (preview)', '', 'BU'],
    ['banned, offices granting', 'boot', 200, 'public boot with their ban notice', '', 'ABBGGPSUU'], // was ABBGUU
    ['the ban read failing, offices granting', 'rpc live upload', 503, 'BAN_CHECK_UNAVAILABLE', '', 'BGPSU'],
    ['the ban read failing, offices granting', 'subset', 503, 'BAN_CHECK_UNAVAILABLE (read)', '', 'BGPSU'], // was BU
    ['the ban read failing, offices granting', 'preview', 503, 'BAN_CHECK_UNAVAILABLE (read)', '', 'BU'],
    ['the ban read failing, offices granting', 'boot', 200, 'unavailable boot', '', 'BGPSUU'], // was the public boot (signed out), BGGPSUU
    ['another org, offices granting', 'rpc live upload', 403, 'Forbidden: You do not have access to this organization.', 'authz.cross_org.denied', 'U'],
    ['another org, offices granting', 'subset preview', 403, 'Forbidden: You do not have access to this organization.', '', 'U'],
    ['another org, offices granting', 'boot', 200, 'public boot', '', 'GUU'],
    // A Client resolves to the Client set alone (by the role id), so a staff act their role holds is refused.
    ['a Client, offices granting', 'rpc', 403, 'Insufficient permissions', 'authz.permission_denied', 'BEGPU'],
    ['a Client, offices granting', 'live', 200, 'admitted', '', 'BEGPU'],
    ['a Client, offices granting', 'subset upload', 200, 'admitted', '', 'BGPU'],
    // The boot's setup probe (recorded on 14ba8a3aa, before the member's own row was read beside it). Nobody who sends no token,
    // or a bad one, ever costs a member read.
    ['signed out', 'rpc live upload', 401, 'Unauthorized: Missing token', '', ''],
    ['signed out', 'subset preview', 403, 'Forbidden: You do not have access to this organization.', '', ''],
    ['signed out', 'boot', 200, 'public boot', '', 'GU'],
    ['no Admin yet', 'rpc live', 200, 'admitted', '', 'BEPU'],
    ['no Admin yet', 'subset preview upload', 200, 'admitted', '', 'BPU'],
    ['no Admin yet', 'boot', 200, 'setup boot', '', 'GUU'], // was GU
    ['no Admin yet, signed out', 'rpc live upload', 401, 'Unauthorized: Missing token', '', ''],
    ['no Admin yet, signed out', 'subset preview', 403, 'Forbidden: You do not have access to this organization.', '', ''],
    ['no Admin yet, signed out', 'boot', 200, 'setup boot', '', 'GU'],
    // The Client role unplaced (its read failing): every member reads as a Client (fail closed), so a staff act is refused.
    ['the setup probe failing', 'rpc', 403, 'Insufficient permissions', 'authz.permission_denied', 'BEPU'],
    ['the setup probe failing', 'live', 200, 'admitted', '', 'BEPU'],
    ['the setup probe failing', 'subset preview upload', 200, 'admitted', '', 'BPU'],
    ['the setup probe failing', 'boot', 200, 'unavailable boot', '', 'U'], // was none
    ['the setup probe failing, signed out', 'rpc live upload', 401, 'Unauthorized: Missing token', '', ''],
    ['the setup probe failing, signed out', 'subset preview', 403, 'Forbidden: You do not have access to this organization.', '', ''],
    ['the setup probe failing, signed out', 'boot', 200, 'unavailable boot', '', ''],
    ['a Client, offices granting', 'preview', 200, 'admitted', '', 'BGPU'],
];
const CASES = RECORD.flatMap(([name, ds, status, words, audits, statements]) => ds.split(' ').map((door) => [name, door as Door, status, words, audits, statements] as const));

describe('every refusal at every door', () => {
    it.each(CASES)('%s at %s', async (name, door, status, words, audits, statements) => {
        SCENARIOS[name]();
        const r = await ask(door);
        expect(r.audits.join(' ')).toBe(audits);
        expect(r.asked.map((t) => GATE_TABLES[t]).sort().join('')).toBe(statements);
        if (words === 'admitted') {
            // A subset read that passes every gate reaches the retired subset's words, the first thing after them; the preview reaches
            // its own permission, which this member does not hold.
            expect(r.status).toBe(door === 'subset' ? 410 : door === 'preview' ? 403 : status);
            if (door === 'preview') expect(r.body).toEqual({ message: 'Insufficient permissions' });
            expect(h.ran).toBe(door === 'rpc' ? 1 : 0);
            return;
        }
        expect(r.status).toBe(status);
        expect(h.ran).toBe(0);
        if (door !== 'boot') {
            expect(r.body).toEqual(WORDS[words]);
            return;
        }
        const body = r.body as Record<string, unknown>;
        expect(Object.keys(body).sort()).toEqual([...BOOT_KEYS[words]].sort());
        if (words === 'public boot with their ban notice') {
            expect(body.banNotice).toEqual({
                banId: 7, reason: 'Griefing', expiresAt: null, bannedAt: '2026-11-02T00:00:00Z', decidedBy: null, appealStatus: null, canAppeal: true,
                appealedAt: null, appealDecidedAt: null, declineReason: null,
            });
        }
    });

    it('every scenario is recorded at every door it reaches', () => {
        for (const name of Object.keys(SCENARIOS)) {
            const at = new Set(CASES.filter(([n]) => n === name).map(([, d]) => d));
            // The boot of a caller it admits is the whole bundle, not a refusal.
            expect([...at].sort(), name).toEqual(at.has('boot') ? [...DOORS].sort() : DOORS.filter((d) => d !== 'boot').sort());
        }
    });

    it('a throttled member is refused before the gates read anything', async () => {
        while (services.perUserActionLimiter.check('u:5').ok) { /* spend the member's bucket */ }
        const r = await ask('rpc');
        expect(r.status).toBe(429);
        expect(r.audits).toEqual(['ratelimit.user.exceeded']);
        expect(r.asked).toEqual(['users']);
        expect(h.ran).toBe(0);
    });
});

// The tripwire for the next door: a token becomes a member in lib/live/admit.ts sessionMember and nowhere else. The other calls
// read a token for what is not a member: the force-logout watermark met before any gate (the dispatcher and the reads), the
// maintenance pass, the request allowance (api/requestAllowance.ts: which count and no more) and the answer's filter. A new call
// is read here by hand first.
describe('one resolver', () => {
    it('verifyToken is called in six places', { timeout: timeBudget(30_000) }, () => {
        const files: string[] = ['server.ts'];
        const walk = (dir: string) => {
            for (const f of readdirSync(dir)) {
                const at = `${dir}/${f}`;
                if (statSync(at).isDirectory()) walk(at); else if (f.endsWith('.ts')) files.push(at);
            }
        };
        walk('api');
        walk('lib');
        const tally: Record<string, number> = {};
        for (const file of files) {
            const src = readFileSync(file, 'utf8');
            if (!src.includes('verifyToken')) continue;
            const visit = (n: ts.Node) => {
                if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'verifyToken') tally[file] = (tally[file] ?? 0) + 1;
                ts.forEachChild(n, visit);
            };
            visit(ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true));
        }
        expect(tally).toEqual({ 'api/query.ts': 1, 'api/requestAllowance.ts': 1, 'api/services.ts': 2, 'lib/live/admit.ts': 1, 'lib/maintenanceAdmin.ts': 1 });
    });
});
