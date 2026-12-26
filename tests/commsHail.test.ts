// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
//   - one recipient: one bell row, to the member named, naming the sender and the net to them alone, linking the radio; no raw id
//     in any word; one `hailed` line; the answer states its reach.
//   - the door: comms:manage, or the lead of the member's unit who can join the net (the dispatcher's door and the handler's own);
//     never a Client, never yourself, never an operation's net; a member who could not join the net is refused in one sentence with
//     nothing written;
//   - the private message follows the member's own switch.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as FakeVoiceDb, dms: [] as Array<{ discordId: string; content: string }> }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => ({ byUser: new Map(), unreadUserIds: [] }), loadRecipientProfiles: async () => new Map() }));
vi.mock('../lib/discord.js', async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    sendDiscordDirectMessage: vi.fn(async (_org: string, discordId: string, cached: string | null, payload: { content: string }) => {
        h.dms.push({ discordId, content: payload.content });
        return { outcome: 'sent', channelId: cached ?? '900000000000000001' };
    }),
}));

const { hailMember, HAIL_REFUSED_WORDS, MOVE_NOT_YOUR_UNIT_WORDS, MOVE_NOT_AUTHORIZED_WORDS, MOVE_OP_NET_WORDS } = await import('../lib/radio');
const { commsUnitLeadCovers } = await import('../lib/db/commsHear');
const { COMMS_UNIT_LEAD_ACTIONS, fullPermissionMap } = await import('../api/services');
const { commsMoveLimiter } = await import('../lib/authRateLimit');
const { cache } = await import('../lib/cache');
const { noticeDeliveriesSettled } = await import('../lib/db/notifications');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, M, seedWorld } = W;

const bells = (): Row[] => h.db.tables.notifications ?? [];
const lines = (): Row[] => h.db.tables.comms_log ?? [];

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    commsMoveLimiter._reset?.();
    h.dms = [];
    h.db.tables.comms_log = [];
    h.db.tables.comms_log_sessions = [];
    h.db.tables.notification_preferences = [];
});

// Whatever a test's notices send after it answered has run before the next test starts.
afterEach(() => noticeDeliveriesSettled());

describe('one person, told by name', () => {
    it('one bell row to the member named, naming the sender and the net, the radio its link, no id; one line; reach one', async () => {
        await expect(hailMember(ORG, M.dispatcher, { targetUserId: M.onDuty, roomName: 'radio-unit-10' })).resolves.toEqual({ reached: 1 });
        expect(bells()).toHaveLength(1);
        expect(bells()[0]).toMatchObject({ user_id: M.onDuty, kind: 'fyi', source: 'comms_hail', link: 'radio', title: 'Kael wants you on Rescue 1' });
        const words = `${bells()[0].title} ${bells()[0].body}`;
        // Exactly these words: the sender's and the net's names, no member or Discord id.
        expect(words).toBe('Kael wants you on Rescue 1 Open the radio.');
        expect(lines().map(l => [l.kind, l.net_key, l.actor_id, l.subject_id])).toEqual([['hailed', 'radio-unit-10', M.dispatcher, M.onDuty]]);
    });

    it('the private message follows the member\'s own switch', async () => {
        h.db.tables.settings.push({ organization_id: ORG, key: 'discordConfig', value: { botToken: 'set' } });
        h.db.tables.notification_preferences = [
            { organization_id: ORG, user_id: M.onDuty, discord_ops_duty: true },
            { organization_id: ORG, user_id: M.offDuty, discord_ops_duty: false },
        ];
        await hailMember(ORG, M.dispatcher, { targetUserId: M.onDuty, roomName: 'radio-unit-10' });
        await hailMember(ORG, M.dispatcher, { targetUserId: M.offDuty, roomName: 'radio-unit-10' });
        // The private messages run after notify() answers: waited for to their own end, never by the clock.
        await noticeDeliveriesSettled();
        expect(h.dms.map(d => d.discordId)).toEqual([h.db.tables.users.find(u => u.id === M.onDuty)!.discord_id]);
        expect(h.dms[0].content).toContain('Kael wants you on Rescue 1');
        expect(h.dms[0].content).not.toContain(String(h.db.tables.users.find(u => u.id === M.dispatcher)!.discord_id));
    });
});

describe('the door', () => {
    it('is comms:manage with the unit lead\'s door, at the dispatcher and in the handler', async () => {
        expect(fullPermissionMap['comms:hail']).toBe('comms:manage');
        expect(COMMS_UNIT_LEAD_ACTIONS).toContain('comms:hail');
        expect(await commsUnitLeadCovers(ORG, M.lead, 'comms:hail', { targetUserId: M.offDuty })).toBe(true);
        expect(await commsUnitLeadCovers(ORG, M.lead, 'comms:hail', { targetUserId: M.unit20 })).toBe(false);
        await expect(hailMember(ORG, M.lead, { targetUserId: M.offDuty, roomName: 'radio-unit-10' })).resolves.toEqual({ reached: 1 });
        await expect(hailMember(ORG, M.lead, { targetUserId: M.unit20, roomName: 'radio-unit-10' })).rejects.toThrow(MOVE_NOT_YOUR_UNIT_WORDS);
        await expect(hailMember(ORG, M.noUnit, { targetUserId: M.offDuty, roomName: 'radio-unit-10' })).rejects.toThrow(MOVE_NOT_AUTHORIZED_WORDS);
        expect(bells().map(b => b.user_id)).toEqual([M.offDuty]);
    });

    it('never a Client, never yourself, never an operation\'s net', async () => {
        await expect(hailMember(ORG, M.driftedClient, { targetUserId: M.unit20, roomName: 'radio-unit-20' })).rejects.toThrow(MOVE_NOT_AUTHORIZED_WORDS);
        await expect(hailMember(ORG, M.dispatcher, { targetUserId: M.dispatcher, roomName: 'radio-ops' })).rejects.toThrow(HAIL_REFUSED_WORDS);
        await expect(hailMember(ORG, M.dispatcher, { targetUserId: M.onDuty, roomName: `op-radio-${OP_LIVE}` })).rejects.toThrow(MOVE_OP_NET_WORDS);
        expect(bells()).toEqual([]);
        expect(lines()).toEqual([]);
    });

    it('a member who could not join the net is one sentence, nothing written (a Client and another unit alike)', async () => {
        await expect(hailMember(ORG, M.dispatcher, { targetUserId: M.unit20, roomName: 'radio-unit-10' })).rejects.toThrow(HAIL_REFUSED_WORDS);
        await expect(hailMember(ORG, M.dispatcher, { targetUserId: M.client, roomName: 'radio-ops' })).rejects.toThrow(HAIL_REFUSED_WORDS);
        await expect(hailMember(ORG, M.dispatcher, { targetUserId: M.otherMember, roomName: 'radio-ops' })).rejects.toThrow(HAIL_REFUSED_WORDS);
        expect(bells()).toEqual([]);
        expect(lines()).toEqual([]);
    });
});
