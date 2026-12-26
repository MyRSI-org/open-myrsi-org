// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// The Comms Plan editor's directory (discord:list_guild_channels, operations:create) names only the channels the org's members
// can see in Discord (readOpenGuildChannels: @everyone, or @everyone with a Discord role the role map gives the Member role,
// may View Channel there). The admin's directory (discord:list_channels_admin, admin:config:discord) stays whole: whoever
// configures the bot picks where it posts. Could not tell is the editor's error in words, never the whole list.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) => (key === 'DISCORD_BOT_TOKEN' ? 'BOT-TOKEN-SECRET' : key === 'DISCORD_GUILD_ID' ? '900000000000000001' : null),
    readBotSecrets: async () => ({ botToken: 'BOT-TOKEN-SECRET', guildId: '900000000000000001' }),
}));

const { makeFakeDiscord, route } = await import('./helpers/fakeDiscordRest');
const discord = makeFakeDiscord();
vi.stubGlobal('fetch', discord.fetch);

const { operationActions } = await import('../api/actions/operations') as unknown as {
    operationActions: Record<string, (p: unknown) => Promise<{ channels: Array<{ id: string; name: string }>; error: string | null; categories?: Array<{ id: string; name: string }> }>>;
};
const { GUILD_SIGHT_UNREAD_WORDS } = await import('../lib/discord');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG } = W;

const GUILD = '900000000000000001';
const VIEW = 1n << 10n;
const MEMBER_ROLE = '500000000000000020';
const OFFICER_ROLE = '500000000000000021';
const deny = (id: string) => ({ id, type: 0, allow: '0', deny: String(VIEW) });
const allow = (id: string) => ({ id, type: 0, allow: String(VIEW), deny: '0' });
const CHANNELS = [
    { id: '700000000000000001', name: 'hangar', type: 2, position: 1, parent_id: null },
    { id: '700000000000000002', name: 'ops-chat', type: 0, position: 2, parent_id: null, permission_overwrites: [] },
    { id: '700000000000000003', name: 'officers-voice', type: 2, position: 3, parent_id: null, permission_overwrites: [deny(GUILD), allow(OFFICER_ROLE)] },
    { id: '700000000000000004', name: 'members-text', type: 0, position: 4, parent_id: null, permission_overwrites: [deny(GUILD), allow(MEMBER_ROLE)] },
    { id: '700000000000000005', name: 'Command Staff', type: 4, position: 5, permission_overwrites: [deny(GUILD)] },
];
let rolesAnswer: { status: number; json?: unknown };

beforeEach(() => {
    W.seedWorld(h.db);
    cache.clear();
    discord.clear();
    h.db.tables.rank_mappings = [
        { organization_id: ORG, discord_role_id: MEMBER_ROLE, role_id: W.R.member, rank_id: null },
        { organization_id: ORG, discord_role_id: OFFICER_ROLE, role_id: W.R.admin, rank_id: null },
    ];
    rolesAnswer = { status: 200, json: [{ id: GUILD, permissions: String(VIEW) }, { id: MEMBER_ROLE, permissions: '0' }, { id: OFFICER_ROLE, permissions: '0' }] };
    discord.on(
        route('GET', /^\/guilds\/\d+\/channels$/, () => ({ status: 200, json: CHANNELS })),
        route('GET', /^\/guilds\/\d+\/roles$/, () => rolesAnswer),
        route('GET', /^\/guilds\/\d+$/, () => ({ status: 200, json: { name: 'Test Guild' } })),
    );
});

describe('which channels a directory names', () => {
    it('the Comms Plan editor: only what members can see, no hidden name anywhere in the answer', async () => {
        const read = await operationActions['discord:list_guild_channels']({ organizationId: ORG });
        expect(read.error).toBeNull();
        expect(read.channels.map((c) => c.id)).toEqual(['700000000000000001', '700000000000000002', '700000000000000004']);
        expect(JSON.stringify(read)).not.toMatch(/officers-voice|Command Staff/);
    });

    it('the admin\'s directory stays whole, categories included', async () => {
        const read = await operationActions['discord:list_channels_admin']({ organizationId: ORG });
        expect(read.channels.map((c) => c.name)).toContain('officers-voice');
        expect(read.categories?.map((c) => c.name)).toEqual(['Command Staff']);
    });

    it('the roles that could not be read: the editor gets the words and no channel, never the whole list', async () => {
        rolesAnswer = { status: 500, json: {} };
        const read = await operationActions['discord:list_guild_channels']({ organizationId: ORG });
        expect(read).toMatchObject({ channels: [], error: GUILD_SIGHT_UNREAD_WORDS });
    });
});
