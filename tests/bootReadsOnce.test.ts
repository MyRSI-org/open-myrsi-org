import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockRes } from './fixtures/maintenanceDispatcher';
import type { FakePostgrest } from './helpers/fakePostgrest';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// One answer reads a row once (lib/db.ts SharedReads, api/query.ts settingsAndDuty). The REAL boot and `main` on a fake
// PostgREST that counts every statement: the settings blob once (the boot read its rows four times: the blob, the Discord
// row, the duty reading's, the board's), the live shifts once (three times: the reading's, the board's open rows and its
// lapsed ones, which stay), the HR reader's own standing once. A board that could not be read lends no reading: the answer
// takes its own, as before. And the boot's setup probe: a read that answers an error is DATABASE_UNAVAILABLE, never the
// setup screen.
//
// Mutation-proved: the blob not handed to getState; not handed to the board; the Discord row read again; the reading taken
// beside the board; an `unknown` board believed; a rejected board not caught; the probe's error, its missing count, and the
// roles read's error ignored; the HR standing read per list.
// =============================================================================

const ORG = '11111111-1111-4111-8111-111111111111';
const ROLE = { client: 1, member: 2, dispatcher: 3, admin: 4 };

const h = vi.hoisted(() => ({ fake: null as unknown as FakePostgrest, ctx: null as any, probe: null as null | (() => unknown), hold: null as null | { table: string; until: Promise<void> }, strips: 0 }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    h.fake = makeFakePostgrest();
    // The setup probe is the only HEAD count on users: `h.probe` answers it, when a case sets one.
    const from = h.fake.supabase.from.bind(h.fake.supabase);
    const supabase = {
        ...h.fake.supabase,
        from: (table: string) => {
            const b = from(table) as any;
            if (h.hold?.table === table) {
                const { until } = h.hold;
                const answer = b.then;
                b.then = (ok: any, bad: any) => until.then(() => answer(ok, bad));
            }
            if (table !== 'users') return b;
            const select = b.select;
            b.select = (cols: string, opts?: { head?: boolean }) => {
                const out = select(cols, opts);
                if (opts?.head && h.probe) {
                    const answer = h.probe;
                    out.then = (ok: any, bad: any) => Promise.resolve().then(answer).then(ok, bad);
                }
                return out;
            };
            return b;
        },
    };
    return { ...(await importOriginal<object>()), supabase };
});
// Every strip of a roster is counted (the dispatcher's own module, wrapped).
vi.mock('../lib/db/userFilters', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/userFilters')>();
    return { ...real, stripSensitiveUserFieldsBulk: (...a: Parameters<typeof real.stripSensitiveUserFieldsBulk>) => { h.strips++; return real.stripSensitiveUserFieldsBulk(...a); } };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/maintenanceAdmin', async (o) => ({ ...(await o<object>()), passesMaintenance: async () => false }));
vi.mock('../lib/auth', async (o) => ({ ...(await o<object>()), verifyToken: () => ({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00Z' }), tokenIssuedAt: () => new Date(0) }));

const { cache } = await import('../lib/cache');
const queryModule = await import('../api/query');
const query = queryModule.default;
const db = await import('../lib/db');
const { ROSTER_SELECT } = await import('../lib/db/users');
const { ROSTER_ROLE_GRANTS_SELECT } = await import('../lib/db/roleGrantsSelect');

const later = () => new Date(Date.now() + 3_600_000).toISOString();
const perms = (...names: string[]) => ({ id: ROLE.member, name: 'Member', role_permissions: names.map((name) => ({ permission: { name } })) });

beforeEach(() => {
    cache.clear();
    h.probe = null;
    h.hold = null;
    h.ctx = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
    h.fake.reset();
    h.fake.tables = {
        // `grants`: the roster's once-per-role read of them.
        roles: Object.entries(ROLE).map(([name, id]) => ({ id, organization_id: ORG, name: name[0].toUpperCase() + name.slice(1), is_system: true, grants: [] })),
        users: [
            {
                id: 5, organization_id: ORG, name: 'Five', discord_id: '300000000000000003', role_id: ROLE.member, tokens_valid_from: null, auth_user_id: null,
                created_at: '2026-01-01T00:00:00Z', deleted_at: null, departed_at: null, role: perms('user:toggle_duty', 'user:view:roster'),
            },
            { id: 6, organization_id: ORG, name: 'Six', discord_id: '300000000000000004', role_id: ROLE.admin, deleted_at: null, departed_at: null, created_at: '2026-01-01T00:00:00Z' },
        ],
        organizations: [{ id: ORG, suspended_at: null, over_cap_grace_until: null, member_count: 2, pricing_tier: 'free', subscription_status: 'active', features: {} }],
        pricing_tiers: [{ tier_name: 'free', max_members: 25, is_active: true }],
        settings: [
            { organization_id: ORG, key: 'brandingConfig', value: { name: 'Lyra', dutyMode: 'availability' } },
            { organization_id: ORG, key: 'discordConfig', value: { clientId: 'discord-client', guildId: '9' } },
            { organization_id: ORG, key: 'systemConfig', value: { appUrl: '' } },
        ],
        duty_shifts: [
            { id: '00000000-0000-4000-8000-000000000001', organization_id: ORG, user_id: 6, capability: null, started_at: '2026-11-24T00:00:00Z', ends_at: later(), ended_at: null, ended_reason: null },
        ],
    };
});

async function get(q: Record<string, string>) {
    const res = mockRes();
    h.fake.calls = [];
    h.strips = 0;
    await query({ method: 'GET', query: q, headers: { cookie: 'myrsi_session=tok', host: 'org.myrsi.org' } } as never, res);
    return { status: res.statusCode, body: res.body, reads: (table: string) => h.fake.calls.filter((c) => c.table === table).length };
}
const boot = () => get({ target: 'initial-state' });
const main = () => get({ target: 'state', subset: 'main' });

describe('one answer reads a row once', () => {
    it('the boot: the settings rows once, the live shifts once (and the lapsed ones once), and it answers as it did', async () => {
        const r = await boot();
        expect(r.body.currentUser.id).toBe(5);
        expect(r.reads('settings')).toBe(1);
        expect(r.reads('duty_shifts')).toBe(2);
        expect(r.body).toMatchObject({ dutyMode: 'availability', onDutyCount: 1, duty: { mode: 'availability', onDutyCount: 1 } });
        expect(r.body.duty.shifts).toHaveLength(1);
        expect(r.body.brandingConfig.name).toBe('Lyra');
        expect(r.body.orgMeta).toMatchObject({ clientRoleId: ROLE.client, pricingTier: 'free', suspended: false, isLocked: false });
        expect(r.body.discordConfig.clientId).toBe('discord-client');
    });

    it('`main`: the same, and the board on it is the boot\'s', async () => {
        const r = await main();
        expect(r.reads('settings')).toBe(1);
        expect(r.reads('duty_shifts')).toBe(2);
        expect(r.body).toMatchObject({ dutyMode: 'availability', onDutyCount: 1, duty: { mode: 'availability', onDutyCount: 1 } });
    });

    it('a mode that is off reads no shift and says so in both places', async () => {
        h.fake.tables.settings[0].value = { name: 'Lyra', dutyMode: 'off' };
        const r = await boot();
        expect(r.reads('duty_shifts')).toBe(0);
        expect(r.body).toMatchObject({ dutyMode: 'off', onDutyCount: 0, duty: { mode: 'off', onDutyCount: 0, shifts: [] } });
    });

    it('the settings read failing is still the degraded boot and main\'s 500, never a board on defaults', async () => {
        h.fake.failOn('settings', 1);
        const b = await boot();
        expect(b.body.error).toBe('Database Connection Error');
        // Could not be told: the flag is what a screen draws, never the stand-in mode beside it.
        expect(b.body.duty).toEqual({ mode: 'availability', onDutyCount: 0, shifts: [], unknown: true });
        expect(b.body).not.toHaveProperty('dutyMode');
        expect(b.body).not.toHaveProperty('onDutyCount');
    });

    it('the settings read failing is still the 500 of main', async () => {
        h.fake.failOn('settings', 1);
        expect((await main()).status).toBe(500);
    });

    it('the blob is this answer\'s alone: the next boot reads it again', async () => {
        await boot();
        h.fake.tables.settings[0].value = { name: 'Renamed', dutyMode: 'off' };
        const r = await boot();
        expect(r.reads('settings')).toBe(1);
        expect(r.body.brandingConfig.name).toBe('Renamed');
        expect(r.body.dutyMode).toBe('off');
    });

    it('subset=discord still reads its own row', async () => {
        expect((await db.getDiscordState(ORG)).discordConfig).toEqual({ clientId: 'discord-client', guildId: '9' });
        expect(Object.keys(await db.getDiscordState(ORG, { config: false })).sort()).toEqual(['rankMappings', 'roleMappings', 'syncedDiscordRoles']);
    });
});

describe('an HR reader\'s own standing', () => {
    const CASE = '00000000-0000-4000-8000-0000000000c1';
    const standingReads = () => h.fake.calls.filter((c) => c.table === 'users' && c.filters.some((f) => f[0] === 'eq' && f[1] === 'id' && f[2] === 5) && c.limit === null).length;
    beforeEach(() => {
        (h.fake.tables.users[0] as any).role = perms('hr:recruiter');
        h.fake.tables.hr_applications = [{
            id: CASE, organization_id: ORG, kind: 'application', sensitivity: 'routine', subject_user_id: null, linked_user_id: null, status: 'New', created_at: '2026-11-01T00:00:00Z',
            applicant_name: 'A', assigned_recruiter_id: null, complainant_user_id: null, complainant_withheld: false, outcome: null, ladder_stage: null, court_from_stage: null, ban_id: null, stage_due_at: null,
        }];
        h.fake.tables.hr_transfer_requests = [];
    });
    const asReader = () => db.getHRState(ORG, { id: 5, permissions: ['hr:recruiter'] } as never);

    it('is read once for the case list and the transfers', async () => {
        h.fake.calls = [];
        const { hr } = await asReader();
        expect(hr.applicants).toBeDefined();
        expect(hr.transfers).toEqual([]);
        expect(standingReads()).toBe(1);
    });

    it('failing takes both lists off the answer, and nothing else', async () => {
        h.fake.failOn('users', 1);
        const { hr } = await asReader();
        expect(hr.applicants).toBeUndefined();
        expect(hr.transfers).toBeUndefined();
        expect(hr.positions).toEqual([]);
    });

    it('a departed reader reads neither', async () => {
        h.fake.tables.users[0].departed_at = '2026-11-01T00:00:00Z';
        const { hr } = await asReader();
        expect(hr.applicants).toEqual([]);
        expect(hr.transfers).toEqual([]);
    });
});

describe('a board that could not be read lends no reading', () => {
    it('the lapsed rows failing: the board says unknown, and the answer takes the reading itself', async () => {
        // The board's two shift reads go out together; the second is the lapsed rows.
        h.fake.failOn('duty_shifts', 2);
        const r = await main();
        expect(r.status).toBe(200);
        expect(r.body.duty).toMatchObject({ unknown: true, onDutyCount: 0 });
        expect(r.body).toMatchObject({ dutyMode: 'availability', onDutyCount: 1 });
        expect(r.reads('duty_shifts')).toBe(3);
    });

    it('a board that REJECTS lends nothing either, and getMainState still answers', async () => {
        const rejected = Promise.reject(new Error('no board'));
        rejected.catch(() => undefined);
        const state = await db.getMainState(ORG, { duty: rejected });
        expect(state).toMatchObject({ dutyMode: 'availability', onDutyCount: 1 });
    });

    it('without a board the reading is taken by itself, from the one settings key it reads', async () => {
        h.fake.calls = [];
        expect(await db.getMainState(ORG)).toMatchObject({ dutyMode: 'availability', onDutyCount: 1 });
        const settings = h.fake.calls.filter((c) => c.table === 'settings');
        expect(settings).toHaveLength(1);
        expect(settings[0].filters).toContainEqual(['eq', 'key', 'brandingConfig']);
    });
});

describe('getMainState starts what it needs together', () => {
    it('the duty reading and the suspend and lock verdict are out with the lists, not after them', async () => {
        let release!: () => void;
        h.hold = { table: 'ranks', until: new Promise<void>((r) => { release = r; }) };
        h.fake.calls = [];
        const done = db.getMainState(ORG);
        for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
        const out = h.fake.calls.map((c) => c.table);
        expect(out).toEqual(expect.arrayContaining(['duty_shifts', 'organizations', 'units']));
        expect(out).not.toContain('ranks');
        release();
        expect(await done).toMatchObject({ onDutyCount: 1, orgMeta: { isLocked: false } });
    });

    it('a verdict that cannot be read still leaves orgMeta out and the rest standing', async () => {
        h.fake.failOn('organizations', 1);
        const state = await db.getMainState(ORG);
        expect(state.orgMeta).toBeNull();
        expect(state.onDutyCount).toBe(1);
        await new Promise((r) => setImmediate(r));
    });
});

describe('the duty settings', () => {
    it('are read as one key, strictly: a failed read throws, no row or no table is the defaults', async () => {
        h.fake.calls = [];
        expect(await db.readDutySettings(ORG)).toEqual({ mode: 'availability', timeoutMinutes: 30 });
        expect(h.fake.calls[0].filters).toEqual([['eq', 'organization_id', ORG], ['eq', 'key', 'brandingConfig']]);
        h.fake.tables.settings = [{ organization_id: ORG, key: 'brandingConfig', value: null }];
        expect((await db.readDutySettings(ORG)).mode).toBe('availability');
        h.fake.tables.settings = [];
        expect((await db.readDutySettings(ORG)).mode).toBe('availability');
        h.fake.failOn('settings', 4, '42P01');
        expect((await db.readDutySettings(ORG)).mode).toBe('availability');
        h.fake.failOn('settings', 5);
        await expect(db.readDutySettings(ORG)).rejects.toThrow();
    });

    it('a board handed them reads none', async () => {
        h.fake.calls = [];
        const board = await db.getDutyBoard(ORG, { permissions: ['user:toggle_duty'] }, { settings: { mode: 'availability', timeoutMinutes: 15 } });
        expect(board.onDutyCount).toBe(1);
        expect(h.fake.calls.filter((c) => c.table === 'settings')).toEqual([]);
    });
});

describe('the setup probe: could not tell is never the setup screen', () => {
    const UNAVAILABLE = { error: 'DATABASE_UNAVAILABLE' };
    it.each([
        ['an error', () => ({ count: null, data: null, error: { message: '' } }), UNAVAILABLE],
        ['no count and no error (a HEAD\'s 404 carries neither)', () => ({ count: null, data: null, error: null }), UNAVAILABLE],
        ['a throw', () => { throw new Error('fetch failed'); }, UNAVAILABLE],
        ['zero rows', () => ({ count: 0, data: null, error: null }), { needsSetup: true }],
        ['one row', () => ({ count: 1, data: null, error: null }), { needsSetup: false }],
    ])('%s', async (_name, answer, expected) => {
        h.probe = answer as () => unknown;
        const r = await boot();
        expect(r.status).toBe(200);
        expect(r.body).toMatchObject(expected);
        if (expected === UNAVAILABLE) {
            expect(Object.keys(r.body).sort()).toEqual(['config', 'error']);
        }
    });

    it('the roles that could not be read are not an org with no Admin role', async () => {
        // getSystemRoles reads twice on a miss and swallows both; the probe then asks strictly.
        for (let n = 1; n <= 40; n++) h.fake.failOn('roles', n);
        expect((await boot()).body).toMatchObject(UNAVAILABLE);
    });

    it('a roles read that failed once and then answered finds the Admin role it has', async () => {
        h.fake.failOn('roles', 1);
        h.fake.failOn('roles', 2);
        expect((await boot()).body).toMatchObject({ needsSetup: false, currentUser: { id: 5 } });
    });

    it('an org with no roles is the setup screen', async () => {
        h.fake.tables.roles = [];
        expect((await boot()).body).toMatchObject({ needsSetup: true });
    });

    it('the context that names no org asks the same way', async () => {
        h.ctx = { type: 'TENANT', slug: 'org' };
        h.fake.failOn('roles', 1);
        expect((await boot()).body).toMatchObject(UNAVAILABLE);
        h.probe = () => ({ count: null, data: null, error: { message: '' } });
        expect((await boot()).body).toMatchObject(UNAVAILABLE);
        h.probe = () => ({ count: 0, data: null, error: null });
        expect((await boot()).body).toMatchObject({ needsSetup: true });
    });
});

// =============================================================================
// What the projection would take off a viewer is never read. A Client (the system Client ROLE ID) and a member with no
// staff view permission are read no roster; a viewer without operations:view (or a Client) no operations list; without
// hr:view (or a Client) no People Ops slice. One rule decides both the reads and the projection (bundleSlicesDeniedTo,
// which projectBundleForViewer itself reads), and the answer is the one the old reads gave. And `main` strips its roster
// once: the shared tail's strip, which every answer carrying `users` passes.
// =============================================================================

describe('A slice the projection takes off is never read', () => {
    // The roster's select is its viewer's (rosterPlanFor); every one carries its role without the grants, as no other users
    // read does.
    const rosterReads = () => h.fake.calls.filter((c) => c.table === 'users' && typeof c.select === 'string' && c.select.includes('role:roles!inner(id, name, description),'));
    const rosterPages = () => rosterReads().length;
    const grantsReads = () => h.fake.calls.filter((c) => c.table === 'roles' && c.select === ROSTER_ROLE_GRANTS_SELECT).length;
    const HR_TABLES = ['hr_applications', 'hr_interviews', 'hr_transfer_requests', 'hr_interview_templates', 'hr_job_postings', 'personnel_positions'];
    const hrReads = () => h.fake.calls.filter((c) => HR_TABLES.includes(c.table)).length;
    const opReads = () => h.fake.calls.filter((c) => c.table === 'operations' || c.table === 'operation_templates').length;
    const asViewer = (roleId: number, ...names: string[]) => {
        const self = h.fake.tables.users[0] as any;
        self.role_id = roleId;
        self.role = { ...perms(...names), id: roleId };
        // The roster reads the role's grants from the role, as the session read embeds them.
        const role = h.fake.tables.roles.find((r) => r.id === roleId) as any;
        role.grants = names.map((name) => ({ permission: { name } }));
    };
    const STAFF = ['user:toggle_duty', 'user:view:roster', 'operations:view', 'hr:view'];

    it('a staff viewer: the roster (its grants beside it), the operations and People Ops slices are read; `main` strips once', async () => {
        asViewer(ROLE.member, ...STAFF);
        const b = await boot();
        expect(rosterPages()).toBe(1);
        // A plain staff viewer's roster names none of the columns the strip keeps from them on another member's row.
        expect(rosterReads()[0].select).not.toBe(ROSTER_SELECT);
        for (const col of ['discord_id', 'admin_notes', 'personnel_notes', 'probation_start', 'clearance_level', 'reputation', 'rsi_verification_code', 'timezone', 'voice_channel_name', 'tokens_valid_from', 'deleted_at']) {
            expect(rosterReads()[0].select).not.toContain(col);
        }
        expect(grantsReads()).toBe(1);
        expect(opReads()).toBeGreaterThan(0);
        expect(hrReads()).toBeGreaterThan(0);
        expect(b.body.users.map((u: { id: number }) => u.id)).toEqual([5, 6]);
        expect(b.body).toHaveProperty('operations');
        expect(b.body).toHaveProperty('hr');
        // The boot keeps its two strips (getState's own and the answer's); `main` drops its second.
        expect(h.strips).toBe(2);
        const m = await main();
        expect(rosterPages()).toBe(1);
        expect(m.body.users).toHaveLength(2);
        expect(h.strips).toBe(1);
        // The strip ran: another member's row carries no permissions (their role's grants stay on the server).
        const other = m.body.users.find((u: { id: number }) => u.id === 6);
        expect(other).not.toHaveProperty('permissions');
        expect(other).not.toHaveProperty('tokensValidFrom');
        expect(m.body.users.find((u: { id: number }) => u.id === 5).permissions).toEqual(expect.arrayContaining(STAFF));
    });

    it('a Client (the Client ROLE ID, whatever the role holds): no roster, no operations, no People Ops read, none on the answer', async () => {
        asViewer(ROLE.client, 'request:create', ...STAFF);
        const b = await boot();
        expect(b.status).toBe(200);
        expect(rosterPages()).toBe(0);
        expect(grantsReads()).toBe(0);
        expect(opReads()).toBe(0);
        expect(hrReads()).toBe(0);
        for (const k of ['users', 'usersMeta', 'rosterUnread', 'operations', 'operationsUnread', 'operationTemplates', 'hr']) expect(b.body).not.toHaveProperty(k);
        const m = await main();
        expect(m.status).toBe(200);
        expect(rosterPages()).toBe(0);
        for (const k of ['users', 'usersMeta', 'rosterUnread']) expect(m.body).not.toHaveProperty(k);
        expect(m.body).toMatchObject({ dutyMode: 'availability', onDutyCount: 1 });
    });

    it('a member with no staff view permission: no roster read; operations and People Ops by their own permissions', async () => {
        asViewer(ROLE.member, 'request:create');
        const b = await boot();
        expect(rosterPages()).toBe(0);
        expect(opReads()).toBe(0);
        expect(hrReads()).toBe(0);
        expect(b.body).not.toHaveProperty('users');
        const m = await main();
        expect(rosterPages()).toBe(0);
        expect(m.body).not.toHaveProperty('users');
    });

    it('main for a Client sends fewer statements than the roster read it skips (measured: the page, its grants and the away line)', async () => {
        asViewer(ROLE.client, 'request:create');
        const viewer = { id: 5, roleId: ROLE.client, permissions: ['request:create'] };
        await main();
        h.fake.calls = [];
        await db.getMainState(ORG, {}, {});
        const before = h.fake.calls.length;
        h.fake.calls = [];
        await db.getMainState(ORG, {}, queryModule.bundleSlicesDeniedTo(viewer, true));
        const after = h.fake.calls.length;
        // The roster page, its roles' grants and the away line, none read.
        expect(before - after).toBe(3);
    });

    it('the answer is the one the old reads gave: each viewer\'s projected bundle with and without the skipped reads', async () => {
        const viewers: Array<[string, number, string[]]> = [
            ['staff', ROLE.member, STAFF], ['client', ROLE.client, ['request:create', ...STAFF]],
            ['no staff', ROLE.member, ['request:create']], ['ops only', ROLE.member, ['user:view:roster', 'operations:view']],
        ];
        const steady = (b: unknown) => JSON.parse(JSON.stringify(b));
        for (const [name, roleId, names] of viewers) {
            asViewer(roleId, ...names);
            const viewer = { id: 5, roleId, role: 'Member', permissions: names };
            const isClient = roleId === ROLE.client;
            const everything = await db.getState(ORG, viewer, {}, {});
            await queryModule.projectBundleForViewer(everything, viewer, { organizationId: ORG }, { isClient });
            const skipped = await db.getState(ORG, viewer, {}, queryModule.bundleSlicesDeniedTo(viewer, isClient));
            await queryModule.projectBundleForViewer(skipped, viewer, { organizationId: ORG }, { isClient });
            expect(steady(skipped), name).toEqual(steady(everything));
        }
    });
});

describe('The reads skipped and the projection are one rule (bundleSlicesDeniedTo)', () => {
    const PERMS = ['user:view:roster', 'operations:view', 'hr:view', 'request:create', 'academy:instruct', 'admin:access', 'user:toggle_duty', 'admin:config:discord', 'admin:broadcast:eam'];
    const subsets: string[][] = [];
    for (let mask = 0; mask < 1 << PERMS.length; mask++) subsets.push(PERMS.filter((_, i) => mask & (1 << i)));
    const SLICE_KEYS = {
        roster: ['users'], operations: ['operations', 'operationsUnread', 'operationsWindow', 'operationTemplates', 'operationTemplatesMeta', 'operationsConfig'], hr: ['hr', 'hrConfig'],
        // The boot's Discord slice, and the mapping alone.
        discord: ['syncedDiscordRoles'], discordMappings: ['rankMappings', 'roleMappings'],
    } as const;

    it.each([false, true])('every permission set, Client %s: a slice is skipped exactly when the projection takes its keys off', async (isClient) => {
        for (const names of subsets) {
            const viewer = { id: 5, roleId: isClient ? ROLE.client : ROLE.member, permissions: names };
            const denied = queryModule.bundleSlicesDeniedTo(viewer, isClient);
            // The whole Discord slice skipped is its mapping skipped too.
            if (denied.discord) expect(denied.discordMappings).toBe(true);
            const state: Record<string, unknown> = {
                users: [], usersMeta: {}, operations: [], operationsUnread: true, operationsWindow: null, operationTemplates: [], operationTemplatesMeta: {}, operationsConfig: {}, hr: {}, hrConfig: {},
                syncedDiscordRoles: [], rankMappings: {}, roleMappings: {},
            };
            await queryModule.projectBundleForViewer(state, viewer, { organizationId: ORG }, { isClient });
            for (const [slice, keys] of Object.entries(SLICE_KEYS)) {
                for (const k of keys) {
                    expect(k in state, `${slice} ${k} for [${names.join(', ')}]`).toBe(!denied[slice as keyof typeof SLICE_KEYS]);
                }
            }
        }
    });
});

// =============================================================================
// A boot whose projection takes People Ops off reads no HR list in its combined lists statement, and one that takes the
// Discord slice off (a Client, or neither admin:config:discord nor admin:broadcast:eam) reads neither the synced roles nor
// the mapping, nor runs getDiscordState (the reader goes with its lists, so no list is ever read alone); a holder of
// admin:broadcast:eam alone reads the names and not the mapping. Over 128 permission sets, a Client and not: the projected
// bundle byte-identical to the one the old skips gave, and the statements as many.
// =============================================================================
describe('The boot reads no list its projection takes off', () => {
    const PERMS = ['user:view:roster', 'operations:view', 'hr:view', 'admin:config:discord', 'admin:broadcast:eam', 'request:create', 'user:toggle_duty'];
    const sets: string[][] = [];
    for (let mask = 0; mask < 1 << PERMS.length; mask++) sets.push(PERMS.filter((_, i) => mask & (1 << i)));
    const LISTS_SELECT = (c: { table: string; select?: string }) => c.table === 'organizations' && typeof c.select === 'string' && c.select.includes('ranks(');
    const seedLists = () => {
        Object.assign(h.fake.tables, {
            synced_discord_roles: [{ id: '700000000000000001', organization_id: ORG, name: 'Pilots', color: 1 }],
            rank_mappings: [{ organization_id: ORG, discord_role_id: '700000000000000001', rank_id: 3, role_id: ROLE.member }],
            personnel_positions: [{ id: 1, organization_id: ORG, name: 'Medic', description: null, icon: null, department: null, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' }],
            hr_interview_templates: [{ id: 1, organization_id: ORG, name: 'Intake', description: null, updated_at: '2026-01-01T00:00:00Z' }],
            hr_job_postings: [],
        });
        (h.fake.children as Record<string, string>) = { organizations: 'organization_id' };
    };
    const asViewer = (roleId: number, names: string[]) => {
        const self = h.fake.tables.users[0] as any;
        self.role_id = roleId;
        self.role = { ...perms(...names), id: roleId };
        const role = h.fake.tables.roles.find((r) => r.id === roleId) as any;
        role.grants = names.map((name) => ({ permission: { name } }));
    };
    const steady = (b: unknown) => JSON.stringify(b);

    it('the combined read names only the lists the answer keeps', async () => {
        seedLists();
        const select = async (roleId: number, names: string[]) => {
            asViewer(roleId, names);
            const viewer = { id: 5, roleId, role: 'Member', permissions: names };
            h.fake.calls = [];
            await db.getState(ORG, viewer, {}, queryModule.bundleSlicesDeniedTo(viewer, roleId === ROLE.client));
            return h.fake.calls.filter(LISTS_SELECT).map((c) => c.select as string)[0];
        };
        const everything = await select(ROLE.member, ['hr:view', 'admin:config:discord']);
        for (const t of ['synced_discord_roles(', 'rank_mappings(', 'personnel_positions(', 'hr_interview_templates(', 'hr_job_postings(']) expect(everything).toContain(t);
        const none = await select(ROLE.member, ['request:create']);
        for (const t of ['synced_discord_roles(', 'rank_mappings(', 'personnel_positions(', 'hr_interview_templates(', 'hr_job_postings(']) expect(none).not.toContain(t);
        const eam = await select(ROLE.member, ['admin:broadcast:eam']);
        expect(eam).toContain('synced_discord_roles(');
        expect(eam).not.toContain('rank_mappings(');
        const client = await select(ROLE.client, ['hr:view', 'admin:config:discord', 'admin:broadcast:eam']);
        for (const t of ['synced_discord_roles(', 'rank_mappings(', 'personnel_positions(']) expect(client).not.toContain(t);
    });

    it('a combined read that fails reads no skipped list alone', async () => {
        seedLists();
        asViewer(ROLE.member, ['request:create']);
        const viewer = { id: 5, roleId: ROLE.member, role: 'Member', permissions: ['request:create'] };
        h.fake.failEmbed('organizations', 'ranks');
        h.fake.calls = [];
        await db.getState(ORG, viewer, {}, queryModule.bundleSlicesDeniedTo(viewer, false));
        // The fallback ran: the kept lists are read alone.
        expect(h.fake.calls.filter((c) => c.table === 'ranks').length).toBeGreaterThan(0);
        for (const t of ['synced_discord_roles', 'rank_mappings', 'personnel_positions', 'hr_interview_templates', 'hr_job_postings']) {
            expect(h.fake.calls.filter((c) => c.table === t), t).toHaveLength(0);
        }
    });

    it.each([false, true])('128 permission sets, Client %s: the projected boot byte-identical and the statements as many', async (isClient) => {
        seedLists();
        for (const names of sets) {
            const roleId = isClient ? ROLE.client : ROLE.member;
            asViewer(roleId, names);
            const viewer = { id: 5, roleId, role: 'Member', permissions: names };
            const denied = queryModule.bundleSlicesDeniedTo(viewer, isClient);
            // The roster, operations and People Ops slices alone.
            const old = { roster: denied.roster, operations: denied.operations, hr: denied.hr };
            cache.clear();
            h.fake.calls = [];
            const before = await db.getState(ORG, viewer, {}, old);
            const beforeStatements = h.fake.calls.length;
            await queryModule.projectBundleForViewer(before, viewer, { organizationId: ORG }, { isClient });
            cache.clear();
            h.fake.calls = [];
            const after = await db.getState(ORG, viewer, {}, denied);
            const afterStatements = h.fake.calls.length;
            await queryModule.projectBundleForViewer(after, viewer, { organizationId: ORG }, { isClient });
            expect(steady(after), `[${names.join(', ')}]`).toBe(steady(before));
            expect(afterStatements, `[${names.join(', ')}]`).toBe(beforeStatements);
            const kept = after as Record<string, unknown>;
            if (!isClient && names.includes('admin:config:discord')) {
                // The seeded lists reach a viewer who keeps them: the parity is over rows, not over empties.
                expect(kept.syncedDiscordRoles).toHaveLength(1);
                expect(Object.keys((kept.rankMappings ?? {}) as object).length).toBeGreaterThan(0);
            }
            if (!isClient && names.includes('hr:view')) expect(((kept.hr as { positions?: unknown[] })?.positions ?? []).length).toBe(1);
        }
    }, timeBudget(60_000));
});
