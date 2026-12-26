// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Role changes and member reads wait in a queue of the org's own (lib/discord.ts, `queueKey`). An org types its Discord server id
// itself, so a queue kept by the server id alone would let an org that types another's id hold up that org's role changes. The
// REAL module with `fetch` recorded; both orgs name one server.
// =============================================================================

const GUILD = '111111111111111111';
const MEMBER = '222222222222222222';
const ROLE = '333333333333333333';
const h = vi.hoisted(() => ({ sent: [] as string[], hold: new Set<string>(), release: [] as Array<() => void> }));

vi.mock('../lib/secrets', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (org: string, k: string) => (k === 'DISCORD_BOT_TOKEN' ? `token-of-${org}` : k === 'DISCORD_GUILD_ID' ? GUILD : null),
}));

const { addMemberRole, removeMemberRole, getDiscordMember, _resetMemberReadQueues } = await import('../lib/discord');

const tick = async () => { for (let i = 0; i < 30; i++) await vi.advanceTimersByTimeAsync(0); };

beforeEach(() => {
    vi.useFakeTimers();
    h.sent = []; h.hold = new Set(); h.release = [];
    _resetMemberReadQueues();
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
        const org = String((init?.headers as Record<string, string>).Authorization).replace('Bot token-of-', '');
        h.sent.push(`${init?.method ?? 'GET'} ${org}`);
        if (h.hold.has(org)) await new Promise<void>((r) => { h.release.push(r); });
        return new Response(init?.method ? null : '{}', { status: init?.method ? 204 : 200 });
    });
});
afterEach(() => { h.release.forEach((r) => r()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('two orgs that name one Discord server', () => {
    it('a role change waits behind its own org\'s and never behind the other\'s', async () => {
        h.hold.add('slow');
        void addMemberRole(MEMBER, ROLE, 'slow');
        void addMemberRole(MEMBER, ROLE, 'slow');
        void removeMemberRole(MEMBER, ROLE, 'real');
        await tick();
        expect(h.sent.sort()).toEqual(['DELETE real', 'PUT slow']);
    });

    it('nor does a member read', async () => {
        h.hold.add('slow');
        void getDiscordMember(MEMBER, 'slow', { paced: true });
        void getDiscordMember(MEMBER, 'slow', { paced: 'single' });
        await tick();
        expect(h.sent).toEqual(['GET slow']);
        await expect(Promise.race([getDiscordMember(MEMBER, 'real', { paced: true }), tick().then(() => 'held')])).resolves.toEqual({});
    });

    it('one org\'s own changes still keep their spacing', async () => {
        void addMemberRole(MEMBER, ROLE, 'spaced');
        void removeMemberRole(MEMBER, ROLE, 'spaced');
        await tick();
        expect(h.sent).toEqual(['PUT spaced']);
        await vi.advanceTimersByTimeAsync(1100);
        await tick();
        expect(h.sent).toEqual(['PUT spaced', 'DELETE spaced']);
    });
});
