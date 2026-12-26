import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ID, ORG, OTHER_ORG, CLIENT_ROLE, driver, resetWorld, world } from './fixtures/qmUnitAskWorld';
import type { OrgPlace } from '../types';

// =============================================================================
// A ship place names its hull: asserted in the org, refused on a Private hull
// =============================================================================
// Through the REAL dispatcher and read router over the row store. A place names its hull to every store reader, so a hull nobody else may
// see is refused at the write and withheld at the read; the refusal reads the same for a foreign hull as for a Private one (no oracle).

vi.mock('../lib/supabaseServer.js', async () => (await import('./fixtures/qmUnitAskWorld')).supabaseServerMock());
vi.mock('../lib/context', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { resolveContext: async () => w.world.ctx }; });
vi.mock('../lib/audit', async () => { const w = await import('./fixtures/qmUnitAskWorld'); return { securityAudit: (r: Record<string, unknown>) => { w.world.audits.push(r); }, auditLog: vi.fn() }; });
vi.mock('../lib/auth', async (io) => { const w = await import('./fixtures/qmUnitAskWorld'); return { ...(await io<typeof import('../lib/auth')>()), verifyToken: () => ({ userId: w.world.user?.id }), tokenIssuedAt: () => new Date(Date.now()) }; });
vi.mock('../lib/push.js', () => ({ sendPushToUsers: async () => undefined, sendPushToStaff: async () => undefined, sendPushToCommand: async () => undefined, sendPushToPermission: async () => undefined }));
vi.mock('../lib/db/notifications', async (io) => (await import('./fixtures/qmUnitAskWorld')).notificationsMock(await io<object>()));
vi.mock('../lib/db/users', async (io) => (await import('./fixtures/qmUnitAskWorld')).usersMock(await io<object>()));
vi.mock('../lib/db/common', async (io) => (await import('./fixtures/qmUnitAskWorld')).commonMock(await io<object>()));
vi.mock('../lib/db', async (io) => (await import('./fixtures/qmUnitAskWorld')).dbMock(await io<object>()));

const services = (await import('../api/services')).default;
const query = (await import('../api/query')).default;
const { perUserActionLimiter } = await import('../api/services');
const { cache } = await import('../lib/cache');
const { as, read } = driver(services as never, query as never);

const HULL = { magpie: 101, secret: 102, retired: 103, gone: 104, client: 105, org: 106, sold: 107, theirs: 151 };
const PLACE = { ship: 301, hangar: 302, theirs: 351 };
const ship = { id: 1, name: 'Cutlass Black' };
const owner = (over: Record<string, unknown> = {}) => ({ id: ID.m1, name: 'Secret Owner', avatar_url: null, role_id: 5, deleted_at: null, ...over });
const hullRow = (id: number, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, user_id: ID.m1, ship_id: 1, custom_name: `Hull ${id}`, status: 'Active', claim_level: 'visible', org_owned: false, archived_at: null,
    condition: 'flyable', ship, owner: owner(), ...over,
});
const placeRow = (id: number, over: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, name: `Place ${id}`, type: 'ship', parent_id: null, description: null, sort_order: 0, created_at: 't', updated_at: 't',
    platform_location_id: null, archived_at: null, archived_by_id: null, user_ship_id: null, platform_location: null, hull: null, ...over,
});
const placeOf = (id: number) => world.fake.tables.quartermaster_locations.find((p) => p.id === id)!;
const writes = () => world.fake.calls.filter((c) => c.table === 'quartermaster_locations' && c.verb !== 'select');

beforeEach(() => {
    resetWorld();
    cache.clear();
    perUserActionLimiter._reset();
    const t = world.fake.tables;
    t.user_ships = [
        hullRow(HULL.magpie, { custom_name: 'Magpie' }),
        hullRow(HULL.secret, { claim_level: 'private' }),
        hullRow(HULL.retired, { archived_at: '2026-11-01T00:00:00.000Z', archive_reason: 'sold' }),
        hullRow(HULL.sold, { status: 'Sold' }),
        hullRow(HULL.gone, { owner: owner({ deleted_at: '2026-11-01T00:00:00.000Z' }) }),
        hullRow(HULL.client, { owner: owner({ role_id: CLIENT_ROLE }) }),
        hullRow(HULL.org, { org_owned: true, custom_name: 'Org Hauler', owner: null }),
        hullRow(HULL.theirs, { organization_id: OTHER_ORG, user_id: ID.stranger, custom_name: 'Their Hull', owner: owner({ id: ID.stranger }) }),
    ];
    t.quartermaster_locations = [placeRow(PLACE.ship), placeRow(PLACE.hangar, { type: 'hangar' }), placeRow(PLACE.theirs, { organization_id: OTHER_ORG })];
    world.users[ID.qm].permissions = [...(world.users[ID.qm].permissions as string[]), 'fleet:view'];
});

// A SecurityDenial answers 500 with its own words and one audit record (the dispatcher's catch-all; tests/logisticsSupply.test.ts).
const denied = (res: { statusCode: number; body: unknown }, event: string) => {
    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).toContain('Pick a hull from the register.');
    expect(world.audits.filter((a) => a.event === event)).toHaveLength(1);
    expect(writes()).toHaveLength(0);
};

describe('the write', () => {
    it('a ship place names a live hull of this org on create and on update', async () => {
        const made = await as(ID.qm, 'org:places:create', { name: 'Aboard Magpie', type: 'ship', userShipId: HULL.magpie });
        expect(made.statusCode, JSON.stringify(made.body)).toBe(200);
        expect(world.fake.tables.quartermaster_locations.at(-1)).toMatchObject({ name: 'Aboard Magpie', type: 'ship', user_ship_id: HULL.magpie, organization_id: ORG });
        const moved = await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: HULL.org });
        expect(moved.statusCode, JSON.stringify(moved.body)).toBe(200);
        expect(placeOf(PLACE.ship).user_ship_id).toBe(HULL.org);
    });
    it('another org\'s hull is the cross-org denial on both paths, nothing written', async () => {
        denied(await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: HULL.theirs }), 'authz.cross_org.denied');
        world.audits = [];
        denied(await as(ID.qm, 'org:places:create', { name: 'X', type: 'ship', userShipId: HULL.theirs }), 'authz.cross_org.denied');
    });
    it('a hull id nobody holds reads the same', async () => {
        denied(await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: 99_999 }), 'authz.cross_org.denied');
    });
    it('a Private hull is refused on both paths, in the same words as a foreign one, nothing written', async () => {
        denied(await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: HULL.secret }), 'authz.denied');
        world.audits = [];
        denied(await as(ID.qm, 'org:places:create', { name: 'X', type: 'ship', userShipId: HULL.secret }), 'authz.denied');
    });
    it('a Private hull is refused to its own owner too: the place would name it to everyone else', async () => {
        world.fake.tables.user_ships.find((h) => h.id === HULL.secret)!.user_id = ID.qm;
        denied(await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: HULL.secret }), 'authz.denied');
    });
    it('a retired hull, a v15-Sold one, a departed member\'s and a Client\'s are refused the same way', async () => {
        for (const id of [HULL.retired, HULL.sold, HULL.gone, HULL.client]) {
            denied(await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: id }), 'authz.denied');
            world.audits = [];
        }
    });
    it('only a ship place names a hull', async () => {
        const res = await as(ID.qm, 'org:places:update', { placeId: PLACE.hangar, userShipId: HULL.magpie });
        expect(res.statusCode).not.toBe(200);
        expect(JSON.stringify(res.body)).toContain('Only a ship place can name a hull.');
        const made = await as(ID.qm, 'org:places:create', { name: 'X', type: 'hangar', userShipId: HULL.magpie });
        expect(made.statusCode).not.toBe(200);
        expect(writes()).toHaveLength(0);
    });
    it('a place that stops being a ship stops naming one (044\'s CHECK), and a kept id with it is refused', async () => {
        placeOf(PLACE.ship).user_ship_id = HULL.magpie;
        const keep = await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, type: 'hangar', userShipId: HULL.magpie });
        expect(keep.statusCode).not.toBe(200);
        expect(placeOf(PLACE.ship).user_ship_id).toBe(HULL.magpie);
        const res = await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, type: 'hangar' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(placeOf(PLACE.ship)).toMatchObject({ type: 'hangar', user_ship_id: null });
    });
    it('null clears it; a rename beside a hull gone Private does not trip over it and leaves it', async () => {
        placeOf(PLACE.ship).user_ship_id = HULL.secret;
        expect((await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, name: 'New name' })).statusCode).toBe(200);
        expect(placeOf(PLACE.ship)).toMatchObject({ name: 'New name', user_ship_id: HULL.secret });
        expect((await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: HULL.secret })).statusCode).toBe(200);
        expect((await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: null })).statusCode).toBe(200);
        expect(placeOf(PLACE.ship).user_ship_id).toBeNull();
    });
    it('a place of another org stays the denial, whatever the hull', async () => {
        const res = await as(ID.qm, 'org:places:update', { placeId: PLACE.theirs, userShipId: HULL.magpie });
        expect(res.statusCode).toBe(500);
        expect(world.audits.filter((a) => a.event === 'authz.cross_org.denied')).toHaveLength(1);
        expect(world.fake.tables.quartermaster_locations.find((p) => p.id === PLACE.theirs)!.user_ship_id).toBeNull();
    });
    it('a hull id that is no id is refused before any read', async () => {
        const before = world.fake.calls.filter((c) => c.table === 'user_ships').length;
        for (const bad of ['abc', -3, 1.5, {}]) {
            expect((await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: bad })).statusCode).not.toBe(200);
        }
        expect(world.fake.calls.filter((c) => c.table === 'user_ships').length).toBe(before);
    });
    it('a digit string is read as the id, as every place id is, and written as a number', async () => {
        const res = await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: String(HULL.magpie) });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        expect(placeOf(PLACE.ship).user_ship_id).toBe(HULL.magpie);
    });
    it('a member without org:places:manage is stopped at the map', async () => {
        const res = await as(ID.m1, 'org:places:update', { placeId: PLACE.ship, userShipId: HULL.magpie });
        expect(res.statusCode).toBe(403);
        expect(placeOf(PLACE.ship).user_ship_id).toBeNull();
    });
});

describe('the read: a place says only what may be said', () => {
    const named = (over: Record<string, unknown> = {}) => hullRow(HULL.magpie, { custom_name: 'Magpie', ...over });
    const listed = async (hull: Record<string, unknown>) => {
        placeOf(PLACE.ship).user_ship_id = HULL.magpie;
        placeOf(PLACE.ship).hull = hull;
        const res = await read(ID.qm, { subset: 'places' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const body = res.body as unknown as { places?: OrgPlace[] } | OrgPlace[];
        const rows = Array.isArray(body) ? body : (body.places ?? []);
        return rows.find((p) => p.id === PLACE.ship)!;
    };
    it('its name and its model, and no owner', async () => {
        const p = await listed(named());
        expect(p.userShipId).toBe(HULL.magpie);
        expect(p.hull).toEqual({ id: HULL.magpie, name: 'Magpie', model: 'Cutlass Black' });
        expect(JSON.stringify(p)).not.toContain('Secret Owner');
        expect(JSON.stringify(p)).not.toContain('role_id');
    });
    it('a hull gone Private since is withheld, id and all', async () => {
        const p = await listed(named({ claim_level: 'private' }));
        expect(p.userShipId).toBeNull();
        expect(p.hull).toBeNull();
        expect(JSON.stringify(p)).not.toContain('Magpie');
    });
    it('a retired hull, a departed owner\'s and a Client\'s are withheld the same way; an org hull is named whoever registered it', async () => {
        for (const over of [{ archived_at: '2026-11-01T00:00:00.000Z' }, { status: 'Sold' }, { owner: owner({ deleted_at: '2026-11-01T00:00:00.000Z' }) }, { owner: owner({ role_id: CLIENT_ROLE }) }, { owner: null }]) {
            expect((await listed(named(over))).hull).toBeNull();
        }
        expect((await listed(named({ org_owned: true, owner: owner({ deleted_at: '2026-11-01T00:00:00.000Z' }) }))).hull).toMatchObject({ name: 'Magpie' });
    });
});

// Fleet's switch and fleet:view are server boundaries on a place's hull, and the client gates are only the screen.
describe('Fleet\'s switch and fleet:view on the server', () => {
    const named = (over: Record<string, unknown> = {}) => {
        placeOf(PLACE.ship).user_ship_id = HULL.magpie;
        placeOf(PLACE.ship).hull = hullRow(HULL.magpie, { custom_name: 'Magpie', ...over });
    };
    const places = async (who = ID.qm) => {
        const res = await read(who, { subset: 'places' });
        expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
        const body = res.body as unknown as { places?: OrgPlace[] } | OrgPlace[];
        return (Array.isArray(body) ? body : (body.places ?? [])).find((p) => p.id === PLACE.ship)!;
    };
    const withoutFleetView = () => { world.users[ID.qm].permissions = (world.users[ID.qm].permissions as string[]).filter((p) => p !== 'fleet:view'); };
    const hullReads = () => world.fake.calls.filter((c) => c.table === 'user_ships');

    describe('the read', () => {
        it('Fleet off: places, qm_location_detail and qm:list_locations say nothing of the hull, and no "could not read"', async () => {
            named();
            world.off = ['fleet'];
            const p = await places();
            expect(p.hull).toBeNull();
            expect(p.userShipId).toBeNull();
            expect(p.hullUnread).toBeUndefined();
            const detail = await read(ID.qm, { subset: 'qm_location_detail', id: String(PLACE.ship) });
            expect(detail.statusCode).toBe(200);
            expect(JSON.stringify(detail.body)).not.toMatch(/Magpie|Cutlass/);
            const listed = await as(ID.qm, 'qm:list_locations', {});
            expect(listed.statusCode).toBe(200);
            expect(JSON.stringify(listed.body)).not.toMatch(/Magpie|Cutlass/);
        });
        it('Fleet on: a store reader without fleet:view still reads the name, the plan\'s line 165', async () => {
            named();
            withoutFleetView();
            expect((await places()).hull).toEqual({ id: HULL.magpie, name: 'Magpie', model: 'Cutlass Black' });
        });
        it('the switch could not be read: withheld, and the place says so with no name', async () => {
            named();
            world.unreadable = ['fleet'];
            const p = await places();
            expect(p.hull).toBeNull();
            expect(p.userShipId).toBeNull();
            expect(p.hullUnread).toBe(true);
            expect(JSON.stringify(p)).not.toMatch(/Magpie|Cutlass/);
        });
        it('the switch could not be read: an org hull, which needs no role, is withheld the same', async () => {
            named({ org_owned: true, owner: null });
            world.unreadable = ['fleet'];
            const p = await places();
            expect(p.hull).toBeNull();
            expect(p.hullUnread).toBe(true);
            expect(JSON.stringify(p)).not.toMatch(/Magpie|Cutlass/);
        });
        it('the switch could not be read, a hull gone Private: nothing, as no hull at all', async () => {
            named({ claim_level: 'private' });
            world.unreadable = ['fleet'];
            expect((await places()).hullUnread).toBeUndefined();
        });
        it('a row naming no hull reads neither the switch nor the role, and says nothing', async () => {
            const common = await import('../lib/db/common');
            const fleet = vi.spyOn(common, 'moduleSwitchOf');
            const roles = vi.spyOn(common, 'getSystemRoles');
            const p = await places();
            expect(fleet.mock.calls.filter((c) => c[1] === 'fleet')).toHaveLength(0);
            expect(roles).not.toHaveBeenCalled();
            fleet.mockRestore();
            roles.mockRestore();
            expect(p.hull).toBeNull();
            expect(p.hullUnread).toBeUndefined();
        });
    });

    describe('A Client role that could not be read', () => {
        const withRolesFailing = async <T>(run: () => Promise<T>, resolved?: unknown): Promise<T> => {
            const common = await import('../lib/db/common');
            const spy = resolved === undefined ? vi.spyOn(common, 'getSystemRoles').mockRejectedValue(new Error('roles read failed')) : vi.spyOn(common, 'getSystemRoles').mockResolvedValue(resolved as never);
            try { return await run(); } finally { spy.mockRestore(); }
        };
        it('a member\'s hull is withheld and the place says it could not read it, with no name', async () => {
            named();
            for (const resolved of [undefined, null]) {
                const p = await withRolesFailing(() => places(), resolved);
                expect(p.hull).toBeNull();
                expect(p.userShipId).toBeNull();
                expect(p.hullUnread).toBe(true);
                expect(JSON.stringify(p)).not.toMatch(/Magpie|Cutlass|Secret Owner/);
            }
        });
        it('an org hull needs no role, and is named', async () => {
            named({ org_owned: true, owner: null });
            const p = await withRolesFailing(() => places());
            expect(p.hull).toMatchObject({ name: 'Magpie' });
            expect(p.hullUnread).toBeUndefined();
        });
        it('a hull nobody may see says nothing even then: Private, retired, a departed owner\'s', async () => {
            for (const over of [{ claim_level: 'private' }, { archived_at: '2026-11-01T00:00:00.000Z' }, { owner: owner({ deleted_at: '2026-11-01T00:00:00.000Z' }) }]) {
                named(over);
                const p = await withRolesFailing(() => places());
                expect(p.hull).toBeNull();
                expect(p.hullUnread).toBeUndefined();
            }
        });
    });

    describe('the write', () => {
        const refusedEveryId = async () => {
            for (const id of [HULL.magpie, HULL.secret, HULL.theirs, HULL.org, 99_999]) {
                world.audits = [];
                denied(await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: id }), 'authz.denied');
                world.audits = [];
                denied(await as(ID.qm, 'org:places:create', { name: 'X', type: 'ship', userShipId: id }), 'authz.denied');
                world.audits = [];
                denied(await as(ID.qm, 'qm:update_location', { locationId: PLACE.ship, userShipId: id }), 'authz.denied');
            }
            expect(hullReads()).toHaveLength(0);
        };
        it('Fleet off: every id gets the one set of words, the register unread, nothing written', async () => {
            world.off = ['fleet'];
            await refusedEveryId();
        });
        it('no fleet:view: the same, even with Fleet on', async () => {
            withoutFleetView();
            await refusedEveryId();
        });
        it('a fleet:view forged in the payload is not the writer\'s', async () => {
            withoutFleetView();
            denied(await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: HULL.magpie, user: { permissions: ['fleet:view'] } }), 'authz.denied');
        });
        it('the switch could not be read: nothing written, in words that say nothing of the hull', async () => {
            world.unreadable = ['fleet'];
            for (const id of [HULL.magpie, HULL.secret, HULL.theirs]) {
                const res = await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: id });
                expect(res.statusCode).not.toBe(200);
                expect((res.body as { message?: string }).message).toBe('Fleet could not be read just now. Try again.');
            }
            expect(writes()).toHaveLength(0);
            expect(hullReads()).toHaveLength(0);
        });
        it('Fleet off and no fleet:view: a rename and a clear still work', async () => {
            named();
            world.off = ['fleet'];
            withoutFleetView();
            expect((await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, name: 'Renamed' })).statusCode).toBe(200);
            expect(placeOf(PLACE.ship).user_ship_id).toBe(HULL.magpie);
            expect((await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: null })).statusCode).toBe(200);
            expect(placeOf(PLACE.ship).user_ship_id).toBeNull();
        });
        it('with both, the hull is named', async () => {
            expect((await as(ID.qm, 'org:places:update', { placeId: PLACE.ship, userShipId: HULL.magpie })).statusCode).toBe(200);
            expect(placeOf(PLACE.ship).user_ship_id).toBe(HULL.magpie);
        });
    });
});
