import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ascendingUuids } from './helpers/fakePostgrest';
import { ACTIVE_REQUEST_STATUSES } from '../lib/requestStates';

// =============================================================================
// The tenant reads PostgREST cut at 1,000 rows, paged
// =============================================================================
// Each of these asked one response for more than 1,000 rows (`.limit(2_000)` to `.limit(100_000)`)
// or one `.in()` over more than 1,000 ids, so the server answered 1,000 and nothing said so: the
// on-duty reading and the board (who is on duty, who is Tasked, whose heartbeat is fresh), the
// duty flag reconcile and the expiry sweep, the ship catalogue and its usage counts, an operation's
// participant hulls, the HR pickers and interview panels, the Discord role sync, the armory facets
// and a notice to named members. The fake cuts every response at 1,000 rows exactly as PostgREST
// does; each test holds more than that. Also here: every member read asks for the OPEN holdings
// only, so a member's closed position history never rides the roster or the record.

const ORG = 'aaaaaaaa-0000-4000-8000-000000000001';
const CLIENT_ROLE = 9;

const h = vi.hoisted(() => ({ fake: null as unknown as ReturnType<typeof import('./helpers/fakePostgrest')['makeFakePostgrest']> }));

vi.mock('../lib/db/common', async () => {
    const { makeFakePostgrest: make } = await import('./helpers/fakePostgrest');
    h.fake = make();
    const actual = await vi.importActual<typeof import('../lib/db/common')>('../lib/db/common');
    return {
        ...actual,
        supabase: h.fake.supabase,
        broadcastToOrg: async () => {},
        getSystemRoles: async () => ({ client: { id: CLIENT_ROLE, name: 'Client' } }),
    };
});
vi.mock('../lib/db/system', async () => ({
    ...(await vi.importActual<typeof import('../lib/db/system')>('../lib/db/system')),
    getAllSettings: async () => ({ brandingConfig: { dutyMode: 'availability' } }),
}));
// The v15 interview list reads an interview only where its reader has full access to the case. This suite pages the panel
// seats, so its reader is given full access to every case and the paging is what is tested.
vi.mock('../lib/db/peopleOpsReads/access', async () => {
    const actual = await vi.importActual<typeof import('../lib/db/peopleOpsReads/access')>('../lib/db/peopleOpsReads/access');
    return { ...actual, readCaseAccessMany: async (_org: string, _actor: unknown, rows: ReadonlyArray<{ id: string }>) => new Map(rows.map((r) => [r.id, { level: 'full' }])) };
});
vi.mock('../lib/db/dutyCrews', async () => ({
    ...(await vi.importActual<typeof import('../lib/db/dutyCrews')>('../lib/db/dutyCrews')),
    elementIdsOfShifts: async () => [],
    afterMembershipsEnded: async () => {},
    signalDuty: async () => {},
}));
vi.mock('../lib/db/officeGrants', async () => ({
    ...(await vi.importActual<typeof import('../lib/db/officeGrants')>('../lib/db/officeGrants')),
    officeHoldersOf: async () => ({ state: 'ok', members: [], saturated: false }),
}));
vi.mock('../lib/discord', async () => ({
    ...(await vi.importActual<typeof import('../lib/discord')>('../lib/discord')),
    getDiscordMember: async () => null,
}));

import { getDutyReading, getDutyBoard, reconcileDutyFlags, expireShifts } from '../lib/db/duty';
import { getShipCatalog, getShipCatalogWithUsage, getUserShipsByUserIds } from '../lib/db/fleet';
import { getEligibleHROfficers } from '../lib/db/hr';
import { syncAllMemberRoles, getUserById, readRosterMembers } from '../lib/db/users';
import { getArmoryFacets } from '../lib/db/quartermaster';
import { resolveAudience } from '../lib/db/notificationAudience';

const fake = () => h.fake;
const HOUR = 3_600_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const range = (n: number, from = 1) => Array.from({ length: n }, (_, i) => from + i);

beforeEach(() => fake().reset());

/** `n` live members (ids 1..n) of ORG, none a Client. */
function seedMembers(n: number, over: Record<string, unknown> = {}) {
    fake().tables.users = range(n).map((id) => ({ id, organization_id: ORG, deleted_at: null, departed_at: null, role_id: 2, is_duty: false, name: `M${String(id).padStart(5, '0')}`, ...over }));
}
/** One open shift per member 1..n, ending in an hour (or `endsIn`). */
function seedShifts(n: number, endsIn = HOUR) {
    const ids = ascendingUuids(n, 'dddddddd');
    fake().tables.duty_shifts = range(n).map((userId, i) => ({
        id: ids[i], organization_id: ORG, user_id: userId, capability: null, started_at: iso(-HOUR), ends_at: iso(endsIn),
        topped_up_at: null, ended_at: null, ended_reason: null, cleared_by: null,
    }));
}

describe('duty: the reading, the board, the reconcile and the every row', () => {
    it('the on-duty reading counts all 1,500 live members (the shift read and the eligibility read)', async () => {
        seedMembers(1500);
        seedShifts(1500);
        expect(await getDutyReading(ORG, { mode: 'availability' })).toEqual({ mode: 'availability', onDutyCount: 1500 });
    });

    it('a reading past the 10,000-row cap says unknown, never a short count', async () => {
        seedShifts(10_001);
        expect(await getDutyReading(ORG, { mode: 'availability' })).toEqual({ mode: 'availability', onDutyCount: 0, unknown: true });
    });

    it('the board lists all 1,200, a responder on the 1,050th open request is Tasked, and the 1,200th heartbeat is read', async () => {
        seedMembers(1200);
        seedShifts(1200);
        const reqIds = ascendingUuids(1050, 'eeeeeeee');
        fake().tables.service_requests = range(1050).map((userId, i) => ({
            id: reqIds[i], organization_id: ORG, status: ACTIVE_REQUEST_STATUSES[0], responders: [{ user_id: userId }],
        }));
        fake().tables.user_presence = range(1200).map((userId) => ({ user_id: userId, organization_id: ORG, last_active_at: iso(-60_000) }));
        const board = await getDutyBoard(ORG, { id: 1, permissions: ['request:dispatch', 'user:toggle_duty'] }, { clientRoleId: CLIENT_ROLE });
        expect(board.unknown).toBeUndefined();
        expect(board.onDutyCount).toBe(1200);
        expect(board.shifts).toHaveLength(1200);
        const of = (userId: number) => board.shifts.find((s) => s.userId === userId)!;
        expect(of(1050).state).toBe('tasked');
        expect(of(1051).state).toBe('available');
        expect(of(1200).presence).toBe('fresh');
    });

    it('the flag reconcile puts the flag back for all 1,300 live members, and clears none of theirs', async () => {
        seedMembers(1300);
        seedShifts(1300);
        expect(await reconcileDutyFlags(ORG)).toEqual({ mode: 'availability', onDuty: 1300 });
        expect(fake().tables.users.filter((u) => u.is_duty === true)).toHaveLength(1300);
    });

    it('the expiry all 1,100 run-out shifts in one tick and clears their flags', async () => {
        seedMembers(1100, { is_duty: true });
        seedShifts(1100, -60_000);
        const out = await expireShifts();
        expect(out.expired).toBe(1100);
        expect(out.expiredByOrg[ORG]).toBe(1100);
        expect(fake().tables.duty_shifts.filter((s) => s.ended_reason === 'expired')).toHaveLength(1100);
        expect(fake().tables.users.filter((u) => u.is_duty === true)).toHaveLength(0);
    });

    it('a failed open-shift read after the expiry clears no flag on a guess', async () => {
        seedMembers(2, { is_duty: true });
        seedShifts(2, -60_000);
        fake().tables.duty_shifts.push({ id: 'ffffffff-0000-4000-8000-000000000001', organization_id: ORG, user_id: 2, ends_at: iso(HOUR), ended_at: null });
        fake().failOn('duty_shifts', 2);   // read 1 is the sweep's scan, read 2 the open-shift check
        await expireShifts();
        expect(fake().tables.users.map((u) => u.is_duty)).toEqual([true, true]);
    });
});

describe('fleet: the catalogue, its usage and the participant hulls read every row', () => {
    it('the catalogue holds all 1,200 ships, in manufacturer then name order', async () => {
        fake().tables.platform_ships = range(1200).map((id) => ({ id, manufacturer: `Maker ${id % 3}`, name: `Hull ${String(id).padStart(4, '0')}` }));
        const ships = await getShipCatalog();
        expect(ships).toHaveLength(1200);
        expect(ships[0]).toMatchObject({ manufacturer: 'Maker 0', name: 'Hull 0003' });
        expect(ships[1199]).toMatchObject({ manufacturer: 'Maker 2', name: 'Hull 1199' });
    });

    it('the usage count reads all 1,500 hulls, and a failed scan refuses rather than drawing 0', async () => {
        fake().tables.platform_ships = [{ id: 1, manufacturer: 'A', name: 'One' }];
        fake().tables.user_ships = range(1500).map((id) => ({ id, ship_id: 1 }));
        expect((await getShipCatalogWithUsage())[0].usageCount).toBe(1500);
        fake().failOn('user_ships', 4);   // reads 1 to 3 were the call above's pages (a paged read ends on an empty page)
        await expect(getShipCatalogWithUsage()).rejects.toThrow();
    });

    it("an operation's participant hulls: all 1,100, newest first", async () => {
        fake().tables.user_ships = range(1100).map((id) => ({
            id, organization_id: ORG, user_id: id % 2 === 0 ? 2 : 1, claim_level: 'pledged', org_owned: false, archived_at: null, status: 'Active',
            created_at: new Date(Date.UTC(2026, 0, 1) + id * 60_000).toISOString(), ship: null, user: null,
        }));
        const ships = await getUserShipsByUserIds(ORG, [1, 2]);
        expect(ships).toHaveLength(1100);
        expect(ships[0].id).toBe(1100);
    });

    it('a hull with no created_at sorts first, whatever order the pages come in (a total order, never a comparator that calls null equal to all)', async () => {
        const at = (m: number) => new Date(Date.UTC(2026, 0, 1) + m * 60_000).toISOString();
        const created: Record<number, string | null> = { 1: at(5), 2: null, 3: at(1), 4: at(9), 5: null, 6: at(3), 7: at(7), 8: null, 9: at(2), 10: at(8), 11: at(4), 12: at(6) };
        const want = [8, 5, 2, 4, 10, 7, 12, 1, 11, 6, 9, 3];
        for (const order of [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], [12, 2, 9, 5, 1, 8, 4, 11, 3, 6, 10, 7], [3, 9, 6, 11, 1, 12, 7, 10, 4, 2, 5, 8]]) {
            fake().tables.user_ships = order.map((id) => ({
                id, organization_id: ORG, user_id: 1, claim_level: 'pledged', org_owned: false, archived_at: null, status: 'Active', created_at: created[id], ship: null, user: null,
            }));
            expect((await getUserShipsByUserIds(ORG, [1])).map((s) => s.id)).toEqual(want);
        }
    });
});

describe('HR: the pickers read every row', () => {
    it('the officer picker offers all 1,200 recruiters, in name order', async () => {
        fake().tables.users = range(1200).map((id) => ({
            id, organization_id: ORG, deleted_at: null, name: `Recruiter ${String(1201 - id).padStart(4, '0')}`, display_name: null, avatar_url: null,
            role: { role_permissions: [{ permission: { name: 'hr:recruiter' } }] },
        }));
        const officers = await getEligibleHROfficers(ORG, 'officer');
        expect(officers).toHaveLength(1200);
        expect(officers[0].id).toBe(1200);
    });
});

describe('the Discord role sync, the armory facets and a notice to named members read every row', () => {
    it('the bulk Discord sync reaches all 1,200 members', async () => {
        seedMembers(1200);
        await syncAllMemberRoles(ORG);
        const synced = new Set(fake().calls
            .filter((c) => c.table === 'users' && c.op === 'select' && c.filters.some((f) => f[0] === 'eq' && f[1] === 'id'))
            .map((c) => c.filters.find((f) => f[0] === 'eq' && f[1] === 'id')![2]));
        expect(synced.size).toBe(1200);
    });

    it('a facet value held only by the oldest of 1,200 stock rows is still offered', async () => {
        fake().tables.quartermaster_inventory = range(1200).map((id) => ({
            id, organization_id: ORG, is_archived: false,
            catalog: { subcategory: 'Cooler', size_label: 'S1', company_name: id === 1 ? 'Oldest Works' : 'Common Co', is_vehicle_item: false, attributes: {} },
        }));
        const facets = await getArmoryFacets(ORG);
        expect(facets.manufacturers).toEqual(['Common Co', 'Oldest Works']);
    });

    it('a notice to 1,500 named members reaches all 1,500', async () => {
        seedMembers(1500);
        const ids = await resolveAudience(ORG, { users: range(1500) });
        expect(ids).toHaveLength(1500);
    });
});

describe('the member reads carry the OPEN holdings only (never the closed history)', () => {
    /** Member 1 holds position 7 now; positions 3 and 5 were held and ended. */
    function seedHistory() {
        fake().tables.users = [{
            id: 1, organization_id: ORG, deleted_at: null, departed_at: null, role_id: 2, name: 'Holder',
            role: { id: 2, name: 'Member', role_permissions: [] },
            holdings: [
                { id: 11, started_at: iso(-30 * 24 * HOUR), ended_at: iso(-20 * 24 * HOUR), position: { id: 3, name: 'Old' } },
                { id: 12, started_at: iso(-20 * 24 * HOUR), ended_at: iso(-10 * 24 * HOUR), position: { id: 5, name: 'Older' } },
                { id: 13, started_at: iso(-10 * 24 * HOUR), ended_at: null, position: { id: 7, name: 'Now' } },
            ],
        }];
    }
    const holdingsSent = () => fake().calls
        .filter((c) => c.table === 'users' && c.op === 'select')
        .flatMap((c) => (c.rows ?? []).flatMap((r) => (Array.isArray(r.holdings) ? r.holdings as Array<{ id: number }> : [])))
        .map((x) => x.id);

    it('the by-id member read (the session, the record) is sent the open holding alone', async () => {
        seedHistory();
        const user = await getUserById(1, ORG);
        expect(user?.positions?.map((p) => p.id)).toEqual([7]);
        expect(holdingsSent()).toEqual([13]);
    });

    it('the roster read for named members is sent the open holding alone', async () => {
        seedHistory();
        const users = await readRosterMembers(ORG, [1]);
        expect(users.map((u) => u.positions?.map((p) => p.id))).toEqual([[7]]);
        expect(holdingsSent()).toEqual([13]);
    });
});

describe('a chunk the server cut is a failed read, never a whole one (a max-rows under the chunk)', () => {
    // Each `.in()` chunk asks for its ids and its exact count; an answer short of the count was trimmed by the server, and
    // the ids it lost would read as gone. Before: 120 live members read as 70 on duty, 50 flags cleared, 100 recipients dropped.
    it('the on-duty reading says unknown rather than count the members the cut left out', async () => {
        seedMembers(120);
        seedShifts(120);
        fake().maxRows = 50;
        expect(await getDutyReading(ORG, { mode: 'availability' })).toEqual({ mode: 'availability', onDutyCount: 0, unknown: true });
    });

    it('the expiry no flag of a member whose new open shift the cut left out', async () => {
        seedMembers(120, { is_duty: true });
        seedShifts(120, -60_000);
        const again = ascendingUuids(120, 'cccccccc');
        fake().tables.duty_shifts.push(...range(120).map((userId, i) => ({
            id: again[i], organization_id: ORG, user_id: userId, capability: null, started_at: iso(-60_000), ends_at: iso(HOUR),
            topped_up_at: null, ended_at: null, ended_reason: null, cleared_by: null,
        })));
        fake().maxRows = 50;
        await expireShifts();
        expect(fake().tables.users.filter((u) => u.is_duty === true)).toHaveLength(120);
    });

    it('a notice to named members drops nobody as outside the org on a cut read', async () => {
        seedMembers(150);
        fake().maxRows = 50;
        expect(await resolveAudience(ORG, { users: range(150) })).toEqual([]);
        fake().maxRows = 1000;
        expect(await resolveAudience(ORG, { users: range(150) })).toHaveLength(150);
    });
});
