import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The Run tab's Discord-channel poll in fewer statements, the same answers
// =============================================================================
// The Run tab asks operation:get_discord_channel every 15 s while an operation's bot channel is watched. The handler read the
// operation whole (getOperationById: the head, then its texts, seat counts, the viewer's answer, series drafts and the guest
// projection) to use four things: none, the stub, isSpecial and the status. It now reads the verdict's head (the board's
// admission read, operationVerdictOf: the same head and the reader rule alone) (b); a viewer who may not Make one hands the
// channel row its cheap first read found to the channel read instead of reading it again (c); and who is in the channel comes
// with its count in one statement, the count being the in-channel figure (d). Do not start the Discord sight early on the staff
// path (it would add a statement where no channel exists).
// =============================================================================

vi.mock('../lib/supabaseServer.js', async () => {
    const w = await import('./fixtures/opGuestWorld');
    return { supabase: w.world.supabase, handleSupabaseError: w.handleSupabaseError };
});
vi.mock('../lib/cache.js', () => ({
    cache: { get: () => undefined, set: () => undefined, generation: () => 0, setIfCurrent: () => false, delete: () => undefined, invalidate: () => undefined, invalidatePrefix: () => undefined },
    TTL: new Proxy({}, { get: () => 1000 }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: () => undefined, sendPushToStaff: () => undefined, sendPushToCommand: () => undefined }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, registerSecurityEventSink: () => undefined, auditLog: () => undefined }));
vi.mock('../lib/db/permissionHolders', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/permissionHolders')>()),
    userHoldsPermission: async () => true,
}));

const { world, resetOpGuestWorld, HOST, OP, U, ROLE } = await import('./fixtures/opGuestWorld');
const { operationActions } = await import('../api/actions/operations');

const CHANNEL = '700000000000000021';
const GUILD = '900000000000000001';
const HOST_MEMBER = 503;

type Viewer = { id: number; organizationId: string; roleId: number; permissions: string[]; name: string };
const member: Viewer = { id: HOST_MEMBER, organizationId: HOST, roleId: ROLE.hostMember, permissions: ['operations:view'], name: 'Hal Host' };
const staff: Viewer = { id: U.hana, organizationId: HOST, roleId: ROLE.hostMember, permissions: ['operations:view', 'operations:manage'], name: 'Hana Host' };

const poll = (viewer: Viewer, operationId = OP) => (operationActions['operation:get_discord_channel'] as (p: unknown) => Promise<unknown>)({
    operationId, organizationId: viewer.organizationId, userId: viewer.id, user: viewer,
});

beforeEach(() => {
    resetOpGuestWorld();
    world.rows.users.push({ id: HOST_MEMBER, organization_id: HOST, name: 'Hal Host', role_id: ROLE.hostMember, deleted_at: null, avatar_url: null });
    world.rows.comms_nets = [{
        id: 'c0000000-0000-4000-8000-000000000001', organization_id: HOST, scope: 'operation', operation_id: OP, carrier: 'discord_voice',
        name: 'IRON TIDE', discord_channel_id: CHANNEL, discord_channel_ours: true, created_at: '2026-10-20T18:00:00.000Z',
    }];
    world.rows.comms_discord_links = [{
        organization_id: HOST, enabled: true, state: 'live', last_heartbeat_at: new Date().toISOString(), guild_id: GUILD, keep_op_channels: false,
    }];
    world.rows.comms_discord_voice = [
        { organization_id: HOST, channel_id: CHANNEL, discord_user_id: '800000000000000001', user_id: U.hana },
        { organization_id: HOST, channel_id: CHANNEL, discord_user_id: '800000000000000002', user_id: U.hugo },
        { organization_id: HOST, channel_id: CHANNEL, discord_user_id: '800000000000000003', user_id: null },
        { organization_id: HOST, channel_id: '700000000000000099', discord_user_id: '800000000000000004', user_id: HOST_MEMBER },
    ];
    world.reads = [];
});

const SHOWN = {
    channel: {
        channelId: CHANNEL, joinHref: `https://discord.com/channels/${GUILD}/${CHANNEL}`, ours: true, inChannel: 3,
        people: { userIds: [U.hana, U.hugo], notLinked: 1 }, offerRemove: false, watched: true,
    },
};

describe('operation:get_discord_channel: the same answer in fewer statements', () => {
    // The operation's verdict reads the viewer's run grant on the row, so each poll is 5 statements, was 6 on e28651d.
    it('a member who may not Make one: the channel, 5 statements, was 6 on e28651d (28 before the lean poll)', async () => {
        expect(await poll(member)).toEqual(SHOWN);
        expect(world.reads.filter((t) => t === 'comms_nets')).toHaveLength(1);
        expect(world.reads.filter((t) => t === 'comms_discord_voice')).toHaveLength(1);
        expect(world.reads).not.toContain('operation_grants');
        expect(world.reads).toHaveLength(5);
    });

    it('the staff: the channel, 5 statements, was 6 on e28651d (22 before the lean poll)', async () => {
        expect(await poll(staff)).toEqual(SHOWN);
        expect(world.reads.filter((t) => t === 'comms_discord_voice')).toHaveLength(1);
        expect(world.reads).toHaveLength(5);
    });

    it('the in-channel figure is the count of the channel\'s rows, past the people read\'s own cap included', async () => {
        world.rows.comms_discord_voice = Array.from({ length: 30 }, (_, i) => ({
            organization_id: HOST, channel_id: CHANNEL, discord_user_id: String(800000000000000100n + BigInt(i)), user_id: null,
        }));
        const answer = await poll(member) as { channel: { inChannel: number; people: { notLinked: number } } };
        expect(answer.channel.inChannel).toBe(30);
        expect(answer.channel.inChannel).toBe(world.rows.comms_discord_voice.length);
    });

    it('the worker unseen: no count and no people, as before', async () => {
        world.rows.comms_discord_links[0].last_heartbeat_at = '2026-01-01T00:00:00.000Z';
        expect(await poll(member)).toEqual({ channel: { ...SHOWN.channel, inChannel: null, people: null } });
        expect(world.reads.filter((t) => t === 'comms_discord_voice')).toHaveLength(0);
    });

    it('no channel row: a member gets none from the one cheap read; the staff the offer, no Discord sight read early', async () => {
        world.rows.comms_nets = [];
        expect(await poll(member)).toEqual({ channel: null });
        expect(world.reads).toEqual(['comms_nets']);
        world.reads = [];
        expect(await poll(staff)).toMatchObject({ channel: null });
        expect(world.reads.filter((t) => t === 'comms_discord_links').length).toBeLessThanOrEqual(1);
    });

    it('a PIN operation: none for the member, none and no offer for the staff', async () => {
        world.rows.operations[0].is_special = true;
        world.rows.operation_participants.push({ operation_id: OP, user_id: HOST_MEMBER });
        expect(await poll(member)).toEqual({ channel: null });
        expect(await poll(staff)).toEqual({ channel: null });
    });

    it('an operation the member may not open answers as one with no channel; the staff get the ONE 404 for a missing one', async () => {
        world.rows.operations[0].status = 'Planning';
        expect(await poll(member)).toEqual({ channel: null });
        await expect(poll(staff, 'd0000000-0000-4000-8000-0000000000ff')).rejects.toMatchObject({ httpStatus: 404, clientCode: 'OP_NOT_FOUND' });
    });
});
