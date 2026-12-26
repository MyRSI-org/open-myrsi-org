// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// Every writer of a member's shown name stores it clean (lib/displayName.ts): the first sign-in, a return, an admin's edit, the
// Discord sync and the member's own display name. Behavioural: the real writers on the row-store fake. The org's own names are held
// beside their writers (allianceOneProfile, auditLogBrandingBoundary) and the typed applicant's two doors in hrApplyRules.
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
const { userActions } = await import('../api/actions/user');
const { createUser, reactivateUser, syncUserRoles, updateUser, UNSEEN_NAME_WORDS } = await import('../lib/db/users');

const cp = (...codes: number[]) => String.fromCodePoint(...codes);
/** Reads "Magpie" to anybody; holds an override, a zero width space and a control. */
const DIRTY = `${cp(0x202E)}Mag${cp(0x200B)}pie${cp(0x0007)}`;
const FAMILY = cp(0x1F468, 0x200D, 0x1F469);
const UNSEEN = cp(0x200B, 0x3164);

let n = 0;
let ORG = '';
beforeEach(() => {
    ORG = `org-names-${++n}`;
    resetWorld(ORG);
    world.store.tables.rank_mappings = [];
    world.store.tables.user_presence = [];
    disc.member = { roles: [], nick: null, user: { id: '1', username: 'u', global_name: null, avatar: null } };
});

const setName = (displayName: unknown) => userActions['user:update_display_name']({ userId: 111, organizationId: ORG, displayName } as never);

describe("a member's own display name", () => {
    it('is stored clean, an emoji whole; clearing it clears it', async () => {
        await setName(`  ${DIRTY} ${FAMILY} `);
        expect(user(111).display_name).toBe(`Magpie ${FAMILY}`);
        for (const empty of ['', '   ', null]) {
            user(111).display_name = 'x';
            await setName(empty);
            expect(user(111).display_name).toBeNull();
        }
    });

    it('one nobody could see is refused in words and the stored one stays; the length is judged on what is stored', async () => {
        user(111).display_name = 'Kept';
        await expect(setName(UNSEEN)).rejects.toThrow(UNSEEN_NAME_WORDS);
        await expect(setName('x'.repeat(33))).rejects.toThrow('32 characters');
        expect(user(111).display_name).toBe('Kept');
        await setName('x'.repeat(32) + cp(0x200B));
        expect(user(111).display_name).toBe('x'.repeat(32));
    });
});

describe('the Discord sync', () => {
    const sync = () => syncUserRoles(111, ORG, { bypassCooldown: true });
    it('stores the first of the three names a reader can see', async () => {
        for (const [nick, global, username, want] of [
            [DIRTY, 'G', 'u', 'Magpie'],
            [UNSEEN, DIRTY, 'u', 'Magpie'],
            [null, UNSEEN, 'plain.user', 'plain.user'],
            [`${FAMILY} Vex`, null, 'u', `${FAMILY} Vex`],
        ] as const) {
            disc.member = { roles: [], nick, user: { id: '1', username, global_name: global, avatar: null } };
            await sync();
            expect(user(111).name, String(want)).toBe(want);
        }
    });

    it('none of them to be seen: the name on the row stays', async () => {
        user(111).name = 'Before';
        disc.member = { roles: [], nick: UNSEEN, user: { id: '1', username: UNSEEN, global_name: null, avatar: null } };
        await sync();
        expect(user(111).name).toBe('Before');
    });
});

describe('the other writers', () => {
    it("an admin's edit: clean, and one nobody could see refused with nothing written", async () => {
        await updateUser(111, { name: DIRTY } as never, ORG);
        expect(user(111).name).toBe('Magpie');
        await expect(updateUser(111, { name: UNSEEN } as never, ORG)).rejects.toThrow(UNSEEN_NAME_WORDS);
        expect(user(111).name).toBe('Magpie');
    });

    it('a first sign-in: clean and bounded; with no name to be seen, the handle', async () => {
        const made = async (name: unknown, discordId: string, rsiHandle: string) => {
            await createUser({ discordId, name: name as string, avatarUrl: '', rsiHandle, isAdmin: false, organizationId: ORG });
            return world.store.tables.users.find((u) => u.discord_id === discordId)?.name;
        };
        expect(await made(DIRTY, '900000000000000001', 'MagOne')).toBe('Magpie');
        expect(await made(UNSEEN, '900000000000000002', 'MagTwo')).toBe('MagTwo');
        expect(await made('x'.repeat(5000), '900000000000000003', 'MagThree')).toBe('x'.repeat(100));
        expect(await made({ a: 1 }, '900000000000000004', 'MagFour')).toBe('MagFour');
    });

    it('a first sign-in keeps the avatar it was sent only as a safe https image address', async () => {
        const avatar = async (avatarUrl: unknown, discordId: string, rsiHandle: string) => {
            await createUser({ discordId, name: 'Magpie', avatarUrl: avatarUrl as string, rsiHandle, isAdmin: false, organizationId: ORG });
            return world.store.tables.users.find((u) => u.discord_id === discordId)?.avatar_url;
        };
        expect(await avatar('javascript:alert(1)', '900000000000000011', 'AvOne')).toBeNull();
        expect(await avatar('http://cdn.discordapp.com/avatars/1/abc.png', '900000000000000012', 'AvTwo')).toBeNull();
        expect(await avatar('https://cdn.discordapp.com/avatars/900000000000000013/abc.png', '900000000000000013', 'AvThree'))
            .toBe('https://cdn.discordapp.com/avatars/900000000000000013/abc.png');
    });

    it('a return: clean, and one nobody could see leaves the name on the row', async () => {
        Object.assign(user(111), { deleted_at: '2026-10-10T00:00:00.000Z', name: 'Former member 3' });
        await reactivateUser(111, { name: DIRTY }, ORG);
        expect(user(111).name).toBe('Magpie');
        Object.assign(user(111), { deleted_at: '2026-10-10T00:00:00.000Z' });
        await reactivateUser(111, { name: UNSEEN }, ORG);
        expect(user(111).name).toBe('Magpie');
    });
});
