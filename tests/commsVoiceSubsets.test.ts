// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FakeVoiceDb } from './fixtures/commsVoiceDb';

// =============================================================================
// The dock's two reads, through the REAL read router (api/query.ts) and the REAL lib/db/commsHear.ts
// listVoiceNets / lib/db/commsVoice.ts getVoiceInbox, over the constraint-true fake. voice_nets the nets
// the CALLER can hear (the floor in bulk), the start net, the units they lead.
//                A Client: only their own open requests' nets — no standing net, no unit net. voice_inbox the CALLER's
//                own open orders and the calls pinned on their own live lease's nets. Neither is permission-gated nor
//                Client-denied (a Client's request net rides them), and neither takes a subject from the query string:
//                the server scopes both to the authed member. A failed read is a 500, never an empty list, and never a
//                list without a net: the dock leaves whatever a list omits (the last describe of voice_nets, with the
//                REAL office resolver and the route's strict read).
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeVoiceDb,
    real: {} as Record<string, (...args: never[]) => unknown>,
    ctx: null as unknown,
    user: null as unknown,
    /** The member's seats, as readLiveOfficeSeats reads them. */
    seats: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeVoiceDb } = await import('./fixtures/commsVoiceDb');
    h.db = makeVoiceDb();
    const base = h.db.client as { from: (table: string) => unknown };
    const from = base.from.bind(base);
    // The fake does not model the office embed, so the seat read is answered here, and fails through failNext as any read does.
    const seatRead = (): unknown => {
        const read: unknown = new Proxy({}, {
            get: (_t, key) => (key !== 'then' ? () => read : (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
                const at = h.db.failNext.findIndex(f => f.table === 'government_position_holders');
                if (at < 0) return Promise.resolve({ data: h.seats, error: null }).then(ok, no);
                h.db.failNext.splice(at, 1);
                return Promise.resolve({ data: null, error: { code: '57014', message: 'seat_table timeout' } }).then(ok, no);
            }),
        });
        return read;
    };
    return {
        supabase: { ...base, from: (table: string) => (table === 'government_position_holders' ? seatRead() : from(table)) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: (h.user as { id?: number } | null)?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async () => null }));
vi.mock('../lib/db/organizations', () => ({
    getAllPricingTiers: async () => [],
    // The floor in bulk refuses a suspended org; the answer for this suite's living orgs.
    getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
}));
vi.mock('../lib/db', () => {
    const lazy = (name: string) => (...args: never[]) => h.real[name](...args);
    return {
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: lazy('resolveActingUser'),
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        isGovernmentEnabled: async () => false,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        isClientCaller: lazy('isClientCaller'),
        listVoiceNets: lazy('listVoiceNets'),
        getVoiceInbox: lazy('getVoiceInbox'),
    };
});

const usersDb = await import('../lib/db/users');
const common = await import('../lib/db/common');
const hear = await import('../lib/db/commsHear');
const voiceDb = await import('../lib/db/commsVoice');
const offices = await import('../lib/db/officeGrants');
const PASS_THROUGH = async (u: unknown): Promise<unknown> => u;
Object.assign(h.real, { isClientCaller: common.isClientCaller, listVoiceNets: hear.listVoiceNets, getVoiceInbox: voiceDb.getVoiceInbox, resolveActingUser: PASS_THROUGH });

const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_FEATURE } = await import('../api/query');
const { parseVoiceNets, parseVoiceInbox } = await import('../lib/commsVoice');
const { cache } = await import('../lib/cache');
const W = await import('./fixtures/commsVoiceWorld');
const { ORG, OTHER, M, R, isoIn, seedWorld, seedLease } = W;
const { member } = await import('./fixtures/commsVoiceDb');

beforeEach(async () => {
    seedWorld(h.db);
    cache.clear();
    await as(M.dispatcher);
});

async function as(id: number, org: string = ORG): Promise<void> {
    h.ctx = { type: 'TENANT', organizationId: org, ownerId: 'owner-auth', slug: 'org' };
    const u = await usersDb.getUserById(id, org);
    h.user = u ? { ...u, auth_user_id: `auth-${id}`, tokensValidFrom: null } : null;
}

function mockRes() {
    const res: Record<string, unknown> & { statusCode: number; body: Record<string, unknown> } = { statusCode: 0, body: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: Record<string, unknown>) => { res.body = b; return res; };
    res.setHeader = () => res;
    res.getHeader = () => undefined;
    return res;
}
async function read(subset: string, extra: Record<string, string> = {}) {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', subset, ...extra }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res;
}
async function nets() {
    const res = await read('voice_nets');
    expect(res.statusCode).toBe(200);
    const landed = parseVoiceNets(res.body.voiceNets);
    expect(landed, 'the landing guard takes the answer whole').not.toBeNull();
    return landed!;
}

describe('the gates', () => {
    it('neither subset is permission-gated, Client-denied or switched by a module: the server scopes both to the caller', () => {
        for (const s of ['voice_nets', 'voice_inbox']) {
            expect(SUBSET_REQUIRED_PERMISSION, s).not.toHaveProperty(s);
            expect(SUBSET_DENIED_TO_CLIENTS, s).not.toContain(s);
            expect(SUBSET_REQUIRED_FEATURE, s).not.toHaveProperty(s);
        }
    });
});

describe('voice_nets — the nets the caller can hear', () => {
    it('a comms manager: every usable standing net (LiveKit and written), every unlinked radio-on unit, their own open requests; the start net; no op net', async () => {
        const read = await nets();
        expect(read.nets.map(n => n.room ?? n.key)).toEqual(['radio-dispatch', 'net:c0c0c0c0-0000-4000-8000-000000000002', 'radio-ops', 'radio-unit-10', 'radio-unit-20']);
        expect(read.startRoom).toBe('radio-dispatch');
        expect(read.leadsUnitIds).toEqual([]);
        expect(read.nets.find(n => n.key === 'net:c0c0c0c0-0000-4000-8000-000000000002')).toMatchObject({ carrier: 'teamspeak', room: null, name: 'Ops TS', address: 'ts.example.com', port: 9987 });
    });

    it('a member: the standing nets, their OWN unit\'s, the open requests they crew; never a request they are no party to', async () => {
        await as(M.onDuty);
        const read = await nets();
        expect(read.nets.map(n => n.room ?? n.key)).toEqual(['radio-dispatch', 'net:c0c0c0c0-0000-4000-8000-000000000002', 'radio-ops', 'radio-unit-10', 'radio-req-SR-OPEN01']);
        expect(read.nets.find(n => n.room === 'radio-req-SR-OPEN01')).toMatchObject({ scope: 'request', requestId: 'SR-OPEN01', key: null, name: 'Request SR-OPEN01' });
        expect(JSON.stringify(read)).not.toContain('clientUserId');
    });

    it('a unit lead learns the units they lead', async () => {
        await as(M.lead);
        expect((await nets()).leadsUnitIds).toEqual([10]);
    });

    it('a linked unit\'s net IS its standing channel (no second room), and a radio-off unit has none', async () => {
        h.db.tables.users.find(u => u.id === M.noUnit)!.unit_id = 40;
        await as(M.noUnit);
        expect((await nets()).nets.map(n => n.room).filter(r => r?.startsWith('radio-unit-'))).toEqual([]);
        h.db.tables.users.find(u => u.id === M.noUnit)!.unit_id = 30;
        await as(M.noUnit);
        expect((await nets()).nets.map(n => n.room).filter(r => r?.startsWith('radio-unit-'))).toEqual([]);
    });

    it("a Client: ONLY their own open requests' nets — no standing net, no unit net, no start net, no led unit, whatever their role drifted to", async () => {
        await as(M.client);
        let read = await nets();
        expect(read.nets.map(n => n.room)).toEqual(['radio-req-SR-OPEN01']);
        expect(read.startRoom).toBeNull();
        expect(read.leadsUnitIds).toEqual([]);
        // A Client with radio:manage and a unit, who leads it: still only their requests (none here).
        await as(M.driftedClient);
        read = await nets();
        expect(read).toEqual({ nets: [], startRoom: null, leadsUnitIds: [] });
    });

    it('never another org\'s: their nets, units and requests stay theirs', async () => {
        await as(M.otherMember, OTHER);
        const read = await nets();
        // Their standing nets in their order (the written Mumble net sorts first), and their own open request.
        expect(read.nets.map(n => n.name)).toEqual(['Their Mumble', 'Their Dispatch', 'Request SR-THEIRS']);
        expect(JSON.stringify(read)).not.toMatch(/Rescue|SR-OPEN|Ops TS/);
    });

    it('a failed read is a 500, never an empty list', async () => {
        h.db.failNext.push({ table: 'radio_channels', verb: 'select' });
        const res = await read('voice_nets');
        expect(res.statusCode).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('voice_table');
    });

    it('a Client role that cannot be placed is a 500 too, never a Client\'s list (the dock leaves whatever a list omits)', async () => {
        const client = h.db.tables.roles.find((r) => r.organization_id === ORG && String(r.name).toLowerCase() === 'client')!;
        client.name = 'Customers';
        // Renamed alone, the Client is placed by elimination (lib/clientRolePlacement.ts); beside a renamed Member it is not.
        h.db.tables.roles.find((r) => r.organization_id === ORG && String(r.name).toLowerCase() === 'member')!.name = 'Crew';
        cache.clear();
        const res = await read('voice_nets');
        expect(res.statusCode).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('nets":');
    });
});

describe('voice_nets — a grant read that failed never lists a member off a net they hold through an office', () => {
    const officeGives = (name: string): void => {
        h.db.tables.office_grant_policy = [{ organization_id: ORG, grants_enabled: true, released: [name], updated_at: isoIn(-1000) }];
        h.seats = [{ position_id: 77, term_ends_at: null, position: { organization_id: ORG, archived_at: null, permissions_granted: [name] } }];
    };
    const roomsIn = (res: { body: Record<string, unknown> }): Array<string | null> => parseVoiceNets(res.body.voiceNets)!.nets.map(n => n.room);
    const failing = (table: string, times: number): void => {
        cache.clear();
        h.db.failNext.length = 0;
        h.db.failNext.push(...Array.from({ length: times }, () => ({ table, verb: 'select' as const })));
    };

    beforeEach(async () => {
        h.real.resolveActingUser = offices.resolveActingUser as never;
        h.db.tables.settings.push({ organization_id: ORG, key: 'governmentsConfig', value: { enabled: true } });
        officeGives('comms:manage');
        await as(M.onDuty);
    });
    afterEach(() => {
        h.real.resolveActingUser = PASS_THROUGH as never;
        h.seats = [];
        h.db.failNext.length = 0;
    });

    it('every read answering: the net they hold only through the office is listed', async () => {
        expect(roomsIn(await read('voice_nets'))).toContain('radio-unit-20');
    });

    it('one seat read failing: the request folds it to role grants, the strict read answers, and the net stays', async () => {
        failing('government_position_holders', 1);
        const res = await read('voice_nets');
        expect(res.statusCode).toBe(200);
        expect(roomsIn(res)).toContain('radio-unit-20');
    });

    it('the seat read failing for good: a 500 in plain words, so the dock keeps every net', async () => {
        failing('government_position_holders', 2);
        const res = await read('voice_nets');
        expect(res.statusCode).toBe(500);
        expect(res.body.voiceNets).toBeUndefined();
        expect(JSON.stringify(res.body)).not.toContain('seat_table');
    });

    it('staff only through an office: a 500, never a 200 with no standing net at all', async () => {
        h.db.tables.users.push(member(h.db, { id: 70, org: ORG, roleId: R.member, perms: ['user:manage:self'], name: 'Officer' }));
        officeGives('operations:view');
        await as(70);
        expect(roomsIn(await read('voice_nets'))).toEqual(expect.arrayContaining(['radio-dispatch', 'radio-ops']));

        failing('government_position_holders', 2);
        expect((await read('voice_nets')).statusCode).toBe(500);
    });

    for (const table of ['office_grant_policy', 'settings', 'roles', 'government_position_holders']) {
        it(`${table}, failed once or for good, cold: a 500 or the whole list, never a 200 that omits the net`, async () => {
            for (const times of [1, 2, 3, 40]) {
                failing(table, times);
                const res = await read('voice_nets');
                expect([200, 500], `${table} x${times}`).toContain(res.statusCode);
                if (res.statusCode === 200) expect(roomsIn(res), `${table} x${times}`).toContain('radio-unit-20');
            }
        });
    }
});

describe('voice_inbox — my open orders and the calls pinned on my nets', () => {
    it('only the caller\'s own open, unexpired orders, the actor named when shown; calls only on the nets of their own live lease', async () => {
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        await voiceDb.createMoves(ORG, { actorId: M.dispatcher, room: 'radio-dispatch', netName: 'Dispatch', reason: 'Need you', targetUserIds: [M.offDuty, M.unit20] });
        await voiceDb.createNetCall(ORG, { senderId: M.dispatcher, room: 'radio-ops', netName: 'Ops', body: 'Hold.' });
        await voiceDb.createNetCall(ORG, { senderId: M.dispatcher, room: 'radio-unit-20', netName: '2nd Recovery', body: 'Not yours.' });
        await as(M.offDuty);
        const res = await read('voice_inbox', { userId: String(M.unit20) });
        expect(res.statusCode).toBe(200);
        const inbox = parseVoiceInbox(res.body.voiceInbox);
        expect(inbox).not.toBeNull();
        expect(inbox!.moves).toHaveLength(1);
        expect(inbox!.moves[0]).toMatchObject({ outcome: 'asked', room: 'radio-dispatch', netName: 'Dispatch', actorName: 'Kael', fromRoom: 'radio-ops', reason: 'Need you' });
        expect(inbox!.calls.map(c => [c.room, c.senderName, c.body])).toEqual([['radio-ops', 'Kael', 'Hold.']]);
    });

    it('an answered, lapsed or withdrawn order and an expired call are gone; a departed actor reads as a former member', async () => {
        seedLease(h.db, M.offDuty, ORG, { talk: 'radio-ops' });
        await voiceDb.createMoves(ORG, { actorId: M.dispatcher, room: 'radio-dispatch', netName: 'Dispatch', reason: null, targetUserIds: [M.offDuty] });
        h.db.tables.users.find(u => u.id === M.dispatcher)!.deleted_at = '2026-10-01T00:00:00Z';
        await as(M.offDuty);
        expect(parseVoiceInbox((await read('voice_inbox')).body.voiceInbox)!.moves[0].actorName).toBe('A former member');
        h.db.tables.comms_moves[0].expires_at = isoIn(-1);
        expect(parseVoiceInbox((await read('voice_inbox')).body.voiceInbox)!.moves).toEqual([]);
    });

    it('no lease, no calls: a member off voice reads no pinned call', async () => {
        await voiceDb.createNetCall(ORG, { senderId: M.dispatcher, room: 'radio-ops', netName: 'Ops', body: 'Hold.' });
        await as(M.onDuty);
        expect(parseVoiceInbox((await read('voice_inbox')).body.voiceInbox)).toEqual({ moves: [], calls: [] });
    });

    it('a failed read is a 500, never an empty inbox', async () => {
        await as(M.onDuty);
        h.db.failNext.push({ table: 'comms_moves', verb: 'select' });
        expect((await read('voice_inbox')).statusCode).toBe(500);
    });
});
