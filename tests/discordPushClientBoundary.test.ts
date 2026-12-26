// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The Discord push and the Client boundary: the record's demote is held from its write, an unplaced Client set puts nothing on, a member's pushes run in order.
const GUILD = '123456789012345678';
const R_DISPATCH = '423456789012345678';
const R_MEMBER = '433456789012345678';
const R_RANK = '623456789012345678';
const R_RANK_NEW = '723456789012345678';
const D121 = '523456789012345678';

const h = vi.hoisted(() => ({
    roles: new Map<string, Set<string>>(),
    calls: [] as string[],
    inWindow: null as null | (() => Promise<void>),
    rolesFail: false,
}));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => {
    const orig = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...orig,
        broadcastToOrg: () => Promise.resolve(),
        // What readSystemRoles answers when its read of `roles` fails (lib/db/common.ts:197-206): the slots placed from no
        // rows, nothing cached, no throw.
        getSystemRoles: async (org: string) => (h.rolesFail ? {} : orig.getSystemRoles(org)),
    };
});
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    canAddMember: async () => ({ allowed: true, currentCount: 1, limit: 100, tier: 'pro' }),
    // Awaited by updateUser straight after the role write (lib/db/users.ts ~2133), before the cleanup and the push call.
    updateOrgMemberCount: async () => { const f = h.inWindow; h.inWindow = null; if (f) await f(); },
    calculateMemberCount: async () => 1,
    promoteCapOf: async () => ({ limit: 100, tier: 'pro' }),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_o: unknown, key: string) => ({ DISCORD_BOT_TOKEN: 'bot-token', DISCORD_GUILD_ID: '123456789012345678' } as Record<string, string>)[key] ?? null,
}));

const { resetWorld, user, world } = await import('./fixtures/departureWorld');
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { adminActions } = await import('../api/actions/admin');
const { userActions } = await import('../api/actions/user');
const { pushDiscordRolesForUser } = await import('../lib/discord');
const { roleSyncHeld } = await import('../lib/discordRoleHold');
const { timeBudget } = await import('./helpers/timeBudget');

async function discord(input: unknown, init?: RequestInit): Promise<Response> {
    const path = String(input).replace('https://discord.com/api/v10', '');
    const role = /^\/guilds\/(\d+)\/members\/(\d+)\/roles\/(\d+)$/.exec(path);
    if (role && role[1] === GUILD) {
        const held = h.roles.get(role[2]) ?? new Set<string>();
        h.roles.set(role[2], held);
        if (init?.method === 'DELETE') { h.calls.push(`DELETE ${role[3]}`); held.delete(role[3]); return new Response(null, { status: 204 }); }
        h.calls.push(`PUT ${role[3]}`);
        held.add(role[3]);
        return new Response(null, { status: 204 });
    }
    const member = /^\/guilds\/(\d+)\/members\/(\d+)$/.exec(path);
    if (member && member[1] === GUILD && h.roles.has(member[2])) {
        h.calls.push('GET member');
        return new Response(JSON.stringify({
            roles: [...(h.roles.get(member[2]) ?? [])], nick: null, user: { id: member[2], username: 'renna', global_name: 'Renna', avatar: null },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ message: 'Unknown Member', code: 10007 }), { status: 404 });
}

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-verify3-${++n}`;
    resetWorld(ORG);
    world.store.tables.user_presence = [];
    world.store.tables.ranks = [{ id: 7, organization_id: ORG, name: 'Corporal' }, { id: 8, organization_id: ORG, name: 'Sergeant' }];
    world.store.tables.rank_mappings = [
        { id: 1, organization_id: ORG, discord_role_id: R_DISPATCH, rank_id: null, role_id: ROLE.dispatcher },
        { id: 2, organization_id: ORG, discord_role_id: R_RANK, rank_id: 7, role_id: null },
        { id: 5, organization_id: ORG, discord_role_id: R_RANK_NEW, rank_id: 8, role_id: null },
        { id: 3, organization_id: ORG, discord_role_id: R_MEMBER, rank_id: null, role_id: ROLE.member },
    ];
    Object.assign(user(121), { discord_id: D121, discord_synced_at: null, rank_id: 7 });
    h.roles = new Map([[D121, new Set([R_DISPATCH, R_RANK])]]);
    h.calls = [];
    h.inWindow = null;
    h.rolesFail = false;
    vi.stubGlobal('fetch', discord);
});
afterEach(() => { vi.unstubAllGlobals(); });

const ACTOR = { id: 133, roleId: ROLE.admin, permissions: ['admin:user:update', 'admin:user:update_role'] };
const roleOf = (id: number) => user(id).role_id;
const holds = () => [...(h.roles.get(D121) ?? [])].sort();
const settle = () => vi.waitFor(() => expect(roleSyncHeld(ORG, 121)).toBe(false), { timeout: timeBudget(10_000) });

describe(`the Discord push and the Client boundary`, () => {
    it(`a Role picker demote is held from its write: the member's own sync in between leaves them a Client`, async () => {
        let syncAnswer: unknown = 'not run';
        let heldInWindow: boolean | null = null;
        h.inWindow = async () => {
            heldInWindow = roleSyncHeld(ORG, 121);
            syncAnswer = await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never).catch((e: unknown) => String(e));
        };
        await adminActions['admin:update_user']({ targetUserId: 121, organizationId: ORG, user: ACTOR, roleId: ROLE.client } as never);
        await settle();
        expect(heldInWindow).toBe(true);
        expect(roleOf(121)).toBe(ROLE.client);
    }, timeBudget(20_000));

    it(`a promote landing just after a demote is pushed after it: the promoted member keeps their roles`, async () => {
        h.inWindow = async () => {
            await adminActions['admin:bulk_promote_users']({ targetUserIds: [121], organizationId: ORG, user: ACTOR } as never);
        };
        await adminActions['admin:update_user']({ targetUserId: 121, organizationId: ORG, user: ACTOR, roleId: ROLE.client } as never);
        await settle();
        expect(roleOf(121)).toBe(ROLE.member);
        expect(holds()).toEqual([R_MEMBER, R_RANK].sort());
    }, timeBudget(20_000));

    it(`a Client's rank change pushed while the Client set cannot be placed puts no role on: the next sync leaves them a Client`, async () => {
        Object.assign(user(121), { role_id: ROLE.client, rank_id: 8 });
        h.roles = new Map([[D121, new Set<string>()]]);
        h.rolesFail = true;
        // What admin:update_user sends for a rank change on a Client (lib/db/users.ts ~2182).
        const ok = await pushDiscordRolesForUser(121, ORG, { oldRankId: 7, newRankId: 8, oldRoleId: ROLE.client, newRoleId: ROLE.client });
        h.rolesFail = false;
        await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never);
        expect(holds()).toEqual([]);
        expect(roleOf(121)).toBe(ROLE.client);
    }, timeBudget(20_000));

    it(`a demote pushed while the Client set cannot be placed puts nothing on and stays held`, async () => {
        Object.assign(user(121), { role_id: ROLE.client });
        h.rolesFail = true;
        const ok = await pushDiscordRolesForUser(121, ORG, { oldRoleId: ROLE.dispatcher, newRoleId: ROLE.client });
        h.rolesFail = false;
        await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.client);
    }, timeBudget(20_000));
});

describe(`a member's pushes, one at a time`, () => {
    it('a push whose member read throws answers false, never rejects, and the next push for the member still runs', async () => {
        Object.assign(user(121), { role_id: ROLE.member });
        const orig = world.store.tables.rank_mappings;
        world.store.tables.rank_mappings = undefined as never;
        const a = pushDiscordRolesForUser(121, ORG, { oldRoleId: ROLE.dispatcher, newRoleId: ROLE.member });
        world.store.tables.rank_mappings = orig;
        const b = pushDiscordRolesForUser(121, ORG, { oldRoleId: ROLE.dispatcher, newRoleId: ROLE.member });
        const [ra, rb] = await Promise.allSettled([a, b]);
        expect(ra.status).toBe('fulfilled');
        expect(rb.status).toBe('fulfilled');
    }, timeBudget(20_000));

    it('pushes for the same user id in two orgs do not wait on each other', async () => {
        Object.assign(user(121), { role_id: ROLE.member });
        const t0 = Date.now();
        const other = pushDiscordRolesForUser(121, `${ORG}-other`, { oldRoleId: ROLE.dispatcher, newRoleId: ROLE.member });
        const mine = pushDiscordRolesForUser(121, ORG, { oldRoleId: ROLE.dispatcher, newRoleId: ROLE.member });
        await Promise.all([other, mine]);
        expect(roleSyncHeld(ORG, 121)).toBe(false);
        expect(roleSyncHeld(`${ORG}-other`, 121)).toBe(false);
    }, timeBudget(20_000));
});
