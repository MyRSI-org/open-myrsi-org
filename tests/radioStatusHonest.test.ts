// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// =============================================================================
// radio:status says when it cannot tell.
//
// getRadioStatus used to answer `{ activeChannels: [] }` for an unset config, a settings read that
// failed, a refused address and a LiveKit that did not answer — and the console drew every one of those
// as "Nobody on this channel" under "Live · 5s". It also listed EVERY room on the LiveKit project,
// including an operation's room (and the names in it) that the viewer may not see.
//
// These run the REAL getRadioStatus, readCarrierConfig and lib/livekitRooms.ts transport over:
//   - tests/fixtures/carrierDb.ts (refuses unknown columns, cuts reads at max-rows, models embeds);
//   - a fake LiveKit behind safeShardFetch (the real SSRF string guard still runs first);
//   - the real crypto (an undecryptable secret is a real decrypt throw).
// =============================================================================

const h = vi.hoisted(() => {
    const state = {
        rooms: [] as Array<{ name: string; numParticipants: number }>,
        people: {} as Record<string, string[]>,
        /** Replaces the ListRooms answer: a response, or a thrown transport error. */
        roomsAnswer: null as null | { status: number; body: string } | Error,
        /** Per room: a non-2xx status for its ListParticipants. */
        participantStatus: {} as Record<string, number>,
        /** Called on every ListParticipants (after the status check), to model a slow LiveKit. */
        onParticipants: null as null | ((room: string) => void),
        fetches: [] as Array<{ method: string; timeoutMs: number | undefined; room?: string }>,
        inFlight: 0,
        maxInFlight: 0,
        logs: [] as Array<{ level: string; msg: string; fields: Record<string, unknown> }>,
        secretBody: '<<<UPSTREAM INTERNAL BODY 169.254.169.254>>>',
        /** The members the operation net's floor reads (getLiveMemberStrict), by id. */
        members: {} as Record<number, Record<string, unknown>>,
        /** The Operations switch, as the floor reads it (moduleSwitchOf). */
        operationsOn: true,
        /** The org whose LiveKit this is (its rooms carry that org's tag on the wire). */
        lkHost: 'aaaaaaaa-0000-4000-8000-00000000000a',
    };
    return state;
});

/** The operation net floor's marker embed, read from the fixture's flat join rows: `{ marker_id }` as `{ marker: { id } }`. */
const FLOOR_MARKERS = 'limiting_markers:operation_limiting_markers(marker:security_limiting_markers(id))';

vi.mock('../lib/supabaseServer.js', async () => {
    const { carrierDb } = await import('./fixtures/carrierDb');
    const from = (t: string): unknown => {
        const b = carrierDb.from(t) as Record<string, (...a: unknown[]) => unknown>;
        if (t !== 'operations') return b;
        const select = b.select;
        const maybeSingle = b.maybeSingle;
        let nested = false;
        b.select = (cols: unknown, o?: unknown) => {
            nested = typeof cols === 'string' && cols.includes(FLOOR_MARKERS);
            return select(nested ? (cols as string).replace(FLOOR_MARKERS, 'limiting_markers:operation_limiting_markers(marker_id)') : cols, o);
        };
        b.maybeSingle = async () => {
            const r = await (maybeSingle() as Promise<{ data: Record<string, unknown> | null; error: unknown }>);
            if (!nested || !r.data) return r;
            const marks = (r.data.limiting_markers as Array<{ marker_id: number }> | undefined) ?? [];
            return { ...r, data: { ...r.data, limiting_markers: marks.map((m) => ({ marker: { id: m.marker_id } })) } };
        };
        return b;
    };
    return {
        supabase: { from },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

// An operation's room is shown through the operation net's own floor (judgeRoom). Its member, standing, Client and switch
// reads stand on these; the operation row is the fixture's.
vi.mock('../lib/db/users.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getLiveMemberStrict: async (userId: number) => h.members[userId] ?? null,
}));
vi.mock('../lib/db/officeGrants.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/officeGrants')>()),
    resolveActingUser: async (user: unknown) => user,
}));
vi.mock('../lib/db/bans.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/bans')>()),
    findActiveBan: async () => null,
}));
vi.mock('../lib/db/platformBanList.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/platformBanList')>()),
    platformBanned: async () => false,
}));
vi.mock('../lib/db/organizations.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations')>()),
    getOrgEnforcement: async () => ({ suspended: false }),
}));
vi.mock('../lib/db/common.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    placedClientRoleId: async () => 999,
    moduleSwitchOf: async (_org: string, key: string) => (key === 'operations' ? h.operationsOn : true),
}));

vi.mock('../lib/log.js', () => {
    const mk = (ctx: Record<string, unknown>): unknown => ({
        debug: (msg: string, fields?: Record<string, unknown>) => h.logs.push({ level: 'debug', msg, fields: { ...ctx, ...fields } }),
        info: (msg: string, fields?: Record<string, unknown>) => h.logs.push({ level: 'info', msg, fields: { ...ctx, ...fields } }),
        warn: (msg: string, fields?: Record<string, unknown>) => h.logs.push({ level: 'warn', msg, fields: { ...ctx, ...fields } }),
        error: (msg: string, fields?: Record<string, unknown>) => h.logs.push({ level: 'error', msg, fields: { ...ctx, ...fields } }),
        child: (more: Record<string, unknown>) => mk({ ...ctx, ...more }),
    });
    return { log: mk({}), refreshLogLevel: () => undefined };
});

vi.mock('livekit-server-sdk', () => ({
    AccessToken: class {
        addGrant() { /* noop */ }
        async toJwt() { return 'jwt'; }
    },
}));

vi.mock('../lib/ssrfGuard.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/ssrfGuard')>();
    // LiveKit holds every room behind the tag of the org whose LiveKit carries it (lib/livekitRoomName.ts). This LiveKit is the
    // suite's org's: its rooms are seeded by the app's names and answered on the wire by their tagged names.
    const { liveKitRoomName, appRoomOf } = await import('../lib/livekitRoomName');
    const tagged = (body: string): string => {
        const parsed = JSON.parse(body) as { rooms?: Array<{ name: string }> };
        if (!Array.isArray(parsed.rooms)) return body;
        return JSON.stringify({ ...parsed, rooms: parsed.rooms.map((r) => ({ ...r, name: liveKitRoomName(h.lkHost, r.name) })) });
    };
    return {
        ...real,
        safeShardFetch: async (url: string, opts: { body?: string; timeoutMs?: number; allowAnyHttpsPort?: boolean }) => {
            // The real transport re-validates the address first; so does this one.
            real.assertPublicShardUrl(url, { allowAnyHttpsPort: opts.allowAnyHttpsPort });
            const method = url.split('/').pop() ?? '';
            if (method === 'ListRooms') {
                h.fetches.push({ method, timeoutMs: opts.timeoutMs });
                if (h.roomsAnswer instanceof Error) throw h.roomsAnswer;
                // A wire answer a test sets is sent as it is.
                if (h.roomsAnswer) return h.roomsAnswer;
                return { status: 200, body: tagged(JSON.stringify({ rooms: h.rooms })) };
            }
            if (method === 'ListParticipants') {
                const onWire = (JSON.parse(opts.body ?? '{}') as { room: string }).room;
                // A room asked for by any name but the org's tagged one is a room this LiveKit does not hold.
                const room = appRoomOf(h.lkHost, onWire) ?? `untagged:${onWire}`;
                h.fetches.push({ method, timeoutMs: opts.timeoutMs, room });
                h.inFlight++;
                h.maxInFlight = Math.max(h.maxInFlight, h.inFlight);
                try {
                    await new Promise(r => setTimeout(r, 0));
                    h.onParticipants?.(room);
                    const st = h.participantStatus[room];
                    if (st) return { status: st, body: h.secretBody };
                    const ids = h.people[room] ?? [];
                    return { status: 200, body: JSON.stringify({ participants: ids.map(id => ({ identity: id, name: `Name ${id}` })) }) };
                } finally {
                    h.inFlight--;
                }
            }
            throw new Error(`unexpected call ${method}`);
        },
    };
});

import { carrierDb, DB_SECRET_TEXT } from './fixtures/carrierDb';
import { liveKitRoomName } from '../lib/livekitRoomName';
import { getRadioStatus, readLiveKitRooms, MAX_PARTICIPANT_READS, MAX_STATUS_ROOMS, RADIO_STATUS_TIMEOUT_MS } from '../lib/radio';
import { guestKeyOf, opNetIdentityOf } from '../lib/db/opGuests';
import { vetAndShapeAddresses } from '../lib/ssrfGuard';
import { isCarrierFailure } from '../lib/carrierConfig';
import { encryptSecret } from '../lib/crypto';
import { SecurityDenial } from '../lib/errors';
import { authActions } from '../api/actions/auth';
import type { RadioStatusRead, User } from '../types';

const SECRET_BODY = h.secretBody;

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER = 'bbbbbbbb-0000-4000-8000-00000000000b';

const OP_OPEN = '11111111-1111-4111-8111-111111111111';
const OP_SECRET = '22222222-2222-4222-8222-222222222222';
const OP_MARKED = '33333333-3333-4333-8333-333333333333';
const OP_FOREIGN = '44444444-4444-4444-8444-444444444444';
const OP_OWNED = 'abcdef55-5555-4555-8555-5555555555ee';

/** A radio:manage and operations:view holder at clearance 0 with no markers; owns OP_OWNED. */
const LEVEL0 = { id: 1, permissions: ['radio:manage', 'operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
/** Cleared to 3, holds marker 7. */
const CLEARED = { id: 2, permissions: ['radio:manage', 'operations:view'], clearanceLevel: { level: 3 }, limitingMarkers: [{ id: 7 }] };
/** operations:manage sees every operation of the org. */
const OPS_MANAGER = { id: 3, permissions: ['radio:manage', 'operations:view', 'operations:manage'], clearanceLevel: { level: 0 }, limitingMarkers: [] };
/** Comms management and nothing of Operations, cleared for everything. */
const COMMS_ONLY = { id: 4, permissions: ['radio:manage'], clearanceLevel: { level: 9 }, limitingMarkers: [{ id: 7 }] };

/** Each viewer as the floor reads them: a live member of ORG on a role that is not the Client's. */
function seedMembers(): void {
    h.members = {};
    for (const v of [LEVEL0, CLEARED, OPS_MANAGER, COMMS_ONLY]) {
        h.members[v.id] = { ...v, organizationId: ORG, roleId: 500, name: `Viewer ${v.id}`, discordId: null };
    }
    h.operationsOn = true;
}

const GOOD_CONFIG = { url: 'wss://lk.example.com', apiKey: 'devkey', apiSecret: 'devsecret' };

function seedConfig(value: unknown): void {
    carrierDb.tables.settings = [{ organization_id: ORG, key: 'radioConfig', value }];
}

function seedOrg(): void {
    seedConfig(GOOD_CONFIG);
    carrierDb.tables.radio_channels = [
        { id: 'dispatch', organization_id: ORG, name: 'Dispatch' },
        { id: 'bravo', organization_id: OTHER, name: 'Bravo' },
    ];
    carrierDb.tables.units = [
        { id: 3, organization_id: ORG, has_radio_channel: true },
        { id: 4, organization_id: ORG, has_radio_channel: false },
        { id: 9, organization_id: OTHER, has_radio_channel: true },
    ];
    carrierDb.tables.service_requests = [
        { id: 'SR-AAA111', organization_id: ORG },
        { id: 'SR-BBB222', organization_id: OTHER },
    ];
    carrierDb.tables.operations = [
        { id: OP_OPEN, organization_id: ORG, name: 'Open', status: 'Active', owner_id: 50, clearance_level: 0 },
        { id: OP_SECRET, organization_id: ORG, name: 'Secret', status: 'Active', owner_id: 50, clearance_level: 3 },
        { id: OP_MARKED, organization_id: ORG, name: 'Marked', status: 'Active', owner_id: 50, clearance_level: 0 },
        { id: OP_FOREIGN, organization_id: OTHER, name: 'Foreign', status: 'Active', owner_id: 50, clearance_level: 0 },
        { id: OP_OWNED, organization_id: ORG, name: 'Owned', status: 'Active', owner_id: 1, clearance_level: 5 },
    ];
    carrierDb.tables.operation_limiting_markers = [{ operation_id: OP_MARKED, marker_id: 7 }];
}

/** Every room on the (shared) LiveKit project; `kept*` marks what an org viewer may see. */
const ROOMS = {
    dispatch: { name: 'radio-dispatch', numParticipants: 2 },
    foreignChannel: { name: 'radio-bravo', numParticipants: 4 },
    ghostChannel: { name: 'radio-ghost', numParticipants: 1 },
    unit: { name: 'radio-unit-3', numParticipants: 1 },
    unitRadioOff: { name: 'radio-unit-4', numParticipants: 1 },
    foreignUnit: { name: 'radio-unit-9', numParticipants: 1 },
    unitNotCanonical: { name: 'radio-unit-03', numParticipants: 1 },
    request: { name: 'radio-req-SR-AAA111', numParticipants: 1 },
    foreignRequest: { name: 'radio-req-SR-BBB222', numParticipants: 1 },
    opOpen: { name: `op-radio-${OP_OPEN}`, numParticipants: 2 },
    opSecret: { name: `op-radio-${OP_SECRET}`, numParticipants: 3 },
    opMarked: { name: `op-radio-${OP_MARKED}`, numParticipants: 1 },
    opForeign: { name: `op-radio-${OP_FOREIGN}`, numParticipants: 5 },
    opOwned: { name: `op-radio-${OP_OWNED.toUpperCase()}`, numParticipants: 1 },
    opNotUuid: { name: 'op-radio-not-a-uuid', numParticipants: 1 },
    lobby: { name: 'lobby', numParticipants: 6 },
    bare: { name: 'radio-', numParticipants: 1 },
};

function seedRooms(): void {
    h.rooms = Object.values(ROOMS);
    h.people = {};
    for (const r of h.rooms) h.people[r.name] = Array.from({ length: r.numParticipants }, (_, i) => `${r.name}#${i}`);
}

function live(read: RadioStatusRead) {
    if (!('source' in read) || read.source !== 'live') throw new Error(`expected a live read, got ${JSON.stringify(read)}`);
    return read;
}

function unavailable(read: RadioStatusRead) {
    if (!('source' in read) || read.source !== 'unavailable') throw new Error(`expected an unavailable read, got ${JSON.stringify(read)}`);
    return read;
}

const roomNames = (read: RadioStatusRead) => live(read).activeChannels.map(r => r.roomName).sort();

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

beforeEach(() => {
    carrierDb.reset();
    seedMembers();
    h.lkHost = ORG;
    h.rooms = [];
    h.people = {};
    h.roomsAnswer = null;
    h.participantStatus = {};
    h.onParticipants = null;
    h.fetches = [];
    h.inFlight = 0;
    h.maxInFlight = 0;
    h.logs = [];
});

afterEach(() => {
    vi.useRealTimers();
});

/** An unavailable answer: exactly four keys, the code, a time, and nothing from upstream or the database. */
function expectUnavailable(read: RadioStatusRead, reason: string): void {
    const u = unavailable(read);
    expect(Object.keys(u).sort()).toEqual(['checkedAt', 'configured', 'reason', 'source']);
    expect(u.configured).toBe(true);
    expect(u.reason).toBe(reason);
    expect(u.checkedAt).toMatch(ISO);
    expect(read).not.toHaveProperty('activeChannels');
    const wire = JSON.stringify(read);
    for (const leak of [SECRET_BODY, DB_SECRET_TEXT, 'SSRF', 'Shard', 'devkey', 'devsecret', 'lk.example.com']) {
        expect(wire).not.toContain(leak);
    }
}

describe('configuration: "nobody set this up" and "we could not read it" are different answers', () => {
    it('no settings row ⇒ exactly { configured: false }, and LiveKit is never dialled', async () => {
        const read = await getRadioStatus(ORG, LEVEL0);
        expect(read).toStrictEqual({ configured: false });
        expect(h.fetches).toEqual([]);
    });

    it('a field left empty ⇒ { configured: false }', async () => {
        seedConfig({ url: 'wss://lk.example.com', apiKey: 'devkey', apiSecret: '' });
        expect(await getRadioStatus(ORG, LEVEL0)).toStrictEqual({ configured: false });
    });

    it('the settings read FAILS ⇒ unavailable / settings_unreadable, never configured:false', async () => {
        seedConfig(GOOD_CONFIG);
        carrierDb.fail.settings = true;
        const read = await getRadioStatus(ORG, LEVEL0);
        expectUnavailable(read, 'settings_unreadable');
        expect(h.fetches).toEqual([]);
    });

    it('a secret that will not decrypt ⇒ settings_unreadable (a real decrypt throw)', async () => {
        const realKey = process.env.SECRETS_ENCRYPTION_KEY;
        process.env.SECRETS_ENCRYPTION_KEY = 'a-different-key-than-the-one-the-server-holds';
        const foreign = encryptSecret('devsecret');
        process.env.SECRETS_ENCRYPTION_KEY = realKey;
        seedConfig({ ...GOOD_CONFIG, apiSecret: foreign });
        expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'settings_unreadable');
        expect(h.fetches).toEqual([]);
    });

    it('a field no writer produces (a masked object in place of the key) ⇒ settings_unreadable', async () => {
        seedConfig({ ...GOOD_CONFIG, apiKey: { configured: true, hint: '••••ekey' } });
        expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'settings_unreadable');
    });

    it('a settings value that is not an object ⇒ settings_unreadable', async () => {
        seedConfig('wss://lk.example.com');
        expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'settings_unreadable');
    });

    it('an encrypted secret under the server key decrypts and is dialled', async () => {
        seedOrg();
        seedConfig({ ...GOOD_CONFIG, apiKey: encryptSecret('devkey'), apiSecret: encryptSecret('devsecret') });
        expect(live(await getRadioStatus(ORG, LEVEL0)).source).toBe('live');
    });
});

describe('LiveKit failures: unavailable with the right code, never an empty room list', () => {
    beforeEach(() => { seedOrg(); seedRooms(); });

    it('an address the guard refuses ⇒ address_refused, and nothing is dialled', async () => {
        seedConfig({ ...GOOD_CONFIG, url: 'wss://10.0.0.5' });
        expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'address_refused');
        expect(h.fetches).toEqual([]);
    });

    it('a host that resolves to private space at dial time ⇒ address_refused (the guard\'s real refusal)', async () => {
        let refusal: unknown;
        try { vetAndShapeAddresses([{ address: '10.1.2.3', family: 4 }], true); } catch (e) { refusal = e; }
        expect(refusal).toBeInstanceOf(Error);
        h.roomsAnswer = refusal as Error;
        expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'address_refused');
    });

    it('a redirect the guard will not follow ⇒ address_refused', async () => {
        h.roomsAnswer = new Error('Shard returned a redirect — refusing to follow.');
        expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'address_refused');
    });

    it('a timeout, a refused connection or a DNS failure ⇒ unreachable', async () => {
        for (const err of [
            new Error('Shard request timed out.'),
            Object.assign(new Error(`connect ECONNREFUSED ${SECRET_BODY}`), { code: 'ECONNREFUSED', errno: -111, syscall: 'connect' }),
            Object.assign(new Error('getaddrinfo ENOTFOUND lk.example.com'), { code: 'ENOTFOUND' }),
        ]) {
            h.roomsAnswer = err;
            expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'unreachable');
        }
    });

    it('an answer over the byte cap ⇒ unreadable', async () => {
        h.roomsAnswer = new Error('Shard response exceeded size limit.');
        expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'unreadable');
    });

    it('401 / 403 ⇒ refused', async () => {
        for (const status of [401, 403]) {
            h.roomsAnswer = { status, body: SECRET_BODY };
            expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'refused');
        }
    });

    it('any other non-2xx ⇒ unreadable', async () => {
        for (const status of [404, 429, 500, 502, 503]) {
            h.roomsAnswer = { status, body: SECRET_BODY };
            expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'unreadable');
        }
    });

    it('a 200 that is not a room list ⇒ unreadable, never "no rooms"', async () => {
        for (const body of [
            SECRET_BODY,
            'null',
            '"rooms"',
            '[]',
            JSON.stringify({ rooms: 'radio-dispatch' }),
            JSON.stringify({ rooms: [null] }),
            JSON.stringify({ rooms: [{ name: 42, numParticipants: 1 }] }),
            JSON.stringify({ rooms: [{ name: 'radio-dispatch', numParticipants: -1 }] }),
            JSON.stringify({ rooms: [{ name: 'radio-dispatch', numParticipants: 'many' }] }),
            JSON.stringify({ rooms: [{ name: 'radio-dispatch', numParticipants: 1.5 }] }),
        ]) {
            h.roomsAnswer = { status: 200, body };
            expectUnavailable(await getRadioStatus(ORG, LEVEL0), 'unreadable');
        }
    });

    it('the room-list read is given the 4 s status deadline', async () => {
        await getRadioStatus(ORG, LEVEL0);
        const list = h.fetches.filter(f => f.method === 'ListRooms');
        expect(list).toHaveLength(1);
        expect(list[0].timeoutMs).toBe(RADIO_STATUS_TIMEOUT_MS);
        expect(RADIO_STATUS_TIMEOUT_MS).toBe(4_000);
        for (const f of h.fetches.filter(x => x.method === 'ListParticipants')) {
            expect(f.timeoutMs).toBeLessThanOrEqual(RADIO_STATUS_TIMEOUT_MS);
        }
    });

    it('more candidate rooms than one read checks ⇒ over_limit (MyRSI\'s bound, not LiveKit failing), and no lookup runs', async () => {
        const org = 'dddddddd-0000-4000-8000-00000000000d';
        carrierDb.tables.settings = [{ organization_id: org, key: 'radioConfig', value: GOOD_CONFIG }];
        h.lkHost = org;
        h.rooms = Array.from({ length: MAX_STATUS_ROOMS + 1 }, (_, i) => ({ name: `radio-c${i}`, numParticipants: 0 }));
        expectUnavailable(await getRadioStatus(org, LEVEL0), 'over_limit');
        expect(carrierDb.calls.filter(c => c.table !== 'settings')).toEqual([]);
        // The log carries the code and the numbers, never a room name.
        const warn = h.logs.filter(l => l.level === 'warn' && l.fields.organizationId === org);
        expect(warn).toHaveLength(1);
        expect(warn[0].fields).toMatchObject({ reason: 'over_limit', rooms: MAX_STATUS_ROOMS + 1, cap: MAX_STATUS_ROOMS });
        expect(JSON.stringify(h.logs)).not.toContain('radio-c');
    });

    it('exactly the ceiling of candidate rooms is a live answer; rooms that are not ours to parse do not count toward it', async () => {
        h.rooms = [
            ...Array.from({ length: MAX_STATUS_ROOMS }, (_, i) => ({ name: `radio-c${i}`, numParticipants: 0 })),
            ...Array.from({ length: 5 }, (_, i) => ({ name: `lobby-${i}`, numParticipants: 1 })),
        ];
        carrierDb.tables.radio_channels = h.rooms.slice(0, MAX_STATUS_ROOMS)
            .map(r => ({ id: r.name.slice('radio-'.length), organization_id: ORG, name: r.name }));
        expect(live(await getRadioStatus(ORG, LEVEL0)).activeChannels).toHaveLength(MAX_STATUS_ROOMS);
    });

    it('an empty room list IS a live answer (LiveKit said so), with its time', async () => {
        h.rooms = [];
        const read = live(await getRadioStatus(ORG, LEVEL0));
        expect(Object.keys(read).sort()).toEqual(['activeChannels', 'asOf', 'configured', 'source']);
        expect(read.activeChannels).toEqual([]);
        expect(read.asOf).toMatch(ISO);
    });
});

describe('the live list is filtered per viewer, at the response boundary', () => {
    beforeEach(() => { seedOrg(); seedRooms(); });

    it('keeps this org\'s channel, unit and request rooms; drops foreign, ghost, non-canonical and unparseable ones', async () => {
        const names = roomNames(await getRadioStatus(ORG, LEVEL0));
        expect(names).toContain(ROOMS.dispatch.name);
        expect(names).toContain(ROOMS.unit.name);
        expect(names).toContain(ROOMS.request.name);
        for (const dropped of [
            ROOMS.foreignChannel, ROOMS.ghostChannel, ROOMS.foreignUnit, ROOMS.unitNotCanonical,
            ROOMS.foreignRequest, ROOMS.opForeign, ROOMS.opNotUuid, ROOMS.lobby, ROOMS.bare,
        ]) {
            expect(names).not.toContain(dropped.name);
        }
    });

    it('a unit\'s room still shows after its radio channel is switched off: the people in it are this org\'s to see and move', async () => {
        const read = live(await getRadioStatus(ORG, LEVEL0));
        expect(read.activeChannels.find(r => r.roomName === ROOMS.unitRadioOff.name)).toStrictEqual({
            roomName: 'radio-unit-4',
            participantCount: 1,
            participants: ['radio-unit-4#0'],
            participantNames: ['Name radio-unit-4#0'],
            participantsComplete: true,
            // A complete room names who is only listening; these tokens carry no mark, so nobody.
            listening: [],
        });
        // The switch no longer decides visibility, so the unit read asks for the id alone.
        const unitReads = carrierDb.calls.filter(c => c.table === 'units');
        expect(unitReads.length).toBeGreaterThan(0);
        for (const c of unitReads) expect(c.columns).toBe('id');
    });

    it('a unit id past Postgres integer is no unit of ours: dropped and never looked up (it would fail the whole read)', async () => {
        // The fixture refuses such a value the way Postgres does (22003), failing the whole lookup.
        type Probe = { select(c: string): { in(c: string, v: unknown[]): PromiseLike<{ error: { code: string } | null }> } };
        const probe = await (carrierDb.from('units') as Probe).select('id').in('id', [99_999_999_999]);
        expect(probe.error?.code).toBe('22003');

        const huge = [
            { name: 'radio-unit-99999999999', numParticipants: 4 },
            { name: 'radio-unit-2147483648', numParticipants: 2 },
            { name: 'radio-unit-9999999999', numParticipants: 3 },
        ];
        h.rooms = [ROOMS.dispatch, ...huge];
        for (const r of h.rooms) h.people[r.name] = Array.from({ length: r.numParticipants }, (_, i) => `${r.name}#${i}`);
        carrierDb.calls = [];
        const read = live(await getRadioStatus(ORG, LEVEL0));
        expect(read.activeChannels.map(r => r.roomName)).toEqual([ROOMS.dispatch.name]);
        expect(carrierDb.calls.filter(c => c.table === 'units')).toEqual([]);

        // The top of the range is still a unit id: looked up, and kept when the unit is this org's.
        carrierDb.tables.units.push({ id: 2_147_483_647, organization_id: ORG, has_radio_channel: true });
        h.rooms = [ROOMS.dispatch, ...huge, { name: 'radio-unit-2147483647', numParticipants: 1 }];
        h.people['radio-unit-2147483647'] = ['radio-unit-2147483647#0'];
        carrierDb.calls = [];
        const top = live(await getRadioStatus(ORG, LEVEL0));
        expect(top.activeChannels.map(r => r.roomName).sort()).toEqual([ROOMS.dispatch.name, 'radio-unit-2147483647'].sort());
        const sent = carrierDb.calls.filter(c => c.table === 'units').flatMap(c => c.ins.flatMap(([, v]) => v));
        expect(sent).toEqual([2_147_483_647]);
    });

    it('an operation\'s room appears only when the viewer can see the operation (clearance, markers, owner, manager)', async () => {
        const level0 = roomNames(await getRadioStatus(ORG, LEVEL0));
        expect(level0).toContain(ROOMS.opOpen.name);
        expect(level0).not.toContain(ROOMS.opSecret.name);      // clearance 3 > 0
        expect(level0).not.toContain(ROOMS.opMarked.name);      // marker 7 not held
        expect(level0).toContain(ROOMS.opOwned.name);            // owner bypass, upper-case uuid in the room name

        const cleared = roomNames(await getRadioStatus(ORG, CLEARED));
        expect(cleared).toContain(ROOMS.opSecret.name);
        expect(cleared).toContain(ROOMS.opMarked.name);
        expect(cleared).not.toContain(ROOMS.opOwned.name);      // clearance 5, not the owner

        const manager = roomNames(await getRadioStatus(ORG, OPS_MANAGER));
        expect(manager).toEqual(expect.arrayContaining([ROOMS.opOpen.name, ROOMS.opSecret.name, ROOMS.opMarked.name, ROOMS.opOwned.name]));
        expect(manager).not.toContain(ROOMS.opForeign.name);    // another org's op, even for a manager
    });

    it('Comms management without operations:view sees no operation room, nor who is on it', async () => {
        const read = live(await getRadioStatus(ORG, COMMS_ONLY));
        expect(read.activeChannels.map(r => r.roomName)).toContain(ROOMS.dispatch.name);
        expect(JSON.stringify(read)).not.toMatch(/op-radio-/);
    });

    it('Operations switched off shows no operation room, even to its manager', async () => {
        h.operationsOn = false;
        const names = roomNames(await getRadioStatus(ORG, OPS_MANAGER));
        expect(names.filter(n => n.startsWith('op-radio-'))).toEqual([]);
        expect(names).toContain(ROOMS.dispatch.name);
    });

    it('An operation that is not Active shows no room (its net is closed)', async () => {
        carrierDb.tables.operations.find(o => o.id === OP_OPEN)!.status = 'Concluded';
        expect(roomNames(await getRadioStatus(ORG, LEVEL0))).not.toContain(ROOMS.opOpen.name);
    });

    it('A member the floor cannot find sees no operation room; a floor read that fails fails the read', async () => {
        h.members = {};
        const names = roomNames(await getRadioStatus(ORG, LEVEL0));
        expect(names.filter(n => n.startsWith('op-radio-'))).toEqual([]);
        expect(names).toContain(ROOMS.dispatch.name);
        seedMembers();
        h.operationsOn = null as unknown as boolean;
        await expect(getRadioStatus(ORG, LEVEL0)).rejects.toThrow('MyRSI could not check the LiveKit rooms. Try again.');
    });

    it('a dropped room is never counted: no name, no identity and no number of it reaches the wire', async () => {
        const read = live(await getRadioStatus(ORG, LEVEL0));
        const wire = JSON.stringify(read);
        for (const dropped of [ROOMS.opSecret, ROOMS.opMarked, ROOMS.foreignChannel, ROOMS.lobby, ROOMS.opForeign]) {
            expect(wire).not.toContain(dropped.name);
            expect(wire).not.toContain(`${dropped.name}#`);
        }
        const kept = [ROOMS.dispatch, ROOMS.unit, ROOMS.unitRadioOff, ROOMS.request, ROOMS.opOpen, ROOMS.opOwned];
        expect(read.activeChannels.reduce((n, r) => n + r.participantCount, 0))
            .toBe(kept.reduce((n, r) => n + r.numParticipants, 0));
        expect(Object.keys(read).sort()).toEqual(['activeChannels', 'asOf', 'configured', 'source']);
        for (const room of read.activeChannels) {
            // A complete room also names who is only listening; a room whose list was not read names nobody.
            const keys = ['participantCount', 'participantNames', 'participants', 'participantsComplete', 'roomName'];
            expect(Object.keys(room).sort()).toEqual((room.participantsComplete ? [...keys, 'listening'] : keys).sort());
        }
    });

    it('a complete room carries its participants and a count that matches them', async () => {
        const read = live(await getRadioStatus(ORG, LEVEL0));
        const dispatch = read.activeChannels.find(r => r.roomName === ROOMS.dispatch.name);
        expect(dispatch).toStrictEqual({
            roomName: 'radio-dispatch',
            participantCount: 2,
            participants: ['radio-dispatch#0', 'radio-dispatch#1'],
            participantNames: ['Name radio-dispatch#0', 'Name radio-dispatch#1'],
            participantsComplete: true,
            // A complete room names who is only listening; these tokens carry no mark, so nobody.
            listening: [],
        });
    });

    it('every lookup is scoped to the org and sent in chunks of at most 100 ids', async () => {
        h.rooms = Array.from({ length: 250 }, (_, i) => ({ name: `radio-c${String(i).padStart(3, '0')}`, numParticipants: 0 }));
        carrierDb.tables.radio_channels = h.rooms.map(r => ({ id: r.name.slice('radio-'.length), organization_id: ORG, name: r.name }));
        const read = live(await getRadioStatus(ORG, LEVEL0));
        expect(read.activeChannels).toHaveLength(250);
        const lookups = carrierDb.calls.filter(c => c.table !== 'settings');
        expect(lookups.length).toBeGreaterThan(0);
        for (const c of lookups) {
            expect(c.eqs).toContainEqual(['organization_id', ORG]);
            for (const [, ids] of c.ins) expect(ids.length).toBeLessThanOrEqual(100);
        }
    });

    it('a max-rows set BELOW the chunk size drops no room (the lookup pages; a short page is not the end)', async () => {
        h.rooms = Array.from({ length: 250 }, (_, i) => ({ name: `radio-c${String(i).padStart(3, '0')}`, numParticipants: 0 }));
        carrierDb.tables.radio_channels = h.rooms.map(r => ({ id: r.name.slice('radio-'.length), organization_id: ORG, name: r.name }));
        for (const maxRows of [7, 1000]) {
            carrierDb.maxRows = maxRows;
            carrierDb.calls = [];
            const read = live(await getRadioStatus(ORG, LEVEL0));
            expect(read.activeChannels.map(r => r.roomName).sort()).toEqual(h.rooms.map(r => r.name).sort());
        }
    });

    it('a failed lookup fails the read with a fixed message: never a shorter list, never database text', async () => {
        for (const table of ['radio_channels', 'units', 'service_requests', 'operations']) {
            carrierDb.fail = { [table]: true };
            const err = await getRadioStatus(ORG, LEVEL0).then(() => null, (e: unknown) => e);
            expect(err, table).toBeInstanceOf(Error);
            expect((err as Error).message).toBe('MyRSI could not check the LiveKit rooms. Try again.');
            expect((err as Error).message).not.toContain('DB-TEXT');
        }
    });
});

describe('participants: a list that could not be read keeps the count and says so', () => {
    beforeEach(() => { seedOrg(); });

    it('a failed ListParticipants ⇒ participantsComplete:false with LiveKit\'s count, never a zero', async () => {
        h.rooms = [{ name: 'radio-dispatch', numParticipants: 3 }];
        h.participantStatus = { 'radio-dispatch': 500 };
        const read = live(await getRadioStatus(ORG, LEVEL0));
        expect(read.activeChannels).toStrictEqual([{
            roomName: 'radio-dispatch', participantCount: 3, participants: [], participantNames: [], participantsComplete: false,
        }]);
        expect(JSON.stringify(read)).not.toContain(SECRET_BODY);
    });

    it('a 404 means the room closed after the list was read: it is left out', async () => {
        h.rooms = [{ name: 'radio-dispatch', numParticipants: 3 }];
        h.participantStatus = { 'radio-dispatch': 404 };
        expect(live(await getRadioStatus(ORG, LEVEL0)).activeChannels).toEqual([]);
    });

    it('A room LiveKit counts as 0 is still listed, and whoever its list names is shown', async () => {
        h.rooms = [{ name: 'radio-dispatch', numParticipants: 0 }];
        const empty = live(await getRadioStatus(ORG, LEVEL0));
        expect(empty.activeChannels).toStrictEqual([{
            roomName: 'radio-dispatch', participantCount: 0, participants: [], participantNames: [], participantsComplete: true, listening: [],
        }]);
        expect(h.fetches.filter(f => f.method === 'ListParticipants').map(f => f.room)).toEqual(['radio-dispatch']);
        h.people['radio-dispatch'] = ['6111'];
        const stale = live(await getRadioStatus(ORG, LEVEL0));
        expect(stale.activeChannels[0]).toMatchObject({ participantCount: 1, participants: ['6111'], participantsComplete: true });
    });

    it('The count is read under either spelling, and a room with none is listed, never a confident 0', async () => {
        h.people['radio-dispatch'] = ['1111', '6111'];
        // On the wire LiveKit names the room by the org's tag.
        const wire = liveKitRoomName(ORG, 'radio-dispatch');
        for (const room of [{ name: wire, num_participants: 2 }, { name: wire, numParticipants: 2 }, { name: wire }]) {
            h.roomsAnswer = { status: 200, body: JSON.stringify({ rooms: [room] }) };
            const read = live(await getRadioStatus(ORG, LEVEL0));
            expect(read.activeChannels, JSON.stringify(room)).toStrictEqual([{
                roomName: 'radio-dispatch', participantCount: 2, participants: ['1111', '6111'], participantNames: ['Name 1111', 'Name 6111'],
                participantsComplete: true, listening: [],
            }]);
        }
        // No count and a list that failed: no number to show (0, the list marked incomplete), never "nobody, complete".
        h.roomsAnswer = { status: 200, body: JSON.stringify({ rooms: [{ name: wire }] }) };
        h.participantStatus = { 'radio-dispatch': 500 };
        expect(live(await getRadioStatus(ORG, LEVEL0)).activeChannels).toStrictEqual([{
            roomName: 'radio-dispatch', participantCount: 0, participants: [], participantNames: [], participantsComplete: false,
        }]);
    });

    it('the fan-out is bounded: at most MAX_PARTICIPANT_READS lists, a few at a time; the rest keep their counts', async () => {
        const n = MAX_PARTICIPANT_READS + 30;
        h.rooms = Array.from({ length: n }, (_, i) => ({ name: `radio-c${String(i).padStart(3, '0')}`, numParticipants: 2 }));
        carrierDb.tables.radio_channels = h.rooms.map(r => ({ id: r.name.slice('radio-'.length), organization_id: ORG, name: r.name }));
        for (const r of h.rooms) h.people[r.name] = ['a', 'b'];
        const read = live(await getRadioStatus(ORG, LEVEL0));
        expect(h.fetches.filter(f => f.method === 'ListParticipants')).toHaveLength(MAX_PARTICIPANT_READS);
        expect(h.maxInFlight).toBeLessThanOrEqual(6);
        expect(read.activeChannels).toHaveLength(n);
        expect(read.activeChannels.every(r => r.participantCount === 2)).toBe(true);
        expect(read.activeChannels.filter(r => !r.participantsComplete)).toHaveLength(30);
    });

    // The status and the board spend their lists on the rooms LiveKit counts busy (or gives no count for) first.
    const emptyThenBusy = () => {
        const empty = Array.from({ length: MAX_PARTICIPANT_READS }, (_, i) => ({ name: `radio-e${String(i).padStart(3, '0')}`, numParticipants: 0 }));
        const busy = Array.from({ length: 10 }, (_, i) => ({ name: `radio-z${String(i).padStart(3, '0')}`, numParticipants: 2 }));
        h.rooms = [...empty, ...busy];
        carrierDb.tables.radio_channels = h.rooms.map(r => ({ id: r.name.slice('radio-'.length), organization_id: ORG, name: r.name }));
        for (const r of busy) h.people[r.name] = ['a', 'b'];
        return { empty, busy };
    };

    it('60 visible rooms, the first 50 counted 0, then 10 busy: all 10 busy rooms named and complete, the answer in the rooms\' order', async () => {
        const { busy } = emptyThenBusy();
        const read = live(await getRadioStatus(ORG, LEVEL0));
        expect(h.fetches.filter(f => f.method === 'ListParticipants')).toHaveLength(MAX_PARTICIPANT_READS);
        expect(read.activeChannels.map(r => r.roomName)).toEqual(h.rooms.map(r => r.name));
        const named = read.activeChannels.filter(r => busy.some(b => b.name === r.roomName));
        expect(named).toHaveLength(10);
        expect(named.every(r => r.participantsComplete && r.participants.length === 2)).toBe(true);
    });

    it('the cut (rawOccupancy) still lists by the rooms\' order: the first 50 are read, the busy ones past them keep their count', async () => {
        const { empty } = emptyThenBusy();
        const rooms = await readLiveKitRooms(ORG);
        if (!rooms.configured || rooms.source !== 'live') throw new Error('expected a live read');
        h.fetches.length = 0;
        const raw = await rooms.rawOccupancy(rooms.rooms);
        expect(h.fetches.filter(f => f.method === 'ListParticipants').map(f => f.room)).toEqual(empty.map(r => r.name));
        expect(raw.filter(r => !r.participantsComplete).map(r => r.participantCount)).toEqual(Array(10).fill(2));
    });

    it('the fan-out stops starting reads once its time budget has run; those rooms keep their counts', async () => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-09-25T12:00:00.000Z'));
        h.rooms = Array.from({ length: 20 }, (_, i) => ({ name: `radio-c${String(i).padStart(3, '0')}`, numParticipants: 1 }));
        carrierDb.tables.radio_channels = h.rooms.map(r => ({ id: r.name.slice('radio-'.length), organization_id: ORG, name: r.name }));
        for (const r of h.rooms) h.people[r.name] = ['a'];
        // Each participant read takes five seconds of wall time.
        h.onParticipants = () => { vi.setSystemTime(Date.now() + 5_000); };
        const read = live(await getRadioStatus(ORG, LEVEL0));
        const reads = h.fetches.filter(f => f.method === 'ListParticipants');
        expect(reads.length).toBeLessThan(20);
        expect(read.activeChannels).toHaveLength(20);
        expect(read.activeChannels.filter(r => r.participantsComplete)).toHaveLength(reads.length);
        expect(read.activeChannels.every(r => r.participantCount === 1)).toBe(true);
        for (const f of reads) expect(f.timeoutMs).toBeLessThanOrEqual(RADIO_STATUS_TIMEOUT_MS);
    });
});

describe('reason codes', () => {
    it('isCarrierFailure accepts every code the wire carries, over_limit included, and nothing else', () => {
        for (const code of ['unreachable', 'refused', 'unreadable', 'address_refused', 'settings_unreadable', 'over_limit']) {
            expect(isCarrierFailure(code), code).toBe(true);
        }
        for (const other of ['rpc_failed', 'rpc_unreadable', 'live', 'unconfigured', '', 'toString', '__proto__', 'hasOwnProperty', null, 1]) {
            expect(isCarrierFailure(other), String(other)).toBe(false);
        }
    });
});

describe('logging: once per change of state, never upstream text', () => {
    beforeEach(() => { seedOrg(); seedRooms(); });

    it('two failures in a row log once; recovery logs once; a new failure logs again', async () => {
        const org = 'cccccccc-0000-4000-8000-00000000000c';
        carrierDb.tables.settings = [{ organization_id: org, key: 'radioConfig', value: GOOD_CONFIG }];
        h.roomsAnswer = { status: 503, body: SECRET_BODY };
        await getRadioStatus(org, LEVEL0);
        await getRadioStatus(org, LEVEL0);
        const warns = () => h.logs.filter(l => l.level === 'warn' && l.fields.organizationId === org);
        expect(warns()).toHaveLength(1);
        expect(warns()[0].fields.reason).toBe('unreadable');
        expect(warns()[0].fields).toMatchObject({ carrier: 'livekit', read: 'rooms' });

        h.roomsAnswer = null;
        await getRadioStatus(org, LEVEL0);
        await getRadioStatus(org, LEVEL0);
        expect(h.logs.filter(l => l.level === 'info' && l.fields.organizationId === org)).toHaveLength(1);

        h.roomsAnswer = { status: 401, body: SECRET_BODY };
        await getRadioStatus(org, LEVEL0);
        expect(warns()).toHaveLength(2);
        expect(warns()[1].fields.reason).toBe('refused');
        expect(JSON.stringify(h.logs)).not.toContain(SECRET_BODY);
    });
});

describe('the org guard and the radio:status handler', () => {
    beforeEach(() => { seedOrg(); seedRooms(); });

    it('a missing org throws before any read', async () => {
        await expect(getRadioStatus(undefined, LEVEL0)).rejects.toThrow('getRadioStatus: organizationId is required');
        expect(carrierDb.calls).toEqual([]);
    });

    it('getRadioStatus itself refuses a missing viewer, and reads nothing', async () => {
        const err = await getRadioStatus(ORG, undefined as unknown as typeof LEVEL0).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).auditFields).toEqual({ organizationId: ORG, reason: 'missing_viewer' });
        expect(carrierDb.calls).toEqual([]);
    });

    it('the handler refuses a payload with no injected user (its own guard, before the reader\'s), and reads nothing', async () => {
        const handler = authActions['radio:status'];
        const err = await Promise.resolve().then(() => handler({ organizationId: ORG })).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).auditFields).toEqual({ organizationId: ORG, reason: 'missing_user' });
        expect(carrierDb.calls).toEqual([]);
        expect(h.fetches).toEqual([]);
    });

    it('the handler reads for the injected user: their clearance decides which operation rooms appear', async () => {
        const handler = authActions['radio:status'];
        const asLevel0 = await handler({ organizationId: ORG, user: LEVEL0 as unknown as User });
        expect(roomNames(asLevel0)).not.toContain(ROOMS.opSecret.name);
        const asCleared = await handler({ organizationId: ORG, user: CLEARED as unknown as User });
        expect(roomNames(asCleared)).toContain(ROOMS.opSecret.name);
    });
});

describe("A shared operation net's people as this org reads them", () => {
    it("its own member by user id (the board finds them), the ally's member by guest key, never their user id", async () => {
        seedOrg();
        seedRooms();
        carrierDb.tables.users = [{ id: 21, organization_id: ORG }, { id: 610, organization_id: OTHER }];
        h.people[ROOMS.opOpen.name] = [opNetIdentityOf(OP_OPEN, 21), opNetIdentityOf(OP_OPEN, 610)];
        const room = live(await getRadioStatus(ORG, OPS_MANAGER)).activeChannels.find((r) => r.roomName === ROOMS.opOpen.name);
        expect(room?.participants).toEqual(['21', String(guestKeyOf(OP_OPEN, 610))]);
        // (The fake LiveKit names each caller after their identity; a real token carries the label.)
        expect(JSON.stringify([room?.participants, room?.listening])).not.toMatch(/"610"|g-[0-9a-f]{32}/);
    });
});
