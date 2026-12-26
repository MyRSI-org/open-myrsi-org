import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The week's My unit: the viewer's unit and every unit under it, in this org, refused past 500 in words, never cut; read fresh,
// so a member moved out leaves it on the next read; a deleted member and a Client by role id never in it; no unit or no roster
// refused in words; the unit kinds alone asked. `unitTree` (lib/db/events.ts) with no org throws before any read, and its
// code-only path throws the PostgREST code alone.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { client: { from: (t: string) => unknown } }, logs: [] as unknown[] }));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return { ...actual, supabase: { from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); } } };
});
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isClientCaller: async (_o: unknown, u: { roleId?: number }) => u?.roleId === 1,
    placedClientRoleId: async () => 1,
    moduleSwitchOf: async () => true,
}));

import { unitTree, UnitTreeTooLarge, UNIT_TREE_MAX } from '../lib/db/events';
import { readWeekUnit, readWeekUnitMembers, weekChunks, WEEK_UNIT_MEMBERS_MAX } from '../lib/db/week/scope';
import { runWeek } from '../lib/db/week/run';
import { liveGateMaps } from '../api/actions/search';
import { RenderableDenial } from '../lib/errors';
import { WEEK_KINDS, WEEK_WORDS, type WeekKind } from '../lib/week/kinds';
import { _resetSearchSlots } from '../lib/db/search/limits';
import { fixtureAdapter, filterOf, recordingClient, registryOf, VIEWERS, WINDOW, NOW, ORG, type FakeQuery } from './fixtures/weekWorld';

interface UnitRow { id: number; parent_unit_id: number | null; name: string; organization_id: string }
interface UserRow { id: number; unit_id: number | null; deleted_at: string | null; role_id: number | null; organization_id: string }

let units: UnitRow[] = [];
let users: UserRow[] = [];
let failing: Record<string, unknown> = {};

const unit = (id: number, parent: number | null, organization_id = ORG): UnitRow => ({ id, parent_unit_id: parent, name: `Unit ${id}`, organization_id });
const user = (id: number, unit_id: number | null, extra: Partial<UserRow> = {}): UserRow => ({ id, unit_id, deleted_at: null, role_id: 2, organization_id: ORG, ...extra });

function answer(q: FakeQuery) {
    if (failing[q.table]) return { data: null, error: failing[q.table] };
    const org = filterOf(q, 'eq', 'organization_id');
    let rows: Array<UnitRow | UserRow> = (q.table === 'units' ? units : q.table === 'users' ? users : []).filter((r) => r.organization_id === org);
    const id = filterOf(q, 'eq', 'id');
    if (id !== undefined) rows = rows.filter((r) => r.id === id);
    const after = filterOf(q, 'gt', 'id') as number | undefined;
    if (after !== undefined) rows = rows.filter((r) => r.id > after);
    const parents = filterOf(q, 'in', 'parent_unit_id') as number[] | undefined;
    if (parents) rows = (rows as UnitRow[]).filter((r) => r.parent_unit_id !== null && parents.includes(r.parent_unit_id));
    const inUnits = filterOf(q, 'in', 'unit_id') as number[] | undefined;
    if (inUnits) rows = (rows as UserRow[]).filter((r) => r.unit_id !== null && inUnits.includes(r.unit_id));
    if (filterOf(q, 'is', 'deleted_at') === null) rows = (rows as UserRow[]).filter((r) => r.deleted_at === null);
    const or = filterOf(q, 'or') as string | undefined;
    const notRole = typeof or === 'string' ? /role_id\.neq\.(\d+)/.exec(or)?.[1] : undefined;
    if (notRole !== undefined) rows = (rows as UserRow[]).filter((r) => r.role_id === null || r.role_id !== Number(notRole));
    rows = [...rows].sort((a, b) => a.id - b.id);
    const limit = filterOf(q, 'limit') as number | undefined;
    if (typeof limit === 'number') rows = rows.slice(0, limit);
    if (q.calls.some(([m]) => m === 'maybeSingle')) return { data: rows[0] ?? null, error: null };
    return { data: rows, error: null };
}

let rec: ReturnType<typeof recordingClient>;
beforeEach(() => {
    units = [unit(1, null), unit(2, 1), unit(3, 1), unit(4, 2), unit(9, 1, 'org-other'), unit(5, null)];
    users = [user(10, 2), user(11, 4), user(12, 3), user(13, 2, { deleted_at: '2026-11-01T00:00:00Z' }), user(14, 2, { role_id: 1 }), user(15, 5), user(16, null)];
    failing = {};
    rec = recordingClient(answer);
    h.fake = rec;
    _resetSearchSlots();
});

const viewerIn = (id: number, permissions = ['user:manage:self', 'user:view:roster', 'operations:view']) => ({ id, permissions });
const denialOf = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e) as Promise<InstanceType<typeof RenderableDenial> | null>;

describe('the tree, walked down, in this org', () => {
    it('a unit and every unit under it, never another org\'s', async () => {
        expect((await unitTree(ORG, 1)).sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
        expect((await unitTree(ORG, 2)).sort((a, b) => a - b)).toEqual([2, 4]);
    });

    it('My unit for a member in unit 2: its name and the tree under it', async () => {
        expect(await readWeekUnit(ORG, viewerIn(10))).toEqual({ id: 2, name: 'Unit 2', unitIds: [2, 4] });
    });

    it('past 500 units it is refused in words, never cut', async () => {
        units = [unit(1, null), ...Array.from({ length: UNIT_TREE_MAX }, (_, i) => unit(100 + i, 1))];
        users = [user(10, 1)];
        await expect(unitTree(ORG, 1)).rejects.toBeInstanceOf(UnitTreeTooLarge);
        // The events callers keep today's error: an Error with the same message.
        await expect(unitTree(ORG, 1)).rejects.toThrow('unitTree: too many units under it');
        const d = await denialOf(readWeekUnit(ORG, viewerIn(10)));
        expect(d).toBeInstanceOf(RenderableDenial);
        expect(d).toMatchObject({ clientCode: 'WEEK_UNIT_TOO_LARGE', message: WEEK_WORDS.unitTooLarge });
    });

    it('exactly 500 units is read whole', async () => {
        units = [unit(1, null), ...Array.from({ length: UNIT_TREE_MAX - 1 }, (_, i) => unit(100 + i, 1))];
        expect(await unitTree(ORG, 1)).toHaveLength(UNIT_TREE_MAX);
    });

    it('a member moved out of the tree leaves it on the next read', async () => {
        expect((await readWeekUnit(ORG, viewerIn(10))).unitIds).toEqual([2, 4]);
        users = users.map((u) => (u.id === 10 ? { ...u, unit_id: 3 } : u));
        expect(await readWeekUnit(ORG, viewerIn(10))).toEqual({ id: 3, name: 'Unit 3', unitIds: [3] });
    });
});

describe('who is in it: live members only', () => {
    it('a deleted member and a member on the Client role id are never in it', async () => {
        const tree = await readWeekUnit(ORG, viewerIn(10));
        expect(await readWeekUnitMembers(ORG, 10, tree, 1)).toEqual([10, 11]);
    });

    it('past 1,000 members the same refusal in words, never a cut list; ids go in chunks of 200', async () => {
        users = Array.from({ length: WEEK_UNIT_MEMBERS_MAX + 1 }, (_, i) => user(1000 + i, 2));
        const d = await denialOf(readWeekUnitMembers(ORG, 10, { id: 2, name: 'Unit 2', unitIds: [2, 4] }, 1));
        expect(d).toMatchObject({ clientCode: 'WEEK_UNIT_TOO_LARGE' });
        expect(weekChunks(Array.from({ length: 450 }, (_, i) => i)).map((c) => c.length)).toEqual([200, 200, 50]);
    });

    it('exactly 1,000 members is read whole, each read inside PostgREST\'s 1,000-row page', async () => {
        users = Array.from({ length: WEEK_UNIT_MEMBERS_MAX }, (_, i) => user(1000 + i, 2));
        expect(await readWeekUnitMembers(ORG, 10, { id: 2, name: 'Unit 2', unitIds: [2, 4] }, 1)).toHaveLength(WEEK_UNIT_MEMBERS_MAX);
        for (const q of rec.queries) expect(filterOf(q, 'limit') as number).toBeLessThanOrEqual(1_000);
    });
});

describe('no unit, no roster: refused in words', () => {
    it('without the roster, refused before anything is read', async () => {
        const d = await denialOf(readWeekUnit(ORG, viewerIn(10, ['user:manage:self', 'operations:view'])));
        expect(d).toMatchObject({ clientCode: 'WEEK_NO_UNIT', message: WEEK_WORDS.noUnit, httpStatus: 403 });
        expect(rec.queries).toEqual([]);
    });

    it('a member with no unit, a unit that is not there, and a deleted member are refused', async () => {
        expect(await denialOf(readWeekUnit(ORG, viewerIn(16)))).toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
        users = users.map((u) => (u.id === 10 ? { ...u, unit_id: 77 } : u));
        expect(await denialOf(readWeekUnit(ORG, viewerIn(10)))).toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
        expect(await denialOf(readWeekUnit(ORG, viewerIn(13)))).toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
    });
});

describe('unitTree hardened', () => {
    it('with no org it throws before any read', async () => {
        await expect(unitTree('', 1)).rejects.toThrow(/organizationId is required/);
        expect(rec.queries).toEqual([]);
    });

    it('its code-only path throws the PostgREST code alone, never a message quoting the unit', async () => {
        failing = { units: { code: '42501', message: 'permission denied for units where parent_unit_id in (1) unit 4471' } };
        const e = await unitTree(ORG, 1, { codeOnly: true }).then(() => null, (x: unknown) => x as Error & { code?: string });
        expect(e?.code).toBe('42501');
        expect(e?.message).not.toMatch(/4471|parent_unit_id/);
    });
});

describe('through runWeek: My unit asks the unit kinds alone, and its refusals are the call\'s', () => {
    const all = () => Object.fromEntries(WEEK_KINDS.map((k) => [k, fixtureAdapter(k)])) as Record<WeekKind, ReturnType<typeof fixtureAdapter>>;
    const run = async (viewer: unknown, adapters: Record<WeekKind, ReturnType<typeof fixtureAdapter>>) => runWeek({
        organizationId: ORG, viewer: viewer as never, scope: 'unit', window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
        maps: await liveGateMaps(), nowMs: NOW, adapters: registryOf(adapters),
    });

    it('only operation, event and watch are asked, each handed the tree; the answer names the unit', async () => {
        const adapters = all();
        const answer = await run({ ...VIEWERS.member, id: 10 }, adapters);
        expect(WEEK_KINDS.filter((k) => adapters[k].calls.length > 0)).toEqual(['operation', 'event', 'watch']);
        expect(adapters.operation.calls[0].unit).toEqual({ id: 2, name: 'Unit 2', unitIds: [2, 4] });
        expect(answer.unit).toEqual({ name: 'Unit 2' });
        expect(answer.groups.map((g) => g.kind)).toEqual(['operation', 'event', 'watch']);
    });

    it('no roster: the call is refused in words and no kind is read', async () => {
        const adapters = all();
        await expect(run({ ...VIEWERS.noRoster, id: 10 }, adapters)).rejects.toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
        expect(WEEK_KINDS.filter((k) => adapters[k].calls.length > 0)).toEqual([]);
    });

    it('a unit that could not be read fails the whole call (503 in words), never an unscoped answer', async () => {
        failing = { users: { code: '57014', message: 'canceling statement' } };
        const adapters = all();
        await expect(run({ ...VIEWERS.member, id: 10 }, adapters)).rejects.toMatchObject({ clientCode: 'WEEK_UNREADABLE', httpStatus: 503 });
        expect(WEEK_KINDS.filter((k) => adapters[k].calls.length > 0)).toEqual([]);
    });

    it('Mine and The org hand no unit to a kind', async () => {
        const adapters = all();
        await runWeek({ organizationId: ORG, viewer: VIEWERS.member as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds: ['operation'], also: [], maps: await liveGateMaps(), nowMs: NOW, adapters: registryOf(adapters) });
        expect(adapters.operation.calls[0].unit).toBeNull();
        expect(rec.queries).toEqual([]);
    });
});

import { dutyWorld, DUTY_VIEWERS, W } from './fixtures/weekDutyWorld';
import type { FakePostgrest } from './helpers/fakePostgrest';

describe('watch: My unit reaches the tree by an inner embed on the slot read', () => {
    const read = async (fake: FakePostgrest) => {
        h.fake = { client: fake.supabase };
        const a = await runWeek({
            organizationId: ORG, viewer: DUTY_VIEWERS.member as never, scope: 'unit', window: WINDOW, zoneSource: 'utc', kinds: ['watch'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
        return a.groups.find((g) => g.kind === 'watch')?.rows.map((r) => r.id);
    };

    it('the slot read carries the tree, the live and the not-Client filters on its holder; no member list is read beside it', async () => {
        const fake = dutyWorld();
        expect(await read(fake)).toEqual([W.ended, W.mine, W.tree, W.disp]);
        const slots = fake.calls.filter((c) => c.table === 'duty_watches');
        expect(slots).toHaveLength(1);
        expect(slots[0].filters).toContainEqual(['in', 'holder.unit_id', [2, 3]]);
        expect(slots[0].filters).toContainEqual(['is', 'holder.deleted_at', null]);
        expect(fake.calls.filter((c) => c.table === 'users' && c.filters.some((f) => f[1] === 'unit_id'))).toEqual([]);
    });

    it('a holder moved out of the tree is gone on the next read; one moved in is there; a departed one and a Client never', async () => {
        const fake = dutyWorld();
        const holderOf = (id: string) => (fake.tables.duty_watches.find((r) => r.id === id) as { holder: { unit_id: number } }).holder;
        holderOf(W.tree).unit_id = 1;
        holderOf(W.over).unit_id = 3;
        expect(await read(fake)).toEqual([W.ended, W.mine, W.over, W.disp]);
        (fake.tables.duty_watches.find((r) => r.id === W.departed) as { holder: { deleted_at: string | null } }).holder.deleted_at = null;
        expect(await read(fake)).toEqual([W.ended, W.mine, W.over, W.departed, W.disp]);
    });
});

// ── Never asked in My unit (tests/fixtures/weekGovWorld.ts) ────────────────
import { govWorld, GOV_VIEWERS } from './fixtures/weekGovWorld';

describe('government and era: My unit never asks them, and none of their tables is read', () => {
    it('My unit for a viewer who reads both elsewhere: no group, no Government or era read', async () => {
        const fake = govWorld();
        h.fake = { client: fake.supabase };
        const a = await runWeek({
            organizationId: ORG, viewer: GOV_VIEWERS.member as never, scope: 'unit', window: WINDOW, zoneSource: 'utc', kinds: ['government', 'era'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
        expect(a.groups).toEqual([]);
        expect(fake.calls.filter((c) => c.table.startsWith('government_') || c.table === 'org_eras' || c.table === 'notifications')).toEqual([]);
    });
});

// ── Never asked in My unit (tests/fixtures/weekBandBWorld.ts) ───
import { bandBWorld, BANDB_VIEWERS } from './fixtures/weekBandBWorld';

describe('booking, loan and run: My unit never asks them, and none of their tables is read', () => {
    it('a member with a unit and the roster, every Fleet and Academy grant held: no group, no fleet or academy read', async () => {
        const fake = bandBWorld();
        h.fake = { client: fake.supabase };
        const a = await runWeek({
            organizationId: ORG, viewer: { ...BANDB_VIEWERS.admin, permissions: [...BANDB_VIEWERS.admin.permissions, 'academy:manage'] } as never, scope: 'unit', window: WINDOW,
            zoneSource: 'utc', kinds: ['booking', 'loan', 'run'], also: [], maps: await liveGateMaps(), nowMs: NOW,
        });
        h.fake = null;
        expect(a.unit).toEqual({ name: 'Vanguard' });
        expect(a.groups).toEqual([]);
        expect(fake.calls.map((c) => c.table).filter((t) => /^(user_ships|fleet_|academy_|operations)/.test(t))).toEqual([]);
    });
});

describe('interview, onboarding and milestone: My unit never asks them, and none of their tables is read', () => {
    it('a member with a unit and the roster, every People Ops and Marketplace grant held: no group, no People Ops or Marketplace read', async () => {
        const fake = bandBWorld();
        h.fake = { client: fake.supabase };
        const a = await runWeek({
            organizationId: ORG, viewer: { ...BANDB_VIEWERS.admin, permissions: [...BANDB_VIEWERS.admin.permissions, 'hr:view', 'hr:admin', 'admin:user:update'] } as never,
            scope: 'unit', window: WINDOW, zoneSource: 'utc', kinds: ['interview', 'onboarding', 'milestone'], also: [], maps: await liveGateMaps(), nowMs: NOW,
        });
        h.fake = null;
        expect(a.unit).toEqual({ name: 'Vanguard' });
        expect(a.groups).toEqual([]);
        expect(fake.calls.map((c) => c.table).filter((t) => /^(hr_|marketplace_|role_permissions)/.test(t))).toEqual([]);
    });
});
