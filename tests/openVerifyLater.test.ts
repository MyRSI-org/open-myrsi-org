// The first admin may prove their handle afterwards. Nobody else may.
import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ asked: 0 }));
vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/departureWorld')).supabaseServerMock());
vi.mock('../lib/db/common', async (real) => ({ ...(await real<typeof import('../lib/db/common')>()), broadcastToOrg: () => Promise.resolve() }));
vi.mock('../lib/db/organizations', async (real) => ({ ...(await real<typeof import('../lib/db/organizations')>()), getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false }), updateOrgMemberCount: async () => undefined }));
vi.mock('../lib/db/shortLease', async (real) => ({ ...(await real<Record<string, unknown>>()), withShortLease: async (_name: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/discord', async (real) => ({ ...(await real<typeof import('../lib/discord')>()), getDiscordMember: async () => null, pushDiscordRolesForUser: () => Promise.resolve() }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/firstBoot', async (real) => ({ ...(await real<Record<string, unknown>>()), assertNoAdminYet: async () => undefined }));
vi.mock('../lib/setup/licence', async (real) => ({ ...(await real<Record<string, unknown>>()), assertLicenceAgreed: async () => undefined, nameWhoAgreed: async () => undefined }));
vi.mock('../lib/rsi', async (real) => ({ ...(await real<Record<string, unknown>>()), verifyRsiHandle: async () => { h.asked++; return false; } }));
vi.mock('../lib/db/staffNoteLinks', async (real) => ({ ...(await real<Record<string, unknown>>()), projectSelfForReader: async (u: unknown) => u }));

const { resetWorld, world } = await import('./fixtures/departureWorld');
const { authActions } = await import('../api/actions/auth');
const { signAdminSetupToken, signRsiCodeToken } = await import('../lib/auth');

const ME = '900000000000000031', OTHER = '900000000000000032';
const CODE = 'RSI-ABCDEF012345';
let n = 0;
let ORG = '';
type Handler = (p: Record<string, unknown>) => Promise<unknown>;
const finish = (code: string, more: Record<string, unknown>) => (authActions as unknown as Record<string, Handler>)['auth:finalize_setup']({
    organizationId: ORG, discordId: ME, rsiHandle: 'NewPilot', rsiCodeToken: signRsiCodeToken(ME, ORG, code), ...more,
});
const mine = () => world.store.tables.users.find((u) => u.discord_id === ME);
beforeEach(() => {
    ORG = `org-later-${++n}`;
    h.asked = 0;
    resetWorld(ORG);
    world.store.tables.rank_mappings = [];
    world.store.tables.user_presence = [];
});

it("without the setup code's proof, or with somebody else's, RSI is asked and no account is made", async () => {
    let i = 0;
    for (const more of [{}, { adminSetupToken: 'made-up' }, { adminSetupToken: signAdminSetupToken(ORG, OTHER) }, { adminSetupToken: signAdminSetupToken('another-org', ME) }]) {
        await expect(finish(`RSI-00${++i}`, { verifyLater: true, ...more })).rejects.toThrow('Verification failed');
    }
    expect(h.asked).toBe(4);
    expect(mine()).toBeUndefined();
});
it('the holder of the setup code who did not ask for it is checked with RSI like everyone', async () => {
    await expect(finish('RSI-0099', { adminSetupToken: signAdminSetupToken(ORG, ME) })).rejects.toThrow('Verification failed');
    expect(mine()).toBeUndefined();
});
it('asked for with the proof: the account is there, its handle unproven, waiting on the code the page showed', async () => {
    await finish(CODE, { verifyLater: true, adminSetupToken: signAdminSetupToken(ORG, ME) });
    expect(h.asked).toBe(0);
    expect(mine()).toMatchObject({ rsi_handle: 'NewPilot', rsi_handle_pending: 'NewPilot', rsi_verification_code: CODE, rsi_verified: false });
});
