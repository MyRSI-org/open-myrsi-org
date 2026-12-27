// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// =============================================================================
// The REST guard against a token rotated per call. The guard keys a hold on the credential, so a fresh garbage token per
// call used to pass every per-token rule, and the hard ceiling then held every call on the platform: sign-in and every good
// bot, for up to 10 minutes. Pins.
//   - lib/secrets.ts tells the guard each bot token's org as it resolves it: an org owner saving a fresh garbage token before
//     each forced directory read is held as the ORG after DISCORD_INVALID_PER_ORG invalid answers; another org still reads
//     (kill: drop tellGuardBotToken in lib/secrets.ts, or the org hold in beforeDiscordCall);
//   - an OAuth exchange names its org, so a client secret rotated per sign-in is that org's too;
//   - fresh tokens named to no org, rotated past the platform ceiling, stop at it (a credential Discord never answered is held
//     there): Discord sees DISCORD_INVALID_CEILING invalid answers, never the hard ceiling (kill: let an unproven credential
//     pass the soft ceiling → 5,000 requests);
//   - at the hard ceiling a known-good bot, a member's freshly minted bearer token and the OAuth exchange of an org that has
//     signed someone in still pass; a fresh token and an org that drew an invalid answer do not (kill: hold every call at the
//     hard ceiling).
// =============================================================================

const h = vi.hoisted(() => ({
    settings: new Map<string, Record<string, unknown>>(),
}));

// lib/secrets.ts runs for real over a settings table of one discordConfig row per org.
vi.mock('../lib/db/common', async () => {
    const { withJsonPathItems } = await import('./helpers/fakePostgrest');
    const from = () => {
        let org = '';
        let cols = '';
        const builder: Record<string, unknown> = {};
        builder.select = (c: string) => { cols = c; return builder; };
        builder.eq = (col: string, val: string) => { if (col === 'organization_id') org = val; return builder; };
        builder.in = (_col: string, keys: string[]) => {
            const value = h.settings.get(org);
            return Promise.resolve({ data: value && keys.includes('discordConfig') ? [withJsonPathItems({ key: 'discordConfig', value }, cols)] : [], error: null });
        };
        return builder;
    };
    return { supabase: { from } };
});

import * as d from '../lib/discord';
import * as guard from '../lib/discordRestGuard';
import { cache } from '../lib/cache';
import { encryptSecret } from '../lib/crypto';

const GUILD = '123456789012345678';
const CHANNEL = '223456789012345678';
const API = 'https://discord.com/api/v10';

let orgSeq = 0;
const nextOrg = () => `00000000-0000-4000-8000-${String(++orgSeq).padStart(12, '0')}`;

function saveBot(org: string, token: string): void {
    h.settings.set(org, { clientId: 'client-1', clientSecret: encryptSecret('secret-1'), botToken: encryptSecret(token), guildId: GUILD });
}

/** Discord: a good bot and a minted bearer token answer 200, the exchange answers a grant, everything else 401. */
function stubDiscord() {
    const calls: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
        const auth = new Headers(init?.headers).get('authorization');
        calls.push({ url: String(url), auth });
        const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        if (String(url).endsWith('/oauth2/token')) {
            const form = new URLSearchParams(String(init?.body ?? ''));
            return form.get('client_secret') === 'secret-1'
                ? ok({ access_token: 'member-access-token', token_type: 'Bearer' })
                : new Response(JSON.stringify({ error: 'invalid_client' }), { status: 401 });
        }
        if (auth === 'Bot good-bot') return ok(String(url).endsWith('/channels') ? [] : { name: 'G', topic: 't' });
        if (auth === 'Bearer member-access-token') return ok({ id: '323456789012345678', username: 'm' });
        return new Response(JSON.stringify({ code: 0 }), { status: 401 });
    }));
    return calls;
}

beforeEach(() => {
    h.settings.clear();
    cache.clear();
    d._resetOAuthClientHolds();
});
afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('one org rotating fresh tokens', () => {
    it('a fresh garbage bot token saved before each forced read: the org is held after DISCORD_INVALID_PER_ORG answers', async () => {
        const calls = stubDiscord();
        const org = nextOrg();
        for (let i = 0; i < 300; i++) {
            saveBot(org, `garbage-${i}`);
            const read = await d.listGuildChannels(org, { forceRefresh: true });
            expect(read.error).not.toBeNull();
        }
        // Each read is two calls side by side (the list and the name): at most one pair past the org's hold.
        expect(calls.length).toBeGreaterThanOrEqual(guard.DISCORD_INVALID_PER_ORG);
        expect(calls.length).toBeLessThanOrEqual(guard.DISCORD_INVALID_PER_ORG + 1);
        expect(guard.discordRestGuardState().heldOrgs).toBe(1);

        // Another org's bot still reads.
        const other = nextOrg();
        saveBot(other, 'good-bot');
        const before = calls.length;
        expect((await d.listGuildChannels(other, { forceRefresh: true })).error).toBeNull();
        expect(calls.length).toBeGreaterThan(before);
    });

    it('a client secret rotated per sign-in counts toward its org', async () => {
        const calls = stubDiscord();
        const org = nextOrg();
        for (let i = 0; i < 300; i++) {
            h.settings.set(org, { clientId: 'client-1', clientSecret: encryptSecret(`wrong-${i}`) });
            await expect(d.exchangeCodeForToken('code', 'https://org.myrsi.org/', org)).rejects.toThrow();
        }
        expect(calls).toHaveLength(guard.DISCORD_INVALID_PER_ORG);
        // Another org's sign-in goes to Discord.
        const other = nextOrg();
        h.settings.set(other, { clientId: 'client-1', clientSecret: encryptSecret('secret-1') });
        await expect(d.exchangeCodeForToken('code', 'https://other.myrsi.org/', other)).resolves.toMatchObject({ access_token: 'member-access-token' });
    });
});

describe('fresh tokens rotated past both ceilings', () => {
    it('stop at the ceiling; a known-good bot, a member signing in and a proven org\'s exchange still pass the hard ceiling', async () => {
        const calls = stubDiscord();
        // Before the attack: an org whose bot works, and an org that has signed a member in.
        const botOrg = nextOrg();
        saveBot(botOrg, 'good-bot');
        expect((await d.readChannelTopic('good-bot', CHANNEL)).ok).toBe(true);
        const signInOrg = nextOrg();
        h.settings.set(signInOrg, { clientId: 'client-1', clientSecret: encryptSecret('secret-1') });
        await d.exchangeCodeForToken('code', 'https://s.myrsi.org/', signInOrg);

        // 5,010 calls, each with a token never seen before and named to no org.
        const sentBefore = calls.length;
        for (let i = 0; i < 5_010; i++) {
            await d.discordFetch(`${API}/guilds/${GUILD}/channels`, { headers: { Authorization: `Bot garbage-${i}` } });
        }
        expect(calls.length - sentBefore).toBe(guard.DISCORD_INVALID_CEILING);
        expect(guard.discordRestGuardState().invalidInWindow).toBe(guard.DISCORD_INVALID_CEILING);

        // Past the ceiling a fresh token named to a clean org goes once; that org's next fresh token is held.
        const rotating = nextOrg();
        guard.noteDiscordCredential('Bot fresh-a', { organizationId: rotating });
        guard.noteDiscordCredential('Bot fresh-b', { organizationId: rotating });
        expect(guard.isHeldAnswer(await d.discordFetch(`${API}/channels/${CHANNEL}`, { headers: { Authorization: 'Bot fresh-a' } }))).toBe(false);
        expect(guard.isHeldAnswer(await d.discordFetch(`${API}/channels/${CHANNEL}`, { headers: { Authorization: 'Bot fresh-b' } }))).toBe(true);

        // Whatever else drove the count to the hard ceiling, the proven and clean still pass.
        const pad = `${API}/channels/${CHANNEL}`;
        while (guard.discordRestGuardState().invalidInWindow < guard.DISCORD_INVALID_HARD_CEILING) {
            guard.noteDiscordAnswer(pad, undefined, new Response('{}', { status: 401 }));
        }
        const goodRead = await d.readChannelTopic('good-bot', CHANNEL);
        expect(goodRead).toEqual({ ok: true, value: { topic: 't' } });
        const grant = await d.exchangeCodeForToken('code', 'https://s.myrsi.org/', signInOrg);
        expect(grant).toMatchObject({ access_token: 'member-access-token' });
        await expect(d.getDiscordUser('member-access-token')).resolves.toMatchObject({ username: 'm' });
        // A fresh token, and a brand-new org's first exchange, are held.
        expect(guard.isHeldAnswer(await d.discordFetch(pad, { headers: { Authorization: 'Bot garbage-new' } }))).toBe(true);
        const newOrg = nextOrg();
        h.settings.set(newOrg, { clientId: 'client-1', clientSecret: encryptSecret('secret-1') });
        await expect(d.exchangeCodeForToken('code', 'https://n.myrsi.org/', newOrg)).rejects.toThrow();
    });
});
