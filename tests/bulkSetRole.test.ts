// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Many members to another MEMBER permission set at once (admin:bulk_set_role, lib/db/users.ts bulkSetUsersRole). Never onto or
// off the system Client ROLE ID (the demote and the promote keep the member cap); at most 100 a call; every member in the org;
// the set judged by assertCanAssignRole, every member by assertCanChangeRoleOf, and one refused member refuses the WHOLE batch
// before anything is written; each write a compare-and-set on the set judged; each member moved cut; one count-only user_update;
// the audit key. Behavioural: the real handler against the row-store fake (tests/fixtures/departureWorld.ts: 111 a Member, 121
// and 122 Dispatchers, 201 and 202 on Recruiters, 101 a Client, 133 an Admin, 901 another org's member).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: (org: unknown, event: string, payload: unknown) => {
        void import('./fixtures/departureWorld').then(({ world }) => world.broadcasts.push({ org, event, payload }));
        return Promise.resolve();
    },
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    updateOrgMemberCount: async () => undefined,
    calculateMemberCount: async () => 1,
}));
vi.mock('../lib/db/notifications', async (importOriginal) => {
    const w = await import('./fixtures/departureWorld');
    return { ...(await importOriginal<typeof import('../lib/db/notifications')>()), notify: w.fakeNotify, resolveNotifications: w.fakeResolve };
});
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));
const pushes = vi.hoisted(() => [] as Array<[number, string, Record<string, unknown>]>);
vi.mock('../lib/discord.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    pushDiscordRolesForUser: async (userId: number, org: string, changes: Record<string, unknown>) => { pushes.push([userId, org, changes]); },
}));

const { resetWorld, user, world: W } = await import('./fixtures/departureWorld');
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { adminActions } = await import('../api/actions/admin');
const { fullPermissionMap } = await import('../api/services');
const { CONSOLE_AUDITED_ACTIONS, recordConsoleChange } = await import('../lib/db/auditLog');
const { AUDIT_ACTIONS } = await import('../lib/auditLog/vocabulary');
const {
    bulkSetUsersRole, BULK_SET_ROLE_TO_CLIENT_WORDS, BULK_SET_ROLE_FROM_CLIENT_WORDS, ROLE_CHANGE_TIER_WORDS, ROLE_CHANGE_DEPARTED_WORDS,
    BULK_SET_ROLE_NO_SET_WORDS, ROLE_CHANGE_UNREADABLE_WORDS,
} = await import('../lib/db/users');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');
const { SecurityDenial } = await import('../lib/errors');
const { capturedCutSignals, resetCutCapture } = await import('./helpers/commsCutCapture');

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-setrole-${++n}`;
    resetWorld(ORG);
    resetCutCapture();
    pushes.length = 0;
});

const ROLE_PERMS = ['admin:user:update', 'admin:user:update_role'];
const actor = (id: number) => ({ id, roleId: user(id).role_id as number, permissions: ROLE_PERMS });
const roleOf = (id: number) => user(id).role_id;
const setRole = async (targetUserIds: number[], roleId: unknown, by = 133) =>
    adminActions['admin:bulk_set_role']({ targetUserIds, roleId, organizationId: ORG, user: actor(by) } as never);
const userWrites = () => W.store.calls.filter((c) => c.table === 'users' && c.verb === 'update').length;

async function refused(p: Promise<unknown>, words: string, status?: number): Promise<void> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(SecurityDenial);
    expect((err as Error).message).toBe(words);
    if (status !== undefined) expect((err as { httpStatus?: number }).httpStatus).toBe(status);
}

describe('the map and the audit log', () => {
    it('sits on admin:user:update_role, as the demote and the promote do', () => {
        expect(fullPermissionMap['admin:bulk_set_role']).toBe('admin:user:update_role');
    });
    it('files one line under its own key, the set as its target and the count as its detail', () => {
        const spec = CONSOLE_AUDITED_ACTIONS['admin:bulk_set_role'];
        expect(spec.key).toBe('people.members.permission_set_changed');
        expect(AUDIT_ACTIONS[spec.key]).toBe('moved members to another permission set');
        expect(spec.target?.({ roleId: 22 }, { updated: 3 })).toEqual({ kind: 'permission_set', id: 22 });
        expect(spec.detail?.({}, { updated: 3, total: 3, skipped: 0 })).toBe('3 members');
    });
});

describe('a move between member sets', () => {
    it('moves each member, cuts each one, and sends one count-only user_update', async () => {
        const res = await setRole([111, 201, 202], ROLE.hrLead);
        expect(res).toEqual({ updated: 3, total: 3, skipped: 0 });
        expect([roleOf(111), roleOf(201), roleOf(202)]).toEqual([ROLE.hrLead, ROLE.hrLead, ROLE.hrLead]);
        const cut = capturedCutSignals().filter((s) => s.kind === 'cut' && s.reason === 'role_change').flatMap((s) => (s.kind === 'cut' ? s.ids : []));
        expect(cut.sort()).toEqual([111, 201, 202]);
        await vi.waitFor(() => expect(W.broadcasts.filter((b) => b.event === 'user_update')).toEqual([{ org: ORG, event: 'user_update', payload: { bulk: true, count: 3 } }]));
    });

    it('a member already on the set moves nowhere and is counted as skipped', async () => {
        const res = await setRole([201, 111], ROLE.recruiters);
        expect(res).toEqual({ updated: 1, total: 2, skipped: 1 });
        expect(roleOf(111)).toBe(ROLE.recruiters);
    });

    it('a member whose set moved after the judgment is skipped, never moved twice (compare-and-set)', async () => {
        W.store.fail = (c) => {
            if (c.table === 'users' && c.verb === 'update' && c.preds.some((p) => p.col === 'id' && p.val === 201)) user(201).role_id = ROLE.dispatcher;
            return null;
        };
        const res = await setRole([111, 201], ROLE.hrLead);
        expect(res).toEqual({ updated: 1, total: 2, skipped: 1 });
        expect(roleOf(201)).toBe(ROLE.dispatcher);
        expect(roleOf(111)).toBe(ROLE.hrLead);
        const cut = capturedCutSignals().flatMap((s) => (s.kind === 'cut' ? s.ids : []));
        expect(cut).toEqual([111]);
    });
});

describe("Discord: each member moved has the set's mapping pushed, as the record's Role picker does", () => {
    it('the old set and the new for each member moved; nothing for one already on the set or moved meanwhile', async () => {
        // 201 is on Recruiters already; 121 moves off Dispatcher before its compare-and-set.
        W.store.fail = (c) => {
            if (c.table === 'users' && c.verb === 'update' && c.preds.some((p) => p.col === 'id' && p.val === 121)) user(121).role_id = ROLE.member;
            return null;
        };
        const res = await setRole([111, 201, 121], ROLE.recruiters);
        expect(res).toEqual({ updated: 1, total: 3, skipped: 2 });
        expect(pushes).toEqual([[111, ORG, { oldRoleId: ROLE.member, newRoleId: ROLE.recruiters }]]);
    });

    it('a refused batch pushes nothing', async () => {
        await refused(setRole([111, 122], ROLE.empty, 121), ROLE_CHANGE_TIER_WORDS, 403);
        expect(pushes).toEqual([]);
    });
});

describe('check: every judgment, nothing written (the dialog checks every send before the first write)', () => {
    const check = async (targetUserIds: number[], roleId: unknown, by = 133, flag: unknown = true) =>
        adminActions['admin:bulk_set_role']({ targetUserIds, roleId, check: flag, organizationId: ORG, user: actor(by) } as never);

    it('a passing check moves, cuts, pushes, signals and audits nothing', async () => {
        const res = await check([111, 201], ROLE.hrLead);
        expect(res).toEqual({ updated: 0, total: 2, skipped: 0, checked: true });
        expect([roleOf(111), roleOf(201)]).toEqual([ROLE.member, ROLE.recruiters]);
        expect(userWrites()).toBe(0);
        expect(capturedCutSignals()).toEqual([]);
        expect(pushes).toEqual([]);
        await new Promise((r) => setTimeout(r, 20));
        expect(W.broadcasts.filter((b) => b.event === 'user_update')).toEqual([]);
        // Its answer files no audit line; a real move's answer does.
        const audits = () => W.store.calls.filter((c) => c.table === 'org_audit_log' && c.verb === 'insert').length;
        await recordConsoleChange(ORG, 133, 'admin:bulk_set_role', { roleId: ROLE.hrLead }, res);
        expect(audits()).toBe(0);
        await recordConsoleChange(ORG, 133, 'admin:bulk_set_role', { roleId: ROLE.hrLead }, { updated: 2, total: 2, skipped: 0 });
        expect(audits()).toBe(1);
    });

    it('refuses as the write would: a member at or above the actor, a client, the Client set', async () => {
        await refused(check([111, 122], ROLE.empty, 121), ROLE_CHANGE_TIER_WORDS, 403);
        await refused(check([111, 101], ROLE.hrLead), BULK_SET_ROLE_FROM_CLIENT_WORDS, 409);
        await refused(check([111], ROLE.client), BULK_SET_ROLE_TO_CLIENT_WORDS, 400);
        expect(userWrites()).toBe(0);
    });

    it('a check that is not true or false is refused in words', async () => {
        await expect(check([111], ROLE.hrLead, 133, 'yes')).rejects.toThrow('check is true or false.');
        expect(userWrites()).toBe(0);
    });
});

describe('refused whole, before anything is written', () => {
    it('onto the Client set: the demote is the way (400)', async () => {
        await refused(setRole([111], ROLE.client), BULK_SET_ROLE_TO_CLIENT_WORDS, 400);
        expect(roleOf(111)).toBe(ROLE.member);
        expect(userWrites()).toBe(0);
    });

    it('off the Client set: a client in the batch refuses it all (409)', async () => {
        // Said under a run whose earlier sends may have gone through: never "Nothing was changed."
        expect(BULK_SET_ROLE_FROM_CLIENT_WORDS).not.toMatch(/Nothing was changed/);
        await refused(setRole([111, 101], ROLE.hrLead), BULK_SET_ROLE_FROM_CLIENT_WORDS, 409);
        expect([roleOf(111), roleOf(101)]).toEqual([ROLE.member, ROLE.client]);
        expect(userWrites()).toBe(0);
    });

    it('a member on no set at all is not a member to move (409), in words of its own, never called a client', async () => {
        user(202).role_id = null;
        await refused(setRole([111, 202], ROLE.hrLead), BULK_SET_ROLE_NO_SET_WORDS, 409);
        expect(BULK_SET_ROLE_NO_SET_WORDS).not.toMatch(/client/i);
        expect(roleOf(111)).toBe(ROLE.member);
        expect(userWrites()).toBe(0);
    });

    it('one member at or above the actor refuses the batch', async () => {
        await refused(setRole([111, 122], ROLE.empty, 121), ROLE_CHANGE_TIER_WORDS, 403);
        expect([roleOf(111), roleOf(122)]).toEqual([ROLE.member, ROLE.dispatcher]);
        expect(userWrites()).toBe(0);
    });

    it('a set above the actor is refused (assertCanAssignRole)', async () => {
        await refused(setRole([111], ROLE.admin, 121), 'Only Admins can assign the Admin role.');
        expect(roleOf(111)).toBe(ROLE.member);
    });

    it('a departed member refuses the batch', async () => {
        user(202).departed_at = '2026-10-10T00:00:00.000Z';
        await refused(setRole([111, 202], ROLE.hrLead), ROLE_CHANGE_DEPARTED_WORDS, 409);
        expect(roleOf(111)).toBe(ROLE.member);
        expect(userWrites()).toBe(0);
    });

    it("another org's member is the ONE 404", async () => {
        await refused(setRole([111, 901], ROLE.hrLead), RECORD_GONE_WORDS, 404);
        expect(roleOf(111)).toBe(ROLE.member);
        expect(userWrites()).toBe(0);
    });

    it("another org's set is the ONE 404", async () => {
        await refused(setRole([111], ROLE.foreign), RECORD_GONE_WORDS, 404);
        expect(roleOf(111)).toBe(ROLE.member);
    });

    it('without admin:user:update_role the set is refused, whatever the map let through', async () => {
        const err = await bulkSetUsersRole([111], ROLE.hrLead, ORG, { id: 133, roleId: ROLE.admin, permissions: ['admin:user:update'] }).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(roleOf(111)).toBe(ROLE.member);
    });

    it('at most 100 a call, at the door and in the writer', async () => {
        const many = Array.from({ length: 101 }, (_, i) => 1000 + i);
        await expect(setRole(many, ROLE.hrLead)).rejects.toThrow(/too large/);
        await expect(bulkSetUsersRole(many, ROLE.hrLead, ORG, actor(133))).rejects.toThrow(/capped at 100/);
        expect(W.store.calls.filter((c) => c.table === 'users').length).toBe(0);
    });

    it('a set that is no id is refused in words', async () => {
        await expect(setRole([111], '22')).rejects.toThrow('Choose a permission set.');
        expect(roleOf(111)).toBe(ROLE.member);
    });
});

describe('The ids a bulk role act is sent', () => {
    const demote = (targetUserIds: unknown[], by = 133) =>
        adminActions['admin:bulk_demote_to_client']({ targetUserIds, organizationId: ORG, user: actor(by) } as never);
    const userUpdates = () => W.broadcasts.filter((b) => b.event === 'user_update');
    const settle = () => new Promise((r) => setTimeout(r, 20));

    it('an id that is no whole number is the ONE 404 for the batch, on the set move and the demote, before anything is written', async () => {
        for (const bad of ['111', 1.5, -3, 0]) {
            await refused(setRole([202, bad] as never, ROLE.hrLead), RECORD_GONE_WORDS, 404);
            await refused(demote([202, bad]), RECORD_GONE_WORDS, 404);
        }
        expect([roleOf(111), roleOf(202)]).toEqual([ROLE.member, ROLE.recruiters]);
        expect(userWrites()).toBe(0);
    });

    it("another org's member refuses the demote whole with the same 404", async () => {
        await refused(demote([111, 901]), RECORD_GONE_WORDS, 404);
        expect(roleOf(111)).toBe(ROLE.member);
        expect(userWrites()).toBe(0);
    });

    it('a repeated id is one member: moved once and counted once', async () => {
        expect(await setRole([111, 111, 201, 201], ROLE.hrLead)).toEqual({ updated: 2, total: 2, skipped: 0 });
        expect(await demote([202, 202])).toEqual({ updated: 1, total: 1, skipped: 0 });
        expect(roleOf(202)).toBe(ROLE.client);
    });

    it('a send that moved nobody sends no signal; one that moved someone sends one with its count', async () => {
        expect(await setRole([201], ROLE.recruiters)).toEqual({ updated: 0, total: 1, skipped: 1 });
        expect(await demote([101])).toEqual({ updated: 0, total: 1, skipped: 1 });
        await settle();
        expect(userUpdates()).toEqual([]);
        expect(await demote([111])).toMatchObject({ updated: 1 });
        await vi.waitFor(() => expect(userUpdates()).toEqual([{ org: ORG, event: 'user_update', payload: { bulk: true, count: 1 } }]));
    });

    it('a demote whose compare-and-set matched no row is skipped, not counted as moved, and nothing follows it', async () => {
        W.store.fail = (c) => {
            if (c.table === 'users' && c.verb === 'update' && c.preds.some((p) => p.col === 'id' && p.val === 111)) user(111).role_id = ROLE.hrLead;
            return null;
        };
        expect(await demote([111])).toEqual({ updated: 0, total: 1, skipped: 1 });
        expect(roleOf(111)).toBe(ROLE.hrLead);
        expect(capturedCutSignals()).toEqual([]);
        expect(pushes).toEqual([]);
        await settle();
        expect(userUpdates()).toEqual([]);
    });
});

describe("The demote pushes each moved member's Discord mapping, as the set move does", () => {
    const demote = (targetUserIds: number[], by = 133) =>
        adminActions['admin:bulk_demote_to_client']({ targetUserIds, organizationId: ORG, user: actor(by) } as never);

    it('the set each was on and the Client set, for each member moved; nothing for one already a client', async () => {
        expect(await demote([111, 201, 101])).toEqual({ updated: 2, total: 3, skipped: 1 });
        expect(pushes).toEqual([
            [111, ORG, { oldRoleId: ROLE.member, newRoleId: ROLE.client }],
            [201, ORG, { oldRoleId: ROLE.recruiters, newRoleId: ROLE.client }],
        ]);
    });

    it('a refused demote pushes nothing', async () => {
        await refused(demote([111, 122], 121), ROLE_CHANGE_TIER_WORDS, 403);
        expect(pushes).toEqual([]);
    });
});

describe("The role change words never say nothing was changed (a bulk run says them under sends that went through)", () => {
    it('the roles read that failed', () => {
        expect(ROLE_CHANGE_UNREADABLE_WORDS).not.toMatch(/Nothing was changed/);
    });

    it('the set given that could not be read', async () => {
        // Only the read of the set given (by its id): the system roles read before it stands.
        W.store.fail = (c) => (c.table === 'roles' && c.preds.some((p) => p.col === 'id' && p.val === ROLE.hrLead) ? { message: 'boom', code: 'XX000' } : null);
        const err = await setRole([111], ROLE.hrLead).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).not.toMatch(/Nothing was changed/);
        expect(roleOf(111)).toBe(ROLE.member);
    });
});
