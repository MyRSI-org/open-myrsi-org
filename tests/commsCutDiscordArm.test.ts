// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// The real cutOffNets, hearableNets and the link read on the voice fixture; Discord at the fetch. A member with no lease row is still
// reached (a Discord net holds none). A read that failed, the worker unseen and an operation's channel cut nobody.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb, audits: [] as Array<Record<string, unknown>> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) => (key === 'DISCORD_BOT_TOKEN' ? 'BOT-TOKEN-SECRET' : key === 'DISCORD_GUILD_ID' ? '900000000000000001' : null),
}));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { makeFakeDiscord, route } = await import('./helpers/fakeDiscordRest');
const discord = makeFakeDiscord();
vi.stubGlobal('fetch', discord.fetch);

const { cutOffNets, checkOrgNets } = await import('../lib/commsCut');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, M, R, OP_LIVE, seedWorld, overlay } = W;

const GUILD = '900000000000000001';
const HANGAR_CH = '700000000000000001';
const OPCH = '700000000000000009';
const HANGAR = 'd0d0d0d0-0000-4000-8000-000000000001';
const OPNET = 'd0d0d0d0-0000-4000-8000-000000000009';
const discordIdOf = (id: number): string => `2000000000000000${String(id).padStart(2, '0')}`;
const disconnects = () => discord.sent().filter((r) => r.method === 'PATCH' && r.path.startsWith(`/guilds/${GUILD}/members/`));
const user = (id: number) => h.db.tables.users.find((u) => u.id === id)!;

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    h.audits.length = 0;
    discord.clear();
    discord.on(route('PATCH', /^\/guilds\/\d+\/members\/\d+$/, () => ({ status: 200, json: {} })));
    h.db.tables.comms_nets.push(
        overlay({ id: HANGAR, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', discord_channel_id: HANGAR_CH, sort_order: 40 }),
        overlay({ id: OPNET, organization_id: ORG, scope: 'operation', carrier: 'discord_voice', operation_id: OP_LIVE, name: 'Op Nightfall', discord_channel_id: OPCH, discord_channel_ours: true }),
    );
    h.db.tables.comms_discord_links = [{
        organization_id: ORG, enabled: true, state: 'live', last_heartbeat_at: new Date(Date.now() - 5_000).toISOString(),
        guild_id: GUILD, keep_op_channels: false, application_id: '800000000000000001', updated_at: new Date().toISOString(),
    }];
    h.db.tables.comms_discord_voice = [{ organization_id: ORG, discord_user_id: discordIdOf(M.onDuty), channel_id: HANGAR_CH, net_id: HANGAR, user_id: M.onDuty }];
});

describe('a member who lost a Discord net is taken out of its channel', () => {
    it('made a Client: disconnected in Discord (channel_id null), with no lease row at all, and the cut says so', async () => {
        user(M.onDuty).role_id = R.client;
        const out = await cutOffNets(ORG, M.onDuty, 'role_change');
        expect(disconnects()).toEqual([expect.objectContaining({ path: `/guilds/${GUILD}/members/${discordIdOf(M.onDuty)}`, body: { channel_id: null } })]);
        expect(out.cut).toContain(`discord-voice-${HANGAR_CH}`);
        expect(h.audits.find((a) => a.event === 'comms.cut.removed')).toMatchObject({ room: `discord-voice-${HANGAR_CH}`, reason: 'role_change' });
    });

    it('removed from the org: disconnected', async () => {
        user(M.onDuty).deleted_at = '2026-11-18T00:00:00Z';
        await cutOffNets(ORG, M.onDuty, 'removed');
        expect(disconnects()).toHaveLength(1);
    });

    it('still hears it: nobody is touched', async () => {
        const out = await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(disconnects()).toEqual([]);
        expect(out.cut).toEqual([]);
    });

    it('Discord refuses the disconnect: unreached, and the change still stands', async () => {
        user(M.onDuty).role_id = R.client;
        discord.on(route('PATCH', /members/, () => ({ status: 500, json: {} })));
        const out = await cutOffNets(ORG, M.onDuty, 'role_change');
        expect(out.unreached).toContain(`discord-voice-${HANGAR_CH}`);
        expect(h.audits.find((a) => a.event === 'comms.cut.unreached')).toBeTruthy();
    });
});

describe('what cuts nobody', () => {
    it('a read of the member that failed: nobody is disconnected (a blip is never a cut)', async () => {
        user(M.onDuty).role_id = R.client;
        h.db.failNext.push({ table: 'users', verb: 'select' });
        await cutOffNets(ORG, M.onDuty, 'role_change');
        expect(disconnects()).toEqual([]);
    });

    it('the worker not seeing the guild (a stale heartbeat): nothing is sent', async () => {
        user(M.onDuty).role_id = R.client;
        h.db.tables.comms_discord_links[0].last_heartbeat_at = new Date(Date.now() - 120_000).toISOString();
        await cutOffNets(ORG, M.onDuty, 'role_change');
        expect(disconnects()).toEqual([]);
    });

    it('an operation\'s channel is not judged here', async () => {
        user(M.onDuty).role_id = R.client;
        h.db.tables.comms_discord_voice = [{ organization_id: ORG, discord_user_id: discordIdOf(M.onDuty), channel_id: OPCH, net_id: OPNET, user_id: M.onDuty }];
        await cutOffNets(ORG, M.onDuty, 'role_change');
        expect(disconnects()).toEqual([]);
    });

    it('nothing of the token or the Discord id reaches a log line', async () => {
        const lines: string[] = [];
        const spy = vi.spyOn(process.stdout, 'write').mockImplementation((s: string | Uint8Array) => { lines.push(String(s)); return true; });
        user(M.onDuty).role_id = R.client;
        await cutOffNets(ORG, M.onDuty, 'role_change');
        spy.mockRestore();
        const all = lines.join('\n');
        expect(all).not.toContain('BOT-TOKEN-SECRET');
        expect(all).not.toContain(discordIdOf(M.onDuty));
    });
});

describe('the org-wide check (a suspension, operator role permissions, the Client role repair, office grants off) reaches a Discord net', () => {
    const noLease = () => { h.db.tables.comms_voice_leases = (h.db.tables.comms_voice_leases ?? []).filter((l) => l.user_id !== M.onDuty); };

    it('a member made a Client, in a Discord net with no lease row at all: disconnected, and the check counts it', async () => {
        user(M.onDuty).role_id = R.client;
        noLease();
        const out = await checkOrgNets(ORG, 'role_permissions', { judge: 'all' });
        expect(disconnects()).toEqual([expect.objectContaining({ path: `/guilds/${GUILD}/members/${discordIdOf(M.onDuty)}`, body: { channel_id: null } })]);
        expect(out.removed).toBeGreaterThanOrEqual(1);
    });

    it('a member who still hears it, and someone in the channel not linked: nobody is touched', async () => {
        noLease();
        h.db.tables.comms_discord_voice.push({ organization_id: ORG, discord_user_id: '200000000000000099', channel_id: HANGAR_CH, net_id: HANGAR, user_id: null });
        await checkOrgNets(ORG, 'role_permissions', { judge: 'all' });
        expect(disconnects()).toEqual([]);
    });

    it('the Discord voice rows unreadable: the check says it failed, and cuts nobody on a guess', async () => {
        user(M.onDuty).role_id = R.client;
        noLease();
        h.db.failNext.push({ table: 'comms_discord_voice', verb: 'select' });
        const out = await checkOrgNets(ORG, 'role_permissions', { judge: 'all' });
        expect(out.failed).toBe(true);
        expect(disconnects()).toEqual([]);
    });
});
