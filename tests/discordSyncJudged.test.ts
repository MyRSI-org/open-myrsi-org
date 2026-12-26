// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The Discord role mapping and the member's Discord sync are a JUDGED role-moving wire
// =============================================================================
// A mapping row records who wrote it (`rank_mappings.written_by`, admin:update_rank_mapping). The sync (syncUserRoles,
// admin:sync_user_roles and the member's own user:sync_roles) moves a member onto a mapped set only when that writer could
// make the same move themselves (lib/db/users.ts judgeMappedRoleMove): never the writer, never a set above the writer's tier
// or onto a person at or above it (the system Admin by role id excepted), and a row with no writer moves a Client onto the
// Member set only. A rank edit whose rank's Discord role hands out a set is judged as that role move before anything is
// written (assertRankEditMovesNoRole), which closes rank -> push -> sync for a rank-only editor.
//
// The real handlers against the row-store fake (tests/fixtures/departureWorld.ts: 101 Client, 111 Member, 121 and 122
// Dispatchers, 133 a live Admin, 211 on the custom HR Lead set). The org bot's push is stood in for by what the real push
// does with a rank change (lib/discord.ts pushRolesNow: every Discord role mapped to the new rank is added), and Discord's
// read of the member then answers what the push gave them.

const guildRoles = new Map<number, string[]>();
type PushChanges = { oldRankId?: number | null; newRankId?: number | null; oldRoleId?: number | null; newRoleId?: number | null };
const pushes: Array<{ userId: number; changes: PushChanges }> = [];

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    canAddMember: async () => ({ allowed: true, currentCount: 1, limit: 100, tier: 'pro' }),
    updateOrgMemberCount: async () => undefined,
    getTierLimits: async () => ({ max: null }),
    calculateMemberCount: async () => 1,
    promoteCapOf: async () => ({ limit: null, tier: 'pro' }),
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/discord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    pushDiscordRolesForUser: async (userId: number, _org: string, changes: PushChanges) => {
        pushes.push({ userId, changes });
        const { world } = await import('./fixtures/departureWorld');
        const { ROLE: R } = await import('./fixtures/rolesEditorOrg');
        const mappings = world.store.tables.rank_mappings ?? [];
        const added = mappings
            .filter((m) => m.rank_id != null && m.rank_id === changes.newRankId && m.rank_id !== changes.oldRankId)
            .map((m) => m.discord_role_id as string);
        // pushRolesNow's back-off-Client branch: a member moved off the Client set gets back every Discord role mapped to their
        // rank (the change's new rank, else the rank on their row).
        if (changes.newRoleId !== undefined && changes.oldRoleId === R.client && changes.newRoleId !== R.client) {
            const rankId = changes.newRankId !== undefined ? changes.newRankId : world.store.tables.users.find((u) => u.id === userId)?.rank_id;
            for (const m of mappings) if (rankId && m.rank_id === rankId) added.push(m.discord_role_id as string);
        }
        guildRoles.set(userId, [...new Set([...(guildRoles.get(userId) ?? []), ...added])]);
        return true;
    },
    getDiscordMember: async (discordId: string) => ({
        roles: guildRoles.get(Number(String(discordId).replace('99887766', ''))) ?? [],
        user: { id: '1', username: 'x', global_name: 'x', avatar: null },
    }),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world } = await import('./fixtures/departureWorld');
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { adminActions } = await import('../api/actions/admin');
const { userActions } = await import('../api/actions/user');
const { RANK_CARRIES_SET_WORDS, RANK_MOVES_SET_WORDS, RANK_SET_NOT_HELD_WORDS, judgeMappedRoleMove, bulkAssignUsersRank, assertRankEditMovesNoRole, BULK_VALUE_ID_WORDS } = await import('../lib/db/users');
const { ACTOR_UNKNOWN_WORDS } = await import('../lib/errors');
const { SecurityDenial } = await import('../lib/errors');
const { BadRequest } = await import('../api/actions/badRequest');

const COMMAND = '222222222222222222';
const VERIFIED = '333333333333333333';
const STAFF = '444444444444444444';
const RANK_COMMANDER = 77;
const RANK_RECRUIT = 78;
const RANK_PLAIN = 79;
const UPDATE_ROLE = 30;

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-judged-${++n}`;
    resetWorld(ORG);
    guildRoles.clear();
    pushes.length = 0;
    const t = world.store.tables;
    t.ranks = [RANK_COMMANDER, RANK_RECRUIT, RANK_PLAIN].map((id) => ({ id, organization_id: ORG, name: `Rank ${id}`, sort_order: id }));
    t.rank_mappings = [];
    t.permissions.push({ id: UPDATE_ROLE, name: 'admin:user:update_role', description: 'Change roles', category: 'User Management' });
});

const t = () => world.store.tables;
const map = (discord_role_id: string, rank_id: number | null, role_id: number | null, written_by: number | null) =>
    t().rank_mappings.push({ organization_id: ORG, discord_role_id, rank_id, role_id, written_by });
const grant = (roleId: number, permissionId: number) => t().role_permissions.push({ role_id: roleId, permission_id: permissionId });
/** The HR Lead set (211) made a custom tier-4 set that may change roles: admin:access + admin:user:update_role. */
const hrLeadAtTierFour = () => { grant(ROLE.hrLead, 1); grant(ROLE.hrLead, UPDATE_ROLE); };
/** HR Lead's role also holds every grant of the Dispatcher set, so giving that set is a move its writer could make. */
const hrLeadHoldsDispatcherSet = () => {
    const held = new Set(t().role_permissions.filter((r) => r.role_id === ROLE.hrLead).map((r) => r.permission_id));
    for (const r of t().role_permissions.filter((x) => x.role_id === ROLE.dispatcher)) {
        if (!held.has(r.permission_id)) { grant(ROLE.hrLead, r.permission_id as number); held.add(r.permission_id); }
    }
};
const rankEditor = (id: number, permissions: string[] = ['admin:user:update']) => ({ id, roleId: user(id).role_id as number, permissions });
const outcome = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => e);
const sync = (targetUserId: number) => adminActions['admin:sync_user_roles']({ targetUserId, organizationId: ORG } as never);
const ownSync = (userId: number) => userActions['user:sync_roles']({ userId, organizationId: ORG } as never);

async function refusedWith(p: Promise<unknown>, words: string): Promise<void> {
    const err = await outcome(p);
    expect(err).toBeInstanceOf(SecurityDenial);
    expect((err as Error).message).toBe(words);
}

describe('Rank -> Discord push -> own sync never reaches a set at or above the rank editor', () => {
    it('a Member holding admin:user:update cannot give themselves a rank whose Discord role hands out the Admin set', async () => {
        map(COMMAND, RANK_COMMANDER, ROLE.admin, 133);
        await refusedWith(adminActions['admin:update_user']({ targetUserId: 111, rankId: RANK_COMMANDER, rankReason: 'x', organizationId: ORG, user: rankEditor(111) } as never), 'Someone else must change your rank.');
        expect(user(111).rank_id ?? null).toBeNull();
        expect(pushes).toEqual([]);
        // And the loop's last step reaches nothing: the bot was never asked, so their own sync leaves them a Member.
        await ownSync(111);
        expect(user(111).role_id).toBe(ROLE.member);
    });

    it('nor give it to anyone else (an alt), nor a Dispatcher set at their own tier', async () => {
        map(COMMAND, RANK_COMMANDER, ROLE.admin, 133);
        map(STAFF, RANK_RECRUIT, ROLE.dispatcher, 133);
        await refusedWith(adminActions['admin:update_user']({ targetUserId: 101, rankId: RANK_COMMANDER, organizationId: ORG, user: rankEditor(111) } as never), RANK_CARRIES_SET_WORDS);
        // A Dispatcher giving a rank that hands out the Dispatcher set: at their own tier, refused.
        await refusedWith(adminActions['admin:update_user']({ targetUserId: 111, rankId: RANK_RECRUIT, organizationId: ORG, user: rankEditor(121) } as never), RANK_CARRIES_SET_WORDS);
        expect(user(101).rank_id ?? null).toBeNull();
        expect(user(111).rank_id ?? null).toBeNull();
        expect(pushes).toEqual([]);
    });

    it('a rank editor whose role lacks admin:user:update_role cannot move a Client onto a lower set through a rank', async () => {
        map(VERIFIED, RANK_RECRUIT, ROLE.member, 133);
        // 121 (Dispatcher, tier 3): the Member set is below them, but their role cannot change roles.
        await refusedWith(adminActions['admin:update_user']({ targetUserId: 101, rankId: RANK_RECRUIT, organizationId: ORG, user: rankEditor(121) } as never), RANK_MOVES_SET_WORDS);
        expect(user(101).role_id).toBe(ROLE.client);
    });

    it('the same rank from a Dispatcher whose role may change roles goes through, and the sync seats the Client as a Member', async () => {
        map(VERIFIED, RANK_RECRUIT, ROLE.member, 133);
        grant(ROLE.dispatcher, UPDATE_ROLE);
        expect(await outcome(adminActions['admin:update_user']({ targetUserId: 101, rankId: RANK_RECRUIT, organizationId: ORG, user: rankEditor(121) } as never))).toBe('ok');
        expect(pushes.map((p) => p.changes.newRankId)).toEqual([RANK_RECRUIT]);
        await sync(101);
        expect(user(101).role_id).toBe(ROLE.member);
    });

    it('the system Admin by role id gives any such rank; a rank that hands out no set is a rank for anyone', async () => {
        map(COMMAND, RANK_COMMANDER, ROLE.admin, 133);
        map(VERIFIED, RANK_PLAIN, null, 133);
        expect(await outcome(adminActions['admin:update_user']({ targetUserId: 111, rankId: RANK_COMMANDER, organizationId: ORG, user: rankEditor(133) } as never))).toBe('ok');
        expect(user(111).rank_id).toBe(RANK_COMMANDER);
        expect(await outcome(adminActions['admin:update_user']({ targetUserId: 121, rankId: RANK_PLAIN, organizationId: ORG, user: rankEditor(111) } as never))).toBe('ok');
        expect(user(121).rank_id).toBe(RANK_PLAIN);
    });
});

describe('A rank never carries a set holding permissions its giver\'s own role lacks (assertRankEditMovesNoRole)', () => {
    /** The not_held refusal through a rank: its own words, the role picker's code and audit event. */
    async function refusedNotHeld(p: Promise<unknown>): Promise<void> {
        const err = await outcome(p);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as Error).message.startsWith(RANK_SET_NOT_HELD_WORDS)).toBe(true);
        expect((err as Error).message).toContain('Full HR Administration');
        expect(err).toMatchObject({ clientCode: 'ROLE_SET_NOT_HELD', httpStatus: 403, auditEvent: 'authz.role_escalation.denied' });
    }
    const roleEditor = (id: number) => rankEditor(id, ['admin:user:update', 'admin:user:update_role']);

    it('a Dispatcher whose role may change roles cannot give a rank mapped (by the Admin) to HR Lead: nothing written, no push, the sync moves nobody', async () => {
        map(STAFF, RANK_RECRUIT, ROLE.hrLead, 133);
        grant(ROLE.dispatcher, UPDATE_ROLE);
        // The role picker refuses the same set directly; the rank is the same move and is refused the same way.
        await refusedNotHeld(adminActions['admin:update_user']({ targetUserId: 101, rankId: RANK_RECRUIT, organizationId: ORG, user: roleEditor(121) } as never));
        expect(user(101).rank_id ?? null).toBeNull();
        expect(pushes).toEqual([]);
        await sync(101);
        expect(user(101).role_id).toBe(ROLE.client);
    });

    it('whoever the member is: a Member already on a set gets no such rank either (the Discord role would stay on them)', async () => {
        map(STAFF, RANK_RECRUIT, ROLE.hrLead, 133);
        grant(ROLE.dispatcher, UPDATE_ROLE);
        await refusedNotHeld(adminActions['admin:update_user']({ targetUserId: 111, rankId: RANK_RECRUIT, organizationId: ORG, user: roleEditor(121) } as never));
        expect(user(111).rank_id ?? null).toBeNull();
    });

    it('the bulk rank door refuses it too, the batch whole', async () => {
        map(STAFF, RANK_RECRUIT, ROLE.hrLead, 133);
        grant(ROLE.dispatcher, UPDATE_ROLE);
        await refusedNotHeld(adminActions['admin:bulk_assign_rank']({ targetUserIds: [111, 101], rankId: RANK_RECRUIT, organizationId: ORG, userId: 121 } as never));
        expect(user(101).rank_id ?? null).toBeNull();
        expect(user(111).rank_id ?? null).toBeNull();
    });

    it('once the giver\'s role holds every HR Lead grant the rank goes through; the system Admin gives it; a Client-set mapping is never judged', async () => {
        map(STAFF, RANK_RECRUIT, ROLE.hrLead, 133);
        map(VERIFIED, RANK_PLAIN, ROLE.client, 133);
        grant(ROLE.dispatcher, UPDATE_ROLE);
        // The Client set holds blueprint:craft, which the Dispatcher's role does not: the floor is given all the same.
        expect(await outcome(adminActions['admin:update_user']({ targetUserId: 111, rankId: RANK_PLAIN, organizationId: ORG, user: roleEditor(121) } as never))).toBe('ok');
        expect(await outcome(adminActions['admin:update_user']({ targetUserId: 102, rankId: RANK_RECRUIT, organizationId: ORG, user: roleEditor(133) } as never))).toBe('ok');
        expect(user(102).rank_id).toBe(RANK_RECRUIT);
        for (const r of t().role_permissions.filter((x) => x.role_id === ROLE.hrLead)) grant(ROLE.dispatcher, r.permission_id as number);
        expect(await outcome(adminActions['admin:update_user']({ targetUserId: 101, rankId: RANK_RECRUIT, organizationId: ORG, user: roleEditor(121) } as never))).toBe('ok');
        expect(user(101).rank_id).toBe(RANK_RECRUIT);
    });
});

describe('The bulk rank door is judged as the role move its rank carries (admin:bulk_assign_rank)', () => {
    const bulkRank = (targetUserIds: number[], rankId: number, actor: number) =>
        adminActions['admin:bulk_assign_rank']({ targetUserIds, rankId, organizationId: ORG, userId: actor } as never);
    /** The Client 101 promoted to the Member set by the system Admin (the push backs them off the Client set). */
    const promoteToMember = (targetUserId: number) => adminActions['admin:update_user']({
        targetUserId, roleId: ROLE.member, organizationId: ORG, user: rankEditor(133, ['admin:user:update', 'admin:user:update_role']),
    } as never);

    it('a bulk rank onto a Client whose Discord role hands out the Admin set is refused; a later promote and own sync reach no set above Member', async () => {
        map(COMMAND, RANK_COMMANDER, ROLE.admin, 133);
        grant(ROLE.dispatcher, UPDATE_ROLE);
        await refusedWith(bulkRank([101], RANK_COMMANDER, 121), RANK_CARRIES_SET_WORDS);
        expect(user(101).rank_id ?? null).toBeNull();
        expect(await outcome(promoteToMember(101))).toBe('ok');
        await ownSync(101);
        expect(user(101).role_id).toBe(ROLE.member);
        expect(guildRoles.get(101) ?? []).not.toContain(COMMAND);
    });

    it('a rank-only editor cannot bulk-rank a Client onto a rank that hands out the Member set, and one refusal refuses the batch', async () => {
        map(VERIFIED, RANK_RECRUIT, ROLE.member, 133);
        // 111 is a Member (no move) and 101 a Client (a move); 121's role lacks admin:user:update_role.
        await refusedWith(bulkRank([111, 101], RANK_RECRUIT, 121), RANK_MOVES_SET_WORDS);
        expect(user(111).rank_id ?? null).toBeNull();
        expect(user(101).rank_id ?? null).toBeNull();
    });

    it('with no actor id a rank that hands out a set moves nobody; the system Admin gives it, and a plain rank is a rank', async () => {
        map(COMMAND, RANK_COMMANDER, ROLE.admin, 133);
        map(VERIFIED, RANK_PLAIN, null, 133);
        await refusedWith(bulkAssignUsersRank([111], RANK_COMMANDER, ORG, undefined), ACTOR_UNKNOWN_WORDS);
        expect(user(111).rank_id ?? null).toBeNull();
        expect(await outcome(bulkRank([111, 101], RANK_COMMANDER, 133))).toBe('ok');
        expect(user(111).rank_id).toBe(RANK_COMMANDER);
        expect(user(101).rank_id).toBe(RANK_COMMANDER);
        expect(await outcome(bulkRank([121], RANK_PLAIN, 111))).toBe('ok');
        expect(user(121).rank_id).toBe(RANK_PLAIN);
    });

    it('a rank sent as a numeric string, a fraction or an object is refused in words before anything is read or written', async () => {
        map(COMMAND, RANK_COMMANDER, ROLE.admin, 133);
        for (const rankId of [String(RANK_COMMANDER), RANK_COMMANDER + 0.5, { id: RANK_COMMANDER }, -RANK_COMMANDER, true]) {
            const err = await outcome(adminActions['admin:bulk_assign_rank']({ targetUserIds: [101], rankId, organizationId: ORG, userId: 111 } as never));
            expect(err).toBeInstanceOf(BadRequest);
            expect((err as Error).message).toBe(BULK_VALUE_ID_WORDS);
        }
        expect(user(101).rank_id ?? null).toBeNull();
        // The single-member judgment reads a numeric string as the id the database would write, and judges it.
        await refusedWith(assertRankEditMovesNoRole({ id: 111 }, 101, String(RANK_COMMANDER) as never, ROLE.client, ORG), RANK_CARRIES_SET_WORDS);
        // A bulk unit is held to the same shape.
        const unitErr = await outcome(adminActions['admin:bulk_assign_unit']({ targetUserIds: [101], unitId: '5', organizationId: ORG, userId: 133 } as never));
        expect((unitErr as Error).message).toBe(BULK_VALUE_ID_WORDS);
    });

    it.each(['roleId', 'rankId', 'unitId'])('one member\'s %s sent as anything but a whole id is refused in the same words, and nothing is written', async (field) => {
        const before = structuredClone(user(101));
        for (const value of ['5', '', 0, -1, 1.5, true, { id: 5 }, [5]]) {
            const err = await outcome(adminActions['admin:update_user']({ targetUserId: 101, [field]: value, organizationId: ORG, user: { id: 133, permissions: ['admin:user:update', 'admin:user:update_role'] } } as never));
            expect(err, JSON.stringify(value)).toBeInstanceOf(BadRequest);
            expect((err as Error).message).toBe(BULK_VALUE_ID_WORDS);
        }
        expect(user(101)).toEqual(before);
    });

    it('only a member the judgment read in the org is moved (another org\'s member is skipped, never written)', async () => {
        expect(await bulkAssignUsersRank([111, 901], RANK_PLAIN, ORG, 133)).toMatchObject({ updated: 1, skipped: 1 });
        expect(user(111).rank_id).toBe(RANK_PLAIN);
        expect(user(901).rank_id ?? null).toBeNull();
    });
});

describe('The sync moves nobody the mapping writer could not move', () => {
    it('the writer of a mapping never moves themselves through it (admin:sync_user_roles and their own sync)', async () => {
        hrLeadAtTierFour();
        hrLeadHoldsDispatcherSet();
        map(STAFF, null, ROLE.dispatcher, 211);
        guildRoles.set(211, [STAFF]);
        await sync(211);
        expect(user(211).role_id).toBe(ROLE.hrLead);
        await ownSync(211);
        expect(user(211).role_id).toBe(ROLE.hrLead);
    });

    it('nor a peer at their own tier (a custom admin:access set read as tier 4, not as the sync\'s Member-tier 2)', async () => {
        hrLeadAtTierFour();
        hrLeadHoldsDispatcherSet();
        t().users.push({ ...user(211), id: 212, discord_id: '99887766212', display_name: 'Peer' });
        map(STAFF, null, ROLE.dispatcher, 211);
        guildRoles.set(212, [STAFF]);
        await sync(212);
        expect(user(212).role_id).toBe(ROLE.hrLead);
    });

    it('but moves a member below them onto a set at or below their tier, whose every grant their role holds', async () => {
        hrLeadAtTierFour();
        hrLeadHoldsDispatcherSet();
        map(STAFF, null, ROLE.dispatcher, 211);
        guildRoles.set(111, [STAFF]);
        await sync(111);
        expect(user(111).role_id).toBe(ROLE.dispatcher);
    });

    it('Never onto a set holding a permission the writer\'s role does not (the roles editor\'s not_held rule)', async () => {
        hrLeadAtTierFour();
        map(STAFF, null, ROLE.dispatcher, 211);
        guildRoles.set(111, [STAFF]);
        await sync(111);
        expect(user(111).role_id).toBe(ROLE.member);
    });

    it('a writer whose role cannot change roles moves nobody, even onto the Member set', async () => {
        map(VERIFIED, null, ROLE.member, 121);
        guildRoles.set(101, [VERIFIED]);
        await sync(101);
        expect(user(101).role_id).toBe(ROLE.client);
    });

    it('a rank-only mapping written with admin:config:discord alone promotes no Client (the real write records its writer)', async () => {
        const r = await outcome(adminActions['admin:update_rank_mapping']({ discordRoleId: VERIFIED, rankId: RANK_PLAIN, organizationId: ORG, user: rankEditor(121, ['admin:config:discord']) } as never));
        expect(r).toBe('ok');
        expect(t().rank_mappings.find((m) => m.discord_role_id === VERIFIED)?.written_by).toBe(121);
        guildRoles.set(101, [VERIFIED]);
        await sync(101);
        expect(user(101).role_id).toBe(ROLE.client);
        // The rank is still a rank: the sync writes it.
        expect(user(101).rank_id).toBe(RANK_PLAIN);
    });

    it('the same rank-only mapping written by the system Admin keeps the Client -> Member promote', async () => {
        map(VERIFIED, RANK_PLAIN, null, 133);
        guildRoles.set(101, [VERIFIED]);
        await sync(101);
        expect(user(101).role_id).toBe(ROLE.member);
    });
});

describe('a mapping saved (no recorded writer) fails safe', () => {
    it('a rank-only row promotes no Client', async () => {
        map(VERIFIED, RANK_PLAIN, null, null);
        guildRoles.set(101, [VERIFIED]);
        await sync(101);
        expect(user(101).role_id).toBe(ROLE.client);
    });
    it('a row handing out the Member set still seats a Client as a Member', async () => {
        map(VERIFIED, null, ROLE.member, null);
        guildRoles.set(101, [VERIFIED]);
        await sync(101);
        expect(user(101).role_id).toBe(ROLE.member);
    });
    it('a row handing out a set above Member promotes nobody', async () => {
        map(COMMAND, null, ROLE.admin, null);
        map(STAFF, null, ROLE.dispatcher, null);
        guildRoles.set(111, [STAFF]);
        guildRoles.set(101, [COMMAND]);
        await sync(111);
        await sync(101);
        expect(user(111).role_id).toBe(ROLE.member);
        expect(user(101).role_id).toBe(ROLE.client);
    });
});

describe('judgeMappedRoleMove', () => {
    it('answers each refusal by name, and null for a move the writer could make', async () => {
        hrLeadAtTierFour();
        const j = (writtenBy: number | null, targetUserId: number, toRoleId: number, fromClient = false) =>
            judgeMappedRoleMove({ organizationId: ORG, targetUserId, toRoleId, writtenBy, viaSet: true, fromClient });
        expect(await j(211, 211, ROLE.dispatcher)).toBe('writer_is_member');
        expect(await j(211, 133, ROLE.dispatcher)).toBe('writer_cannot');
        expect(await j(211, 111, ROLE.admin)).toBe('writer_cannot');
        expect(await j(null, 111, ROLE.dispatcher)).toBe('no_writer');
        expect(await j(null, 101, ROLE.member, true)).toBeNull();
        // The Dispatcher set holds request:dispatch, which HR Lead's role does not: refused until it does.
        expect(await j(211, 111, ROLE.dispatcher)).toBe('writer_cannot');
        hrLeadHoldsDispatcherSet();
        expect(await j(211, 111, ROLE.dispatcher)).toBeNull();
        expect(await j(133, 121, ROLE.admin)).toBeNull();
        // A banned Admin (131) and another org's member write nothing a sync honours.
        expect(await j(131, 111, ROLE.dispatcher)).toBe('writer_cannot');
        expect(await j(901, 111, ROLE.member)).toBe('writer_cannot');
    });
});

describe('a mapping the member wrote never moves their own rank (lib/ownRecord.ts)', () => {
    const seated = (id: number) => { user(id).rank_id = RANK_RECRUIT; guildRoles.set(id, [STAFF]); };
    // 211 sits on the custom HR Lead set; 121 on the fixture's Dispatcher set, which holds admin:config:roles.
    it('their own sync, and one they run on themselves, leave the rank; the rest of the row syncs', async () => {
        seated(211);
        map(STAFF, RANK_PLAIN, null, 211);
        user(211).name = 'Before';
        await ownSync(211);
        expect(user(211)).toMatchObject({ rank_id: RANK_RECRUIT, name: 'x' });
        await sync(211);
        expect(user(211).rank_id).toBe(RANK_RECRUIT);
    });

    it.each([
        ["another writer's mapping", 211, 133], ['a row with no writer', 211, null], ['theirs, for someone else', 111, 211], ["an admin's own", 121, 121],
    ] as const)('%s still moves the rank', async (_l, id, writer) => {
        seated(id);
        map(STAFF, RANK_PLAIN, null, writer);
        await sync(id);
        expect(user(id).rank_id).toBe(RANK_PLAIN);
    });
});
