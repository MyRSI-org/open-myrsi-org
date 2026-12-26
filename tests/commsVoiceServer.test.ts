// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { liveKitRoomName } from '../lib/livekitRoomName';
import type { FakeVoiceDb, Row } from './fixtures/commsVoiceDb';

// =============================================================================
// The server, through the REAL dispatcher (api/services.ts)
// =============================================================================
// The real handlers (api/actions/comms.ts, voice.ts, auth.ts), the real lib/radio.ts floor and token
// minters, the real lib/db/commsHear.ts / commsVoice.ts / commsBoard.ts, the real notify() and
// resolveNotifications() and the real broadcastToOrg — over a constraint-true fake of the service-role
// client (tests/fixtures/commsVoiceDb.ts: 016's CHECKs and unique indexes, unknown columns refused).
// Faked at their edges only: LiveKit's RoomService (lib/livekitRooms.ts), the token signer, the push
// transport, the org secrets, the session resolver. What this file pins:
//   - every voice action's gate, `comms:` Client-denied, the member's own `radio:` actions on any session;
//   - comms:manage with radio:manage as its alias: every re-mapped gate passes either;
//   - the board: `all` for a comms manager, `hear` otherwise; an op room only through the op gate;
//     LiveKit unavailable ⇒ rows listed, no counts;
//   - an order: the outcome per member (lease × shift × duty mode), one sentence per refusal, nothing
//     written for a refusal, a newer order withdraws the older; a unit lead moves only their own unit's
//     members, never as a Client, and only onto a net they could join themselves;
//   - an answer only by its member, only while open and unexpired; the ask's resolve pair;
//   - a call reaches this org's members on the net, never the sender, never another org;
//   - a lease refuses a room the caller cannot hear, holds one talk and three listening, renews
//     without authorising again, and signals nobody;
//   - set_listen touches only the caller's own identity, on the host's LiveKit for an operation's net;
//   - the token carries the listening mark.
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    real: {} as Record<string, (...args: never[]) => unknown>,
    ctx: null as unknown,
    user: null as unknown,
    audits: [] as Array<Record<string, unknown>>,
    lk: {
        rooms: [] as Array<{ name: string; numParticipants: number }>,
        people: {} as Record<string, Array<{ identity: string; name?: string; listen?: 'talk' | 'monitor' }>>,
        roomsFail: false,
        updates: [] as Array<{ url: string; key: string; room: string; identity: string; attributes: Record<string, string> }>,
        deleted: [] as string[],
        tokens: [] as Array<{ identity?: string; name?: string; attributes?: Record<string, string>; room?: string }>,
        /** Every identity UpdateParticipant was asked for, and the ones LiveKit answers 404 for (not in the room). */
        tried: [] as string[],
        absent: [] as string[],
    },
    pushes: [] as Array<{ userIds: number[]; payload: unknown; transport: unknown }>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: (r: Record<string, unknown>) => { h.audits.push(r); }, auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: (h.user as { id?: number } | null)?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({
    getAllPricingTiers: async () => [],
    // The floor refuses a suspended org; the answer for this suite's living orgs.
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
}));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) => ({ LIVEKIT_API_KEY: 'org-key', LIVEKIT_API_SECRET: 'org-secret', LIVEKIT_URL: 'wss://livekit.example' } as Record<string, string>)[key] ?? null,
}));
vi.mock('livekit-server-sdk', () => {
    class AccessToken {
        private rec: { identity?: string; name?: string; attributes?: Record<string, string>; room?: string };
        constructor(_k: string, _s: string, opts?: { identity?: string; name?: string; attributes?: Record<string, string> }) {
            this.rec = { identity: opts?.identity, name: opts?.name, attributes: opts?.attributes };
        }
        addGrant(g: { room?: string }) { this.rec.room = g.room; }
        async toJwt() { h.lk.tokens.push(this.rec); return 'jwt'; }
    }
    return { AccessToken };
});
vi.mock('../lib/livekitRooms.js', () => ({
    listRooms: async () => {
        if (h.lk.roomsFail) throw Object.assign(new Error('LiveKit ListRooms request failed.'), { failure: 'unreachable' });
        return h.lk.rooms;
    },
    listParticipants: async (_u: string, _k: string, _s: string, room: string) => h.lk.people[room] ?? [],
    createRoom: async () => undefined,
    deleteRoom: async (_u: string, _k: string, _s: string, room: string) => { h.lk.deleted.push(room); },
    updateParticipant: async (url: string, key: string, _s: string, room: string, identity: string, update: { attributes: Record<string, string> }) => {
        h.lk.tried.push(identity);
        if (h.lk.absent.includes(identity)) throw Object.assign(new Error('LiveKit UpdateParticipant: not found'), { status: 404 });
        h.lk.updates.push({ url, key, room, identity, attributes: update.attributes });
    },
}));
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: async (userIds: number[], payload: unknown, transport: unknown) => { h.pushes.push({ userIds, payload, transport }); },
    loadRecipientProfiles: async () => new Map(),
}));
vi.mock('../lib/db', () => {
    const lazy = (name: string) => (...args: never[]) => h.real[name](...args);
    return {
        supabase: { auth: { getUser: async () => ({ data: { user: null }, error: { message: 'no' } }) } },
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        // The token here is a stand-in (verifyToken above), so the session's read is by number: the binding to the member's row
        // is tests/tokenIdentityBinding.test.ts's and tests/tokenIdentityRead.test.ts's.
        getUserById: (id: number, org?: string, deleted?: boolean) => (h.real.getUserById as (...a: unknown[]) => unknown)(id, org, deleted),
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => null,
        findActiveBan: lazy('findActiveBan'),
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        hasFeature: async () => true,
        isGovernmentEnabled: async () => false,
        isModuleOn: lazy('isModuleOn'),
        getOrgFeatures: lazy('getOrgFeatures'),
        isClientCaller: lazy('isClientCaller'),
        commsUnitLeadCovers: lazy('commsUnitLeadCovers'),
        parseMoveTargets: lazy('parseMoveTargets'),
        answerMove: lazy('answerMove'),
        MOVE_ANSWER_UNFIT_WORDS: 'That answer doesn\'t fit this order.',
    };
});

const usersDb = await import('../lib/db/users');
const common = await import('../lib/db/common');
const bans = await import('../lib/db/bans');
const hear = await import('../lib/db/commsHear');
const voiceDb = await import('../lib/db/commsVoice');
Object.assign(h.real, {
    getUserById: usersDb.getUserById, findActiveBan: bans.findActiveBan, isModuleOn: common.isModuleOn,
    getOrgFeatures: common.getOrgFeatures, isClientCaller: common.isClientCaller,
    commsUnitLeadCovers: hear.commsUnitLeadCovers, parseMoveTargets: hear.parseMoveTargets, answerMove: voiceDb.answerMove,
});

const services = await import('../api/services');
const handler = services.default;
const { fullPermissionMap, PROTECTED_PREFIXES, CLIENT_DENIED_NAMESPACES, COMMS_UNIT_LEAD_ACTIONS, COMMS_MANAGER_BOARD_ACTIONS, commsManagerOpensBoard, validatePermissionMap, perUserActionLimiter } = services;
const radio = await import('../lib/radio');
const { opNetIdentityOf } = await import('../lib/db/opGuests');
const limits = await import('../lib/authRateLimit');
const { cache } = await import('../lib/cache');
const { permissionSatisfied } = await import('../lib/permissionImplications');
const { parseCommsBoardRead, parseMoveResults } = await import('../lib/commsVoice');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, OP_LIVE, OP_SECRET, OP_DONE, M, isoIn, seedWorld, seedLease } = W;

const TENANT = (org: string) => ({ type: 'TENANT', organizationId: org, ownerId: 'owner-auth', slug: 'org' });

beforeEach(async () => {
    seedWorld(h.db);
    cache.clear();
    h.audits = [];
    h.pushes = [];
    h.lk.rooms = [];
    h.lk.people = {};
    h.lk.roomsFail = false;
    h.lk.updates = [];
    h.lk.deleted = [];
    h.lk.tokens = [];
    h.lk.tried = [];
    h.lk.absent = [];
    perUserActionLimiter._reset();
    for (const l of [limits.radioTokenLimiter, limits.commsMoveLimiter, limits.commsCallLimiter, limits.commsReachLimiter, limits.voiceListenLimiter, limits.voiceLeaseLimiter]) l._reset();
    await as(M.dispatcher);
});

/** Act as `id` (their org's tenant): the dispatcher resolves the same User the lib code reads. */
async function as(id: number, org: string = ORG): Promise<void> {
    h.ctx = TENANT(org);
    const u = await usersDb.getUserById(id, org);
    h.user = u ? { ...u, auth_user_id: `auth-${id}`, tokensValidFrom: null } : null;
}

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> & { data?: unknown } } = { statusCode: 0, body: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.getHeader = () => undefined;
    return res;
}
async function call(action: string, payload: Record<string, unknown> = {}) {
    const res = mockRes();
    await handler({ method: 'POST', body: { action, payload }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
const rows = (t: string): Row[] => h.db.tables[t] ?? [];
const movesOf = (target: number) => rows('comms_moves').filter(r => r.target_user_id === target);
const noticesOf = (userId: number) => rows('notifications').filter(r => r.user_id === userId);
const leasesOf = (userId: number) => rows('comms_voice_leases').filter(r => r.user_id === userId);

// ── Registration ────────────────────────────────────────────────────────────────────────────────────
describe('the gates', () => {
    const VOICE_SELF = ['radio:auth', 'radio:op_auth', 'radio:lease', 'radio:lease_end', 'radio:set_listen', 'radio:answer_move'];
    const COMMS_MANAGED = [
        'admin:update_radio_config', 'admin:add_radio_channel', 'admin:update_radio_channel', 'admin:delete_radio_channel',
        'comms:create_net', 'comms:update_net', 'comms:reorder_nets', 'comms:delete_net', 'comms:set_net_access',
        'comms:move', 'comms:call_reach', 'comms:call', 'radio:reboot', 'radio:status',
        'starcomms:status', 'starcomms:roster', 'starcomms:operation', 'starcomms:acars', 'starcomms:assign',
    ];

    it('every comms writer, the move, the call and the radio console sit on comms:manage; the board on request:dispatch', () => {
        for (const a of COMMS_MANAGED) expect(fullPermissionMap[a], a).toBe('comms:manage');
        expect(fullPermissionMap['comms:board']).toBe('request:dispatch');
        expect(Object.values(fullPermissionMap)).not.toContain('radio:manage');
    });

    it("the member's own voice actions are any session's, in a PROTECTED namespace a Client may reach", () => {
        for (const a of VOICE_SELF) expect(fullPermissionMap[a], a).toBe('user:manage:self');
        expect(PROTECTED_PREFIXES).toContain('radio:');
        expect(CLIENT_DENIED_NAMESPACES).not.toContain('radio:');
        expect(CLIENT_DENIED_NAMESPACES).toContain('comms:');
        expect(validatePermissionMap()).toEqual({ missing: [], stale: [] });
    });

    it('the unit-lead door names exactly the four lead actions, in both places', () => {
        expect([...COMMS_UNIT_LEAD_ACTIONS].sort()).toEqual(['comms:call', 'comms:call_reach', 'comms:hail', 'comms:move']);
        expect([...hear.COMMS_UNIT_LEAD_ACTIONS].sort()).toEqual([...COMMS_UNIT_LEAD_ACTIONS].sort());
    });

    it('comms:manage with radio:manage as its alias: a comms:manage-only role and a radio:manage-only role both pass every re-mapped gate; admin:access passes none', () => {
        for (const a of COMMS_MANAGED) {
            expect(permissionSatisfied(['comms:manage'], fullPermissionMap[a]), a).toBe(true);
            expect(permissionSatisfied(['radio:manage'], fullPermissionMap[a]), a).toBe(true);
            expect(permissionSatisfied(['admin:access', 'request:dispatch'], fullPermissionMap[a]), a).toBe(false);
        }
        // One direction only: comms:manage is never read as radio:manage.
        expect(permissionSatisfied(['comms:manage'], 'radio:manage')).toBe(false);
    });

    it('a Client — even one whose role drifted to comms:manage — is refused every comms action above the gate', async () => {
        await as(M.driftedClient);
        for (const action of ['comms:board', 'comms:move', 'comms:call', 'comms:call_reach', 'comms:create_net']) {
            const res = await call(action, { targetUserIds: [M.unit20], roomName: 'radio-unit-20', body: 'Regroup.', name: 'x', carrier: 'livekit' });
            expect(res.statusCode, action).toBe(403);
            expect(res.body.message, action).toBe('This area is not available to clients.');
        }
        expect(rows('comms_moves')).toEqual([]);
        expect(rows('comms_net_calls')).toEqual([]);
        expect(h.audits.filter(a => a.event === 'authz.client_namespace.denied')).toHaveLength(5);
    });

    it('through the dispatcher, a comms:manage-only member and a radio:manage-only member both reach the board, the move and the call; admin:access does not', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        for (const who of [M.commsOnly, M.dispatcher]) {
            await as(who);
            expect((await call('comms:board')).body.data, `board ${who}`).toMatchObject({ scope: 'all' });
            const move = await call('comms:move', { targetUserIds: [M.onDuty], roomName: 'radio-dispatch' });
            expect(move.statusCode, `move ${who}`).toBe(200);
            const shout = await call('comms:call', { roomName: 'radio-ops', body: 'All stations, regroup.' });
            expect(shout.statusCode, `call ${who}`).toBe(200);
        }
        await as(M.adminAccess);
        expect((await call('comms:move', { targetUserIds: [M.onDuty], roomName: 'radio-dispatch' })).statusCode).toBe(403);
        expect((await call('comms:call', { roomName: 'radio-ops', body: 'x' })).statusCode).toBe(403);
        expect((await call('comms:board')).body.data).toMatchObject({ scope: 'hear' });
    });
});

// ── The board ───────────────────────────────────────────────────────────────────────────────────────
describe('comms:board — the rows the viewer may see, and LiveKit cut to them', () => {
    beforeEach(() => {
        h.lk.rooms = [
            { name: 'radio-dispatch', numParticipants: 2 },
            { name: 'radio-unit-10', numParticipants: 1 },
            { name: 'radio-req-SR-OPEN01', numParticipants: 1 },
            { name: 'radio-req-SR-OPEN02', numParticipants: 1 },
            { name: 'radio-req-SR-SHUT01', numParticipants: 1 },
            { name: `op-radio-${OP_LIVE}`, numParticipants: 1 },
            { name: `op-radio-${OP_SECRET}`, numParticipants: 1 },
            { name: `op-radio-${OP_DONE}`, numParticipants: 1 },
            { name: 'radio-their-net', numParticipants: 3 },
            { name: 'lobby', numParticipants: 9 },
        ];
        h.lk.people = {
            'radio-dispatch': [{ identity: '1', name: 'Kael', listen: 'talk' }, { identity: '2', name: 'Chen', listen: 'monitor' }],
            'radio-unit-10': [{ identity: '5', name: 'Ada' }],
            'radio-req-SR-OPEN01': [{ identity: '3', name: 'Vessa', listen: 'talk' }],
            'radio-req-SR-OPEN02': [{ identity: '13', name: 'Tam', listen: 'talk' }],
            [`op-radio-${OP_LIVE}`]: [{ identity: '2', name: 'Chen', listen: 'talk' }],
            [`op-radio-${OP_SECRET}`]: [{ identity: '14', name: 'Rho', listen: 'talk' }],
        };
    });
    const board = async () => {
        const res = await call('comms:board');
        expect(res.statusCode).toBe(200);
        const read = parseCommsBoardRead(res.body.data);
        expect(read, 'the landing guard takes the answer whole').not.toBeNull();
        return read!;
    };
    const roomsOf = (read: NonNullable<ReturnType<typeof parseCommsBoardRead>>) => read.nets.map(n => n.room ?? n.key);

    it("a comms manager sees `all`: every usable standing net, every unlinked radio-on unit, the live open requests and the live, active ops they can see", async () => {
        const read = await board();
        expect(read.scope).toBe('all');
        expect(roomsOf(read)).toEqual([
            'radio-dispatch', 'net:c0c0c0c0-0000-4000-8000-000000000002', 'radio-ops',
            'radio-unit-10', 'radio-unit-20',
            'radio-req-SR-OPEN02', 'radio-req-SR-OPEN01',
            `op-radio-${OP_LIVE}`,
        ]);
        expect(read.netsMeta).toMatchObject({ cap: 1000, saturated: false });
        expect(read.nets.find(n => n.room === 'radio-req-SR-OPEN01')).toMatchObject({ clientUserId: M.client, requestId: 'SR-OPEN01', name: 'Request SR-OPEN01', legacyName: 'OPS-OPEN01' });
        expect(read.nets.find(n => n.room === 'radio-unit-10')).toMatchObject({ unitId: 10, name: 'Rescue 1', legacyName: 'SQD-RES', purpose: 'Squad chatter' });
    });

    it('LiveKit is cut to the rows: nothing the viewer was not given as a row is counted or named; listeners are marked', async () => {
        const read = await board();
        if (!read.livekit.configured || read.livekit.source !== 'live') throw new Error('expected a live reading');
        const live = read.livekit.activeChannels.map(r => r.roomName).sort();
        expect(live).toEqual(['op-radio-11111111-1111-4111-8111-111111111111', 'radio-dispatch', 'radio-req-SR-OPEN01', 'radio-req-SR-OPEN02', 'radio-unit-10'].sort());
        expect(read.livekit.activeChannels.find(r => r.roomName === 'radio-dispatch')).toMatchObject({ participants: ['1', '2'], listening: ['2'] });
        // A participant with no mark is listed neither way (never a guess).
        expect(read.livekit.activeChannels.find(r => r.roomName === 'radio-unit-10')).toMatchObject({ participants: ['5'], listening: [] });
        expect(JSON.stringify(read.livekit)).not.toMatch(/Rho|Blackbox|their-net|lobby/);
    });

    it("a dispatcher without comms:manage sees `hear`: the nets they could join, their own unit's, a request only as a party, an op only through its gate; no meta", async () => {
        await as(M.lead);
        const read = await board();
        expect(read.scope).toBe('hear');
        expect(read.netsMeta).toBeNull();
        expect(roomsOf(read)).toEqual(['radio-dispatch', 'net:c0c0c0c0-0000-4000-8000-000000000002', 'radio-ops', 'radio-unit-10', `op-radio-${OP_LIVE}`]);
        if (!read.livekit.configured || read.livekit.source !== 'live') throw new Error('expected a live reading');
        expect(read.livekit.activeChannels.map(r => r.roomName)).not.toContain('radio-req-SR-OPEN01');
    });

    it('an operation\'s room only through the op gate: clearance lets one viewer see Blackbox, and Operations off hides every op', async () => {
        h.db.grants.set(`${ORG}:${M.cleared}`, [...W.DISPATCH]);
        await as(M.cleared);
        expect(roomsOf(await board())).toContain(`op-radio-${OP_SECRET}`);
        h.db.tables.organizations = [{ id: ORG, features: { operations: { enabled: false } } }, { id: OTHER, features: {} }];
        cache.clear();
        await as(M.cleared);
        const read = await board();
        expect(read.nets.filter(n => n.scope === 'operation')).toEqual([]);
    });

    it('LiveKit unavailable: the standing and unit rows are listed with no count, and no request or op net (they are rows only while live)', async () => {
        h.lk.roomsFail = true;
        const read = await board();
        expect(read.livekit).toMatchObject({ configured: true, source: 'unavailable', reason: 'unreachable' });
        expect(read.livekit).not.toHaveProperty('activeChannels');
        expect(read.nets.map(n => n.scope)).toEqual(['standing', 'standing', 'standing', 'unit', 'unit']);
    });

    it('LiveKit not set up: `{ configured: false }`, the rows still listed', async () => {
        h.db.tables.settings = h.db.tables.settings.filter(s => s.key !== 'radioConfig');
        const read = await board();
        expect(read.livekit).toEqual({ configured: false });
        expect(read.nets.length).toBe(5);
    });

    it('needs request:dispatch: a member without it is refused', async () => {
        await as(M.noUnit);
        expect((await call('comms:board')).statusCode).toBe(403);
    });
});

// ── The comms manager's door ──────────────────────────────────────────────────────────
describe('comms:board — a comms manager without request:dispatch, through the manager\'s door', () => {
    // comms:manage (or radio:manage, its alias) and nothing of Dispatch: OPERATE › Comms is their board.
    const managerWithoutDispatch = (id: number, manage: 'comms:manage' | 'radio:manage') => h.db.grants.set(`${ORG}:${id}`, [...W.STAFF, manage]);

    it('the map entry stays request:dispatch; the door names the board alone', () => {
        expect(fullPermissionMap['comms:board']).toBe('request:dispatch');
        expect([...COMMS_MANAGER_BOARD_ACTIONS]).toEqual(['comms:board']);
        // What the board drives is comms:manage's already: no door needed for it.
        for (const a of ['comms:move', 'comms:call', 'comms:call_reach', 'comms:hail', 'starcomms:status', 'starcomms:assign']) expect(fullPermissionMap[a], a).toBe('comms:manage');
    });

    it('reads the whole board (`all`) and moves someone, calls all stations and gets one member\'s attention, on comms:manage or radio:manage alone', async () => {
        h.lk.rooms = [{ name: 'radio-dispatch', numParticipants: 1 }, { name: 'radio-req-SR-OPEN01', numParticipants: 1 }];
        h.lk.people = { 'radio-dispatch': [{ identity: String(M.onDuty), name: 'Chen', listen: 'talk' }] };
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        for (const [who, manage] of [[M.commsOnly, 'comms:manage'], [M.adminAccess, 'radio:manage']] as const) {
            managerWithoutDispatch(who, manage);
            await as(who);
            const board = await call('comms:board');
            expect(board.statusCode, `board ${manage}`).toBe(200);
            const read = parseCommsBoardRead(board.body.data);
            expect(read?.scope, manage).toBe('all');
            expect(read?.nets.map(n => n.room), manage).toContain('radio-req-SR-OPEN01'); // a live request net they are no party to: the manager scope
            const move = await call('comms:move', { targetUserIds: [M.onDuty], roomName: 'radio-dispatch' });
            expect(move.statusCode, `move ${manage}`).toBe(200);
            expect(movesOf(M.onDuty).at(-1)).toMatchObject({ actor_id: who });
            expect((await call('comms:call', { roomName: 'radio-ops', body: 'All stations, regroup.' })).statusCode, `call ${manage}`).toBe(200);
            expect((await call('comms:hail', { targetUserId: M.offDuty, roomName: 'radio-ops' })).statusCode, `hail ${manage}`).toBe(200);
        }
        expect(h.audits.filter(a => a.event === 'authz.permission_denied')).toEqual([]);
    });

    it('opens the board only: a comms manager without Dispatch is still refused what request:dispatch gates', async () => {
        managerWithoutDispatch(M.commsOnly, 'comms:manage');
        await as(M.commsOnly);
        const res = await call('duty:bring_on', { userId: M.offDuty });
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Insufficient permissions');
        expect(await commsManagerOpensBoard(ORG, h.user as never, 'duty:bring_on')).toBe(false);
        expect(await commsManagerOpensBoard(ORG, h.user as never, 'comms:board')).toBe(true);
    });

    it('a Client holding comms:manage by some grant is refused by role id, at the namespace and at the door itself', async () => {
        h.db.grants.set(`${ORG}:${M.driftedClient}`, [...W.CLIENT, 'comms:manage']);
        await as(M.driftedClient);
        const res = await call('comms:board');
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        // The door asks the role id again (it never opens for a Client whatever the namespace list says).
        expect(await commsManagerOpensBoard(ORG, h.user as never, 'comms:board')).toBe(false);
        // A Client role that cannot be placed: the door fails closed for everyone.
        managerWithoutDispatch(M.commsOnly, 'comms:manage');
        await as(M.commsOnly);
        expect(await commsManagerOpensBoard(ORG, h.user as never, 'comms:board')).toBe(true);
        h.db.tables.roles = (h.db.tables.roles ?? []).filter((r) => r.organization_id !== ORG);
        cache.clear();
        expect(await commsManagerOpensBoard(ORG, h.user as never, 'comms:board')).toBe(false);
    });

    it('a member with neither comms:manage nor request:dispatch is refused', async () => {
        await as(M.noUnit);
        const res = await call('comms:board');
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('Insufficient permissions');
        expect(await commsManagerOpensBoard(ORG, h.user as never, 'comms:board')).toBe(false);
    });

    it('a unit lead keeps exactly their unit: no board without Dispatch, their own unit\'s move, never another\'s; with Dispatch the board is `hear`', async () => {
        h.db.grants.set(`${ORG}:${M.lead}`, [...W.STAFF]);
        await as(M.lead);
        expect((await call('comms:board')).statusCode).toBe(403);
        expect((await call('comms:move', { targetUserIds: [M.onDuty], roomName: 'radio-unit-10' })).statusCode).toBe(200);
        expect((await call('comms:move', { targetUserIds: [M.unit20], roomName: 'radio-unit-10' })).statusCode).toBe(403);
        h.db.grants.set(`${ORG}:${M.lead}`, [...W.DISPATCH]);
        await as(M.lead);
        expect(parseCommsBoardRead((await call('comms:board')).body.data)?.scope).toBe('hear');
    });
});

// ── Orders ──────────────────────────────────────────────────────────────────────────────────────────
describe('comms:move — one attributed order, an honest outcome per member', () => {
    it('the outcome matrix: on voice and on duty ⇒ moved; on voice off duty ⇒ asked; not on voice ⇒ invited; the forced actor and org', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        seedLease(h.db, M.offDuty, ORG, { monitors: ['radio-ops'] });
        const res = await call('comms:move', { userId: 999, organizationId: OTHER, targetUserIds: [M.onDuty, M.offDuty, M.unit20], roomName: 'radio-dispatch', reason: '  Need you on   dispatch ' });
        expect(res.statusCode).toBe(200);
        const results = parseMoveResults(res.body.data);
        expect(results?.map(r => [r.targetUserId, r.outcome])).toEqual([[M.onDuty, 'moved'], [M.offDuty, 'asked'], [M.unit20, 'invited']]);
        const [moved] = movesOf(M.onDuty);
        expect(moved).toMatchObject({ organization_id: ORG, actor_id: M.dispatcher, room: 'radio-dispatch', net_name: 'Dispatch', from_room: 'radio-ops', reason: 'Need you on dispatch', state: 'open', outcome: 'moved' });
        expect(movesOf(M.offDuty)[0]).toMatchObject({ outcome: 'asked', from_room: null });
        // One order: the three rows share a batch.
        expect(new Set(rows('comms_moves').map(r => r.batch_id)).size).toBe(1);
        // The clocks: a move 2 minutes, an ask 10, an invite 30.
        const life = (r: Row) => Date.parse(String(r.expires_at)) - Date.parse(String(r.created_at));
        expect([life(movesOf(M.onDuty)[0]), life(movesOf(M.offDuty)[0]), life(movesOf(M.unit20)[0])]).toEqual([120_000, 600_000, 1_800_000]);
        expect(h.audits.find(a => a.event === 'comms.move')).toMatchObject({ organizationId: ORG, actorUserId: M.dispatcher, targetUserIds: [M.onDuty, M.offDuty, M.unit20] });
    });

    it('the bell rows: generic words, link `radio`, ops_duty; an ask is owed work; only an invite pushes', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        await call('comms:move', { targetUserIds: [M.onDuty, M.offDuty, M.unit20], roomName: 'radio-dispatch' });
        const n = (id: number) => noticesOf(id)[0];
        expect(n(M.onDuty)).toMatchObject({ kind: 'fyi', category: 'ops_duty', source: 'comms_move', title: 'You were moved to Dispatch', body: 'Open the radio to see it.', link: 'radio' });
        expect(n(M.offDuty)).toMatchObject({ kind: 'action', source: 'comms_move', source_id: movesOf(M.offDuty)[0].id, title: 'You\'re asked to join Dispatch', body: 'Answer it in the radio.' });
        expect(n(M.unit20)).toMatchObject({ kind: 'fyi', title: 'You\'re invited to Dispatch', body: 'Open the radio to join.' });
        expect(h.pushes.map(p => p.userIds)).toEqual([[M.unit20]]);
        expect(h.pushes[0].transport).toMatchObject({ ttlSeconds: 1800 });
        expect(h.pushes[0].payload).toMatchObject({ tag: `comms-move-${movesOf(M.unit20)[0].id}` });
        // The bell never names the actor (the dock's card does, read when shown).
        expect(JSON.stringify(rows('notifications'))).not.toContain('Kael');
    });

    it("duty mode off: nobody is on duty, so a member on voice is asked, never moved", async () => {
        h.db.tables.settings = h.db.tables.settings.map(s => (s.key === 'brandingConfig' ? { ...s, value: { dutyMode: 'off' } } : s));
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' });
        const res = await call('comms:move', { targetUserIds: [M.onDuty], roomName: 'radio-dispatch' });
        expect(parseMoveResults(res.body.data)?.[0]).toMatchObject({ outcome: 'asked' });
    });

    it('a lapsed lease or an ended shift is not "on voice" / "on duty"', async () => {
        seedLease(h.db, M.onDuty, ORG, { talk: 'radio-ops' }, -1_000);
        h.db.tables.duty_shifts = [{ id: 'd1', organization_id: ORG, user_id: M.offDuty, ended_at: null, ends_at: isoIn(-1_000) }];
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        const res = await call('comms:move', { targetUserIds: [M.onDuty, M.offDuty], roomName: 'radio-dispatch' });
        expect(parseMoveResults(res.body.data)?.map(r => r.outcome)).toEqual(['invited', 'asked']);
    });

    it('a refusal is ONE sentence for every reason, per member, and writes nothing for them', async () => {
        const res = await call('comms:move', {
            targetUserIds: [M.removed, M.banned, M.otherMember, M.client, M.dispatcher, 777, M.onDuty],
            roomName: 'radio-unit-10',
        });
        // The client can't hear a unit net; the removed, banned, foreign, missing members and the actor themself
        // are refused the same way; the member of unit 10 is ordered.
        const results = parseMoveResults(res.body.data)!;
        expect(results.filter(r => r.outcome === 'refused').map(r => r.targetUserId)).toEqual([M.removed, M.banned, M.otherMember, M.client, M.dispatcher, 777]);
        expect(results.every(r => Object.keys(r).length === (r.outcome === 'refused' ? 2 : 4))).toBe(true);
        expect(rows('comms_moves').map(r => r.target_user_id)).toEqual([M.onDuty]);
    });

    it("a member who could not join the net is refused: a non-party onto a request's net, a member onto another unit's, anyone onto a closed request's", async () => {
        for (const [target, room] of [[M.unit20, 'radio-req-SR-OPEN01'], [M.unit20, 'radio-unit-10'], [M.client, 'radio-req-SR-SHUT01'], [M.onDuty, 'radio-unit-30']] as const) {
            const res = await call('comms:move', { targetUserIds: [target], roomName: room });
            expect(parseMoveResults(res.body.data), `${target} → ${room}`).toEqual([{ targetUserId: target, outcome: 'refused' }]);
        }
        expect(rows('comms_moves')).toEqual([]);
        expect(rows('notifications')).toEqual([]);
    });

    it('a Client is ordered onto their own open request\'s net (the floor as the member)', async () => {
        const res = await call('comms:move', { targetUserIds: [M.client], roomName: 'radio-req-SR-OPEN01' });
        expect(parseMoveResults(res.body.data)?.[0]).toMatchObject({ targetUserId: M.client, outcome: 'invited' });
    });

    it("an operation's net is refused for the whole order, and a room no minter makes too: 409, nothing written", async () => {
        for (const roomName of [`op-radio-${OP_LIVE}`, 'radio-unit-010', 'lobby']) {
            const res = await call('comms:move', { targetUserIds: [M.onDuty], roomName });
            expect(res.statusCode, roomName).toBe(409);
            expect(res.body).toMatchObject({ code: 'MOVE_REFUSED' });
        }
        expect((await call('comms:move', { targetUserIds: [M.onDuty], roomName: `op-radio-${OP_LIVE}` })).body.message).toBe(radio.MOVE_OP_NET_WORDS);
        expect(rows('comms_moves')).toEqual([]);
    });

    it('the order\'s shape: 1–25 distinct members, one form or the other, a reason by the EAM composer\'s rule — a 400 in words, nothing written', async () => {
        const many = Array.from({ length: 26 }, (_, i) => i + 100);
        for (const payload of [
            { targetUserIds: [], roomName: 'radio-dispatch' },
            { targetUserIds: many, roomName: 'radio-dispatch' },
            { targetUserIds: [2, 2], roomName: 'radio-dispatch' },
            { targetUserIds: [2], targetUserId: 2, roomName: 'radio-dispatch' },
            { targetUserIds: ['2'], roomName: 'radio-dispatch' },
            { targetUserIds: [2], roomName: 'radio-dispatch', reason: 'x'.repeat(141) },
            { targetUserIds: [2], roomName: 'radio-dispatch', reason: 'a\u0007b' },
        ]) {
            const res = await call('comms:move', payload);
            expect(res.statusCode, JSON.stringify(payload).slice(0, 80)).toBe(400);
        }
        expect(rows('comms_moves')).toEqual([]);
    });

    it("A stale 16.0 tab's single targetUserId", async () => {
        const ok = await call('comms:move', { targetUserId: M.onDuty, roomName: 'radio-dispatch' });
        expect(ok.statusCode).toBe(200);
        const refused = await call('comms:move', { targetUserId: M.client, roomName: 'radio-dispatch' });
        expect(refused.statusCode).toBe(409);
        expect(refused.body).toMatchObject({ code: 'MOVE_REFUSED', message: radio.MOVE_REFUSED_WORDS });
        expect(movesOf(M.client)).toEqual([]);
    });

    it('a newer order withdraws the older open one for the same member, and the withdrawn ask leaves the inbox', async () => {
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        await call('comms:move', { targetUserIds: [M.offDuty], roomName: 'radio-dispatch' });
        const [first] = movesOf(M.offDuty);
        expect(first).toMatchObject({ outcome: 'asked', state: 'open' });
        await new Promise(r => setTimeout(r, 5));
        await call('comms:move', { targetUserIds: [M.offDuty], roomName: 'radio-ops' });
        const [older, newer] = movesOf(M.offDuty);
        expect(older).toMatchObject({ id: first.id, state: 'withdrawn' });
        expect(older.answered_at).not.toBeNull();
        expect(newer).toMatchObject({ state: 'open', room: 'radio-ops' });
        const ask = noticesOf(M.offDuty).find(n => n.source_id === first.id);
        expect(ask).toMatchObject({ kind: 'action', resolved_by: 'system:withdrawn' });
        expect(ask?.resolved_at).not.toBeNull();
    });
});

describe('comms:move — a unit lead moves their own unit, never another, never as a Client', () => {
    it("a lead without comms:manage orders their own unit's members", async () => {
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        await as(M.lead);
        const res = await call('comms:move', { targetUserIds: [M.offDuty, M.onDuty], roomName: 'radio-unit-10' });
        expect(res.statusCode).toBe(200);
        expect(parseMoveResults(res.body.data)?.map(r => r.outcome)).toEqual(['asked', 'invited']);
        expect(movesOf(M.offDuty)[0]).toMatchObject({ actor_id: M.lead });
    });

    it("anyone outside the units they lead closes the door: 403, nothing read past it, nothing written", async () => {
        await as(M.lead);
        for (const targets of [[M.unit20], [M.offDuty, M.unit20], [M.noUnit], [M.otherMember], [M.removed]]) {
            const res = await call('comms:move', { targetUserIds: targets, roomName: 'radio-unit-10' });
            expect(res.statusCode, String(targets)).toBe(403);
            expect(res.body.message).toBe('Insufficient permissions');
        }
        expect(rows('comms_moves')).toEqual([]);
    });

    it('the handler re-checks: called past the door, a lead naming a member of another unit is refused in words', async () => {
        await expect(radio.moveMembers(ORG, M.lead, { targetUserIds: [M.unit20], roomName: 'radio-unit-20', reason: null }))
            .rejects.toThrow(radio.MOVE_NOT_YOUR_UNIT_WORDS);
        expect(rows('comms_moves')).toEqual([]);
    });

    it('a lead may only order people onto a net THEY could join (a request they are no party to)', async () => {
        await as(M.lead);
        const res = await call('comms:move', { targetUserIds: [M.onDuty], roomName: 'radio-req-SR-OPEN01' });
        expect(res.statusCode).toBe(500);
        expect(res.body.message).toBe(radio.MOVE_ACTOR_CANNOT_HEAR_WORDS);
        expect(rows('comms_moves')).toEqual([]);
    });

    it("a Client who leads a unit is refused above the gate, and the handler refuses one called directly", async () => {
        await as(M.driftedClient);
        expect((await call('comms:move', { targetUserIds: [M.unit20], roomName: 'radio-unit-20' })).statusCode).toBe(403);
        await expect(radio.moveMembers(ORG, M.driftedClient, { targetUserIds: [M.unit20], roomName: 'radio-unit-20', reason: null }))
            .rejects.toThrow(radio.MOVE_NOT_AUTHORIZED_WORDS);
        expect(rows('comms_moves')).toEqual([]);
    });

    it('a member who leads nothing is refused at the door and in the handler', async () => {
        await as(M.noUnit);
        expect((await call('comms:move', { targetUserIds: [M.offDuty], roomName: 'radio-unit-10' })).statusCode).toBe(403);
        await expect(radio.moveMembers(ORG, M.noUnit, { targetUserIds: [M.offDuty], roomName: 'radio-unit-10', reason: null }))
            .rejects.toThrow(radio.MOVE_NOT_AUTHORIZED_WORDS);
    });
});

// ── Answers ─────────────────────────────────────────────────────────────────────────────────────────
describe('radio:answer_move — the member answers THEIR OWN open, unexpired order', () => {
    async function ask(target: number): Promise<string> {
        seedLease(h.db, target, ORG, { talk: 'radio-ops' });
        await as(M.dispatcher);
        await call('comms:move', { targetUserIds: [target], roomName: 'radio-dispatch' });
        return String(movesOf(target)[0].id);
    }

    it('accepting an ask closes it and resolves its bell row in their inbox (the resolve pair)', async () => {
        const id = await ask(M.offDuty);
        await as(M.offDuty);
        const res = await call('radio:answer_move', { moveId: id, answer: 'accept', userId: M.onDuty });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toEqual({ state: 'accepted' });
        expect(movesOf(M.offDuty)[0]).toMatchObject({ state: 'accepted' });
        expect(noticesOf(M.offDuty)[0]).toMatchObject({ kind: 'action', resolved_by: `user:${M.offDuty}` });
    });

    it("another member cannot answer it — not even by naming the target — and it stays open", async () => {
        const id = await ask(M.offDuty);
        for (const who of [M.onDuty, M.dispatcher]) {
            await as(who);
            const res = await call('radio:answer_move', { moveId: id, answer: 'decline', userId: M.offDuty, targetUserId: M.offDuty });
            expect(res.statusCode, String(who)).toBe(404);
            expect(res.body).toMatchObject({ code: 'MOVE_GONE', message: voiceDb.MOVE_GONE_WORDS });
        }
        expect(movesOf(M.offDuty)[0]).toMatchObject({ state: 'open' });
        expect(noticesOf(M.offDuty)[0].resolved_at).toBeNull();
    });

    it('another org\'s member with the same id is the same refusal', async () => {
        const id = await ask(M.offDuty);
        await as(M.otherMember, OTHER);
        expect((await call('radio:answer_move', { moveId: id, answer: 'accept' })).statusCode).toBe(404);
        expect(movesOf(M.offDuty)[0]).toMatchObject({ state: 'open' });
    });

    it('only while open: a second answer is refused; only while unexpired: a lapsed one is refused', async () => {
        const id = await ask(M.offDuty);
        await as(M.offDuty);
        expect((await call('radio:answer_move', { moveId: id, answer: 'decline' })).body.data).toEqual({ state: 'declined' });
        expect((await call('radio:answer_move', { moveId: id, answer: 'accept' })).statusCode).toBe(404);
        const id2 = await ask(M.unit20);
        movesOf(M.unit20)[0].expires_at = isoIn(-1);
        await as(M.unit20);
        expect((await call('radio:answer_move', { moveId: id2, answer: 'accept' })).statusCode).toBe(404);
        expect(movesOf(M.unit20)[0]).toMatchObject({ state: 'open' });
    });

    it('the answer must fit: an ask is never undone, a move never declined (016) — refused, nothing written', async () => {
        const id = await ask(M.offDuty);
        await as(M.offDuty);
        const res = await call('radio:answer_move', { moveId: id, answer: 'undo' });
        expect(res.statusCode).toBe(500);
        expect(res.body.message).toBe(voiceDb.MOVE_ANSWER_UNFIT_WORDS);
        expect(movesOf(M.offDuty)[0]).toMatchObject({ state: 'open' });
        // A moved member may undo theirs.
        const moved = await ask(M.onDuty);
        await as(M.onDuty);
        expect((await call('radio:answer_move', { moveId: moved, answer: 'undo' })).body.data).toEqual({ state: 'undone' });
    });

    it('a malformed answer is a 400 with words', async () => {
        await as(M.offDuty);
        for (const payload of [{ moveId: 'nope', answer: 'accept' }, { moveId: '0f0f0f0f-0000-4000-8000-000000000001', answer: 'maybe' }]) {
            expect((await call('radio:answer_move', payload)).statusCode).toBe(400);
        }
    });

    it('accepting an order onto a net the member has lost since is the one refusal, nothing written', async () => {
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        await as(M.dispatcher);
        await call('comms:move', { targetUserIds: [M.offDuty], roomName: 'radio-unit-10' });
        const id = String(movesOf(M.offDuty)[0].id);
        expect(movesOf(M.offDuty)[0]).toMatchObject({ state: 'open', room: 'radio-unit-10' });
        // Moved to another unit after the order: unit 10's net is no longer theirs.
        const row = rows('users').find(r => r.id === M.offDuty) as Row;
        row.unit_id = 20;
        cache.clear();
        await as(M.offDuty);
        const res = await call('radio:answer_move', { moveId: id, answer: 'accept' });
        expect([res.statusCode, res.body.code, res.body.message]).toEqual([404, 'MOVE_GONE', voiceDb.MOVE_GONE_WORDS]);
        expect(movesOf(M.offDuty)[0]).toMatchObject({ state: 'open' });
        // Back in unit 10 the same order is accepted.
        row.unit_id = 10;
        cache.clear();
        expect((await call('radio:answer_move', { moveId: id, answer: 'accept' })).body.data).toEqual({ state: 'accepted' });
    });

    it("a race: the sweep (or another tab) got there first — the claim finds nothing open, so the answer is refused", async () => {
        const id = await ask(M.offDuty);
        const raced = await voiceDb.answerMove(ORG, M.offDuty, id, 'accept');
        expect(raced).toEqual({ state: 'accepted' });
        await expect(voiceDb.answerMove(ORG, M.offDuty, id, 'decline')).rejects.toMatchObject({ clientCode: 'MOVE_GONE' });
    });
});

// ── Calls ───────────────────────────────────────────────────────────────────────────────────────────
describe('comms:call — all stations on one net, this org only, never the sender', () => {
    beforeEach(() => {
        seedLease(h.db, M.dispatcher, ORG, { talk: 'radio-dispatch' });
        seedLease(h.db, M.onDuty, ORG, { monitors: ['radio-dispatch'] });
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-dispatch' });
        seedLease(h.db, M.unit20, ORG, { talk: 'radio-dispatch' }, -5_000);   // lapsed
        seedLease(h.db, M.otherMember, OTHER, { talk: 'radio-dispatch' });     // the other org's own dispatch
    });

    it('the reach is the members of THIS org on the net now (talking or listening), the sender left out', async () => {
        const res = await call('comms:call_reach', { roomName: 'radio-dispatch' });
        expect(res.body.data).toEqual({ onNet: 2 });
    });

    it('a call pins on the net for two hours, reaches exactly them, frozen, and tells them in a generic bell row', async () => {
        const res = await call('comms:call', { roomName: 'radio-dispatch', body: '  All stations,   hold position. ' });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject({ reached: 2 });
        const [pinned] = rows('comms_net_calls');
        expect(pinned).toMatchObject({ organization_id: ORG, room: 'radio-dispatch', net_name: 'Dispatch', sender_id: M.dispatcher, body: 'All stations, hold position.', reached: 2 });
        expect(Date.parse(String(pinned.expires_at)) - Date.parse(String(pinned.created_at))).toBe(7_200_000);
        expect(rows('notifications').map(n => n.user_id).sort()).toEqual([M.onDuty, M.offDuty].sort());
        expect(rows('notifications')[0]).toMatchObject({ kind: 'fyi', category: 'ops_duty', source: 'comms_call', title: 'All stations on Dispatch', body: 'Open the radio to read it.', link: 'radio' });
        expect(h.pushes).toEqual([]);
        expect(JSON.stringify(rows('notifications'))).not.toContain('hold position');
    });

    it('another org is never reached, and a call from there never reaches us', async () => {
        await call('comms:call', { roomName: 'radio-dispatch', body: 'Ours.' });
        expect(noticesOf(M.otherMember)).toEqual([]);
        await as(M.otherDispatcher, OTHER);
        const theirs = await call('comms:call', { roomName: 'radio-dispatch', body: 'Theirs.' });
        expect(theirs.body.data).toMatchObject({ reached: 1 });
        expect(rows('notifications').filter(n => n.organization_id === OTHER).map(n => n.user_id)).toEqual([M.otherMember]);
    });

    it('the body is the EAM composer\'s rule: refused past 140 whole, a hidden character refused — a 400, nothing pinned', async () => {
        for (const body of ['x'.repeat(141), 'Hold\u0007 now', '   ']) {
            expect((await call('comms:call', { roomName: 'radio-dispatch', body })).statusCode).toBe(400);
        }
        expect(rows('comms_net_calls')).toEqual([]);
    });

    it("a unit lead calls their own unit's net, and no other", async () => {
        seedLease(h.db, M.offDuty, ORG, { monitors: ['radio-unit-10'] });
        await as(M.lead);
        expect((await call('comms:call', { roomName: 'radio-unit-10', body: 'Squad, regroup.' })).statusCode).toBe(200);
        expect((await call('comms:call_reach', { roomName: 'radio-unit-10' })).body.data).toEqual({ onNet: 1 });
        for (const roomName of ['radio-unit-20', 'radio-dispatch']) {
            expect((await call('comms:call', { roomName, body: 'x' })).statusCode, roomName).toBe(403);
            expect((await call('comms:call_reach', { roomName })).statusCode, roomName).toBe(403);
        }
        await expect(radio.callNet(ORG, M.lead, 'radio-unit-20', 'x')).rejects.toThrow(radio.CALL_NOT_AUTHORIZED_WORDS);
        // Past the door, the handler refuses a net the lead can hear but does not lead (a standing net).
        await expect(radio.callNet(ORG, M.lead, 'radio-dispatch', 'x')).rejects.toThrow(radio.CALL_NOT_AUTHORIZED_WORDS);
        await expect(radio.callReach(ORG, M.lead, 'radio-dispatch')).rejects.toThrow(radio.CALL_NOT_AUTHORIZED_WORDS);
        expect(rows('comms_net_calls').map(c => c.room)).toEqual(['radio-unit-10']);
    });

    it('a manager may call only a net they could join: a closed request\'s or a missing channel\'s is refused', async () => {
        for (const roomName of ['radio-req-SR-SHUT01', 'radio-nowhere']) {
            const res = await call('comms:call', { roomName, body: 'x' });
            expect(res.statusCode, roomName).toBe(500);
            expect(res.body.message).toBe(radio.CALL_NOT_AUTHORIZED_WORDS);
        }
        expect(rows('comms_net_calls')).toEqual([]);
    });
});

// ── Leases ──────────────────────────────────────────────────────────────────────────────────────────
describe('radio:lease — the dock reports its set; the server authorises it as the caller', () => {
    it('a changed set is authorised room by room and replaces the rows; the talk room is written through with NO realtime signal', async () => {
        await as(M.onDuty);
        const res = await call('radio:lease', { talk: 'radio-unit-10', monitors: ['radio-dispatch', 'radio-req-SR-OPEN01'], userId: M.dispatcher });
        expect(res.statusCode).toBe(200);
        expect(leasesOf(M.onDuty).map(r => [r.room, r.listen]).sort()).toEqual([['radio-dispatch', 'monitor'], ['radio-req-SR-OPEN01', 'monitor'], ['radio-unit-10', 'talk']]);
        expect(leasesOf(M.dispatcher)).toEqual([]);
        expect(rows('users').find(u => u.id === M.onDuty)?.voice_channel_name).toBe('radio-unit-10');
        expect(h.db.emits.filter(e => e.event === 'user_update')).toEqual([]);
        expect(Date.parse(String(leasesOf(M.onDuty)[0].expires_at)) - Date.now()).toBeGreaterThan(70_000);
    });

    it('refuses a room the caller cannot hear — and writes nothing', async () => {
        await as(M.onDuty);
        await call('radio:lease', { talk: 'radio-unit-10', monitors: [] });
        for (const set of [
            { talk: 'radio-unit-20', monitors: [] },
            { talk: 'radio-unit-10', monitors: ['radio-req-SR-OPEN02'] },
            { talk: 'radio-unit-10', monitors: ['radio-req-SR-SHUT01'] },
        ]) {
            const res = await call('radio:lease', set);
            // A net refusal is plain words with 403, never the bare denial's 500.
            expect(res.statusCode, JSON.stringify(set)).toBe(403);
        }
        expect(leasesOf(M.onDuty).map(r => r.room)).toEqual(['radio-unit-10']);
    });

    it('an operation\'s net it refuses: nothing written, and the answer names it (no list corrects an op net), the same for one that does not exist', async () => {
        await as(M.onDuty);
        await call('radio:lease', { talk: 'radio-unit-10', monitors: [] });
        for (const op of [OP_SECRET, '99999999-9999-4999-8999-999999999999']) {
            const room = `op-radio-${op}`;
            const res = await call('radio:lease', { talk: 'radio-unit-10', monitors: [room] });
            expect(res.statusCode, room).toBe(200);
            expect(res.body.data, room).toEqual({ expiresAt: expect.any(String), lost: [room] });
            expect(leasesOf(M.onDuty).map(r => r.room), room).toEqual(['radio-unit-10']);
        }
    });

    it('a Client may lease only their own open request\'s net', async () => {
        await as(M.client);
        expect((await call('radio:lease', { talk: 'radio-req-SR-OPEN01', monitors: [] })).statusCode).toBe(200);
        expect((await call('radio:lease', { talk: 'radio-dispatch', monitors: [] })).statusCode).toBe(403);
        expect(leasesOf(M.client).map(r => r.room)).toEqual(['radio-req-SR-OPEN01']);
    });

    it('holds one talk net and three listening at most, each a net MyRSI makes, none twice: anything else is a 400', async () => {
        await as(M.dispatcher);
        for (const set of [
            { talk: 'radio-dispatch', monitors: ['radio-ops', 'radio-unit-10', 'radio-unit-20', 'radio-req-SR-OPEN01'] },
            { talk: 'radio-dispatch', monitors: ['radio-dispatch'] },
            { talk: 'radio-dispatch', monitors: ['radio-ops', 'radio-ops'] },
            { talk: ['radio-dispatch', 'radio-ops'], monitors: [] },
            { talk: 'radio-unit-010', monitors: [] },
            { talk: 'radio-dispatch' },
        ]) {
            expect((await call('radio:lease', set)).statusCode, JSON.stringify(set)).toBe(400);
        }
        expect(leasesOf(M.dispatcher)).toEqual([]);
        expect((await call('radio:lease', { talk: 'radio-dispatch', monitors: ['radio-ops', 'radio-unit-10', 'radio-unit-20'] })).statusCode).toBe(200);
        expect(leasesOf(M.dispatcher)).toHaveLength(4);
    });

    it('the same set again is a renewal that re-checks: one UPDATE of the expiry, the floor asked each time, and a loss named', async () => {
        await as(M.onDuty);
        await call('radio:lease', { talk: 'radio-unit-10', monitors: ['radio-dispatch'] });
        const before = h.db.calls.length;
        const held = await call('radio:lease', { talk: 'radio-unit-10', monitors: ['radio-dispatch'] });
        expect(held.statusCode).toBe(200);
        expect(held.body.data).not.toHaveProperty('lost');
        const since = h.db.calls.slice(before);
        expect(since.some(c => c.table === 'units')).toBe(true);
        expect(since.some(c => c.table === 'radio_channels')).toBe(true);
        expect(since.filter(c => c.table === 'comms_voice_leases' && c.verb !== 'select').map(c => c.verb)).toEqual(['update']);
        // The floor now refuses unit 10 (moved out of it): the renewal says so, and the standing net renews.
        h.db.tables.users.find(u => u.id === M.onDuty)!.unit_id = 20;
        const res = await call('radio:lease', { talk: 'radio-unit-10', monitors: ['radio-dispatch'] });
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toMatchObject({ lost: ['radio-unit-10'] });
        // A changed set is authorised again, and refused whole.
        expect((await call('radio:lease', { talk: 'radio-unit-10', monitors: [] })).statusCode).toBe(403);
    });

    it('radio:lease_end ends it (the beacon), clears the write-through, signals nobody, and is idempotent', async () => {
        await as(M.onDuty);
        await call('radio:lease', { talk: 'radio-unit-10', monitors: [] });
        expect((await call('radio:lease_end', {})).statusCode).toBe(200);
        expect((await call('radio:lease_end', {})).statusCode).toBe(200);
        expect(leasesOf(M.onDuty)).toEqual([]);
        expect(rows('users').find(u => u.id === M.onDuty)?.voice_channel_name).toBeNull();
        expect(h.db.emits.filter(e => e.event === 'user_update')).toEqual([]);
    });

    it("an operation's net rides the lease through the op gate, and is never written through as the talk room", async () => {
        await as(M.onDuty);
        expect((await call('radio:lease', { talk: `op-radio-${OP_LIVE}`, monitors: ['radio-unit-10'] })).statusCode).toBe(200);
        expect(rows('users').find(u => u.id === M.onDuty)?.voice_channel_name).toBeNull();
        const closed = await call('radio:lease', { talk: `op-radio-${OP_DONE}`, monitors: [] });
        expect(closed.body.data).toMatchObject({ lost: [`op-radio-${OP_DONE}`] });
    });
});

// ── The listening mark ──────────────────────────────────────────────────────────────────────────────
describe('radio:set_listen — the caller\'s own identity, on the room\'s own LiveKit', () => {
    it('marks the CALLER, whatever identity the payload names', async () => {
        await as(M.onDuty);
        const res = await call('radio:set_listen', { roomName: 'radio-unit-10', listen: 'monitor', userId: M.dispatcher, identity: '1', targetUserId: 1 });
        expect(res.statusCode).toBe(200);
        expect(h.lk.updates).toEqual([{ url: 'wss://livekit.example', key: 'org-key', room: 'radio-unit-10', identity: String(M.onDuty), attributes: { 'myrsi.listen': 'monitor' } }]);
    });

    it('refuses a room the caller cannot hear — LiveKit is never asked', async () => {
        await as(M.onDuty);
        for (const roomName of ['radio-unit-20', `op-radio-${OP_SECRET}`, 'radio-req-SR-OPEN02']) {
            expect((await call('radio:set_listen', { roomName, listen: 'talk' })).statusCode, roomName).toBe(403);
        }
        expect(h.lk.updates).toEqual([]);
    });

    it("an operation's net is changed on the HOST org's LiveKit, for an allied caller too", async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        await as(M.otherMember, OTHER);
        const res = await call('radio:set_listen', { roomName: `op-radio-${OP_LIVE}`, listen: 'talk' });
        expect(res.statusCode).toBe(200);
        // A shared net knows the caller by the identity they were minted under, never their user id.
        expect(h.lk.updates).toEqual([{ url: 'wss://livekit.example', key: 'org-key', room: `op-radio-${OP_LIVE}`, identity: opNetIdentityOf(OP_LIVE, M.otherMember), attributes: { 'myrsi.listen': 'talk' } }]);
    });

    // Verify fix (MEDIUM): a host member's token minted before the net's "shared" answer changed (an ally invited while
    // live, or removed, or declining; only an accept closes the room) carries the other identity. Their mark still lands.
    it('a host member minted before an ally was invited (their user id in the room): the mark lands on that identity', async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: false }];
        h.lk.absent = [opNetIdentityOf(OP_LIVE, M.onDuty)];
        await as(M.onDuty);
        const res = await call('radio:set_listen', { roomName: `op-radio-${OP_LIVE}`, listen: 'monitor' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.lk.updates.map((u) => u.identity)).toEqual([String(M.onDuty)]);
    });

    it('a host member minted while an ally was on the net, after it left: the mark lands on the shared identity', async () => {
        h.lk.absent = [String(M.onDuty)];
        await as(M.onDuty);
        const res = await call('radio:set_listen', { roomName: `op-radio-${OP_LIVE}`, listen: 'talk' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(h.lk.updates.map((u) => u.identity)).toEqual([opNetIdentityOf(OP_LIVE, M.onDuty)]);
    });

    it('an allied caller is only ever asked for under the shared identity; not in the room is the not-on-net words', async () => {
        h.db.tables.operation_allied_orgs = [{ id: 1, operation_id: OP_LIVE, organization_id: OTHER, accepted: true }];
        h.lk.absent = [opNetIdentityOf(OP_LIVE, M.otherMember)];
        await as(M.otherMember, OTHER);
        const res = await call('radio:set_listen', { roomName: `op-radio-${OP_LIVE}`, listen: 'talk' });
        expect(res.body.message).toBe(radio.NOT_ON_NET_WORDS);
        expect(h.lk.tried).toEqual([opNetIdentityOf(OP_LIVE, M.otherMember)]);
    });

    it('a host member in neither identity is told they are not on the net', async () => {
        h.lk.absent = [String(M.onDuty), opNetIdentityOf(OP_LIVE, M.onDuty)];
        await as(M.onDuty);
        const res = await call('radio:set_listen', { roomName: `op-radio-${OP_LIVE}`, listen: 'talk' });
        expect(res.body.message).toBe(radio.NOT_ON_NET_WORDS);
        expect(h.lk.updates).toEqual([]);
    });

    it('a malformed mark or room is a 400', async () => {
        await as(M.onDuty);
        expect((await call('radio:set_listen', { roomName: 'radio-unit-10', listen: 'hidden' })).statusCode).toBe(400);
        expect((await call('radio:set_listen', { roomName: 'lobby', listen: 'talk' })).statusCode).toBe(400);
    });
});

// ── The token ───────────────────────────────────────────────────────────────────────────────────────
describe('radio:auth / radio:op_auth carry the listening mark the SERVER sets', () => {
    it('talk by default, monitor when asked; anything else is a 400 and mints nothing', async () => {
        await as(M.onDuty);
        await call('radio:auth', { roomName: 'radio-unit-10' });
        await call('radio:auth', { roomName: 'radio-unit-10', listen: 'monitor' });
        await call('radio:op_auth', { operationId: OP_LIVE.toUpperCase(), listen: 'monitor' });
        // The granted room is the org's tagged name on LiveKit (lib/livekitRoomName.ts).
        expect(h.lk.tokens.map(t => [t.room, t.attributes])).toEqual([
            [liveKitRoomName(ORG, 'radio-unit-10'), { 'myrsi.listen': 'talk' }],
            [liveKitRoomName(ORG, 'radio-unit-10'), { 'myrsi.listen': 'monitor' }],
            // One operation, one room: an upper-case id is the room Postgres spells.
            [liveKitRoomName(ORG, `op-radio-${OP_LIVE}`), { 'myrsi.listen': 'monitor' }],
        ]);
        expect((await call('radio:auth', { roomName: 'radio-unit-10', listen: 'hidden' })).statusCode).toBe(400);
        expect(h.lk.tokens).toHaveLength(3);
    });

    it('the daily budget names its limit and when it comes back', () => {
        expect(radio.radioBudgetWords(23 * 3600 + 1)).toBe("You've joined nets 200 times today. You can join again in 24 hours.");
        expect(radio.radioBudgetWords(60)).toBe("You've joined nets 200 times today. You can join again in 1 hour.");
    });
});

// ── Drop everyone ───────────────────────────────────────────────────────────────────────────────────
describe('radio:reboot — one audit line, ids and the count only', () => {
    it('writes comms.drop_everyone', async () => {
        h.lk.rooms = [{ name: 'radio-dispatch', numParticipants: 2 }];
        const res = await call('radio:reboot', {});
        expect(res.statusCode).toBe(200);
        expect(h.audits.filter(a => a.event === 'comms.drop_everyone')).toEqual([
            expect.objectContaining({ organizationId: ORG, actorUserId: M.dispatcher, rooms: 1 }),
        ]);
    });

    it('deletes only the rooms that are this org\'s nets: another org\'s room and a room MyRSI never made are left alone', async () => {
        h.lk.rooms = [
            { name: 'radio-dispatch', numParticipants: 2 },
            { name: 'radio-unit-10', numParticipants: 1 },
            { name: 'radio-req-SR-THEIRS', numParticipants: 1 },
            { name: 'radio-unit-999', numParticipants: 1 },
            { name: 'someone-elses-room', numParticipants: 3 },
        ];
        const res = await call('radio:reboot', {});
        expect(res.statusCode).toBe(200);
        expect([...h.lk.deleted].sort()).toEqual(['radio-dispatch', 'radio-unit-10']);
        expect(h.audits.filter(a => a.event === 'comms.drop_everyone')).toEqual([
            expect.objectContaining({ organizationId: ORG, rooms: 2 }),
        ]);
    });
});

describe('a Client role that cannot be placed fails closed on voice', () => {
    // No roles to read for ORG: its system Client role cannot be placed. The members' grants are their own rows.
    const RADIO_CHANNEL_DENIED = 'You are not authorized to join this radio channel.';
    const unplace = () => { h.db.tables.roles = (h.db.tables.roles ?? []).filter((r) => r.organization_id !== ORG); cache.clear(); };

    it('radio:auth: a staff member mints their unit net while the role is placed; held to request nets once it is not; a placed Client never', async () => {
        await as(M.onDuty);
        expect((await call('radio:auth', { roomName: 'radio-unit-10' })).statusCode).toBe(200);
        expect(h.lk.tokens).toHaveLength(1);
        await as(M.client);
        expect((await call('radio:auth', { roomName: 'radio-unit-10' })).body.message).toBe(RADIO_CHANNEL_DENIED);
        unplace();
        await as(M.onDuty);
        expect((await call('radio:auth', { roomName: 'radio-unit-10' })).body.message).toBe(RADIO_CHANNEL_DENIED);
        expect(h.lk.tokens).toHaveLength(1);
    });

    it('radio:op_auth: an operation net is refused to a staff member while the role is unplaced', async () => {
        await as(M.onDuty);
        expect((await call('radio:op_auth', { operationId: OP_LIVE })).statusCode).toBe(200);
        unplace();
        await as(M.onDuty);
        expect((await call('radio:op_auth', { operationId: OP_LIVE })).body.message).toBe("You are not authorized to join this operation's radio.");
        expect(h.lk.tokens).toHaveLength(1);
    });

    it('the move and the call, called directly: refused to a comms manager while the role is unplaced, nothing written', async () => {
        unplace();
        await expect(radio.moveMembers(ORG, M.dispatcher, { targetUserIds: [M.onDuty], roomName: 'radio-unit-10', reason: null }))
            .rejects.toThrow(radio.MOVE_NOT_AUTHORIZED_WORDS);
        await expect(radio.callReach(ORG, M.dispatcher, 'radio-dispatch')).rejects.toThrow(radio.CALL_NOT_AUTHORIZED_WORDS);
        // Their OWN request's net, which even a Client may join: the sender check alone refuses the call there.
        const own = rows('service_requests').find((r) => r.id === 'SR-OPEN02') as Row;
        own.client_id = M.dispatcher;
        await expect(radio.callReach(ORG, M.dispatcher, 'radio-req-SR-OPEN02')).rejects.toThrow(radio.CALL_NOT_AUTHORIZED_WORDS);
        expect(rows('comms_moves')).toEqual([]);
    });

    it('the nets a comms manager hears: the standing nets while placed; once unplaced the read cannot tell, and lists nothing', async () => {
        const viewer = await usersDb.getUserById(M.dispatcher, ORG);
        const placed = await hear.hearableNets(ORG, viewer as never, { for: 'dock' });
        expect(placed.client).toBe(false);
        expect(placed.nets.filter((n) => n.scope !== 'request').length).toBeGreaterThan(0);
        unplace();
        await expect(hear.hearableNets(ORG, viewer as never, { for: 'dock' })).rejects.toThrow(hear.NETS_UNREADABLE_WORDS);
    });
});
