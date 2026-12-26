// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
//   - each voice event is ONE line (a changed set's joins and leaves, an order per member and its answer, a newer order's withdrawal,
//     a lapsed order and a lapsed lease, an all-stations call, a cut), the first presence on a quiet net opens its session once;
//   - a lease renewal writes nothing;
//   - a request's client is `client_on`, never named;
//   - a failing log write fails nothing (the lease, the call, the order all stand);
//   - an allied operation's net writes no line in the caller's org.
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
vi.mock('../lib/livekitRooms.js', async () => (await import('./fixtures/fakeLiveKitRooms')).fakeRooms);
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined, auditLog: vi.fn() }));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: async () => undefined, loadRecipientProfiles: async () => new Map() }));

const { leaseVoice, endVoiceLease, callNet } = await import('../lib/radio');
const voiceDb = await import('../lib/db/commsVoice');
const { logComms, getCommsLog } = await import('../lib/db/commsLog');
const { runCommsLapse } = await import('../lib/db/sweeps/comms');
const { cutOffNets } = await import('../lib/commsCut');
const { writeVoiceRows, clearVoiceRows } = await import('../lib/db/commsDiscord');
const { voiceLeaseLimiter, commsCallLimiter } = await import('../lib/authRateLimit');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, OP_THEIRS, M, isoIn, seedWorld, seedLease } = W;

const lines = (): Row[] => h.db.tables.comms_log ?? [];
const sessions = (): Row[] => h.db.tables.comms_log_sessions ?? [];
const shape = (r: Row) => ({ kind: r.kind, net: r.net_key, actor: r.actor_id, subject: r.subject_id });
const SET = { talk: 'radio-ops', monitors: ['radio-unit-10'] };

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    voiceLeaseLimiter._reset?.();
    commsCallLimiter._reset?.();
    h.db.tables.comms_log = [];
    h.db.tables.comms_log_sessions = [];
});

describe('presence: a changed set is lines, a renewal none', () => {
    it('opens each quiet net once and writes one joined line a room, with how they listen', async () => {
        await leaseVoice(ORG, M.onDuty, SET);
        expect(lines().map(shape)).toEqual([
            { kind: 'net_opened', net: 'radio-ops', actor: M.onDuty, subject: null },
            { kind: 'net_opened', net: 'radio-unit-10', actor: M.onDuty, subject: null },
            { kind: 'joined', net: 'radio-ops', actor: null, subject: M.onDuty },
            { kind: 'joined', net: 'radio-unit-10', actor: null, subject: M.onDuty },
        ]);
        const joined = lines().filter(l => l.kind === 'joined');
        expect(joined.map(l => [l.listen, l.net_name, l.carrier])).toEqual([['talk', 'Ops', 'livekit'], ['monitor', 'Rescue 1', 'livekit']]);
        expect(sessions()).toHaveLength(2);
        expect(new Set(lines().map(l => l.session_id)).size).toBe(2);
    });

    it('a renewal writes nothing; a second member on an open net writes one joined line in the same session', async () => {
        await leaseVoice(ORG, M.onDuty, SET);
        const before = lines().length;
        await leaseVoice(ORG, M.onDuty, SET);
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-ops', monitors: ['radio-unit-10'] });
        expect(lines()).toHaveLength(before);
        await leaseVoice(ORG, M.offDuty, { talk: 'radio-ops', monitors: [] });
        const added = lines().slice(before);
        expect(added.map(shape)).toEqual([{ kind: 'joined', net: 'radio-ops', actor: null, subject: M.offDuty }]);
        expect(added[0].session_id).toBe(lines().find(l => l.kind === 'net_opened' && l.net_key === 'radio-ops')!.session_id);
    });

    it('a room dropped is left, a room kept with another listen writes nothing, and lease_end leaves the rest', async () => {
        await leaseVoice(ORG, M.onDuty, SET);
        const before = lines().length;
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-unit-10', monitors: [] });
        expect(lines().slice(before).map(shape)).toEqual([{ kind: 'left', net: 'radio-ops', actor: null, subject: M.onDuty }]);
        await endVoiceLease(ORG, M.onDuty);
        expect(lines().slice(before + 1).map(shape)).toEqual([{ kind: 'left', net: 'radio-unit-10', actor: null, subject: M.onDuty }]);
    });

    it('a request\'s client on its net is client_on, never named; its crew is named', async () => {
        await leaseVoice(ORG, M.client, { talk: 'radio-req-SR-OPEN01', monitors: [] });
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-req-SR-OPEN01', monitors: [] });
        expect(lines().map(shape)).toEqual([
            { kind: 'net_opened', net: 'radio-req-SR-OPEN01', actor: null, subject: null },
            { kind: 'client_on', net: 'radio-req-SR-OPEN01', actor: null, subject: null },
            { kind: 'joined', net: 'radio-req-SR-OPEN01', actor: null, subject: M.onDuty },
        ]);
        expect(lines().every(l => l.request_id === 'SR-OPEN01')).toBe(true);
        expect(JSON.stringify(lines())).not.toContain(`"subject_id":${M.client}`);
    });
});

describe('orders, answers, calls, lapses and cuts: each one line', () => {
    it('an order is a line per member as it stands; an answer is a line; a newer order withdraws the older with a line', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        const first = await voiceDb.createMoves(ORG, { actorId: M.dispatcher, room: 'radio-dispatch', netName: 'Dispatch', reason: null, targetUserIds: [M.onDuty, M.offDuty, M.unit20] });
        const orders = lines().filter(l => l.kind !== 'net_opened');
        expect(orders.map(shape)).toEqual([
            { kind: 'moved', net: 'radio-dispatch', actor: M.dispatcher, subject: M.onDuty },
            { kind: 'asked', net: 'radio-dispatch', actor: M.dispatcher, subject: M.offDuty },
            { kind: 'invited', net: 'radio-dispatch', actor: M.dispatcher, subject: M.unit20 },
        ]);
        // No one came on the net: an order opens no session.
        expect(sessions()).toHaveLength(0);
        const n = lines().length;
        await voiceDb.answerMove(ORG, M.offDuty, first.get(M.offDuty)!.moveId, 'accept');
        expect(lines().slice(n).map(shape)).toEqual([{ kind: 'accepted', net: 'radio-dispatch', actor: M.dispatcher, subject: M.offDuty }]);
        // Strictly later, so the older invite is withdrawn.
        await voiceDb.createMoves(ORG, { actorId: M.dispatcher, room: 'radio-ops', netName: 'Ops', reason: null, targetUserIds: [M.unit20] }, Date.now() + 5);
        expect(lines().slice(n + 1).map(shape)).toEqual([
            { kind: 'withdrawn', net: 'radio-dispatch', actor: M.dispatcher, subject: M.unit20 },
            { kind: 'invited', net: 'radio-ops', actor: M.dispatcher, subject: M.unit20 },
        ]);
    });

    it('an all-stations call is one line with its words and its reach', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        const out = await callNet(ORG, M.dispatcher, 'radio-ops', 'Hold at Yela, hostiles at the wreck.');
        const call = lines().filter(l => l.kind === 'all_stations');
        expect(call).toHaveLength(1);
        expect(call[0]).toMatchObject({ actor_id: M.dispatcher, subject_id: null, words: 'Hold at Yela, hostiles at the wreck.', reached: out.reached, net_name: 'Ops' });
        expect(out.reached).toBe(1);
    });

    it('the lapse a line per order and per lease it took, once across two replicas', async () => {
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        await voiceDb.createMoves(ORG, { actorId: M.dispatcher, room: 'radio-dispatch', netName: 'Dispatch', reason: null, targetUserIds: [M.offDuty] });
        for (const r of h.db.tables.comms_moves) Object.assign(r, { created_at: isoIn(-600_000), expires_at: isoIn(-1_000) });
        h.db.tables.comms_voice_leases = [];
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops', monitors: ['radio-unit-10'] }, -2_000);
        const n = lines().length;
        await Promise.all([runCommsLapse(), runCommsLapse()]);
        const lapsed = lines().slice(n);
        expect(lapsed.map(shape).sort((a, b) => String(a.net).localeCompare(String(b.net)) || Number(a.subject) - Number(b.subject))).toEqual([
            { kind: 'lapsed', net: 'radio-dispatch', actor: M.dispatcher, subject: M.offDuty },
            { kind: 'lapsed', net: 'radio-ops', actor: null, subject: M.onDuty },
            { kind: 'lapsed', net: 'radio-unit-10', actor: null, subject: M.onDuty },
        ]);
    });

    it('a cut is a cut_off line per room the member lost', async () => {
        await leaseVoice(ORG, M.onDuty, SET);
        const n = lines().length;
        // Out of unit 10: its net is lost, Ops is kept.
        h.db.tables.users.find(u => u.id === M.onDuty)!.unit_id = 30;
        await cutOffNets(ORG, M.onDuty, 'unit_move');
        expect(lines().slice(n).map(shape)).toEqual([{ kind: 'cut_off', net: 'radio-unit-10', actor: null, subject: M.onDuty }]);
    });

    it('an operation\'s net names this org\'s operation; an allied operation\'s net writes no line here', async () => {
        expect(await logComms(ORG, { kind: 'joined', room: `op-radio-${OP_LIVE}`, subjectId: M.onDuty })).toBe(2);
        expect(lines().every(l => l.operation_id === OP_LIVE && l.net_name === 'Op Nightfall')).toBe(true);
        const n = lines().length;
        expect(await logComms(ORG, { kind: 'joined', room: `op-radio-${OP_THEIRS}`, subjectId: M.onDuty })).toBe(0);
        expect(lines()).toHaveLength(n);
    });
});

describe('the worker: a linked member in a bound Discord channel', () => {
    const BAY = 'd0d0d0d0-0000-4000-8000-0000000000b1';
    const DOCK = 'd0d0d0d0-0000-4000-8000-0000000000b2';
    const BAY_CH = '700000000000000041';
    const DOCK_CH = '700000000000000042';
    beforeEach(() => {
        h.db.tables.comms_nets.push(
            W.overlay({ id: BAY, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', discord_channel_id: BAY_CH }),
            W.overlay({ id: DOCK, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Dock', discord_channel_id: DOCK_CH }),
        );
        h.db.tables.comms_discord_voice = [];
    });
    const row = (who: string, channelId: string, netId: string, userId: number | null) => ({ discordUserId: who, channelId, netId, userId });

    it('joins, moves and leaves are lines on the net of the channel; someone not linked writes none; a turn-off writes none', async () => {
        await writeVoiceRows(ORG, [row('300000000000000001', BAY_CH, BAY, M.onDuty), row('300000000000000002', BAY_CH, BAY, null)]);
        expect(lines().map(shape)).toEqual([
            { kind: 'net_opened', net: `discord-voice-${BAY_CH}`, actor: M.onDuty, subject: null },
            { kind: 'joined', net: `discord-voice-${BAY_CH}`, actor: null, subject: M.onDuty },
        ]);
        expect(lines()[1]).toMatchObject({ carrier: 'discord_voice', net_name: 'Hangar Bay', listen: null });
        let n = lines().length;
        // The same picture again (the minute's rewrite) is nothing.
        await writeVoiceRows(ORG, [row('300000000000000001', BAY_CH, BAY, M.onDuty), row('300000000000000002', BAY_CH, BAY, null)]);
        expect(lines()).toHaveLength(n);
        await writeVoiceRows(ORG, [row('300000000000000001', DOCK_CH, DOCK, M.onDuty), row('300000000000000002', DOCK_CH, DOCK, null)]);
        expect(lines().slice(n).filter(l => l.kind !== 'net_opened').map(shape)).toEqual([
            { kind: 'left', net: `discord-voice-${BAY_CH}`, actor: null, subject: M.onDuty },
            { kind: 'joined', net: `discord-voice-${DOCK_CH}`, actor: null, subject: M.onDuty },
        ]);
        n = lines().length;
        await writeVoiceRows(ORG, [row('300000000000000002', DOCK_CH, DOCK, null)]);
        expect(lines().slice(n).map(shape)).toEqual([{ kind: 'left', net: `discord-voice-${DOCK_CH}`, actor: null, subject: M.onDuty }]);
        await writeVoiceRows(ORG, [row('300000000000000001', DOCK_CH, DOCK, M.onDuty)]);
        n = lines().length;
        await clearVoiceRows(ORG);
        expect(lines()).toHaveLength(n);
        expect(JSON.stringify(lines())).not.toContain('300000000000000002');
    });

    it('Counted from the worker\'s own last picture', async () => {
        const seen = new Map([['300000000000000001', { channelId: BAY_CH, userId: M.onDuty as number | null }]]);
        // The table was emptied by the stale sweep; the worker still saw them in the bay.
        await writeVoiceRows(ORG, [row('300000000000000001', BAY_CH, BAY, M.onDuty)], seen);
        expect(lines()).toEqual([]);
        expect((h.db.tables.comms_discord_voice ?? []).filter((r) => r.organization_id === ORG)).toHaveLength(1);
        // A session's first picture: nobody was seen joining.
        await clearVoiceRows(ORG);
        await writeVoiceRows(ORG, [row('300000000000000001', DOCK_CH, DOCK, M.onDuty)], null);
        expect(lines()).toEqual([]);
        // A real move since the last picture is told, whatever the table held.
        await writeVoiceRows(ORG, [row('300000000000000001', BAY_CH, BAY, M.onDuty)], new Map([['300000000000000001', { channelId: DOCK_CH, userId: M.onDuty as number | null }]]));
        expect(lines().filter((l) => l.kind !== 'net_opened').map(shape)).toEqual([
            { kind: 'left', net: `discord-voice-${DOCK_CH}`, actor: null, subject: M.onDuty },
            { kind: 'joined', net: `discord-voice-${BAY_CH}`, actor: null, subject: M.onDuty },
        ]);
    });

    it('a session\'s first picture writes no `joined` and still every `left`: from the kept picture, or the table when there is none', async () => {
        const A = '300000000000000001';
        const C = '300000000000000003';
        await writeVoiceRows(ORG, [row(A, BAY_CH, BAY, M.onDuty)], new Map());
        expect(lines().filter((l) => l.kind === 'joined').map(shape)).toEqual([{ kind: 'joined', net: `discord-voice-${BAY_CH}`, actor: null, subject: M.onDuty }]);
        // A takeover (the rows kept for the next holder) or a re-identify: A left in the gap, C joined in it. No picture of its own: from the table.
        let n = lines().length;
        await writeVoiceRows(ORG, [row(C, BAY_CH, BAY, M.offDuty)], null);
        expect(lines().slice(n).map(shape)).toEqual([{ kind: 'left', net: `discord-voice-${BAY_CH}`, actor: null, subject: M.onDuty }]);
        // The stale mark emptied the table, but the worker kept what it last wrote: C moved to the dock, A came back. C's `left` only.
        await clearVoiceRows(ORG);
        n = lines().length;
        const kept = new Map([[C, { channelId: BAY_CH, userId: M.offDuty as number | null }]]);
        await writeVoiceRows(ORG, [row(C, DOCK_CH, DOCK, M.offDuty), row(A, BAY_CH, BAY, M.onDuty)], kept, false);
        expect(lines().slice(n).map(shape)).toEqual([{ kind: 'left', net: `discord-voice-${BAY_CH}`, actor: null, subject: M.offDuty }]);
        // The table emptied and no picture: nobody is known to have left.
        await clearVoiceRows(ORG);
        n = lines().length;
        await writeVoiceRows(ORG, [], null);
        expect(lines()).toHaveLength(n);
    });

    describe('a classified operation\'s channel whose net row went: no line, and nothing a reader who cannot see the operation reads', () => {
        const OPNET = 'd0d0d0d0-0000-4000-8000-0000000000c1';
        const OPCH = '700000000000000091';
        const WHO = '300000000000000009';
        const onOpChannel = new Map([[WHO, { channelId: OPCH, userId: M.offDuty as number | null }]]);
        const dispatcher = { id: M.dispatcher, organizationId: ORG, roleId: W.R.dispatcher, permissions: W.DISPATCH };
        beforeEach(async () => {
            h.db.tables.comms_nets.push(W.overlay({
                id: OPNET, organization_id: ORG, scope: 'operation', carrier: 'discord_voice', operation_id: W.OP_SECRET, name: 'op-222222',
                discord_channel_id: OPCH, discord_channel_ours: true,
            }));
            await writeVoiceRows(ORG, [row(WHO, OPCH, OPNET, M.offDuty)], null);
            await writeVoiceRows(ORG, [row(WHO, OPCH, OPNET, M.offDuty)], new Map());
            expect(lines().filter((l) => l.kind === 'joined')).toEqual([expect.objectContaining({ net_key: `discord-voice-${OPCH}`, operation_id: W.OP_SECRET })]);
        });
        // Each way the row goes (dropOpChannelBeforeRun on an unpublish or a delete, the debrief's removeOpChannel, an operation deleted
        // with Keep op channels on): the row is deleted and 049's FK cascades the voice rows; the worker's picture still holds the member.
        const rowGone = (alsoTheOperation: boolean) => {
            h.db.tables.comms_nets = h.db.tables.comms_nets.filter((n) => n.id !== OPNET);
            h.db.tables.comms_discord_voice = (h.db.tables.comms_discord_voice ?? []).filter((r) => r.net_id !== OPNET);
            if (alsoTheOperation) h.db.tables.operations = h.db.tables.operations.filter((o) => o.id !== W.OP_SECRET);
        };
        const opChannelLines = async () => (await getCommsLog(ORG, dispatcher)).lines.filter((l) => l.netKey === `discord-voice-${OPCH}`);

        it.each([
            ['taken away or removed (the operation stands)', false],
            ['the operation deleted with Keep op channels on', true],
        ])('%s: the member gone from the picture writes no `left`', async (_label, alsoTheOperation) => {
            rowGone(alsoTheOperation);
            const n = lines().length;
            await writeVoiceRows(ORG, [], onOpChannel);
            expect(lines()).toHaveLength(n);
            expect(await opChannelLines()).toEqual([]);
        });

        it('a move from that channel onto a bound one: only the `joined` there', async () => {
            rowGone(false);
            const n = lines().length;
            await writeVoiceRows(ORG, [row(WHO, BAY_CH, BAY, M.offDuty)], onOpChannel);
            expect(lines().slice(n).filter((l) => l.kind !== 'net_opened').map(shape)).toEqual([
                { kind: 'joined', net: `discord-voice-${BAY_CH}`, actor: null, subject: M.offDuty },
            ]);
            expect(await opChannelLines()).toEqual([]);
        });

        it('a channel still bound: its `left` carries the operation, withheld from the dispatcher', async () => {
            const n = lines().length;
            await writeVoiceRows(ORG, [], onOpChannel);
            expect(lines().slice(n).filter((l) => l.kind === 'left')).toEqual([expect.objectContaining({ operation_id: W.OP_SECRET })]);
            expect(await opChannelLines()).toEqual([]);
        });
    });
});

describe('a failing log write fails nothing', () => {
    it('the lease stands with no line when the line write fails, and the error never reaches the caller', async () => {
        h.db.failNext.push({ table: 'comms_log', verb: 'insert' });
        await expect(leaseVoice(ORG, M.onDuty, SET)).resolves.toMatchObject({ expiresAt: expect.any(String) });
        expect((h.db.tables.comms_voice_leases ?? []).filter(l => l.user_id === M.onDuty)).toHaveLength(2);
        expect(lines()).toHaveLength(0);
    });

    it('a session the failed write opened is closed, so the next presence on that net still says NET OPENED', async () => {
        h.db.failNext.push({ table: 'comms_log', verb: 'insert' });
        expect(await logComms(ORG, { kind: 'joined', room: 'radio-ops', subjectId: M.onDuty, listen: 'talk' })).toBe(0);
        expect(sessions().filter((s) => s.closed_at === null || s.closed_at === undefined)).toEqual([]);
        await logComms(ORG, { kind: 'joined', room: 'radio-ops', subjectId: M.onDuty, listen: 'talk' });
        expect(lines().map((l) => l.kind)).toEqual(['net_opened', 'joined']);
    });

    it('a call and an order stand when the session read fails', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        h.db.failNext.push({ table: 'comms_log_sessions', verb: 'select' });
        await expect(callNet(ORG, M.dispatcher, 'radio-ops', 'All stations, check in.')).resolves.toMatchObject({ reached: 1 });
        h.db.failNext.push({ table: 'comms_log_sessions', verb: 'select' });
        const made = await voiceDb.createMoves(ORG, { actorId: M.dispatcher, room: 'radio-dispatch', netName: 'Dispatch', reason: null, targetUserIds: [M.unit20] });
        expect(made.get(M.unit20)?.outcome).toBe('invited');
        expect(lines()).toHaveLength(0);
    });
});
