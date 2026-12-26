// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
// PIN voice, roster only. Its staff (host-org operations:manage or its owner), a live RUN deputy and its roster (lib/db/opSorties.ts
// operationsReaderOpens, the comms log's read). Never merely to a member cleared for it (viewerCanSeeOperation). A member taken off
// the roster mid-run is cut (the writer's signal is tests/commsCutSites.test.ts's; the cut it runs is here). Moves onto an operation's
// net stay refused to everyone. The real lib/radio.ts floor, lib/db/commsHear.ts board and lib/commsCut.ts cut over
// tests/fixtures/commsVoiceDb.ts; LiveKit is tests/fixtures/fakeLiveKitRooms.ts.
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
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) => ({ LIVEKIT_API_KEY: 'org-key', LIVEKIT_API_SECRET: 'org-secret', LIVEKIT_URL: 'wss://livekit.example' } as Record<string, string>)[key] ?? null,
}));

const radio = await import('../lib/radio');
const { hearableNets } = await import('../lib/db/commsHear');
const { checkRoom } = await import('../lib/commsCut');
const { getUserById } = await import('../lib/db/users');
const { SecurityDenial } = await import('../lib/errors');
const { cache } = await import('../lib/cache');
const { radioTokenLimiter } = await import('../lib/authRateLimit');
const { lk } = await import('./fixtures/fakeLiveKitRooms');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OP_LIVE, M, seedWorld, seedLease } = W;

const ROOM = `op-radio-${OP_LIVE}`;
const op = (): Row => h.db.tables.operations.find((o) => o.id === OP_LIVE)!;
const onRoster = (userId: number) => h.db.tables.operation_participants.push({ operation_id: OP_LIVE, user_id: userId, rsvp_status: 'Accepted', joined_at: '2026-11-21T00:00:00Z' });
const offRoster = (userId: number) => { h.db.tables.operation_participants = h.db.tables.operation_participants.filter((p) => p.user_id !== userId); };
const refusalOf = async (p: Promise<unknown>): Promise<unknown> => p.then(() => null, (e: unknown) => e);
const viewer = async (id: number) => (await getUserById(id, ORG, false))!;
const boardRooms = async (id: number) =>
    (await hearableNets(ORG, await viewer(id), { for: 'board', liveRooms: new Set([ROOM, 'radio-dispatch']) })).nets.map((n) => n.room);
const statusRooms = async (id: number) => {
    const read = await radio.getRadioStatus(ORG, await viewer(id));
    return 'activeChannels' in read ? read.activeChannels.map((r) => r.roomName) : null;
};

beforeEach(() => {
    seedWorld(h.db);
    cache.clear();
    lk.reset();
    radioTokenLimiter._reset();
    // Op Nightfall: Active, no clearance, no marker, so every member with operations:view is cleared for it. Made PIN.
    op().is_special = true;
});

describe("a cleared member off a PIN operation's roster never reaches its net", () => {
    it('no token, no join (a lease, a call, set_listen all go through it), and the reason is the roster', async () => {
        const token = await refusalOf(radio.generateOpRadioToken(String(M.cleared), OP_LIVE, ORG));
        expect(token).toBeInstanceOf(SecurityDenial);
        const join = await refusalOf(radio.authorizeRoomForUser(ORG, M.cleared, ROOM));
        expect(join).toBeInstanceOf(SecurityDenial);
        expect((join as InstanceType<typeof SecurityDenial>).message).toBe('You are not authorized to join this operation\'s radio.');
    });

    it('on the roster, the same member joins and is given a token', async () => {
        onRoster(M.cleared);
        await expect(radio.authorizeRoomForUser(ORG, M.cleared, ROOM)).resolves.toMatchObject({ room: ROOM, hostOrgId: ORG });
        await expect(radio.generateOpRadioToken(String(M.cleared), OP_LIVE, ORG)).resolves.toMatchObject({ roomName: ROOM });
    });

    it('its staff and a live deputy reach it off the roster; an open operation is every cleared member\'s', async () => {
        op().owner_id = M.cleared;
        await expect(radio.authorizeRoomForUser(ORG, M.cleared, ROOM)).resolves.toMatchObject({ room: ROOM });
        op().owner_id = null;
        h.db.tables.operation_grants.push({ id: 'g1', organization_id: ORG, operation_id: OP_LIVE, user_id: M.cleared, scope: 'run', granted_by: M.dispatcher, created_at: '2026-11-21T00:00:00Z' });
        await expect(radio.authorizeRoomForUser(ORG, M.cleared, ROOM)).resolves.toMatchObject({ room: ROOM });
        h.db.tables.operation_grants = [];
        op().is_special = false;
        await expect(radio.authorizeRoomForUser(ORG, M.cleared, ROOM)).resolves.toMatchObject({ room: ROOM });
    });

    it('an all-stations call on it: a comms manager off the roster is refused, on it is answered', async () => {
        expect(((await refusalOf(radio.callReach(ORG, M.commsOnly, ROOM))) as Error)?.message).toBe(radio.CALL_NOT_AUTHORIZED_WORDS);
        onRoster(M.commsOnly);
        await expect(radio.callReach(ORG, M.commsOnly, ROOM)).resolves.toEqual({ onNet: 0 });
    });

    it('moved onto it: refused for the whole order, to everyone, roster or not', async () => {
        onRoster(M.cleared);
        const order = await refusalOf(radio.moveMembers(ORG, M.commsOnly, { targetUserIds: [M.cleared], roomName: ROOM, reason: null }));
        expect((order as Error)?.message).toBe(radio.MOVE_OP_NET_WORDS);
        expect(h.db.tables.comms_moves).toEqual([]);
    });
});

describe('the board and the rooms list it only to its roster', () => {
    beforeEach(() => {
        lk.seat('org-key', ROOM, String(M.dispatcher));
        lk.seat('org-key', 'radio-dispatch', String(M.dispatcher));
    });

    it('the board (comms:board): off the roster no op net; on it, the net', async () => {
        expect(await boardRooms(M.cleared)).not.toContain(ROOM);
        onRoster(M.cleared);
        expect(await boardRooms(M.cleared)).toContain(ROOM);
    });

    it('the rooms (radio:status): off the roster the room is not shown; on it, it is', async () => {
        expect(await statusRooms(M.commsOnly)).toEqual(['radio-dispatch']);
        onRoster(M.commsOnly);
        expect((await statusRooms(M.commsOnly))?.sort()).toEqual([ROOM, 'radio-dispatch'].sort());
    });

    it('a roster that cannot be read lists nothing as whole: the board says so, never an op net or a guess', async () => {
        h.db.failNext.push({ table: 'operation_participants', verb: 'select' });
        await expect(boardRooms(M.cleared)).rejects.toThrow();
    });
});

describe('taken off the roster mid-run: cut', () => {
    it('the re-check reads lost once the roster row is gone, holds while it is there, and cannot tell on a failed read', async () => {
        onRoster(M.cleared);
        expect(await radio.judgeRoom(ORG, M.cleared, ROOM)).toBe('holds');
        h.db.failNext.push({ table: 'operation_participants', verb: 'select' });
        expect(await radio.judgeRoom(ORG, M.cleared, ROOM)).toBe('unreadable');
        offRoster(M.cleared);
        expect(await radio.judgeRoom(ORG, M.cleared, ROOM)).toBe('lost');
    });

    it('the room check the removal signals takes their lease and their seat in LiveKit, and leaves the roster on it', async () => {
        onRoster(M.cleared);
        onRoster(M.noUnit);
        seedLease(h.db, M.cleared, ORG, { talk: ROOM });
        seedLease(h.db, M.noUnit, ORG, { talk: ROOM });
        lk.seat('org-key', ROOM, String(M.cleared), String(M.noUnit));
        offRoster(M.cleared);
        const out = await checkRoom(ORG, ROOM, 'op_access');
        expect(out.failed).toBe(false);
        expect(h.db.tables.comms_voice_leases.map((l) => l.user_id)).toEqual([M.noUnit]);
        expect(lk.in('org-key', ROOM)).toEqual([String(M.noUnit)]);
    });
});
