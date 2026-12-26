// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// admin:sync_user_roles on a member who is not there: missing, another org's and deleted all answer the ONE 404 (its
// words, one audit record: the org and the target id); a failed read stays the plain failure, no audit; a live member is
// synced as today. The real handler on the departure world's row store.

const disc = vi.hoisted(() => ({ member: null as null | Record<string, unknown> }));

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    broadcastToOrg: () => Promise.resolve(),
}));
vi.mock('../lib/db/organizations', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    canAddMember: async () => ({ allowed: true, currentCount: 1, limit: 100, tier: 'pro' }),
    updateOrgMemberCount: async () => undefined,
    promoteCapOf: async () => ({ limit: 100, tier: 'pro' }),
}));
vi.mock('../lib/discord', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord')>()),
    getDiscordMember: async () => disc.member,
    pushDiscordRolesForUser: () => Promise.resolve(),
}));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined }));

const { resetWorld, user, world } = await import('./fixtures/departureWorld');
const { ROLE } = await import('./fixtures/rolesEditorOrg');
const { adminActions } = await import('../api/actions/admin');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');
const { RECORD_GONE_WORDS } = await import('../lib/db/recordGone');

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-sgone-${++n}`;
    resetWorld(ORG);
    world.store.tables.rank_mappings = [{ id: 1, organization_id: ORG, discord_role_id: 'r-member', rank_id: null, role_id: ROLE.member }];
    world.store.tables.user_presence = [];
    disc.member = { roles: ['r-member'], nick: 'Nick', user: { id: '1', username: 'u', global_name: 'G', avatar: null } };
});

const sync = (targetUserId: number) => adminActions['admin:sync_user_roles']({ targetUserId, organizationId: ORG } as never);
async function refusal(p: Promise<unknown>): Promise<unknown> {
    try { await p; } catch (e) { return e; }
    throw new Error('expected a refusal');
}
function expectGone(e: unknown, target: number) {
    expect(e).toBeInstanceOf(RenderableDenial);
    const d = e as InstanceType<typeof RenderableDenial>;
    expect(d.httpStatus).toBe(404);
    expect(d.message).toBe(RECORD_GONE_WORDS);
    expect(d.auditEvent).toBe('authz.not_found.denied');
    expect(d.auditFields).toEqual({ organizationId: ORG, targetUserId: target });
}

describe('syncing a member who is not there answers the one 404', () => {
    it('a missing member', async () => {
        expectGone(await refusal(sync(987654)), 987654);
    });
    it("another org's member", async () => {
        world.store.tables.users.push({ id: 4242, organization_id: 'org-elsewhere', role_id: ROLE.client, name: 'Theirs', deleted_at: null, departed_at: null, discord_id: '1234' });
        expectGone(await refusal(sync(4242)), 4242);
        expect(world.store.tables.users.find((u) => u.id === 4242)?.role_id).toBe(ROLE.client);
    });
    it('a deleted member', async () => {
        Object.assign(user(111), { deleted_at: '2026-10-10T00:00:00.000Z' });
        expectGone(await refusal(sync(111)), 111);
    });
    it('the read failing: a plain failure in our words, not a denial (no audit record)', async () => {
        world.store.fail = (call) => (call.table === 'users' ? { code: '57014', message: 'canceling statement due to statement timeout' } : null);
        const e = await refusal(sync(101)) as Error;
        expect(e).not.toBeInstanceOf(SecurityDenial);
        expect(e.message).toBe('Failed to fetch user for sync');
    });
    it('a live member: synced as today', async () => {
        expect(user(101).role_id).toBe(ROLE.client);
        await sync(101);
        expect(user(101).role_id).toBe(ROLE.member);
    });
});
