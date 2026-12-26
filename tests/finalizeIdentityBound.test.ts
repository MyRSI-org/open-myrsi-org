// @vitest-environment node
// A new account is made with what Discord said, never with what the page sends.
//
// auth:finalize_setup is a public action. Now the callback signs what Discord said of the name and avatar into the
// rsiCodeToken, and the finalize builds the account field by field from the token: the page's name and avatar are ignored. A
// token issued before it carried them (in flight across the release) makes the account with the handle for a name and
// Discord's default avatar for the identity.
//
// Mutation-proved: the payload spread back into createUser; the callback not signing the identity in; verifyRsiCodeToken
// dropping the carried fields.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
    created: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/context', () => ({ resolveContext: async () => ({ type: 'TENANT', organizationId: '11111111-1111-4111-8111-111111111111', ownerId: 'o', slug: 'acme' }) }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/db', () => ({
    getPlatformSettings: async () => ({}),
    isDiscordIdBanned: async () => false,
    findActiveBan: async () => null,
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false }),
    findUserByDiscordId: async () => null,
    createUser: async (u: Record<string, unknown>) => {
        h.created.push(u);
        return { id: 77, name: u.name, discordId: u.discordId, organizationId: u.organizationId, createdAt: '2026-11-28T09:00:00.222222+00:00' };
    },
    resolveActingUser: async (u: unknown) => u,
    withRsiHandleHeld: async (_org: string, _user: number | null, _handle: string, work: () => Promise<unknown>) => work(),
}));
vi.mock('../lib/db/staffNoteLinks', async (o) => ({ ...(await o<Record<string, unknown>>()), projectSelfForReader: async (u: unknown) => u }));
vi.mock('../lib/discord', async (o) => ({
    ...(await o<Record<string, unknown>>()),
    exchangeCodeForToken: async () => ({ access_token: 'at' }),
    getDiscordUser: async () => ({ id: '123456789012345', username: 'nova', global_name: 'Nova Prime', avatar: 'a_hash1' }),
}));
vi.mock('../lib/rsi', async (o) => ({ ...(await o<Record<string, unknown>>()), verifyRsiHandle: async () => true }));

const { authActions } = await import('../api/actions/auth');
const { signRsiCodeToken, verifyRsiCodeToken } = await import('../lib/auth');
const { _resetAuthRateLimit } = await import('../lib/authRateLimit');

const ORG = '11111111-1111-4111-8111-111111111111';
const ME = '123456789012345';
type Handler = (p: Record<string, unknown>) => Promise<Record<string, any>>;
const run = (action: string, p: Record<string, unknown>) => (authActions as unknown as Record<string, Handler>)[action](p);

beforeEach(() => {
    h.created = [];
    _resetAuthRateLimit();
});

describe('the finalize makes the account with what Discord said at the callback', () => {
    it("the page's name and avatar are ignored; the token's are used", async () => {
        const back = await run('auth:discord_callback', { code: 'c', redirectUri: 'https://acme.myrsi.org', organizationId: ORG });
        expect(back.isNewUser).toBe(true);
        const token = back.user.rsiCodeToken as string;
        // What the token carries is what Discord said.
        expect(verifyRsiCodeToken(token, ME, ORG)).toMatchObject({
            name: 'Nova Prime', avatarUrl: `https://cdn.discordapp.com/avatars/${ME}/a_hash1.gif`,
        });
        await run('auth:finalize_setup', {
            organizationId: ORG, discordId: ME, rsiHandle: 'NewPilot', rsiCodeToken: token,
            name: 'Fleet Admiral (staff)', avatarUrl: 'https://attacker.example/p/visitor.png',
            isAdmin: true, roleId: 1, rankId: 9, clearanceLevelId: 'x',
        });
        expect(h.created).toHaveLength(1);
        expect(h.created[0]).toEqual({
            organizationId: ORG,
            discordId: ME,
            name: 'Nova Prime',
            avatarUrl: `https://cdn.discordapp.com/avatars/${ME}/a_hash1.gif`,
            rsiHandle: 'NewPilot',
            isAdmin: false,
            signedInAtMs: expect.any(Number),
        });
    });

    it("a token from before the identity was carried: the handle for a name (createUser's rule), Discord's default avatar", async () => {
        const token = signRsiCodeToken(ME, ORG, `RSI-${Date.now().toString(16).toUpperCase()}`);
        await run('auth:finalize_setup', {
            organizationId: ORG, discordId: ME, rsiHandle: 'OldToken', rsiCodeToken: token,
            name: 'Typed', avatarUrl: 'https://attacker.example/p.png',
        });
        expect(h.created).toHaveLength(1);
        expect(h.created[0].name).toBe('');
        expect(h.created[0].avatarUrl).toMatch(/^https:\/\/cdn\.discordapp\.com\/embed\/avatars\/[0-5]\.png$/);
    });

    it('the carried fields are signed: changing them breaks the token', () => {
        const token = signRsiCodeToken(ME, ORG, 'RSI-ABCDEF', { name: 'Nova', avatarUrl: 'https://cdn.discordapp.com/avatars/1/a.png' });
        const [data, sig] = token.split('.');
        const claims = JSON.parse(Buffer.from(data, 'base64').toString());
        claims.avatarUrl = 'https://attacker.example/p.png';
        const forged = `${Buffer.from(JSON.stringify(claims)).toString('base64')}.${sig}`;
        expect(verifyRsiCodeToken(forged, ME, ORG)).toBeNull();
        expect(verifyRsiCodeToken(token, ME, ORG)?.avatarUrl).toBe('https://cdn.discordapp.com/avatars/1/a.png');
    });
});
