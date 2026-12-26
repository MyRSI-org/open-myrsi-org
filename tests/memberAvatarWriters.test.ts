// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// A member's avatar is Discord's, and every writer of it holds to that. auth:finalize_setup used to store the avatar (and
// the name) the page sent, and the only check was "a safe https image": any host. Every roster, chip and card then loaded
// it from a stranger's server, telling them the viewer's address, the org and the time. Now the account is made with what
// Discord said at the callback (signed into the rsiCodeToken, tests/finalizeIdentityBound.test.ts), and every writer of
// users.avatar_url keeps only an address on cdn.discordapp.com (sanitizeMemberAvatarUrl). Behavioural: the real writers on
// the row-store fake.
//
// Mutation-proved: sanitizeImageUrl put back in createUser, updateUser or reactivateUser; the host check removed from
// sanitizeMemberAvatarUrl; updateUser writing null for an address off the CDN.
// =============================================================================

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
const { createUser, reactivateUser, updateUser, refreshUserAvatar, syncUserRoles } = await import('../lib/db/users');
const { sanitizeMemberAvatarUrl } = await import('../lib/imageUrl');

const CDN = 'https://cdn.discordapp.com/avatars/900000000000000001/abc.png';
const OFF_CDN = [
    'https://attacker.example/p/visitor.png',
    'https://cdn.discordapp.com.attacker.example/a.png',
    'https://cdn.discordapp.com:8443/avatars/1/a.png',
    'https://media.discordapp.net/attachments/1/2/a.png',
    'http://cdn.discordapp.com/avatars/1/a.png',
    'https://user:pw@cdn.discordapp.com/avatars/1/a.png',
    'https://cdn.discordapp.com/avatars/1/a.svg',
    'javascript:alert(1)',
];

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-avatars-${++n}`;
    resetWorld(ORG);
    world.store.tables.rank_mappings = [];
    world.store.tables.user_presence = [];
    user(111).avatar_url = CDN;
    disc.member = { roles: [], nick: null, user: { id: '900000000000000001', username: 'u', global_name: null, avatar: 'abc' } };
});

describe('sanitizeMemberAvatarUrl', () => {
    it("keeps Discord's CDN, an animated one and the default ones", () => {
        for (const ok of [CDN, 'https://cdn.discordapp.com/avatars/1/a_abc.gif', 'https://cdn.discordapp.com/embed/avatars/3.png', 'https://CDN.discordapp.com/avatars/1/a.png?size=128']) {
            expect(sanitizeMemberAvatarUrl(ok), ok).not.toBeNull();
        }
    });
    it.each(OFF_CDN)('refuses %s', (bad) => {
        expect(sanitizeMemberAvatarUrl(bad)).toBeNull();
    });
});

describe('every writer of a member avatar', () => {
    it('a first sign-in keeps an avatar on the CDN and nothing else', async () => {
        const made = async (avatarUrl: string, discordId: string, rsiHandle: string) => {
            await createUser({ discordId, name: 'Magpie', avatarUrl, rsiHandle, isAdmin: false, organizationId: ORG });
            return world.store.tables.users.find((u) => u.discord_id === discordId)?.avatar_url;
        };
        expect(await made(CDN, '900000000000000021', 'AvOne')).toBe(CDN);
        let i = 0;
        for (const bad of OFF_CDN) {
            i++;
            expect(await made(bad, `90000000000000010${i}`, `AvBad${i}`), bad).toBeNull();
        }
    });

    it("an admin's edit: an address off the CDN is not written, and the one held stays", async () => {
        for (const bad of OFF_CDN) {
            await updateUser(111, { avatarUrl: bad } as never, ORG);
            expect(user(111).avatar_url, bad).toBe(CDN);
        }
        const next = 'https://cdn.discordapp.com/avatars/900000000000000001/def.png';
        await updateUser(111, { avatarUrl: next } as never, ORG);
        expect(user(111).avatar_url).toBe(next);
    });

    it('a return keeps only an avatar on the CDN', async () => {
        Object.assign(user(111), { deleted_at: '2026-10-10T00:00:00.000Z' });
        await reactivateUser(111, { avatar_url: 'https://attacker.example/p.png' }, ORG);
        expect(user(111).avatar_url).toBe(CDN);
        Object.assign(user(111), { deleted_at: '2026-10-10T00:00:00.000Z' });
        const next = 'https://cdn.discordapp.com/avatars/900000000000000001/ghi.png';
        await reactivateUser(111, { avatar_url: next }, ORG);
        expect(user(111).avatar_url).toBe(next);
    });

    it('the sign-in refresh writes nothing off the CDN', async () => {
        await refreshUserAvatar(111, 'https://attacker.example/p.png');
        expect(user(111).avatar_url).toBe(CDN);
        const next = 'https://cdn.discordapp.com/avatars/900000000000000001/jkl.png';
        await refreshUserAvatar(111, next);
        expect(user(111).avatar_url).toBe(next);
    });

    it("the Discord sync writes the identity's global avatar on the CDN", async () => {
        disc.member = { roles: [], nick: null, user: { id: '900000000000000001', username: 'u', global_name: null, avatar: 'mno' } };
        await syncUserRoles(111, ORG, { bypassCooldown: true });
        expect(user(111).avatar_url).toBe('https://cdn.discordapp.com/avatars/900000000000000001/mno.png');
    });
});
