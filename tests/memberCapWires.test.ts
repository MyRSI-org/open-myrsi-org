// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The member cap under concurrency: every wire that moves a member off the Client role
// =============================================================================
// Beside the hire and admin:promote_user (tests/memberCapAtomic.test.ts) and the bulk promote and the portal
// (promoteUserTarget, orgOwnerTools), the record's role picker (admin:update_user) and the Discord role sync each read
// the cached count and then wrote the role. Each now moves the role through the capped promote: counted live and written
// under the org's lock, so at the limit it is refused (the picker) or skipped (the sync), and under it the move lands.
// The Client role is told by its system ROLE ID. Behavioural: the real handlers on the row-store fake
// (tests/fixtures/departureWorld.ts), whose rpc is 032's semantics (tests/fixtures/cappedPromoteRpc.ts).

const h = vi.hoisted(() => ({
    limit: null as number | null, member: null as null | Record<string, unknown>, sent: [] as Array<{ event: string; payload: unknown }>,
}));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: (_org: unknown, event: string, payload: unknown) => { h.sent.push({ event, payload }); return Promise.resolve(); },
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    updateOrgMemberCount: async () => undefined,
    promoteCapOf: async () => ({ limit: h.limit, tier: 'pro' }),
}));
vi.mock('../lib/discord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    getDiscordMember: async () => h.member,
    pushDiscordRolesForUser: () => Promise.resolve(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world } = await import('./fixtures/departureWorld');
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { adminActions } = await import('../api/actions/admin');
const { CLIENT_ROLE_UNPLACED_WORDS } = await import('../lib/errors');
const { UPDATE_USER_RACED_WORDS, UPDATE_USER_REST_UNSAVED_WORDS } = await import('../lib/db/users');
const { capturedCutSignals } = await import('./helpers/commsCutCapture');

let n = 0;
let ORG = '';
/** The org's members as calculateMemberCount's recount counts them. */
const counted = () => world.store.tables.users.filter((u) => u.organization_id === ORG && !u.deleted_at && u.role_id !== ROLE.client).length;
const ADMIN = () => ({ id: 133, roleId: ROLE.admin, permissions: ['admin:user:update', 'admin:user:update_role'] });

beforeEach(() => {
    ORG = `org-capwires-${++n}`;
    resetWorld(ORG);
    world.store.tables.rank_mappings = [{ id: 1, organization_id: ORG, discord_role_id: 'r-member', rank_id: null, role_id: ROLE.member }];
    world.store.tables.user_presence = [];
    h.member = { roles: ['r-member'], nick: 'Synced', user: { id: '1', username: 'u', global_name: 'G', avatar: null } };
    h.limit = null;
    h.sent = [];
});

// A role that moved under the save answered "Failed to update user" (PGRST116, a 500), and after a landed capped promote
// it skipped the promote's broadcast and cut. Now 409 in words; the promote's own signals still go; nothing else of the
// save is written.
describe('a role that moves under the picker\'s save', () => {
    /** Another officer moves `id` to `to` just before this save's row write (the one carrying the job title). */
    const moveBeforeRowWrite = (id: number, to: number) => {
        world.store.fail = (call) => {
            if (call.table === 'users' && call.verb === 'update' && call.rows?.[0] && 'job_title' in call.rows[0]) user(id).role_id = to;
            return null;
        };
    };

    it('moved since it was judged: 409 in words, nothing written', async () => {
        moveBeforeRowWrite(111, ROLE.admin);
        await expect(adminActions['admin:update_user']({ targetUserId: 111, roleId: ROLE.dispatcher, jobTitle: 'Pilot', organizationId: ORG, user: ADMIN() } as never))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'USER_CHANGED', message: UPDATE_USER_RACED_WORDS });
        expect(user(111)).toMatchObject({ role_id: ROLE.admin });
        expect(user(111).job_title ?? null).toBeNull();
    });

    it('moved after the capped promote landed: the promote is broadcast and cut, the rest refused in words (409)', async () => {
        h.limit = counted() + 1;
        moveBeforeRowWrite(101, ROLE.dispatcher);
        await expect(adminActions['admin:update_user']({ targetUserId: 101, roleId: ROLE.member, jobTitle: 'Pilot', organizationId: ORG, user: ADMIN() } as never))
            .rejects.toMatchObject({ httpStatus: 409, clientCode: 'USER_CHANGED', message: UPDATE_USER_REST_UNSAVED_WORDS });
        expect(user(101)).toMatchObject({ role_id: ROLE.dispatcher });
        expect(user(101).job_title ?? null).toBeNull();
        expect(h.sent).toContainEqual({ event: 'user_update', payload: { userId: 101 } });
        expect(capturedCutSignals()).toContainEqual({ kind: 'cut', org: ORG, ids: [101], reason: 'role_change' });
    });
});

describe('the role picker (admin:update_user) off the Client role', () => {
    const pick = (roleId: number, extra: Record<string, unknown> = {}) =>
        adminActions['admin:update_user']({ targetUserId: 101, roleId, organizationId: ORG, user: ADMIN(), ...extra } as never);

    it('at the limit: refused with the cap, nothing written', async () => {
        h.limit = counted();
        await expect(pick(ROLE.member, { jobTitle: 'Pilot' })).rejects.toThrow(/^MEMBER_CAP_EXCEEDED:/);
        expect(user(101)).toMatchObject({ role_id: ROLE.client });
        expect(user(101).job_title ?? null).toBeNull();
    });

    it('under it: moved, and the rest of the row saved after the promote', async () => {
        h.limit = counted() + 1;
        await pick(ROLE.dispatcher, { jobTitle: 'Pilot' });
        expect(user(101)).toMatchObject({ role_id: ROLE.dispatcher, job_title: 'Pilot' });
        expect(counted()).toBe(h.limit);
    });

    it('a move that spends no seat is not capped (Member to Dispatcher at the limit)', async () => {
        h.limit = counted();
        await adminActions['admin:update_user']({ targetUserId: 111, roleId: ROLE.dispatcher, organizationId: ORG, user: ADMIN() } as never);
        expect(user(111).role_id).toBe(ROLE.dispatcher);
    });
});

describe('while the system Client role cannot be placed (renamed, or two): every role move fails closed', () => {
    const unplace = (how: 'renamed' | 'two') => {
        const roles = world.store.tables.roles as Array<Record<string, unknown>>;
        // Renamed alone, the Client is placed by elimination (lib/clientRolePlacement.ts); beside a renamed Member it is not.
        if (how === 'renamed') {
            roles.find((r) => r.id === ROLE.client)!.name = 'Customers';
            roles.find((r) => r.id === ROLE.member)!.name = 'Crew';
        }
        else roles.push({ id: 25, organization_id: ORG, name: 'Client', description: null, is_system: true });
    };
    const pick = (targetUserId: number, roleId: number) =>
        adminActions['admin:update_user']({ targetUserId, roleId, jobTitle: 'Pilot', organizationId: ORG, user: ADMIN() } as never);

    for (const how of ['renamed', 'two'] as const) {
        it(`${how}: the picker refuses a Client moved to Member (503, in words), nothing written, under no limit`, async () => {
            unplace(how);
            const before = counted();
            await expect(pick(101, ROLE.member)).rejects.toMatchObject({ message: CLIENT_ROLE_UNPLACED_WORDS, httpStatus: 503, clientCode: 'CLIENT_ROLE_UNPLACED' });
            expect(user(101)).toMatchObject({ role_id: ROLE.client });
            expect(user(101).job_title ?? null).toBeNull();
            expect(counted()).toBe(before);
        });

        it(`${how}: the picker refuses a member moved onto the Client role (the demote cleanup could not be judged)`, async () => {
            unplace(how);
            await expect(pick(111, ROLE.client)).rejects.toMatchObject({ httpStatus: 503, clientCode: 'CLIENT_ROLE_UNPLACED' });
            expect(user(111).role_id).not.toBe(ROLE.client);
        });

        it(`${how}: the Discord sync leaves a Client on their role (mapped to Dispatcher, a tier above), the rest synced`, async () => {
            unplace(how);
            world.store.tables.rank_mappings[0].role_id = ROLE.dispatcher;
            await adminActions['admin:sync_user_roles']({ targetUserId: 101, organizationId: ORG } as never);
            expect(user(101)).toMatchObject({ role_id: ROLE.client, name: 'Synced' });
        });
    }
});

describe('the Discord role sync off the Client role', () => {
    it('at the limit: the role is skipped (SYNC_CAP_EXCEEDED), the rest synced', async () => {
        h.limit = counted();
        const said = await adminActions['admin:sync_user_roles']({ targetUserId: 101, organizationId: ORG } as never);
        expect(said).toBe('SYNC_CAP_EXCEEDED');
        expect(user(101)).toMatchObject({ role_id: ROLE.client, name: 'Synced' });
    });

    it('under it: promoted to the mapped role', async () => {
        h.limit = counted() + 1;
        await adminActions['admin:sync_user_roles']({ targetUserId: 101, organizationId: ORG } as never);
        expect(user(101).role_id).toBe(ROLE.member);
        expect(counted()).toBe(h.limit);
    });
});
