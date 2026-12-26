// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
//   - an operation the reader cannot see is withheld whatever its status: a Scheduled classified operation's Discord channel has
//     lines (and their operation id) before it ever goes live; the withheld set is only what a page's lines name, chunked, bounded,
//     and a page past the bound fails rather than leaks.
//   - a deleted operation's Discord channel lines go before it does (forgetOperationDiscordLines), nobody else's;
//   - a request's client is never named on any line of its net (left, cut, hail), only `client_on` unnamed as before;
//   - a move is one line: the dock's JOINED after a LiveKit MOVED, the worker's LEFT + JOINED after a Discord order (even one whose
//     report beats the order's own line), and a Discord LEFT after a CUT OFF are the order's echo, not lines of their own;
//   - the lines of one call are a millisecond apart in the order written: NET OPENED always before the JOINED that opened it.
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

const { getCommsLog, logComms, logPresence, forgetOperationDiscordLines, readOperationCommsRecord, COMMS_LOG_UNREADABLE_WORDS } = await import('../lib/db/commsLog');
const { ON_THE_NET_MAX } = await import('../lib/commsLogShapes');
const { leaseVoice, endVoiceLease } = await import('../lib/radio');
const voiceDb = await import('../lib/db/commsVoice');
const { writeVoiceRows } = await import('../lib/db/commsDiscord');
const { voiceLeaseLimiter } = await import('../lib/authRateLimit');
const { cache } = await import('../lib/cache');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const { lineSegs } = await import('../components/views/operations/dispatch/commsLogModel');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_SECRET, M, R, DISPATCH, STAFF, seedWorld, overlay } = W;

const OP_SCHED = '66666666-6666-4666-8666-666666666666';
const CH = '123456789012345678';
const ROOM = `discord-voice-${CH}`;
const viewer = (id: number, permissions: string[], over: Record<string, unknown> = {}) => ({ id, organizationId: ORG, roleId: R.member, permissions, ...over });
const dispatcher = viewer(M.dispatcher, DISPATCH, { roleId: R.dispatcher });
const presence = () => h.db.tables.comms_log.filter((l: Row) => l.kind !== 'net_opened');
const shape = (l: Row) => `${String(l.kind)} ${String(l.net_key)}`;

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    voiceLeaseLimiter._reset?.();
    for (const op of h.db.tables.operations) op.active_start_time = op.status === 'Active' ? '2026-11-20T10:00:00.000Z' : null;
    h.db.tables.operations.push({ id: OP_SCHED, organization_id: ORG, name: 'Op Shadow', status: 'Scheduled', owner_id: null, clearance_level: 5, active_start_time: null });
    h.db.tables.comms_nets.push(overlay({
        id: 'c0c0c0c0-0000-4000-8000-000000000009', organization_id: ORG, scope: 'operation', carrier: 'discord_voice',
        discord_channel_id: CH, operation_id: OP_SCHED, name: 'op-666666',
    }));
    h.db.tables.comms_log = [];
    h.db.tables.comms_log_sessions = [];
    h.db.tables.comms_discord_voice = [];
});

describe('an operation the reader cannot see, whatever its status', () => {
    it('a Scheduled classified operation\'s Discord channel lines are withheld from a reader without its clearance', async () => {
        expect(await logComms(ORG, { kind: 'joined', room: ROOM, subjectId: M.cleared })).toBe(2);
        expect(h.db.tables.comms_log.every((r: Row) => r.operation_id === OP_SCHED)).toBe(true);
        const page = await getCommsLog(ORG, dispatcher);
        expect(page.lines).toEqual([]);
        expect(page.meta.saturated).toBe(false);
        // The withheld operation is in the page's own query (the meta vouches), and a cleared reader sees both lines.
        const read = h.db.calls.filter(c => c.table === 'comms_log' && c.verb === 'select').at(-1)!;
        expect(JSON.stringify(read.ors)).toContain(OP_SCHED);
        const cleared = await getCommsLog(ORG, viewer(M.cleared, STAFF, { clearanceLevel: { level: 5 } }));
        expect(cleared.lines.map(l => l.kind)).toEqual(['joined', 'net_opened']);
    });

    it('withholds only what the page names, a chunk at a time, and reads the visible lines behind 150 hidden operations', async () => {
        const hidden = Array.from({ length: 150 }, (_, i) => `7777${String(i).padStart(4, '0')}-0000-4000-8000-${String(i).padStart(12, '0')}`);
        for (const id of hidden) h.db.tables.operations.push({ id, organization_id: ORG, name: 'Op Hidden', status: 'Scheduled', owner_id: null, clearance_level: 5, active_start_time: null });
        // 300 more the reader cannot see that name no line: never read, never in the query.
        const idle = Array.from({ length: 300 }, (_, i) => `8888${String(i).padStart(4, '0')}-0000-4000-8000-${String(i).padStart(12, '0')}`);
        for (const id of idle) h.db.tables.operations.push({ id, organization_id: ORG, name: 'Op Idle', status: 'Completed', owner_id: null, clearance_level: 5, active_start_time: '2026-11-01T10:00:00.000Z' });
        const t0 = Date.UTC(2026, 10, 20, 20, 0, 0);
        const row = (i: number, over: Row): Row => ({
            id: `9999${String(i).padStart(4, '0')}-0000-4000-8000-${String(i).padStart(12, '0')}`, organization_id: ORG, at: new Date(t0 + i * 1000).toISOString(),
            kind: 'joined', net_key: 'radio-ops', net_name: 'Ops', carrier: 'livekit', listen: 'talk', actor_id: null, subject_id: M.onDuty,
            reached: null, words: null, request_id: null, operation_id: null, session_id: null, ...over,
        });
        const visible = Array.from({ length: 5 }, (_, i) => row(i, {}));
        const theirs = hidden.map((id, i) => row(100 + i, { net_key: `op-radio-${id}`, net_name: 'Op Hidden', operation_id: id }));
        h.db.tables.comms_log = [...visible, ...theirs];
        h.db.calls.length = 0;
        const page = await getCommsLog(ORG, dispatcher);
        expect(page.lines.map(l => l.id)).toEqual(visible.map(r => r.id).reverse());
        const opReads = h.db.calls.filter(c => c.table === 'operations' && c.verb === 'select');
        for (const c of opReads) {
            const inList = c.filters.find(f => f[0] === 'in' && f[1] === 'id');
            expect(inList).toBeDefined();
            expect((inList![2] as unknown[]).length).toBeLessThanOrEqual(100);
        }
        const last = JSON.stringify(h.db.calls.filter(c => c.table === 'comms_log' && c.verb === 'select').at(-1)!.ors);
        expect(idle.some(id => last.includes(id))).toBe(false);
        expect(hidden.every(id => last.includes(id))).toBe(true);
    });

    it('a page whose hidden operations pass the bound fails, never a page that might hold one', async () => {
        const t0 = Date.UTC(2026, 10, 20, 20, 0, 0);
        const rows: Row[] = [];
        for (let i = 0; i < 250; i++) {
            const id = `7777${String(i).padStart(4, '0')}-0000-4000-8000-${String(i).padStart(12, '0')}`;
            h.db.tables.operations.push({ id, organization_id: ORG, name: 'Op Hidden', status: 'Scheduled', owner_id: null, clearance_level: 5, active_start_time: null });
            rows.push({
                id: `9999${String(i).padStart(4, '0')}-0000-4000-8000-${String(i).padStart(12, '0')}`, organization_id: ORG, at: new Date(t0 + i * 1000).toISOString(),
                kind: 'joined', net_key: `op-radio-${id}`, net_name: 'Op Hidden', carrier: 'livekit', listen: 'talk', actor_id: null, subject_id: M.onDuty,
                reached: null, words: null, request_id: null, operation_id: id, session_id: null,
            });
        }
        h.db.tables.comms_log = rows;
        await expect(getCommsLog(ORG, dispatcher)).rejects.toThrow(COMMS_LOG_UNREADABLE_WORDS);
        // operations:manage sees every operation: nothing to withhold, one read.
        expect((await getCommsLog(ORG, viewer(M.dispatcher, [...DISPATCH, 'operations:manage']))).lines).toHaveLength(100);
    });

    it('nine classified nights of 100 lines each still leave an uncleared reader the 45 visible lines, in a few reads (verify fix)', async () => {
        const t0 = Date.UTC(2026, 10, 1, 20, 0, 0);
        const rows: Row[] = [];
        let seq = 0;
        const rid = () => { seq += 1; return `9999${String(seq).padStart(4, '0')}-0000-4000-8000-${String(seq).padStart(12, '0')}`; };
        const line = (at: number, over: Row): Row => ({
            id: rid(), organization_id: ORG, at: new Date(at).toISOString(), kind: 'joined', net_key: 'radio-ops', net_name: 'Ops', carrier: 'livekit',
            listen: 'talk', actor_id: null, subject_id: M.onDuty, reached: null, words: null, request_id: null, operation_id: null, session_id: null, ...over,
        });
        for (let night = 0; night < 9; night++) {
            const op = `7777${String(night).padStart(4, '0')}-0000-4000-8000-${String(night).padStart(12, '0')}`;
            h.db.tables.operations.push({ id: op, organization_id: ORG, name: `Op ${night}`, status: 'Concluded', owner_id: null, clearance_level: 1, active_start_time: '2026-11-01T10:00:00.000Z' });
            const base = t0 + night * 86_400_000;
            for (let v = 0; v < 5; v++) rows.push(line(base + v * 1000, {}));
            for (let i = 0; i < 100; i++) rows.push(line(base + 3_600_000 + i * 1000, { net_key: `op-radio-${op}`, net_name: `Op ${night}`, subject_id: M.cleared, operation_id: op }));
        }
        h.db.tables.comms_log = rows;
        h.db.calls.length = 0;
        const page = await getCommsLog(ORG, dispatcher);
        expect(page.lines).toHaveLength(45);
        expect(page.lines.every((l) => l.netKey === 'radio-ops')).toBe(true);
        expect(h.db.calls.filter((c) => c.table === 'comms_log' && c.verb === 'select').length).toBeLessThanOrEqual(4);
        // A cleared reader reads the classified nights as before.
        expect((await getCommsLog(ORG, viewer(M.cleared, STAFF, { clearanceLevel: { level: 1 } }))).lines.some((l) => l.netKey.startsWith('op-radio-'))).toBe(true);
    });
});

describe('a deleted operation\'s Discord channel lines', () => {
    it('go before the operation does, and only theirs', async () => {
        await logComms(ORG, { kind: 'joined', room: ROOM, subjectId: M.cleared });
        await logComms(ORG, { kind: 'joined', room: `op-radio-${OP_SECRET}`, subjectId: M.cleared });
        await logComms(ORG, { kind: 'joined', room: 'radio-ops', subjectId: M.onDuty });
        expect(await forgetOperationDiscordLines(ORG, OP_SCHED)).toBe(2);
        expect(h.db.tables.comms_log.some((r: Row) => r.net_key === ROOM)).toBe(false);
        expect(h.db.tables.comms_log.filter((r: Row) => r.net_key === `op-radio-${OP_SECRET}`)).toHaveLength(2);
        expect(h.db.tables.comms_log.filter((r: Row) => r.net_key === 'radio-ops')).toHaveLength(2);
    });

    it('a failed removal throws, so the delete is refused rather than leave them', async () => {
        await logComms(ORG, { kind: 'joined', room: ROOM, subjectId: M.cleared });
        h.db.failNext.push({ table: 'comms_log', verb: 'delete' });
        await expect(forgetOperationDiscordLines(ORG, OP_SCHED)).rejects.toThrow();
        expect(h.db.tables.comms_log.some((r: Row) => r.net_key === ROOM)).toBe(true);
    });
});

describe('a request\'s client is never named on its net', () => {
    const REQ = 'radio-req-SR-OPEN01';

    it('their own coming and going, a cut and a hail name nobody; another member on the net is named', async () => {
        await logPresence(ORG, M.client, new Map(), new Map([[REQ, 'talk']]));
        await logPresence(ORG, M.onDuty, new Map(), new Map([[REQ, 'talk']]));
        await logComms(ORG, { kind: 'hailed', room: REQ, actorId: M.onDuty, subjectId: M.client });
        await logComms(ORG, { kind: 'cut_off', room: REQ, subjectId: M.client });
        await logComms(ORG, { kind: 'all_stations', room: REQ, actorId: M.client, reached: 1, words: 'Over here.' });
        await logPresence(ORG, M.client, new Map([[REQ, 'talk']]), new Map(), 'lapsed');
        await logPresence(ORG, M.client, new Map(), new Map([[REQ, 'talk']]));
        await logPresence(ORG, M.client, new Map([[REQ, 'talk']]), new Map());
        const rows = h.db.tables.comms_log.filter((r: Row) => r.net_key === REQ);
        expect(rows.filter((r: Row) => r.subject_id === M.client || r.actor_id === M.client)).toEqual([]);
        expect(rows.map((r: Row) => String(r.kind))).toEqual(['net_opened', 'client_on', 'joined', 'hailed', 'cut_off', 'all_stations', 'lapsed', 'client_on', 'left']);
        expect(rows.find((r: Row) => r.kind === 'joined')!.subject_id).toBe(M.onDuty);
        expect(rows.find((r: Row) => r.kind === 'hailed')!.actor_id).toBe(M.onDuty);
    });

    it('nothing is written on a request\'s net whose request cannot be found', async () => {
        expect(await logComms(ORG, { kind: 'left', room: 'radio-req-SR-NOPE99', subjectId: M.onDuty })).toBe(0);
    });

    it('the page draws the unnamed one as the request\'s client', () => {
        const words = (segs: ReturnType<typeof lineSegs>) => segs.map(s => (s.t === 'member' ? `<${s.id}>` : s.v)).join('');
        const base = { netName: 'Request SR-OPEN01', reached: null, words: null, requestId: 'SR-OPEN01' };
        expect(words(lineSegs({ ...base, kind: 'left', actorId: null, subjectId: null }))).toBe('The request\'s client left Request SR-OPEN01');
        expect(words(lineSegs({ ...base, kind: 'hailed', actorId: M.onDuty, subjectId: null }))).toBe(`<${M.onDuty}> wanted the request's client on Request SR-OPEN01`);
        // Off a request's net a missing person stays the chip's own "not known".
        expect(lineSegs({ ...base, requestId: null, kind: 'left', actorId: null, subjectId: null })[0]).toEqual({ t: 'member', id: null });
    });
});

describe('a move is one line', () => {
    it('on LiveKit the dock taking the net it was moved to writes no JOINED of its own', async () => {
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-ops', monitors: [] });
        const n = presence().length;
        await voiceDb.createMoves(ORG, { actorId: M.dispatcher, room: 'radio-dispatch', netName: 'Dispatch', reason: null, targetUserIds: [M.onDuty] });
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-dispatch', monitors: ['radio-ops'] });
        expect(presence().slice(n).map(shape)).toEqual(['moved radio-dispatch']);
        // The quiet net it was moved onto still opened its session.
        expect(h.db.tables.comms_log.filter((r: Row) => r.kind === 'net_opened' && r.net_key === 'radio-dispatch')).toHaveLength(1);
        // Past the echo's two minutes, coming onto that net is a line again (the echo is the order's, not for ever).
        expect(await logComms(ORG, { kind: 'joined', room: 'radio-dispatch', subjectId: M.onDuty }, Date.now() + 3 * 60_000)).toBe(1);
    });

    it('on Discord the worker\'s LEFT and JOINED after an order are its echo, even when the report beats the order\'s line', async () => {
        const BAY = 'd0d0d0d0-0000-4000-8000-0000000000b1', DOCK = 'd0d0d0d0-0000-4000-8000-0000000000b2';
        const BAY_CH = '700000000000000041', DOCK_CH = '700000000000000042';
        h.db.tables.comms_nets.push(
            overlay({ id: BAY, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', discord_channel_id: BAY_CH }),
            overlay({ id: DOCK, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Dock', discord_channel_id: DOCK_CH }),
        );
        await writeVoiceRows(ORG, [{ discordUserId: '300000000000000001', channelId: BAY_CH, netId: BAY, userId: M.onDuty }]);
        const n = presence().length;
        // The order's row is written before the bot moves anyone (createMoves); the worker reports the move before its line lands.
        const nowIso = new Date().toISOString();
        h.db.tables.comms_moves.push({
            id: 'e0e0e0e0-0000-4000-8000-000000000001', organization_id: ORG, batch_id: 'e0e0e0e0-0000-4000-8000-0000000000ff', actor_id: M.dispatcher,
            target_user_id: M.onDuty, room: `discord-voice-${DOCK_CH}`, net_name: 'Dock', from_room: `discord-voice-${BAY_CH}`, reason: null,
            outcome: 'moved', state: 'open', created_at: nowIso, expires_at: new Date(Date.now() + 120_000).toISOString(), answered_at: null,
        });
        await writeVoiceRows(ORG, [{ discordUserId: '300000000000000001', channelId: DOCK_CH, netId: DOCK, userId: M.onDuty }]);
        await logComms(ORG, { kind: 'moved', room: `discord-voice-${DOCK_CH}`, netName: 'Dock', actorId: M.dispatcher, subjectId: M.onDuty });
        expect(presence().slice(n).map(shape)).toEqual([`moved discord-voice-${DOCK_CH}`]);
    });

    it('a Discord LEFT after a CUT OFF is the cut\'s echo', async () => {
        const BAY = 'd0d0d0d0-0000-4000-8000-0000000000b1', BAY_CH = '700000000000000041';
        h.db.tables.comms_nets.push(overlay({ id: BAY, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', discord_channel_id: BAY_CH }));
        await writeVoiceRows(ORG, [{ discordUserId: '300000000000000001', channelId: BAY_CH, netId: BAY, userId: M.onDuty }]);
        const n = presence().length;
        await logComms(ORG, { kind: 'cut_off', room: `discord-voice-${BAY_CH}`, subjectId: M.onDuty });
        await writeVoiceRows(ORG, []);
        expect(presence().slice(n).map(shape)).toEqual([`cut_off discord-voice-${BAY_CH}`]);
    });

    it('a failed read of the recent orders writes the lines as they are', async () => {
        h.db.failNext.push({ table: 'comms_moves', verb: 'select' });
        expect(await logComms(ORG, { kind: 'joined', room: 'radio-ops', subjectId: M.onDuty })).toBe(2);
    });
});

describe('an order or a cut tells one change, never the way back (verify fix)', () => {
    it('LiveKit: moved, the tab reloads inside 2 minutes: the log ends with them on the net', async () => {
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-ops', monitors: [] });
        await voiceDb.createMoves(ORG, { actorId: M.dispatcher, room: 'radio-dispatch', netName: 'Dispatch', reason: null, targetUserIds: [M.onDuty] });
        voiceLeaseLimiter._reset?.();
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-dispatch', monitors: [] });
        await endVoiceLease(ORG, M.onDuty);
        voiceLeaseLimiter._reset?.();
        await leaseVoice(ORG, M.onDuty, { talk: 'radio-dispatch', monitors: [] });
        expect(h.db.tables.comms_voice_leases.some((l: Row) => l.user_id === M.onDuty && l.room === 'radio-dispatch')).toBe(true);
        expect(presence().filter((l: Row) => l.net_key === 'radio-dispatch').map(shape))
            .toEqual(['moved radio-dispatch', 'left radio-dispatch', 'joined radio-dispatch']);
    });

    it('Discord: moved by the bot, a reconnect blip inside 2 minutes: the log ends with them in the channel', async () => {
        const BAY = 'd0d0d0d0-0000-4000-8000-0000000000b1', DOCK = 'd0d0d0d0-0000-4000-8000-0000000000b2';
        const BAY_CH = '700000000000000041', DOCK_CH = '700000000000000042';
        h.db.tables.comms_nets.push(
            overlay({ id: BAY, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', discord_channel_id: BAY_CH }),
            overlay({ id: DOCK, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Dock', discord_channel_id: DOCK_CH }),
        );
        await writeVoiceRows(ORG, [{ discordUserId: '300000000000000001', channelId: BAY_CH, netId: BAY, userId: M.onDuty }]);
        h.db.tables.comms_moves.push({
            id: 'e0e0e0e0-0000-4000-8000-000000000001', organization_id: ORG, batch_id: 'e0e0e0e0-0000-4000-8000-0000000000ff', actor_id: M.dispatcher,
            target_user_id: M.onDuty, room: `discord-voice-${DOCK_CH}`, net_name: 'Dock', from_room: `discord-voice-${BAY_CH}`, reason: null,
            outcome: 'moved', state: 'open', created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 120_000).toISOString(), answered_at: null,
        });
        await logComms(ORG, { kind: 'moved', room: `discord-voice-${DOCK_CH}`, netName: 'Dock', actorId: M.dispatcher, subjectId: M.onDuty });
        await writeVoiceRows(ORG, [{ discordUserId: '300000000000000001', channelId: DOCK_CH, netId: DOCK, userId: M.onDuty }]);
        await writeVoiceRows(ORG, []);
        await writeVoiceRows(ORG, [{ discordUserId: '300000000000000001', channelId: DOCK_CH, netId: DOCK, userId: M.onDuty }]);
        expect(presence().filter((l: Row) => l.net_key === `discord-voice-${DOCK_CH}`).map(shape))
            .toEqual([`moved discord-voice-${DOCK_CH}`, `left discord-voice-${DOCK_CH}`, `joined discord-voice-${DOCK_CH}`]);
    });

    it('a cut, then the member back on and off again inside 2 minutes: the second LEFT is written', async () => {
        const BAY = 'd0d0d0d0-0000-4000-8000-0000000000b1', BAY_CH = '700000000000000041';
        h.db.tables.comms_nets.push(overlay({ id: BAY, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', discord_channel_id: BAY_CH }));
        await writeVoiceRows(ORG, [{ discordUserId: '300000000000000001', channelId: BAY_CH, netId: BAY, userId: M.onDuty }]);
        // On the net a minute ago, cut half a minute ago.
        for (const l of h.db.tables.comms_log) l.at = new Date(Date.now() - 60_000).toISOString();
        const n = presence().length;
        await logComms(ORG, { kind: 'cut_off', room: `discord-voice-${BAY_CH}`, subjectId: M.onDuty }, Date.now() - 30_000);
        await writeVoiceRows(ORG, []);
        await writeVoiceRows(ORG, [{ discordUserId: '300000000000000001', channelId: BAY_CH, netId: BAY, userId: M.onDuty }]);
        await writeVoiceRows(ORG, []);
        expect(presence().slice(n).map(shape)).toEqual([
            `cut_off discord-voice-${BAY_CH}`, `joined discord-voice-${BAY_CH}`, `left discord-voice-${BAY_CH}`,
        ]);
    });

    it('a JOINED stamped in the cut\'s own moment (one call\'s lines a millisecond apart) is the one the cut ended: its LEFT is still the echo', async () => {
        const BAY = 'd0d0d0d0-0000-4000-8000-0000000000b1', BAY_CH = '700000000000000041';
        h.db.tables.comms_nets.push(overlay({ id: BAY, organization_id: ORG, scope: 'standing', carrier: 'discord_voice', name: 'Hangar Bay', discord_channel_id: BAY_CH }));
        await writeVoiceRows(ORG, [{ discordUserId: '300000000000000001', channelId: BAY_CH, netId: BAY, userId: M.onDuty }]);
        const cutAt = Date.now() - 10_000;
        for (const [i, l] of h.db.tables.comms_log.entries()) l.at = new Date(cutAt - 1 + i * 2).toISOString();
        const n = presence().length;
        await logComms(ORG, { kind: 'cut_off', room: `discord-voice-${BAY_CH}`, subjectId: M.onDuty }, cutAt);
        await writeVoiceRows(ORG, []);
        expect(presence().slice(n).map(shape)).toEqual([`cut_off discord-voice-${BAY_CH}`]);
    });
});

describe('the lines of one call keep the order they were written in', () => {
    it('NET OPENED is a millisecond before the JOINED that opened it, so every (at, id) reader draws it first', async () => {
        for (let i = 0; i < 20; i++) {
            h.db.tables.comms_log = [];
            h.db.tables.comms_log_sessions = [];
            await logComms(ORG, { kind: 'joined', room: 'radio-ops', subjectId: M.onDuty });
            const [opened, joined] = h.db.tables.comms_log as Row[];
            expect([opened.kind, joined.kind]).toEqual(['net_opened', 'joined']);
            expect(Date.parse(String(joined.at)) - Date.parse(String(opened.at))).toBe(1);
            const page = await getCommsLog(ORG, dispatcher);
            expect(page.lines.map(l => l.kind)).toEqual(['joined', 'net_opened']);
            expect(h.db.tables.comms_log_sessions[0].last_line_at).toBe(joined.at);
        }
    });
});

describe('the debrief record is never cut without a word', () => {
    const seed = (n: number) => {
        h.db.tables.operation_comms_record = Array.from({ length: n }, (_, i) => ({
            source_line_id: `0000${String(i).padStart(4, '0')}-0000-4000-8000-${String(i).padStart(12, '0')}`,
            organization_id: ORG, operation_id: W.OP_LIVE, at: new Date(Date.UTC(2026, 10, 20, 20, 0, 0) + Math.floor(i / 2) * 1000).toISOString(),
            kind: 'joined', net_name: 'Op Nightfall', actor_id: null, subject_id: M.onDuty, reached: null, words: null,
        }));
    };

    it('reads the whole night a page at a time, oldest first, every line once', async () => {
        seed(1_234);
        h.db.calls.length = 0;
        const { lines, cut } = await readOperationCommsRecord(ORG, W.OP_LIVE);
        expect(cut).toBe(false);
        expect(lines).toHaveLength(1_234);
        expect(lines.map(l => l.at)).toEqual([...lines.map(l => l.at)].sort());
        for (const c of h.db.calls.filter(x => x.table === 'operation_comms_record')) expect(c.limit).toBeLessThanOrEqual(500);
    });

    it('past the most it carries, the answer says it was cut', async () => {
        seed(ON_THE_NET_MAX + 300);
        const { lines, cut } = await readOperationCommsRecord(ORG, W.OP_LIVE);
        expect(cut).toBe(true);
        expect(lines).toHaveLength(ON_THE_NET_MAX);
        seed(ON_THE_NET_MAX);
        expect((await readOperationCommsRecord(ORG, W.OP_LIVE)).cut).toBe(false);
    });
});
