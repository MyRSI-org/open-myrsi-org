import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// =============================================================================
// The 12-month clearance lapse at EVERY clearance read
// =============================================================================
// A clearance at level 4 or above whose review is more than 12 months old reads as the org's highest clearance below
// level 4 (none when the org has none). A NULL review stamp counts from the floor, the org's uplift run (its earliest
// release notice on the 16.0 line), so nothing lapses within a year of release. Read-time only: nothing is written.
// Pinned here:
//   - the rule itself: the deploy floor, the read below level 4, level 3 and below never lapse, an org with nothing below 4;
//   - one behaviour case per reader in INVENTORY (the real reader over a row-store fake), each failing if its lapse is
//     removed (mutation-proved at build: each reader's lapse call was taken out in turn and its case went red);

const h = vi.hoisted(() => ({
    db: null as unknown as import('./fixtures/sweepFakeDb').FakeDb,
    holders: {} as Record<string, number[]>,
    // The warning's role half answers none, so every student is asked alone (holders below).
    noRoleHolders: false,
    // The levels of the readers orgWithheldFromMembers hands the partner sight read (the sight itself is Intelligence's).
    sightLevels: null as Array<number | null> | null,
}));
vi.mock('../lib/db/alliances/reads/intelSight.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/alliances/reads/intelSight')>()),
    readPartnerSightEach: vi.fn(async (_org: string, _partners: unknown[], readers: () => Promise<Array<{ level: number | null }>>) => {
        const each = await readers();
        h.sightLevels = each.map((r) => r.level);
        return each.map(() => new Set<string>());
    }),
}));

/** The fake projects plain columns; a select with an embed returns the whole seeded row (the embeds are seeded on it). */
function embedAware(db: import('./fixtures/sweepFakeDb').FakeDb) {
    return {
        ...db.client,
        from: (table: string) => {
            const b = db.client.from(table) as Record<string, (...a: unknown[]) => unknown>;
            const select = b.select;
            b.select = (cols?: unknown, o?: unknown) => select(typeof cols === 'string' && cols.includes('(') ? undefined : cols, o);
            return b;
        },
    };
}

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: new Proxy({}, { get: (_t, k) => (embedAware(h.db) as unknown as Record<string | symbol, unknown>)[k] }),
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/db/permissionHolders.js', async (orig) => ({
    ...(await orig<typeof import('../lib/db/permissionHolders')>()),
    usersHoldingPermission: vi.fn(async (_org: string, perm: string) => ({ ids: h.holders[perm] ?? [], saturated: false })),
    rolesHoldingPermission: vi.fn(async (org: string, perm: string) => (h.noRoleHolders
        ? { roleIds: [], saturated: false }
        : (await vi.importActual<typeof import('../lib/db/permissionHolders')>('../lib/db/permissionHolders')).rolesHoldingPermission(org, perm))),
    // The out-of-date notice's audience asks one member at a time (a permission a case names; else the real gate).
    userHoldsPermission: vi.fn(async (org: string, id: number, perm: string) => (h.holders[perm] !== undefined
        ? h.holders[perm].includes(id)
        : (await vi.importActual<typeof import('../lib/db/permissionHolders')>('../lib/db/permissionHolders')).userHoldsPermission(org, id, perm))),
}));

import { makeFakeDb, type Row } from './fixtures/sweepFakeDb';
import {
    CLEARANCE_FLOOR_EARLIEST_MS, isClearanceLapsed, isClearanceReviewDue, mayHaveLapsed,
} from '../lib/clearanceLapse';
import { clearanceFloorMs, effectiveClearanceLevels, resetClearanceFloors } from '../lib/db/clearanceLapse';
import * as users from '../lib/db/users';
import { resolveActingUser } from '../lib/db/officeGrants';
import { getActorClearance } from '../lib/db/actorClearance';
import { clearanceGrantCeiling } from '../lib/db/clearanceGrant';
import { clearedReadersOf } from '../lib/db/intelNotices';
import { classificationBlock } from '../lib/db/structure';
import { eligibleOwnOrgMembers } from '../lib/db/opEligible';
import { getAuthorClearanceLevel } from '../lib/db/wiki';
import { reporterRecord } from '../lib/db/support/file';
import { readWikiClassifyPreview } from '../lib/db/wikiClassify';
import { staleNoticeAudience } from '../lib/db/wikiMarks';
import type { User } from '../types';
import { timeBudget } from './helpers/timeBudget';

const ORG = '00000000-0000-4000-8000-0000000000c1';
const BARE = '00000000-0000-4000-8000-0000000000c2'; // an org with no clearance below level 4
const HOST = '00000000-0000-4000-8000-0000000000c3';
const FLOOR = '2027-01-10T09:00:00.000Z';          // ORG's uplift run: its earliest 16.0 release notice
const IN_YEAR = Date.parse('2027-12-01T00:00:00.000Z');  // past the earliest floor's year, inside ORG's
const PAST_YEAR = Date.parse('2028-02-01T00:00:00.000Z'); // past ORG's floor's year too

const M = { stale: 10, fresh: 11, legacy: 12, low: 13, bare: 14, actor: 15 } as const;
const rung = (id: number, org: string, level: number, name: string): Row => ({ id, organization_id: org, level, name, description: null });
const RUNGS = [rung(1, ORG, 1, 'Official'), rung(3, ORG, 3, 'Secret'), rung(5, ORG, 5, 'Top Secret'), rung(25, BARE, 5, 'Top Secret')];
const embedOf = (id: number) => { const r = RUNGS.find((x) => x.id === id) as Row; return { id: r.id, level: r.level, name: r.name, description: null }; };
const member = (id: number, org: string, levelId: number | null, reviewedAt: string | null): Row => ({
    id, organization_id: org, name: `m${id}`, display_name: null, discord_id: `d${id}`, auth_user_id: `a${id}`, rsi_handle: `h${id}`,
    role_id: 90, rank_id: null, unit_id: null, deleted_at: null, departed_at: null, created_at: '2026-01-01T00:00:00.000Z',
    tenure_start_date: null, clearance_level_id: levelId, clearance_reviewed_at: reviewedAt,
    clearance_level: levelId === null ? null : embedOf(levelId),
    role: { id: 90, name: 'Admin', role_permissions: [] },
});

beforeEach(() => {
    resetClearanceFloors();
    h.holders = {};
    h.noRoleHolders = false;
    h.db = makeFakeDb({
        security_clearances: RUNGS,
        release_notices: [
            { id: 1, organization_id: ORG, version: '16.0', module: 'people_ops', key: 'recruitment', created_at: '2027-01-10T09:00:05.000Z' },
            { id: 2, organization_id: ORG, version: '16.0', module: 'roles', key: 'x', created_at: FLOOR },
            { id: 3, organization_id: ORG, version: '16.1', module: 'roles', key: 'y', created_at: '2027-06-01T00:00:00.000Z' },
        ],
        users: [
            member(M.stale, ORG, 5, '2026-11-01T00:00:00.000Z'),  // reviewed 13+ months before IN_YEAR: lapsed
            member(M.fresh, ORG, 5, '2027-08-01T00:00:00.000Z'),  // reviewed 4 months before IN_YEAR: holds
            member(M.legacy, ORG, 5, null),                      // a v15 grant: counts from FLOOR
            member(M.low, ORG, 3, '2020-01-01T00:00:00.000Z'),   // level 3: never lapses
            member(M.bare, BARE, 25, '2026-11-01T00:00:00.000Z'), // lapsed, nothing below 4 in its org
            member(M.actor, ORG, 5, '2026-11-01T00:00:00.000Z'), // a stale granter
        ],
        roles: [{ id: 90, organization_id: ORG, name: 'Admin', is_system: true, grants: [] }],
        user_limiting_markers: [],
        hr_settings: [],
    });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(IN_YEAR);
});
afterEach(() => { vi.useRealTimers(); });

const levelOfUser = (u: { clearanceLevel?: { level?: number } | null } | null | undefined) => u?.clearanceLevel?.level ?? null;

describe('the rule (lib/clearanceLapse.ts)', () => {
    const floor = Date.parse(FLOOR);
    it('an + clearance reads as lapsed 12 months after its review stamp, not before', () => {
        expect(isClearanceLapsed(5, '2026-11-01T00:00:00.000Z', floor, Date.parse('2027-10-31T23:59:59.000Z'))).toBe(false);
        expect(isClearanceLapsed(5, '2026-11-01T00:00:00.000Z', floor, Date.parse('2027-11-01T00:00:00.000Z'))).toBe(true);
        expect(isClearanceLapsed(4, '2026-11-01T00:00:00.000Z', floor, Date.parse('2027-11-01T00:00:00.000Z'))).toBe(true);
    });
    it('level 3 and below never lapse, however old the stamp', () => {
        expect(isClearanceLapsed(3, '2000-01-01T00:00:00.000Z', floor, PAST_YEAR)).toBe(false);
        expect(isClearanceLapsed(1, null, floor, PAST_YEAR)).toBe(false);
        expect(isClearanceReviewDue(3, '2000-01-01T00:00:00.000Z', floor, PAST_YEAR)).toBe(false);
    });
    it('the deploy floor: a NULL stamp counts from the floor, so nothing lapses within a year of release', () => {
        expect(isClearanceLapsed(5, null, floor, Date.parse('2028-01-10T08:59:59.000Z'))).toBe(false);
        expect(isClearanceLapsed(5, null, floor, Date.parse('2028-01-10T09:00:00.000Z'))).toBe(true);
        // A floor earlier than the earliest possible one is the earliest one.
        expect(isClearanceLapsed(5, null, 0, CLEARANCE_FLOOR_EARLIEST_MS + 1000)).toBe(false);
    });
    it('the review is owed at 11 months', () => {
        expect(isClearanceReviewDue(5, null, floor, Date.parse('2027-12-10T08:59:59.000Z'))).toBe(false);
        expect(isClearanceReviewDue(5, null, floor, Date.parse('2027-12-10T09:00:00.000Z'))).toBe(true);
    });
    it('nothing can have lapsed before a year after the earliest floor (no read is paid)', () => {
        expect(mayHaveLapsed(5, null, CLEARANCE_FLOOR_EARLIEST_MS + 300 * 86_400_000)).toBe(false);
    });
});

describe('the floor (lib/db/clearanceLapse.ts)', () => {
    it("is the org's earliest release notice on the 16.0 line", async () => {
        expect(await clearanceFloorMs(ORG)).toBe(Date.parse(FLOOR));
    });
    // The earliest floor is 16.0's release instant, so a missing or unreadable uplift record lapses nothing early.
    it('the earliest floor is release day', () => {
        expect(new Date(CLEARANCE_FLOOR_EARLIEST_MS).toISOString()).toBe('2026-12-04T13:00:00.000Z');
    });
    it('is the earliest floor for an org with no 16.0 notice, and for one whose notices cannot be read', async () => {
        expect(await clearanceFloorMs(BARE)).toBe(CLEARANCE_FLOOR_EARLIEST_MS);
        h.db.fail = (c) => (c.table === 'release_notices' ? { code: 'XX000', message: 'boom' } : null);
        expect(await clearanceFloorMs(HOST)).toBe(CLEARANCE_FLOOR_EARLIEST_MS);
    });
    it('reads nothing while nothing may have lapsed', async () => {
        vi.setSystemTime(CLEARANCE_FLOOR_EARLIEST_MS + 100 * 86_400_000);
        expect(await effectiveClearanceLevels(ORG, [{ level: 5, reviewedAt: null }])).toEqual([5]);
        expect(h.db.reads('release_notices')).toHaveLength(0);
        expect(h.db.reads('security_clearances')).toHaveLength(0);
    });
    it('a lapsed clearance reads as the highest below 4, or none when the org has none', async () => {
        expect(await effectiveClearanceLevels(ORG, [{ level: 5, reviewedAt: '2026-11-01T00:00:00.000Z' }, { level: 5, reviewedAt: null }, { level: 3, reviewedAt: '2000-01-01T00:00:00.000Z' }]))
            .toEqual([3, 5, 3]);
        expect(await effectiveClearanceLevels(BARE, [{ level: 5, reviewedAt: '2026-11-01T00:00:00.000Z' }])).toEqual([0]);
        vi.setSystemTime(PAST_YEAR);
        expect(await effectiveClearanceLevels(ORG, [{ level: 5, reviewedAt: null }])).toEqual([3]);
    });
    it('writes nothing', async () => {
        await effectiveClearanceLevels(ORG, [{ level: 5, reviewedAt: '2026-11-01T00:00:00.000Z' }]);
        await users.getUserById(M.stale, ORG);
        expect(h.db.writes()).toHaveLength(0);
    });
});

// ── One case per reader in INVENTORY ─────────────────────────────────────────────

describe('every reader of a member\'s clearance reads it lapsed', () => {
    it('users.getUserById (the session resolver, user_detail)', async () => {
        expect(levelOfUser(await users.getUserById(M.stale, ORG))).toBe(3);
        expect(levelOfUser(await users.getUserById(M.fresh, ORG))).toBe(5);
        expect(levelOfUser(await users.getUserById(M.legacy, ORG))).toBe(5);
        expect(levelOfUser(await users.getUserById(M.low, ORG))).toBe(3);
        expect(levelOfUser(await users.getUserById(M.bare, BARE))).toBeNull();
        vi.setSystemTime(PAST_YEAR);
        expect(levelOfUser(await users.getUserById(M.legacy, ORG))).toBe(3);
    });
    it('users.readRosterWindow (the roster)', async () => {
        const w = await users.readRosterWindow(ORG);
        if (w.failed) throw new Error('roster failed');
        const byId = new Map(w.rows.map((r) => [r.id, (r.clearance_level as { level?: number } | null)?.level ?? null]));
        expect(byId.get(M.stale)).toBe(3);
        expect(byId.get(M.fresh)).toBe(5);
        expect(byId.get(M.low)).toBe(3);
    });
    it('users.getUserForRecord (the member record)', async () => {
        expect(levelOfUser((await users.getUserForRecord(M.stale, ORG))?.user)).toBe(3);
    });
    it('users.findUserByDiscordId (sign-in)', async () => {
        expect(levelOfUser(await users.findUserByDiscordId(`d${M.stale}`, ORG))).toBe(3);
    });
    it('users.getUserByAuthId', async () => {
        expect(levelOfUser(await users.getUserByAuthId(`a${M.stale}`, ORG))).toBe(3);
    });
    it('users.getAdmins', async () => {
        const admins = await users.getAdmins(ORG);
        expect(levelOfUser(admins.find((u) => u.id === M.stale))).toBe(3);
        expect(levelOfUser(admins.find((u) => u.id === M.fresh))).toBe(5);
    });
    it('resolveActingUser (the acting member, once, whatever read them)', async () => {
        const raw = { id: M.stale, organizationId: ORG, roleId: 90, permissions: [], clearanceLevel: { id: 5, level: 5, name: 'Top Secret' }, clearanceReviewedAt: '2026-11-01T00:00:00.000Z' } as unknown as User;
        expect(levelOfUser(await resolveActingUser(raw))).toBe(3);
        const fresh = { ...raw, clearanceReviewedAt: '2027-08-01T00:00:00.000Z' } as User;
        expect(levelOfUser(await resolveActingUser(fresh))).toBe(5);
    });
    it('getActorClearance (the operation, intel and finance gates\' actor)', async () => {
        expect((await getActorClearance(M.stale, ORG))?.level).toBe(3);
        expect((await getActorClearance(M.fresh, ORG))?.level).toBe(5);
    });
    it('clearedReadersOf (who an Intelligence notice reaches)', async () => {
        h.holders['intel:view'] = [M.stale, M.fresh, M.low];
        expect((await clearedReadersOf(ORG, { level: 4, markers: [] })).sort()).toEqual([M.fresh]);
    });
    it('classificationBlock (the structure page\'s holders per level)', async () => {
        const members = (h.db.tables.users.filter((u) => u.organization_id === ORG && u.id !== M.actor)) as unknown as Parameters<typeof classificationBlock>[2];
        const block = await classificationBlock(ORG, { permissions: [] }, members);
        const rows = (block as { value?: Array<{ level: number; holders: number }> }).value ?? (block as unknown as { data: Array<{ level: number; holders: number }> }).data;
        const at = (lvl: number) => rows.find((r) => r.level === lvl)?.holders;
        expect(at(5)).toBe(2); // fresh and legacy; stale reads 3
        expect(at(3)).toBe(4);
    });
    it('eligibleOwnOrgMembers (who an operation\'s seat picker may name)', async () => {
        h.holders['operations:view'] = [M.stale, M.fresh];
        const out = await eligibleOwnOrgMembers({
            memberOrg: ORG, hostOrgId: HOST,
            op: { id: 'op-1', status: 'Active', type: 'Combat', ownerId: 999, isSpecial: false, clearanceLevel: 4, limitingMarkers: [] },
        });
        expect(out.seat).toEqual([M.fresh]);
    });
    it('reporterRecord', async () => {
        expect((await reporterRecord(ORG, M.stale)).clearance).toEqual({ level: 3, name: 'Secret' });
        expect((await reporterRecord(ORG, M.fresh)).clearance).toEqual({ level: 5, name: 'Top Secret' });
    });

    it('getAuthorClearanceLevel (the wiki\'s classification bound)', async () => {
        expect(await getAuthorClearanceLevel(M.stale, ORG)).toBe(3);
        expect(await getAuthorClearanceLevel(M.fresh, ORG)).toBe(5);
    });
    it('the grant clamp (updateUserClearance): a stale granter grants only up to what they read as', async () => {
        h.db.tables.roles = [{ id: 91, organization_id: ORG, name: 'Admin', is_system: true }]; // the actor is not the Admin role
        await expect(users.updateUserClearance(M.low, M.actor, 5, [], ORG)).rejects.toThrow(/above your own/);
        await users.updateUserClearance(M.low, M.actor, 1, [], ORG);
        expect(h.db.tables.users.find((u) => u.id === M.low)?.clearance_level_id).toBe(1);
    });
    it('clearanceGrantCeiling (the Decide facts\' ceiling, the clamp\'s own rule): a stale granter offers only up to what they read as', async () => {
        h.db.tables.roles = [{ id: 91, organization_id: ORG, name: 'Admin', is_system: true }]; // none of them is the Admin role
        expect(await clearanceGrantCeiling(ORG, M.actor)).toBe(3);
        expect(await clearanceGrantCeiling(ORG, M.stale)).toBe(3);
        expect(await clearanceGrantCeiling(ORG, M.fresh)).toBe(5);
        expect(await clearanceGrantCeiling(ORG, M.legacy)).toBe(5);
        expect(await clearanceGrantCeiling(ORG, M.low)).toBe(3);
    });
});

// ── A write judges the level the member READS (the record pre-fills it) ───────────

describe('a clearance write compares with the level as read, never the stored one', () => {
    const row = (id: number) => h.db.tables.users.find((u) => u.id === id) as Row;
    it('the level read sent back for a lapsed (a marker edit) leaves the stored: nothing filed, nothing stamped', async () => {
        const shown = (await users.getUserById(M.stale, ORG))?.clearanceLevel?.id ?? null;
        expect(shown).toBe(3);
        await users.updateUserClearance(M.stale, M.actor, shown, [], ORG);
        expect(row(M.stale)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: '2026-11-01T00:00:00.000Z' });
        expect(h.db.tables.hr_applications ?? []).toHaveLength(0);
        await users.bulkUpdateUserClearances([M.stale], M.actor, 3, [], 'replace', ORG);
        expect(row(M.stale).clearance_level_id).toBe(5);
        expect(h.db.tables.hr_applications ?? []).toHaveLength(0);
    });
    it('in an org with nothing below 4, the "No clearance" it reads as sent back removes nothing', async () => {
        expect((await users.getUserById(M.bare, BARE))?.clearanceLevel ?? null).toBeNull();
        await users.updateUserClearance(M.bare, M.actor, null, [], BARE);
        expect(row(M.bare).clearance_level_id).toBe(25);
    });
    it('no level sent writes no level', async () => {
        await users.updateUserClearance(M.stale, M.actor, undefined, [], ORG);
        expect(row(M.stale)).toMatchObject({ clearance_level_id: 5, clearance_reviewed_at: '2026-11-01T00:00:00.000Z' });
    });
});

// ── The guard: every reader is in the inventory ──────────────────────────────────

/**
 * Every file in lib/ and api/ that reads a member's clearance (users.clearance_level_id, or the users→security_clearances
 * embed), with how many code lines name it. A reader resolves through lib/db/clearanceLapse.ts; the rest are named.
 */
const INVENTORY: Record<string, { lines: number; why: string }> = {
    'lib/db/users.ts': { lines: 20, why: 'readers: the roster and detail selects (toUserAsRead / lapseClearanceRows), the roster count window (readRosterCountWindow, ROSTER_COUNT_SELECT, lapseClearanceRows), the grant clamp (effectiveClearanceLevels); writes: the grants read the stored level and its stamp, judge the level sent against the level as read (levelIdAsRead, lapseClearanceRows) and write only a grant or removal; updateUser asserts a passed clearanceLevelId in the org and never writes it; createUser (level 1) and reactivateUser (cleared) carry no L4+' },
    'lib/db/actorClearance.ts': { lines: 3, why: 'reader: getActorClearance (effectiveClearanceLevels)' },
    'lib/db/intelNotices.ts': { lines: 3, why: 'reader: holderClearances (effectiveClearanceLevels)' },
    'lib/db/structure.ts': { lines: 1, why: 'reader: classificationBlock (effectiveClearanceLevels)' },
    'lib/db/structureMeets.ts': { lines: 2, why: 'the live member columns classificationBlock reads, the stamp beside the level' },
    'lib/db/opEligible.ts': { lines: 1, why: 'reader: membersWhoWouldSee (lapseClearanceRows)' },
    'lib/db/opRosterDrop.ts': { lines: 1, why: 'reader: dropRosterWhoNoLongerSee (MEMBER_JUDGE_SELECT, then resolveActingUser strict: lapseUserClearance)' },
    'lib/db/wiki.ts': { lines: 1, why: 'reader: getAuthorClearanceLevel (lapseClearanceRows)' },
    'lib/db/support/file.ts': { lines: 1, why: 'reader: reporterRecord, the role line a report\'s envelope stores (lapseClearanceRows)' },
    'lib/db/vetting.ts': { lines: 4, why: 'the stored level: lapsed for a request (effectiveClearanceLevels), compared as the held level for the review resolve' },
    'lib/db/sweeps/peopleOps.ts': { lines: 1, why: 'the review half reads holders by STORED level: a lapsed L4+ still owes its review' },
    'lib/db/uplift/steps/peopleOps.ts': { lines: 1, why: 'the release census counts L4+ holders at the floor, when nothing has lapsed' },
    'api/actions/admin.ts': { lines: 1, why: 'drops clearanceLevelId from admin:update_user (no mass-assignment path to the level)' },
    'api/actions/hr.ts': { lines: 2, why: 'hr:accept_application passes the placement\'s level id on; it reads no member\'s level' },
    'lib/db/hrRecruitment.ts': { lines: 2, why: 'the accept\'s placement names a level id (AcceptInput) and judges it through assertCanGrantClearanceLevel, then writes it through updateUserClearance; it reads no member\'s level' },
    'lib/db/clearanceGrant.ts': { lines: 8, why: 'reader: the grant ceiling the Decide facts carry (clearanceGrantCeiling), the ceilings an owed grant is routed by (clearanceGrantCeilings) and the clamp\'s level as read (grantLevelAsRead), all through effectiveClearanceLevels' },
    'lib/db/peopleOpsReads/clearanceGrant.ts': { lines: 4, why: 'an owed grant\'s row: whether the member already holds the level owed, the stored level only where no lapse is possible (mayHaveLapsed, as levelIdAsRead asks first), else not held and the writer judges it' },
    'lib/db/alliances/reads/partners.ts': { lines: 3, why: 'reader: memberReadersOf, each member as the Intelligence reader orgWithheldFromMembers asks about (effectiveClearanceLevels)' },
};
const ROOT = join(__dirname, '..');
const NAMES = /clearance_level_id|clearanceLevelId|clearance_level:\s*security_clearances|security_clearances\s*\(/;
const codeLines = (text: string): string[] => text.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
    .map((l) => l.replace(/\/\/.*$/, '')).filter((l) => NAMES.test(l));
function walk(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p, out);
        else if (/\.ts$/.test(name)) out.push(p);
    }
    return out;
}

describe('the inventory', () => {
    it('names every reader of users.clearance_level_id in lib/ and api/, and no file left the list unnoticed', () => {
        const found: Record<string, number> = {};
        for (const file of [...walk(join(ROOT, 'lib')), ...walk(join(ROOT, 'api'))]) {
            const rel = relative(ROOT, file).replace(/\\/g, '/');
            if (rel === 'lib/database.types.ts' || rel === 'lib/db/exportColumns.ts' || rel === 'lib/db/clearanceLapse.ts') continue;
            const n = codeLines(readFileSync(file, 'utf8')).length;
            if (n > 0) found[rel] = n;
        }
        expect(found).toEqual(Object.fromEntries(Object.entries(INVENTORY).map(([f, v]) => [f, v.lines])));
    }, timeBudget(60_000));
});

// ── The Wiki's classification preview counts members as they read ────────────────────────────────────
// Last in the file: it places the org's four system roles, which the system-role cache then holds.

describe('readWikiClassifyPreview reads each member\'s clearance lapsed', () => {
    it('counts a stale as the level below, through the roster window', async () => {
        h.db.tables.roles = [
            { id: 86, organization_id: ORG, name: 'Client', is_system: true }, { id: 87, organization_id: ORG, name: 'Member', is_system: true },
            { id: 88, organization_id: ORG, name: 'Dispatcher', is_system: true }, { id: 90, organization_id: ORG, name: 'Admin', is_system: true, grants: [] },
        ];
        const writer = { id: M.fresh, organizationId: ORG, roleId: 90, permissions: ['wiki:view', 'wiki:edit_page'], clearanceLevel: { level: 5 }, limitingMarkers: [] };
        // At IN_YEAR: fresh and legacy read 5; stale and the actor read 3 (lapsed); low is 3.
        expect(await readWikiClassifyPreview(ORG, writer, { level: 4, caveatIds: [] })).toEqual({ kind: 'ok', preview: { readers: 2 } });
        vi.setSystemTime(PAST_YEAR);
        expect(await readWikiClassifyPreview(ORG, writer, { level: 4, caveatIds: [] })).toEqual({ kind: 'ok', preview: { readers: 1 } });
    });
});

// ── Who the out-of-date notice reaches reads each member's clearance lapsed (getActorClearance) ──────────

describe('staleNoticeAudience reads each member\'s clearance lapsed', () => {
    it('The starter is, until their own grant lapses', async () => {
        h.db.tables.roles = [
            { id: 86, organization_id: ORG, name: 'Client', is_system: true }, { id: 87, organization_id: ORG, name: 'Member', is_system: true },
            { id: 88, organization_id: ORG, name: 'Dispatcher', is_system: true }, { id: 90, organization_id: ORG, name: 'Admin', is_system: true, grants: [] },
        ];
        h.holders['wiki:edit_page'] = [M.stale, M.legacy];
        const PAGE = '5a000000-0000-4000-8000-0000000000c9';
        h.db.tables.wiki_pages = [{ id: PAGE, organization_id: ORG, classification_level: 4, created_by_id: M.legacy, updated_by_id: M.stale, wiki_page_limiting_markers: [] }];
        // At IN_YEAR: stale reads 3 (lapsed), legacy 5 (its year counts from the floor).
        expect(await staleNoticeAudience(ORG, PAGE, null)).toEqual([M.legacy]);
        vi.setSystemTime(PAST_YEAR);
        expect(await staleNoticeAudience(ORG, PAGE, null)).toEqual([]);
    });
});

// ── Presence (the other editors a heartbeat names) and drafts (withheld by the member as they read) ─────

describe('readWikiEditors reads each other editor\'s clearance lapsed (getActorClearance)', () => {
    it('The legacy grant is, until its own year runs out', async () => {
        h.db.tables.roles = [
            { id: 86, organization_id: ORG, name: 'Client', is_system: true }, { id: 87, organization_id: ORG, name: 'Member', is_system: true },
            { id: 88, organization_id: ORG, name: 'Dispatcher', is_system: true }, { id: 90, organization_id: ORG, name: 'Admin', is_system: true, grants: [] },
        ];
        h.holders['wiki:edit_page'] = [M.stale, M.legacy, M.fresh];
        const PAGE = '5a000000-0000-4000-8000-0000000000ca';
        h.db.tables.wiki_pages = [{ id: PAGE, organization_id: ORG, classification_level: 4, wiki_page_limiting_markers: [] }];
        const beat = () => new Date(Date.now() - 1000).toISOString();
        h.db.tables.wiki_page_edit_claims = [M.stale, M.legacy].map((u) => ({ organization_id: ORG, page_id: PAGE, user_id: u, heartbeat_at: beat() }));
        const { readWikiEditors } = await import('../lib/db/wikiDrafts');
        const fresh = { id: M.fresh, organizationId: ORG, roleId: 90, permissions: ['wiki:view', 'wiki:edit_page'], clearanceLevel: { level: 5 }, limitingMarkers: [] };
        expect(await readWikiEditors(ORG, fresh, PAGE)).toEqual({ editorIds: [M.legacy] });
        vi.setSystemTime(PAST_YEAR);
        for (const c of h.db.tables.wiki_page_edit_claims) c.heartbeat_at = beat();
        expect(await readWikiEditors(ORG, fresh, PAGE)).toEqual({ editorIds: [] });
    });
});

describe('readWikiDrafts withholds a draft by the member\'s clearance as it reads (resolveActingUser)', () => {
    it('a lapsed member\'s draft of a level-4 page is withheld; a fresh one\'s is shown', async () => {
        const PAGE = '5a000000-0000-4000-8000-0000000000cb';
        h.db.tables.wiki_pages = [{ id: PAGE, organization_id: ORG, classification_level: 4, wiki_page_limiting_markers: [] }];
        h.db.tables.wiki_page_drafts = [M.stale, M.fresh].map((u, n) => ({
            id: `dd000000-0000-4000-8000-00000000000${n + 1}`, organization_id: ORG, user_id: u, page_id: PAGE, parent_page_id: null,
            title: `Draft of ${u}`, template: 'plain', base_updated_at: null, saved_at: '2027-11-01T00:00:00.000Z',
        }));
        const { readWikiDrafts } = await import('../lib/db/wikiDrafts');
        const raw = (id: number, reviewedAt: string) => ({ id, organizationId: ORG, roleId: 90, permissions: ['wiki:view'], clearanceLevel: { id: 5, level: 5, name: 'Top Secret' }, clearanceReviewedAt: reviewedAt, limitingMarkers: [] }) as unknown as User;
        const stale = await resolveActingUser(raw(M.stale, '2026-11-01T00:00:00.000Z'));
        const fresh = await resolveActingUser(raw(M.fresh, '2027-08-01T00:00:00.000Z'));
        expect((await readWikiDrafts(ORG, stale)).drafts).toEqual([]);
        expect((await readWikiDrafts(ORG, fresh)).drafts.map((d) => d.title)).toEqual([`Draft of ${M.fresh}`]);
    });
});

// ── The required-reading warning counts each enrolled student as they read (the roster window) ─────────────

describe("readWikiReadingCheck reads each student's clearance lapsed", () => {
    it('The legacy grant can, until its own year runs out', async () => {
        h.db.tables.roles = [
            { id: 86, organization_id: ORG, name: 'Client', is_system: true }, { id: 87, organization_id: ORG, name: 'Member', is_system: true },
            { id: 88, organization_id: ORG, name: 'Dispatcher', is_system: true }, { id: 90, organization_id: ORG, name: 'Admin', is_system: true, grants: [] },
        ];
        const COURSE = 'c0000000-0000-4000-8000-0000000000c9';
        const RUN = 'e1000000-0000-4000-8000-0000000000c9';
        const PAGE = '5a000000-0000-4000-8000-0000000000cc';
        h.db.tables.organizations = [{ id: ORG, features: { academy: { enabled: true }, wiki: { enabled: true } } }];
        h.db.tables.academy_courses = [{ id: COURSE, organization_id: ORG, title: 'Course', status: 'draft', access: 'open', delivery: 'cohort', certification_id: null, created_by: M.fresh }];
        h.db.tables.academy_sessions = [{ id: RUN, organization_id: ORG, course_id: COURSE }];
        h.db.tables.academy_enrollments = [M.stale, M.fresh, M.legacy, M.low].map((u, n) => ({ id: `e2000000-0000-4000-8000-00000000000${n}`, organization_id: ORG, session_id: RUN, student_id: u, status: 'enrolled' }));
        h.db.tables.wiki_pages = [{ id: PAGE, organization_id: ORG, classification_level: 4, wiki_page_limiting_markers: [] }];
        h.noRoleHolders = true;
        h.holders['wiki:view'] = [M.stale, M.fresh, M.legacy, M.low];
        const { readWikiReadingCheck } = await import('../lib/db/wikiReading');
        const author = { id: M.fresh, organizationId: ORG, roleId: 90, permissions: ['wiki:view', 'academy:instruct', 'academy:manage'], clearanceLevel: { level: 5 }, limitingMarkers: [] };
        // At IN_YEAR: fresh and legacy read 5; stale reads 3 (lapsed); low is 3.
        expect(await readWikiReadingCheck(ORG, author, { courseId: COURSE, pageId: PAGE })).toEqual({ kind: 'ok', check: { enrolled: 4, cannotRead: 2 } });
        vi.setSystemTime(PAST_YEAR);
        expect(await readWikiReadingCheck(ORG, author, { courseId: COURSE, pageId: PAGE })).toEqual({ kind: 'ok', check: { enrolled: 4, cannotRead: 3 } });
        h.noRoleHolders = false;
    });
});

// ── Who an owed diplomatic message skips reads each member's clearance lapsed ───────────────────────────────

describe("orgWithheldFromMembers reads each member as the Intelligence reader they are", () => {
    it('The legacy grant at 5, until its own year runs out', async () => {
        h.db.tables.organizations = [{ id: HOST, name: 'Host', slug: 'host' }];
        h.db.tables.org_directory_profiles = [];
        const { orgWithheldFromMembers } = await import('../lib/db/alliances/reads/partners');
        h.sightLevels = null;
        await orgWithheldFromMembers(ORG, HOST, [M.stale, M.fresh, M.legacy, M.low]);
        expect(h.sightLevels).toEqual([3, 5, 5, 3]);
        vi.setSystemTime(PAST_YEAR);
        await orgWithheldFromMembers(ORG, HOST, [M.stale, M.fresh, M.legacy, M.low]);
        expect(h.sightLevels).toEqual([3, 5, 3, 3]);
    });
});
