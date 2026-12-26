// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// A set change the platform made is not undone by the Discord sync while the old set's mapped role is still on the member.
// The push (lib/discord.ts pushDiscordRolesForUser) goes through the guild's role queue, one change every 1.1 s, so after a
// bulk move the old role stays for minutes; the sync (syncUserRoles) raises a member onto a higher mapped set. The hold
// (lib/discordRoleHold.ts): taken when the push starts, released when every call of it answered OK, kept when Discord refused
// one. Behavioural: the real move (admin:bulk_set_role), the real push and the real sync over the row-store fake
// (tests/fixtures/departureWorld.ts, 121 a Dispatcher, 133 an Admin) and a fake Discord guild.
// =============================================================================

const GUILD = '123456789012345678';
const R_DISPATCH = '423456789012345678';
const D121 = '523456789012345678';

type Gate = { promise: Promise<void>; open: () => void };
const gateOf = (): Gate => {
    let open = () => {};
    const promise = new Promise<void>((resolve) => { open = resolve; });
    return { promise, open };
};

const h = vi.hoisted(() => ({
    roles: new Map<string, Set<string>>(),
    deletes: [] as Array<[string, string]>,
    deleteStatus: 204,
    deleteGate: null as null | { promise: Promise<void>; open: () => void },
    readGate: null as null | { promise: Promise<void>; open: () => void },
    calls: [] as string[],
}));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => Promise.resolve(),
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    canAddMember: async () => ({ allowed: true, currentCount: 1, limit: 100, tier: 'pro' }),
    updateOrgMemberCount: async () => undefined,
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
const { syncAllMemberRoles } = await import('../lib/db/users');
const { pushDiscordRolesForUser } = await import('../lib/discord');
const { roleSyncHeld, holdRoleSync, releaseRoleSync, ROLE_SYNC_REFUSED_HOLDS_MAX } = await import('../lib/discordRoleHold');
const { timeBudget } = await import('./helpers/timeBudget');

/** The fake guild: a member's roles, a role taken off (gated or refused as a test sets), a role put on. */
async function discord(input: unknown, init?: RequestInit): Promise<Response> {
    const path = String(input).replace('https://discord.com/api/v10', '');
    const role = /^\/guilds\/(\d+)\/members\/(\d+)\/roles\/(\d+)$/.exec(path);
    if (role && role[1] === GUILD) {
        const held = h.roles.get(role[2]) ?? new Set<string>();
        h.roles.set(role[2], held);
        if (init?.method === 'DELETE') {
            h.calls.push(`DELETE ${role[3]}`);
            h.deletes.push([role[2], role[3]]);
            if (h.deleteGate) await h.deleteGate.promise;
            if (h.deleteStatus !== 204) return new Response(JSON.stringify({ message: 'slow down', retry_after: 5 }), { status: h.deleteStatus });
            held.delete(role[3]);
            return new Response(null, { status: 204 });
        }
        h.calls.push(`PUT ${role[3]}`);
        held.add(role[3]);
        return new Response(null, { status: 204 });
    }
    const member = /^\/guilds\/(\d+)\/members\/(\d+)$/.exec(path);
    if (member && member[1] === GUILD && h.roles.has(member[2])) {
        h.calls.push('GET member');
        if (h.readGate) await h.readGate.promise;
        return new Response(JSON.stringify({
            roles: [...(h.roles.get(member[2]) ?? [])], nick: null, user: { id: member[2], username: 'renna', global_name: 'Renna', avatar: null },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ message: 'Unknown Member', code: 10007 }), { status: 404 });
}

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-rolehold-${++n}`;
    resetWorld(ORG);
    world.store.tables.user_presence = [];
    // The Discord role mapped to the Dispatcher set; Member maps to none, so a move to Member only takes R_DISPATCH off. Every mapping
    // here was saved by the live Admin 133.
    world.store.tables.rank_mappings = [{ id: 1, organization_id: ORG, discord_role_id: R_DISPATCH, rank_id: null, role_id: ROLE.dispatcher, written_by: 133 }];
    Object.assign(user(121), { discord_id: D121, discord_synced_at: null });
    h.roles = new Map([[D121, new Set([R_DISPATCH])]]);
    h.deletes = [];
    h.deleteStatus = 204;
    h.deleteGate = null;
    h.readGate = null;
    h.calls = [];
    vi.stubGlobal('fetch', discord);
});
// A test that fails with its removal or its read gated must not hold the guild's queues for the next one.
afterEach(() => { h.deleteGate?.open(); h.readGate?.open(); vi.unstubAllGlobals(); });

const ACTOR = { id: 133, roleId: ROLE.admin, permissions: ['admin:user:update', 'admin:user:update_role'] };
const moveToMember = (ids: number[]) =>
    adminActions['admin:bulk_set_role']({ targetUserIds: ids, roleId: ROLE.member, organizationId: ORG, user: ACTOR } as never);
const roleOf = (id: number) => user(id).role_id;

describe('a bulk set move is not undone by the sync while Discord still holds the old set\'s role', () => {
    it('a sync between the move and the queued removal leaves the member on the set given; once Discord has it, the sync reads as before', async () => {
        const gate = gateOf();
        h.deleteGate = gate;
        expect(await moveToMember([121])).toEqual({ updated: 1, total: 1, skipped: 0 });
        expect(roleOf(121)).toBe(ROLE.member);
        // The removal is on its way and Discord still holds the Dispatcher role.
        await vi.waitFor(() => expect(h.deletes).toEqual([[D121, R_DISPATCH]]));
        expect(h.roles.get(D121)?.has(R_DISPATCH)).toBe(true);
        expect(roleSyncHeld(ORG, 121)).toBe(true);

        // (a) The member's own Sync roles, and an admin's sync of everyone (cooldown bypassed): both leave the set given.
        await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.member);
        await syncAllMemberRoles(ORG);
        expect(roleOf(121)).toBe(ROLE.member);
        await adminActions['admin:sync_user_roles']({ targetUserId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.member);

        // Discord takes it: the hold goes once the push has finished.
        gate.open();
        await vi.waitFor(() => expect(roleSyncHeld(ORG, 121)).toBe(false), { timeout: timeBudget(5_000) });
        expect(h.roles.get(D121)?.has(R_DISPATCH)).toBe(false);
        await adminActions['admin:sync_user_roles']({ targetUserId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.member);
        // Released, the sync is what it was: a Discord admin hands the role back and the sync raises them.
        h.roles.get(D121)?.add(R_DISPATCH);
        await adminActions['admin:sync_user_roles']({ targetUserId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.dispatcher);
    }, timeBudget(15_000));

    it('(c) a removal Discord refuses keeps the member held: the push answers false and the sync still leaves the set given', async () => {
        h.deleteStatus = 429;
        user(121).role_id = ROLE.member;
        expect(await pushDiscordRolesForUser(121, ORG, { oldRoleId: ROLE.dispatcher, newRoleId: ROLE.member })).toBe(false);
        expect(h.deletes).toEqual([[D121, R_DISPATCH]]);
        expect(h.roles.get(D121)?.has(R_DISPATCH)).toBe(true);
        expect(roleSyncHeld(ORG, 121)).toBe(true);
        await adminActions['admin:sync_user_roles']({ targetUserId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.member);
    }, timeBudget(15_000));

    it('the hold is taken before the push\'s first await, and a push with nothing to send releases it at once', async () => {
        world.store.tables.rank_mappings = [];
        const push = pushDiscordRolesForUser(121, ORG, { oldRoleId: ROLE.dispatcher, newRoleId: ROLE.member });
        expect(roleSyncHeld(ORG, 121)).toBe(true);
        expect(await push).toBe(true);
        expect(roleSyncHeld(ORG, 121)).toBe(false);
        expect(h.deletes).toEqual([]);
    });

    it('a push that moves neither the set nor the rank takes no hold', async () => {
        const push = pushDiscordRolesForUser(121, ORG, { oldRankId: 1, newRankId: 1, oldRoleId: ROLE.dispatcher, newRoleId: ROLE.dispatcher });
        expect(roleSyncHeld(ORG, 121)).toBe(false);
        await push;
    });
});

describe("A rank change the platform made is not undone by the sync while Discord still holds the old rank's role", () => {
    const R_RANK_OLD = '623456789012345678';
    const R_RANK_NEW = '723456789012345678';
    const RANK_OLD = 7;
    const RANK_NEW = 8;
    /** The rank moves "Discord roles" put on the member record. */
    const discordRankLines = () => (world.store.tables.member_record_events ?? [])
        .filter((r: Record<string, unknown>) => r.kind === 'rank' && r.actor_system === 'discord_roles')
        .map((r: Record<string, unknown>) => ({ user_id: r.user_id, from_label: r.from_label, to_label: r.to_label }));

    it('held from the push until Discord has it; the sync leaves the rank given, then reads as before once released', async () => {
        world.store.tables.ranks = [{ id: RANK_OLD, organization_id: ORG, name: 'Corporal' }, { id: RANK_NEW, organization_id: ORG, name: 'Sergeant' }];
        world.store.tables.member_record_events = [];
        world.store.tables.rank_mappings = [
            { id: 2, organization_id: ORG, discord_role_id: R_RANK_OLD, rank_id: RANK_OLD, role_id: null, written_by: 133 },
            { id: 3, organization_id: ORG, discord_role_id: R_RANK_NEW, rank_id: RANK_NEW, role_id: null, written_by: 133 },
        ];
        // The platform moved them to the new rank; Discord still holds the old rank's role.
        user(121).rank_id = RANK_NEW;
        h.roles = new Map([[D121, new Set([R_RANK_OLD])]]);
        const gate = gateOf();
        h.deleteGate = gate;
        const push = pushDiscordRolesForUser(121, ORG, { oldRankId: RANK_OLD, newRankId: RANK_NEW, oldRoleId: ROLE.dispatcher, newRoleId: ROLE.dispatcher });
        expect(roleSyncHeld(ORG, 121)).toBe(true);
        await vi.waitFor(() => expect(h.deletes).toEqual([[D121, R_RANK_OLD]]));

        // The member's own sync and an admin's: both leave the rank given.
        await adminActions['admin:sync_user_roles']({ targetUserId: 121, organizationId: ORG } as never);
        expect(user(121).rank_id).toBe(RANK_NEW);
        await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never);
        expect(user(121).rank_id).toBe(RANK_NEW);

        gate.open();
        expect(await push).toBe(true);
        expect(roleSyncHeld(ORG, 121)).toBe(false);
        expect([...(h.roles.get(D121) ?? [])]).toEqual([R_RANK_NEW]);
        // Released, the sync is what it was: Discord's rank role writes the rank.
        h.roles.set(D121, new Set([R_RANK_OLD]));
        await adminActions['admin:sync_user_roles']({ targetUserId: 121, organizationId: ORG } as never);
        expect(user(121).rank_id).toBe(RANK_OLD);
        // Only the rank the sync wrote is on the record: none while held, this one move once released.
        expect(discordRankLines()).toEqual([{ user_id: 121, from_label: 'Sergeant', to_label: 'Corporal' }]);
    }, timeBudget(15_000));

    it('a rank push Discord refuses keeps the member held, the rank given kept, and no sync records a rank move', async () => {
        world.store.tables.ranks = [{ id: RANK_OLD, organization_id: ORG, name: 'Corporal' }, { id: RANK_NEW, organization_id: ORG, name: 'Sergeant' }];
        world.store.tables.member_record_events = [];
        world.store.tables.rank_mappings = [{ id: 2, organization_id: ORG, discord_role_id: R_RANK_OLD, rank_id: RANK_OLD, role_id: null, written_by: 133 }];
        user(121).rank_id = RANK_NEW;
        h.roles = new Map([[D121, new Set([R_RANK_OLD])]]);
        h.deleteStatus = 403;
        expect(await pushDiscordRolesForUser(121, ORG, { oldRankId: RANK_OLD, newRankId: RANK_NEW })).toBe(false);
        expect(roleSyncHeld(ORG, 121)).toBe(true);
        // An admin's sync, the member's own and a bulk run: the rank is not written, so no move goes on the record.
        await adminActions['admin:sync_user_roles']({ targetUserId: 121, organizationId: ORG } as never);
        await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never);
        await syncAllMemberRoles(ORG);
        expect(user(121).rank_id).toBe(RANK_NEW);
        expect(discordRankLines()).toEqual([]);
    }, timeBudget(15_000));
});

describe('the hold (lib/discordRoleHold.ts)', () => {
    it('stays while any push for the member is still running, and only a refused push outlives its push', () => {
        const org = `org-rolehold-unit-${++n}`;
        holdRoleSync(org, 7);
        holdRoleSync(org, 7);
        releaseRoleSync(org, 7, true);
        expect(roleSyncHeld(org, 7)).toBe(true);
        releaseRoleSync(org, 7, true);
        expect(roleSyncHeld(org, 7)).toBe(false);
        holdRoleSync(org, 8);
        releaseRoleSync(org, 8, false);
        expect(roleSyncHeld(org, 8)).toBe(true);
        // A later push that went through does not clear a refusal: the old role may still be on them.
        holdRoleSync(org, 8);
        releaseRoleSync(org, 8, true);
        expect(roleSyncHeld(org, 8)).toBe(true);
        expect(roleSyncHeld(`${org}-other`, 8)).toBe(false);
    });

    it('keeps at most ROLE_SYNC_REFUSED_HOLDS_MAX refusals, the oldest dropped first', () => {
        const org = `org-rolehold-cap-${++n}`;
        for (let id = 1; id <= ROLE_SYNC_REFUSED_HOLDS_MAX + 1; id++) {
            holdRoleSync(org, id);
            releaseRoleSync(org, id, false);
        }
        expect(roleSyncHeld(org, 1)).toBe(false);
        expect(roleSyncHeld(org, 2)).toBe(true);
        expect(roleSyncHeld(org, ROLE_SYNC_REFUSED_HOLDS_MAX + 1)).toBe(true);
    });
});

describe('A move onto the Client set takes off every Discord role the sync would promote a Client on', () => {
    const R_MEMBER = '433456789012345678';
    const R_CLIENT = '443456789012345678';
    const R_RANK = '623456789012345678';
    const R_RANK_NEW = '723456789012345678';
    const demote = (ids: number[]) =>
        adminActions['admin:bulk_demote_to_client']({ targetUserIds: ids, organizationId: ORG, user: ACTOR } as never);
    const discordHolds = () => [...(h.roles.get(D121) ?? [])].sort();

    beforeEach(() => {
        world.store.tables.ranks = [{ id: 7, organization_id: ORG, name: 'Corporal' }, { id: 8, organization_id: ORG, name: 'Sergeant' }];
        user(121).rank_id = 7;
    });

    it('a rank mapped, the Client set not: the rank\'s role comes off with the set\'s, and the member\'s own sync leaves them a Client', async () => {
        world.store.tables.rank_mappings = [
            { id: 1, organization_id: ORG, discord_role_id: R_DISPATCH, rank_id: null, role_id: ROLE.dispatcher, written_by: 133 },
            { id: 2, organization_id: ORG, discord_role_id: R_RANK, rank_id: 7, role_id: null, written_by: 133 },
        ];
        h.roles = new Map([[D121, new Set([R_DISPATCH, R_RANK])]]);
        expect(await demote([121])).toMatchObject({ updated: 1 });
        expect(roleOf(121)).toBe(ROLE.client);
        await vi.waitFor(() => expect(roleSyncHeld(ORG, 121)).toBe(false), { timeout: timeBudget(8_000) });
        expect(discordHolds()).toEqual([]);
        await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.client);
        await syncAllMemberRoles(ORG);
        expect(roleOf(121)).toBe(ROLE.client);
        // Promoted back off the Client set (the bulk Promote to member): the rank's role goes back on.
        expect(await adminActions['admin:bulk_promote_users']({ targetUserIds: [121], organizationId: ORG, user: ACTOR } as never))
            .toMatchObject({ updated: 1 });
        expect(roleOf(121)).toBe(ROLE.member);
        await vi.waitFor(() => expect(discordHolds()).toEqual([R_RANK]), { timeout: timeBudget(8_000) });
        await vi.waitFor(() => expect(roleSyncHeld(ORG, 121)).toBe(false), { timeout: timeBudget(8_000) });
    }, timeBudget(15_000));

    it('the Client set mapped and another member set\'s role held too: only the Client set\'s role is left, and the sync leaves them a Client', async () => {
        world.store.tables.rank_mappings = [
            { id: 1, organization_id: ORG, discord_role_id: R_DISPATCH, rank_id: null, role_id: ROLE.dispatcher, written_by: 133 },
            { id: 3, organization_id: ORG, discord_role_id: R_MEMBER, rank_id: null, role_id: ROLE.member, written_by: 133 },
            { id: 4, organization_id: ORG, discord_role_id: R_CLIENT, rank_id: null, role_id: ROLE.client, written_by: 133 },
        ];
        h.roles = new Map([[D121, new Set([R_MEMBER, R_DISPATCH])]]);
        expect(await demote([121])).toMatchObject({ updated: 1 });
        await vi.waitFor(() => expect(roleSyncHeld(ORG, 121)).toBe(false), { timeout: timeBudget(8_000) });
        expect(discordHolds()).toEqual([R_CLIENT]);
        await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.client);
    }, timeBudget(15_000));

    it('a rank changed in the same save puts no rank role on; a failed read of the member takes off every such role', async () => {
        world.store.tables.rank_mappings = [
            { id: 1, organization_id: ORG, discord_role_id: R_DISPATCH, rank_id: null, role_id: ROLE.dispatcher, written_by: 133 },
            { id: 2, organization_id: ORG, discord_role_id: R_RANK, rank_id: 7, role_id: null, written_by: 133 },
            { id: 5, organization_id: ORG, discord_role_id: R_RANK_NEW, rank_id: 8, role_id: null, written_by: 133 },
            { id: 3, organization_id: ORG, discord_role_id: R_MEMBER, rank_id: null, role_id: ROLE.member, written_by: 133 },
        ];
        Object.assign(user(121), { role_id: ROLE.client, rank_id: 8 });
        h.roles = new Map([[D121, new Set([R_DISPATCH, R_RANK])]]);
        expect(await pushDiscordRolesForUser(121, ORG, { oldRankId: 7, newRankId: 8, oldRoleId: ROLE.dispatcher, newRoleId: ROLE.client })).toBe(true);
        expect(discordHolds()).toEqual([]);
        expect(h.deletes.map(([, r]) => r).sort()).toEqual([R_DISPATCH, R_RANK].sort());

        // The read of the member fails: every role the sync would promote a Client on is sent off (one not held changes nothing).
        h.deletes = [];
        vi.stubGlobal('fetch', async (input: unknown, init?: RequestInit) =>
            /\/members\/\d+$/.test(String(input)) ? new Response('{}', { status: 500 }) : discord(input, init));
        expect(await pushDiscordRolesForUser(121, ORG, { oldRoleId: ROLE.member, newRoleId: ROLE.client })).toBe(true);
        expect(h.deletes.map(([, r]) => r).sort()).toEqual([R_DISPATCH, R_RANK, R_RANK_NEW, R_MEMBER].sort());
        expect(roleSyncHeld(ORG, 121)).toBe(false);
    }, timeBudget(15_000));

    it("a rank given to a Client on the platform puts no rank role on: the Client's own sync leaves them a Client", async () => {
        world.store.tables.rank_mappings = [
            { id: 1, organization_id: ORG, discord_role_id: R_DISPATCH, rank_id: null, role_id: ROLE.dispatcher, written_by: 133 },
            { id: 2, organization_id: ORG, discord_role_id: R_RANK, rank_id: 7, role_id: null, written_by: 133 },
            { id: 5, organization_id: ORG, discord_role_id: R_RANK_NEW, rank_id: 8, role_id: null, written_by: 133 },
        ];
        h.roles = new Map([[D121, new Set([R_DISPATCH, R_RANK])]]);
        expect(await demote([121])).toMatchObject({ updated: 1 });
        await vi.waitFor(() => expect(roleSyncHeld(ORG, 121)).toBe(false), { timeout: timeBudget(8_000) });
        expect(discordHolds()).toEqual([]);
        // An officer holding the rank's permission and not the set's changes the Client's rank.
        const RANKER = { id: 133, roleId: ROLE.admin, permissions: ['admin:user:update'] };
        await adminActions['admin:update_user']({ targetUserId: 121, organizationId: ORG, user: RANKER, rankId: 8, rankReason: 'Earned it on the last op.' } as never);
        expect(user(121).rank_id).toBe(8);
        await vi.waitFor(() => expect(roleSyncHeld(ORG, 121)).toBe(false), { timeout: timeBudget(8_000) });
        expect(discordHolds()).toEqual([]);
        user(121).discord_synced_at = null;
        await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.client);

        // Told nothing of the set, the push reads it: on a Client the old rank's role comes off and the new rank's stays off.
        h.roles = new Map([[D121, new Set([R_RANK_NEW])]]);
        h.calls = [];
        expect(await pushDiscordRolesForUser(121, ORG, { oldRankId: 8, newRankId: 7 })).toBe(true);
        expect(h.calls).toEqual([`DELETE ${R_RANK_NEW}`]);
        expect(discordHolds()).toEqual([]);
    }, timeBudget(15_000));

    it("a promote asked for while the demote's push still reads the member waits for it: the member ends with the Member set's role and the rank's", async () => {
        world.store.tables.rank_mappings = [
            { id: 1, organization_id: ORG, discord_role_id: R_DISPATCH, rank_id: null, role_id: ROLE.dispatcher, written_by: 133 },
            { id: 2, organization_id: ORG, discord_role_id: R_RANK, rank_id: 7, role_id: null, written_by: 133 },
            { id: 3, organization_id: ORG, discord_role_id: R_MEMBER, rank_id: null, role_id: ROLE.member, written_by: 133 },
        ];
        h.roles = new Map([[D121, new Set([R_DISPATCH, R_RANK])]]);
        const read = gateOf();
        h.readGate = read;
        expect(await demote([121])).toMatchObject({ updated: 1 });
        // The demote's push waits on its member read (a Sync all members run ahead of it in the guild's read queue, or a 429).
        await vi.waitFor(() => expect(h.calls).toContain('GET member'), { timeout: timeBudget(8_000) });
        expect(await adminActions['admin:bulk_promote_users']({ targetUserIds: [121], organizationId: ORG, user: ACTOR } as never))
            .toMatchObject({ updated: 1 });
        expect(roleOf(121)).toBe(ROLE.member);
        // Longer than the guild's role queue spacing: the promote's push sends nothing while the demote's is still reading.
        await new Promise<void>((resolve) => { setTimeout(resolve, timeBudget(1_500)); });
        expect(h.calls).toEqual(['GET member']);
        expect(roleSyncHeld(ORG, 121)).toBe(true);
        read.open();
        await vi.waitFor(() => expect(roleSyncHeld(ORG, 121)).toBe(false), { timeout: timeBudget(12_000) });
        expect(h.calls).toEqual(['GET member', `DELETE ${R_DISPATCH}`, `DELETE ${R_RANK}`, `PUT ${R_MEMBER}`, `PUT ${R_RANK}`]);
        expect(discordHolds()).toEqual([R_MEMBER, R_RANK].sort());
        await userActions['user:sync_roles']({ userId: 121, organizationId: ORG } as never);
        expect(roleOf(121)).toBe(ROLE.member);
    }, timeBudget(25_000));
});
