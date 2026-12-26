// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeCommsDb, Row } from './fixtures/commsNetsDb';
import type { User } from '../types';

// =============================================================================
// First sight: a request's net gets its row the first time a token is ISSUED for its room, and
// not before, and never twice.
//
// The row is written by lib/db/comms.ts ensureRequestNet (best effort: it never throws), called by
// lib/radio.ts generateRadioToken after the gate, the budget and the token. Both halves run for
// real here, against the constraint-true fake (tests/fixtures/commsNetsDb.ts), which holds 011's
// `UNIQUE (request_id)` — so a race is decided by the database, as it will be in production — and
// refuses an ON CONFLICT target that names no full unique constraint (PostgREST's 42P10).
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeCommsDb,
    users: new Map<number, User>(),
    minted: 0,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeCommsDb } = await import('./fixtures/commsNetsDb');
    h.db = makeCommsDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
// The caller as the minter loads it (getUserById → toUser); everything else in users.ts is real.
vi.mock('../lib/db/users.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/users')>()),
    getUserById: async (id: number, org: string) => {
        const u = h.users.get(id);
        return u && u.organizationId === org ? u : null;
    },
}));
// The floor asks after a ban and a suspension; neither is this suite's question.
vi.mock('../lib/db/bans.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/bans.js')>()),
    findActiveBan: async () => null,
}));
vi.mock('../lib/db/organizations.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/organizations.js')>()),
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
}));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({
    getOrgSecret: async (_org: string, key: string) =>
        ({ LIVEKIT_API_KEY: 'devkey', LIVEKIT_API_SECRET: 'devsecret', LIVEKIT_URL: 'wss://livekit.example' } as Record<string, string>)[key] ?? null,
}));
vi.mock('livekit-server-sdk', () => ({
    AccessToken: class {
        addGrant() { /* the room is asserted through the minter's return */ }
        async toJwt() { h.minted += 1; return 'jwt'; }
    },
}));
vi.mock('../lib/livekitRooms.js', () => ({
    createRoom: async () => undefined,
    listRooms: async () => [],
    listParticipants: async () => [],
    deleteRoom: async () => undefined,
}));

import { ensureRequestNet } from '../lib/db/comms';
import { generateRadioToken } from '../lib/radio';
import { radioTokenLimiter } from '../lib/authRateLimit';

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER = 'bbbbbbbb-0000-4000-8000-00000000000b';
const CLIENT_ROLE = 101;
const MEMBER_ROLE = 102;

function user(id: number, roleId: number, permissions: string[], org = ORG): User {
    return { id, organizationId: org, name: `Member ${id}`, permissions, roleId, unit: undefined, discordId: `d${id}` } as unknown as User;
}

const requestNets = (): Row[] => (h.db.tables.comms_nets ?? []).filter(r => r.scope === 'request');

beforeEach(() => {
    h.db.reset();
    h.minted = 0;
    radioTokenLimiter._reset();
    h.db.tables.users = [{ id: 5, organization_id: ORG }, { id: 6, organization_id: ORG }, { id: 8, organization_id: ORG }];
    h.db.tables.roles = [
        { id: CLIENT_ROLE, organization_id: ORG, name: 'Client', is_system: true },
        { id: MEMBER_ROLE, organization_id: ORG, name: 'Member', is_system: true },
        { id: 103, organization_id: ORG, name: 'Dispatcher', is_system: true },
        { id: 104, organization_id: ORG, name: 'Admin', is_system: true },
    ];
    h.db.tables.service_requests = [
        { id: 'SR-K3F9QZ', organization_id: ORG, status: 'Accepted', client_id: 5 },
        { id: 'SR-OPEN02', organization_id: ORG, status: 'Submitted', client_id: 5 },
        { id: 'SR-CLOSED', organization_id: ORG, status: 'Success', client_id: 5 },
        { id: 'SR-FOREIGN', organization_id: OTHER, status: 'Accepted', client_id: 5 },
    ];
    h.db.tables.request_responders = [{ request_id: 'SR-K3F9QZ', user_id: 6 }];
    h.db.tables.radio_channels = [{ id: 'dispatch', organization_id: ORG, name: 'Dispatch', sort_order: 10 }];
    h.db.tables.comms_nets = [];
    h.users = new Map([
        [5, user(5, CLIENT_ROLE, ['request:create', 'user:manage:self'])],
        [6, user(6, MEMBER_ROLE, ['operations:view', 'request:accept', 'user:manage:self'])],
        [8, user(8, MEMBER_ROLE, ['operations:view', 'request:accept', 'user:manage:self'])],
    ]);
});

describe('ensureRequestNet — one row per request, the reference and nothing else', () => {
    it('writes the request net: LiveKit, the reference as its name, the dock\'s old guess kept, no author', async () => {
        await ensureRequestNet(ORG, 'SR-K3F9QZ');
        expect(requestNets()).toHaveLength(1);
        expect(requestNets()[0]).toMatchObject({
            organization_id: ORG, scope: 'request', carrier: 'livekit', request_id: 'SR-K3F9QZ',
            name: 'Request SR-K3F9QZ', legacy_name: 'OPS-K3F9QZ', created_by: null, channel_slug: null, unit_id: null,
        });
    });

    it('five at once still write ONE row (the unique request key decides the race); nobody throws', async () => {
        await Promise.all(Array.from({ length: 5 }, () => ensureRequestNet(ORG, 'SR-K3F9QZ')));
        expect(requestNets()).toHaveLength(1);
        expect(h.db.writes('comms_nets').filter(c => c.verb === 'upsert')).toHaveLength(5);
    });

    it('a second sighting leaves the row as it was (a manager\'s later rename is not undone)', async () => {
        await ensureRequestNet(ORG, 'SR-K3F9QZ');
        requestNets()[0].name = 'Rescue at Yela';
        await ensureRequestNet(ORG, 'SR-K3F9QZ');
        expect(requestNets().map(r => r.name)).toEqual(['Rescue at Yela']);
    });

    it.each([
        ['a closed request', ORG, 'SR-CLOSED'],
        ['another org\'s request', ORG, 'SR-FOREIGN'],
        ['a request that does not exist', ORG, 'SR-NOPE00'],
        ['an id that is not a request id', ORG, 'SR-K3F9QZ,SR-OPEN02'],
        ['an over-long id', ORG, `SR-${'X'.repeat(70)}`],
        ['no org', '', 'SR-K3F9QZ'],
    ])('writes nothing for %s, and does not throw', async (_label, org, id) => {
        await expect(ensureRequestNet(org, id)).resolves.toBeUndefined();
        expect(requestNets()).toEqual([]);
    });

    it('re-reads the request IN the org: a foreign request\'s id never becomes this org\'s net', async () => {
        await ensureRequestNet(ORG, 'SR-FOREIGN');
        const read = h.db.calls.find(c => c.table === 'service_requests');
        expect(read?.filters).toEqual(expect.arrayContaining([['eq', 'organization_id', ORG], ['eq', 'id', 'SR-FOREIGN']]));
        expect(h.db.writes('comms_nets')).toEqual([]);
    });

    it('swallows a failed write and a failed read (best effort), leaking nothing', async () => {
        h.db.failNext.push({ table: 'comms_nets', verb: 'upsert' });
        await expect(ensureRequestNet(ORG, 'SR-K3F9QZ')).resolves.toBeUndefined();
        h.db.failNext.push({ table: 'service_requests', verb: 'select' });
        await expect(ensureRequestNet(ORG, 'SR-K3F9QZ')).resolves.toBeUndefined();
        expect(requestNets()).toEqual([]);
    });

    it('emits nothing: request nets are not listed', async () => {
        await ensureRequestNet(ORG, 'SR-K3F9QZ');
        expect(h.db.emits).toEqual([]);
    });
});

describe('first sight through the minter (lib/radio.ts generateRadioToken)', () => {
    it('the client\'s first token for their request room writes the row, authored by nobody', async () => {
        const out = await generateRadioToken('5', 'radio-req-SR-K3F9QZ', ORG);
        expect(out.livekitToken).toBe('jwt');
        expect(requestNets()).toHaveLength(1);
        expect(requestNets()[0]).toMatchObject({ request_id: 'SR-K3F9QZ', created_by: null, name: 'Request SR-K3F9QZ' });
    });

    it('the client and a responder joining at once still make one row', async () => {
        await Promise.all([
            generateRadioToken('5', 'radio-req-SR-K3F9QZ', ORG),
            generateRadioToken('6', 'radio-req-SR-K3F9QZ', ORG),
        ]);
        expect(h.minted).toBe(2);
        expect(requestNets()).toHaveLength(1);
    });

    it.each([
        ['a member who is not a party', '8', 'radio-req-SR-K3F9QZ'],
        ['a closed request', '5', 'radio-req-SR-CLOSED'],
        ['another org\'s request', '5', 'radio-req-SR-FOREIGN'],
    ])('a REFUSED mint (%s) writes no row', async (_label, userId, room) => {
        await expect(generateRadioToken(userId, room, ORG)).rejects.toThrow();
        expect(h.minted).toBe(0);
        expect(requestNets()).toEqual([]);
        expect(h.db.writes('comms_nets')).toEqual([]);
    });

    it('a standing channel\'s token writes no net row', async () => {
        await generateRadioToken('6', 'radio-dispatch', ORG);
        expect(h.minted).toBe(1);
        expect(h.db.writes('comms_nets')).toEqual([]);
    });

    it('a failed first-sight write never costs the member their join', async () => {
        h.db.failNext.push({ table: 'comms_nets', verb: 'upsert' });
        const out = await generateRadioToken('5', 'radio-req-SR-K3F9QZ', ORG);
        expect(out.livekitToken).toBe('jwt');
        expect(requestNets()).toEqual([]);
    });
});
