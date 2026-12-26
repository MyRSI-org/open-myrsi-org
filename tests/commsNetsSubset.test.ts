// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { FakeCommsDb, Row } from './fixtures/commsNetsDb';

// =============================================================================
// The `comms_nets` subset (the nets editor's read), through the REAL read router (api/query.ts)
// and the REAL lib/db/comms.ts listNetsForEditor, against the constraint-true fake
// (tests/fixtures/commsNetsDb.ts: unknown columns refused, max-rows 1,000).
//   - a Client is refused whatever their role drifted to (SUBSET_DENIED_TO_CLIENTS), before any read;
//   - the read sits on radio:manage — admin:access alone is not enough.
//   - two orgs share the seeded `dispatch` slug: nothing of one ever reaches the other;
//   - standing and unit nets only: no operation or request net, and no count of one.
//   - each net is an allowlist of the CommsNet keys, and the settings blob's credentials never ride;
//   - a read that came back full says so in `meta` (the 1,000-row ceiling is the cap).
// =============================================================================

const h = vi.hoisted(() => ({
    db: null as unknown as FakeCommsDb,
    ctx: null as unknown,
    user: null as unknown as { id: number; permissions: string[]; role: string; organizationId: string; auth_user_id: string } | null,
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeCommsDb } = await import('./fixtures/commsNetsDb');
    h.db = makeCommsDb();
    return {
        supabase: h.db.client,
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/context', () => ({ resolveContext: async () => h.ctx }));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
vi.mock('../lib/auth', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/auth')>();
    return { ...actual, verifyToken: () => ({ userId: h.user?.id }), tokenIssuedAt: () => new Date(Date.now()) };
});
vi.mock('../lib/db/organizations', () => ({ getAllPricingTiers: async () => [] }));
vi.mock('../lib/db', async () => {
    // The nets read is the real one; the rest of the barrel is what the read router needs.
    const comms = await import('../lib/db/comms');
    return {
        // The harness's stand-in for the system Client ROLE ID check.
        isClientCaller: async (_o: string, u: { role?: string } | null) => u?.role === 'Client',
        getPlatformSettings: async () => ({}),
        getSessionRevocationWatermark: async () => ({ timestamp: null, degraded: false }),
        getUserById: async () => h.user,
        resolveActingUser: async (u: any) => u,
        getUserByAuthId: async () => h.user,
        findActiveBan: async () => null,
        getOrgEnforcement: async () => ({ suspended: false, suspendedAt: null, locked: false, lockedSince: null, memberCount: 1, memberLimit: null, graceUntil: null }),
        isGovernmentEnabled: async () => false,
        isModuleOn: async () => true,
        getOrgFeatures: async () => ({}),
        listNetsForEditor: comms.listNetsForEditor,
    };
});

const query = (await import('../api/query')).default;
const { SUBSET_REQUIRED_PERMISSION, SUBSET_DENIED_TO_CLIENTS, SUBSET_REQUIRED_FEATURE } = await import('../api/query');

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER = 'bbbbbbbb-0000-4000-8000-00000000000b';
const TENANT = { type: 'TENANT', organizationId: ORG, ownerId: 'owner-auth', slug: 'org' };
const MY_NET = '11111111-0000-4000-8000-000000000001';
const THEIR_NET = '22222222-0000-4000-8000-000000000002';
const MY_REQUEST_NET = '33333333-0000-4000-8000-000000000003';
const MY_OP_NET = '44444444-0000-4000-8000-000000000004';
const OP_ID = '55555555-0000-4000-8000-000000000005';
const CLIENT_SECRET = 'enc:SECRET-LIVEKIT-VALUE';

const person = (role: string, permissions: string[]) => ({ id: 6, auth_user_id: 'member-auth', organizationId: ORG, role, permissions, tokensValidFrom: null });

function mockRes() {
    const res: { statusCode: number; body: unknown; headers: Record<string, unknown> } & Record<string, unknown> = { statusCode: 0, body: undefined, headers: {} };
    res.status = (c: number) => { res.statusCode = c; return res; };
    res.json = (b: unknown) => { res.body = b; return res; };
    res.setHeader = (k: string, v: unknown) => { res.headers[k] = v; return res; };
    res.getHeader = (k: string) => res.headers[k];
    return res;
}
interface NetsBody { commsNets: { nets: Array<Record<string, unknown>>; meta: Record<string, unknown> | null; permissionChoices: string[] } }
async function read() {
    const res = mockRes();
    await query({ method: 'GET', query: { target: 'state', subset: 'comms_nets' }, headers: { cookie: 'myrsi_session=tok' } } as never, res as never);
    return res as { statusCode: number; body: NetsBody & { message?: string } };
}
const commsReads = () => h.db.calls.filter(c => c.table === 'comms_nets' || c.table === 'comms_net_access' || c.table === 'radio_channels' || c.table === 'units');

const overlay = (over: Row): Row => ({
    channel_slug: null, unit_id: null, operation_id: null, request_id: null, name: null, legacy_name: null, purpose: null,
    frequency: null, callsign: null, address: null, port: null, url: null, discord_channel_id: null, sort_order: 0, created_by: null, ...over,
});

beforeEach(() => {
    h.db.reset();
    h.ctx = { ...TENANT };
    h.user = person('Dispatcher', ['radio:manage', 'operations:view']);
    h.db.tables.settings = [
        { organization_id: ORG, key: 'radioConfig', value: { channelName: 'dispatch', apiKey: 'enc:KEY', apiSecret: CLIENT_SECRET, url: 'wss://lk.example' } },
        { organization_id: OTHER, key: 'radioConfig', value: { channelName: 'secret' } },
    ];
    h.db.tables.radio_channels = [
        { id: 'dispatch', organization_id: ORG, name: 'Dispatch', type: 'voice', color: '#38bdf8', sort_order: 10 },
        { id: 'tac-1', organization_id: ORG, name: 'Tac 1', type: 'public', color: '#38bdf8', sort_order: 30 },
        { id: 'dispatch', organization_id: OTHER, name: 'Their Dispatch', type: 'voice', color: '#38bdf8', sort_order: 10 },
        { id: 'secret', organization_id: OTHER, name: 'Their Secret Net', type: 'voice', color: '#38bdf8', sort_order: 20 },
    ];
    h.db.tables.units = [
        { id: 3, organization_id: ORG, name: '2nd Squad', sort_order: 1, has_radio_channel: true, linked_channel_id: null },
        { id: 4, organization_id: ORG, name: 'Logistics', sort_order: 2, has_radio_channel: false, linked_channel_id: null },
        { id: 9, organization_id: OTHER, name: 'Their Squad', sort_order: 1, has_radio_channel: true, linked_channel_id: null },
    ];
    h.db.tables.roles = [{ id: 11, organization_id: ORG, name: 'Officer' }];
    h.db.tables.permissions = [
        { id: 1, name: 'radio:manage' }, { id: 2, name: 'user:manage:self' }, { id: 3, name: 'operations:view' }, { id: 4, name: 'Not A Rule' },
    ];
    h.db.tables.service_requests = [{ id: 'SR-K3F9QZ', organization_id: ORG, status: 'Accepted', client_id: 5 }];
    h.db.tables.operations = [{ id: OP_ID, organization_id: ORG }];
    h.db.tables.comms_nets = [
        overlay({ id: 'aaaa0000-0000-4000-8000-000000000001', organization_id: ORG, scope: 'standing', carrier: 'livekit', channel_slug: 'dispatch', purpose: 'Main net', frequency: '251.0' }),
        overlay({ id: MY_NET, organization_id: ORG, scope: 'standing', carrier: 'teamspeak', name: 'Ops TS', address: 'ts.example.com', port: 9987, sort_order: 20 }),
        overlay({ id: 'aaaa0000-0000-4000-8000-000000000003', organization_id: ORG, scope: 'unit', carrier: 'livekit', unit_id: 3, purpose: 'Squad chatter' }),
        overlay({ id: MY_REQUEST_NET, organization_id: ORG, scope: 'request', carrier: 'livekit', request_id: 'SR-K3F9QZ', name: 'Request SR-K3F9QZ', legacy_name: 'OPS-K3F9QZ' }),
        // An operation's net on a written carrier.
        overlay({ id: MY_OP_NET, organization_id: ORG, scope: 'operation', carrier: 'teamspeak', operation_id: OP_ID, name: 'Op Nightfall TS' }),
        // The other org, sharing the `dispatch` slug.
        overlay({ id: 'bbbb0000-0000-4000-8000-000000000001', organization_id: OTHER, scope: 'standing', carrier: 'livekit', channel_slug: 'dispatch', purpose: 'THEIR-PURPOSE' }),
        overlay({ id: THEIR_NET, organization_id: OTHER, scope: 'standing', carrier: 'mumble', name: 'Their Mumble', sort_order: 15 }),
    ];
    h.db.tables.comms_net_access = [
        { id: 1, organization_id: ORG, net_id: 'aaaa0000-0000-4000-8000-000000000001', mode: 'hear', preset: 'everyone', unit_id: null, permission: null, role_id: null },
        { id: 2, organization_id: ORG, net_id: 'aaaa0000-0000-4000-8000-000000000003', mode: 'speak', preset: 'role', unit_id: null, permission: null, role_id: 11 },
        { id: 3, organization_id: OTHER, net_id: 'bbbb0000-0000-4000-8000-000000000001', mode: 'hear', preset: 'on_duty', unit_id: null, permission: null, role_id: null },
    ];
});

describe('the gates', () => {
    it('is registered on comms:manage, Client-refused, and on no module switch', () => {
        expect(SUBSET_REQUIRED_PERMISSION.comms_nets).toBe('comms:manage');
        expect(SUBSET_DENIED_TO_CLIENTS).toContain('comms_nets');
        expect(SUBSET_REQUIRED_FEATURE).not.toHaveProperty('comms_nets');
    });

    it('a comms:manage-only member reads it, as a radio:manage holder does', async () => {
        h.user = person('Comms Lead', ['comms:manage']);
        expect((await read()).statusCode).toBe(200);
    });

    it('a Client is refused even holding radio:manage, before any read', async () => {
        h.user = person('Client', ['radio:manage', 'request:create']);
        const res = await read();
        expect(res.statusCode).toBe(403);
        expect(res.body.message).toBe('This area is not available to clients.');
        expect(commsReads()).toEqual([]);
    });

    it.each([
        [['operations:view', 'request:accept']],
        [['admin:access']],
        [[]],
    ])('a member holding %j is refused, before any read', async (perms) => {
        h.user = person('Member', perms);
        const res = await read();
        expect(res.statusCode).toBe(403);
        expect(commsReads()).toEqual([]);
    });
});

describe('what a radio manager reads', () => {
    it('this org\'s standing nets in order, then its unit nets — never the other org\'s, never a request net', async () => {
        const res = await read();
        expect(res.statusCode).toBe(200);
        const nets = res.body.commsNets.nets;
        expect(nets.map(n => n.key)).toEqual(['channel:dispatch', `net:${MY_NET}`, 'channel:tac-1', 'unit:3']);
        // Everything but the picker's names, which are the global catalogue's words (`operations:view`,
        // `request:…`), not this org's rows — they are pinned in their own block below.
        expect(Object.keys(res.body)).toEqual(['commsNets']);
        expect(Object.keys(res.body.commsNets).sort()).toEqual(['meta', 'nets', 'permissionChoices']);
        const text = JSON.stringify({ nets: res.body.commsNets.nets, meta: res.body.commsNets.meta });
        for (const leak of ['Their Dispatch', 'Their Secret Net', 'THEIR-PURPOSE', 'Their Mumble', THEIR_NET, 'Their Squad', 'on_duty']) {
            expect(text, leak).not.toContain(leak);
        }
        for (const req of [MY_REQUEST_NET, 'SR-K3F9QZ', 'OPS-K3F9QZ', 'request']) expect(text, req).not.toContain(req);
        for (const op of [MY_OP_NET, OP_ID, 'Nightfall', 'operation']) expect(text, op).not.toContain(op);
    });

    it('asks the database for standing and unit overlays only: op and request rows never leave it', async () => {
        await read();
        const overlayRead = h.db.calls.find(c => c.table === 'comms_nets' && c.verb === 'select');
        expect(overlayRead?.filters).toContainEqual(['in', 'scope', ['standing', 'unit']]);
    });

    it('each net reads through its own store: the channel\'s name, the overlay\'s words, the unit\'s real name', async () => {
        const nets = (await read()).body.commsNets.nets;
        const byKey = Object.fromEntries(nets.map(n => [n.key, n]));
        expect(byKey['channel:dispatch']).toEqual({
            key: 'channel:dispatch', scope: 'standing', carrier: 'livekit', name: 'Dispatch', legacyName: null,
            purpose: 'Main net', frequency: '251.0', callsign: null, address: null, port: null, url: null, discordChannelId: null,
            sortOrder: 10, isStartNet: true, channelSlug: 'dispatch', access: { hear: [{ preset: 'everyone' }], speak: [] },
        });
        expect(byKey[`net:${MY_NET}`]).toMatchObject({ scope: 'standing', carrier: 'teamspeak', name: 'Ops TS', address: 'ts.example.com', port: 9987, isStartNet: false, sortOrder: 20 });
        expect(byKey['channel:tac-1']).toMatchObject({ name: 'Tac 1', purpose: null, isStartNet: false, access: { hear: [], speak: [] } });
        expect(byKey['unit:3']).toEqual({
            key: 'unit:3', scope: 'unit', carrier: 'livekit', name: '2nd Squad', legacyName: 'SQD-2ND',
            purpose: 'Squad chatter', frequency: null, callsign: null, address: null, port: null, url: null, discordChannelId: null,
            sortOrder: 1, isStartNet: false, unitId: 3, access: { hear: [], speak: [{ preset: 'role', roleId: 11 }] },
        });
        // A unit with its net switched off has no net.
        expect(nets.find(n => n.key === 'unit:4')).toBeUndefined();
    });

    it('every net is the CommsNet allowlist and nothing else; the start net\'s credentials never ride', async () => {
        const res = await read();
        const allowed = new Set(['key', 'scope', 'carrier', 'name', 'legacyName', 'purpose', 'frequency', 'callsign', 'address', 'port', 'url', 'discordChannelId', 'sortOrder', 'isStartNet', 'unitId', 'channelSlug', 'unusable', 'access']);
        for (const n of res.body.commsNets.nets) for (const k of Object.keys(n)) expect(allowed.has(k), k).toBe(true);
        const text = JSON.stringify(res.body);
        for (const secret of [CLIENT_SECRET, 'enc:KEY', 'wss://lk.example', 'organization_id', 'created_by']) expect(text).not.toContain(secret);
        // The start net is read as ONE json key: the credential-bearing blob is never selected whole.
        const settingsRead = h.db.calls.find(c => c.table === 'settings');
        expect(settingsRead?.columns).toBe('value->>channelName');
    });

    it('every read is scoped to the org and bounded: the nets capped at 1,000, the lists counted then paged for the listed nets', async () => {
        await read();
        const all = h.db.calls.filter(c => c.verb === 'select' && c.table !== 'settings');
        expect([...new Set(all.map(c => c.table))].sort()).toEqual(['comms_net_access', 'comms_nets', 'permissions', 'radio_channels', 'units']);
        // The permission catalogue is global (it has no org column): one read of names, capped.
        expect(all.filter(c => c.table === 'permissions').map(c => [c.columns, c.limit, c.filters])).toEqual([['name', 1000, []]]);
        const reads = all.filter(c => c.table !== 'permissions');
        for (const c of reads) {
            expect(c.filters, c.table).toContainEqual(['eq', 'organization_id', ORG]);
            if (c.table !== 'comms_net_access') {
                expect(c.limit, c.table).toBe(1000);
                continue;
            }
            // The lists: a head count, then pages to it, only for the nets the editor lists.
            expect(c.filters).toContainEqual(['in', 'net_id', ['aaaa0000-0000-4000-8000-000000000001', 'aaaa0000-0000-4000-8000-000000000003', MY_NET]]);
            if (!c.head) expect(c.range?.[1] ?? Infinity).toBeLessThan(1000);
        }
        expect(reads.filter(c => c.table === 'comms_net_access').map(c => c.head)).toEqual([true, false]);
    });

    it('says the window is complete when it is', async () => {
        const meta = (await read()).body.commsNets.meta;
        expect(meta).toEqual({ cap: 1000, returned: 3, saturated: false, oldestIncludedAt: null });
    });

    it('says the list may be missing nets when a read comes back at the 1,000-row ceiling', async () => {
        for (let i = 0; i < 1000; i++) {
            h.db.tables.radio_channels.push({ id: `bulk-${String(i).padStart(4, '0')}`, organization_id: ORG, name: `Bulk ${i}`, sort_order: 100 + i });
        }
        const res = await read();
        expect(res.statusCode).toBe(200);
        expect(res.body.commsNets.meta).toEqual({ cap: 1000, returned: 1000, saturated: true, oldestIncludedAt: null });
    });

    it('is applied the editor still lists the legacy nets (no overlay, so no list is asked for)', async () => {
        h.db.failNext.push({ table: 'comms_nets', verb: 'select', error: { code: '42P01', message: 'relation does not exist' } });
        const res = await read();
        expect(res.statusCode).toBe(200);
        expect(res.body.commsNets.nets.map(n => n.key)).toEqual(['channel:dispatch', 'channel:tac-1', 'unit:3']);
        expect(h.db.calls.filter(c => c.table === 'comms_net_access')).toEqual([]);
    });

    it('a legacy channel the minter reads as a unit room is listed flagged unusable, through the route', async () => {
        h.db.tables.radio_channels.push({ id: 'unit-1', organization_id: ORG, name: 'Unit 1', type: 'public', color: '#38bdf8', sort_order: 40 });
        const nets = (await read()).body.commsNets.nets;
        expect(nets.find(n => n.key === 'channel:unit-1')).toMatchObject({ unusable: true, purpose: null, access: { hear: [], speak: [] } });
        expect(nets.filter(n => n.unusable === true).map(n => n.key)).toEqual(['channel:unit-1']);
    });

    it('a real read failure is a 500 with no database text', async () => {
        h.db.failNext.push({ table: 'radio_channels', verb: 'select' });
        const res = await read();
        expect(res.statusCode).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('DB-TEXT');
    });
});

describe('the permission picker rides with the nets', () => {
    it('permissionChoices: the catalogue\'s names a rule can carry, sorted — never user:manage:self — and the reply carries nothing else new', async () => {
        const res = await read();
        expect(res.statusCode).toBe(200);
        expect(res.body.commsNets.permissionChoices).toEqual(['operations:view', 'radio:manage']);
        expect(Object.keys(res.body.commsNets).sort()).toEqual(['meta', 'nets', 'permissionChoices']);
        // Names only: no catalogue id or description rides.
        const reads = h.db.calls.filter(c => c.table === 'permissions');
        expect(reads.map(c => c.columns)).toEqual(['name']);
    });

    it('the picker is still offered (the catalogue is not an 011 table)', async () => {
        h.db.failNext.push({ table: 'comms_nets', verb: 'select', error: { code: '42P01', message: 'relation does not exist' } });
        const res = await read();
        expect(res.statusCode).toBe(200);
        expect(res.body.commsNets.permissionChoices).toEqual(['operations:view', 'radio:manage']);
    });

    it('a catalogue read that fails is a 500 with no database text — never a reply with the preset silently missing', async () => {
        h.db.failNext.push({ table: 'permissions', verb: 'select' });
        const res = await read();
        expect(res.statusCode).toBe(500);
        expect(JSON.stringify(res.body)).not.toContain('DB-TEXT');
        expect(res.body.commsNets).toBeUndefined();
    });

    it('a Client never reaches the catalogue read', async () => {
        h.user = person('Client', ['radio:manage']);
        await read();
        expect(h.db.calls.filter(c => c.table === 'permissions')).toEqual([]);
    });
});
