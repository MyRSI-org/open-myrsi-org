import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The week: seven viewers by three scopes over one fixture world, the answer exactly the rows each viewer may read, kind by
// kind; a kind they may not read, or whose module is off, absent. The shell's first rows: every viewer by every scope asks
// exactly the kinds that scope sorts (My unit: operation, event, watch; the shift Mine's alone), My unit only for a viewer
// with a unit and the roster, the owed tag and the declared week Mine's alone, a Client refused in every scope. Each kind's
// lane adds its fixture block and its named cases here.
// =============================================================================

const h = vi.hoisted(() => ({ fake: null as null | { client: { from: (t: string) => unknown } } }));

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

import { runWeek } from '../lib/db/week/run';
import { liveGateMaps } from '../api/actions/search';
import { _resetSearchSlots } from '../lib/db/search/limits';
import { WEEK_KINDS, WEEK_KIND_SPECS, type WeekKind, type WeekScope } from '../lib/week/kinds';
import { fixtureAdapter, filterOf, recordingClient, registryOf, rowOf, SCOPES, VIEWERS, WINDOW, NOW, ORG, type ViewerKey } from './fixtures/weekWorld';

/** Every viewer but the one without the roster sits in unit 2 (under unit 1); the Client too. */
const UNIT_OF: Record<number, number | null> = Object.fromEntries(Object.values(VIEWERS).map((v) => [v.id, 2]));

beforeEach(() => {
    _resetSearchSlots();
    h.fake = recordingClient((q) => {
        const id = filterOf(q, 'eq', 'id') as number | undefined;
        if (q.table === 'users') return { data: id !== undefined && id in UNIT_OF ? { unit_id: UNIT_OF[id] } : null, error: null };
        if (q.table === 'units') {
            if (filterOf(q, 'in', 'parent_unit_id')) return { data: [], error: null };
            return { data: id === 2 ? { id: 2, name: 'Vanguard' } : null, error: null };
        }
        if (q.table === 'notifications') return { data: [], error: null };
        if (q.table === 'member_profiles') return { data: null, error: null };
        return { data: [], error: null };
    });
});

/** A fixture world: each kind one row inside the week, readable by any member (the shell's routing alone is under test). */
const world = () => Object.fromEntries(WEEK_KINDS.map((k) => [k, fixtureAdapter(k, {
    parts: [{ key: k, mirrors: { permission: 'user:manage:self' }, scopes: WEEK_KIND_SPECS[k].scopes }],
    scopes: WEEK_KIND_SPECS[k].scopes,
    rows: () => [rowOf(k, `${k}-1`, '2026-11-25T18:00:00.000Z')],
})])) as Record<WeekKind, ReturnType<typeof fixtureAdapter>>;

const ask = async (key: ViewerKey, scope: WeekScope, also: Array<'owed' | 'free'> = []) => runWeek({
    organizationId: ORG, viewer: VIEWERS[key] as never, scope, window: WINDOW, zoneSource: 'utc', kinds: null, also,
    maps: await liveGateMaps(), nowMs: NOW, adapters: registryOf(world()),
});

const MEMBERS = (Object.keys(VIEWERS) as ViewerKey[]).filter((k) => k !== 'client');

describe('every viewer by every scope asks exactly the kinds that scope sorts', () => {
    for (const key of MEMBERS) {
        for (const scope of SCOPES) {
            it(`${key} / ${scope}`, async () => {
                if (scope === 'unit' && key === 'noRoster') {
                    await expect(ask(key, scope)).rejects.toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
                    return;
                }
                const answer = await ask(key, scope);
                expect(answer.groups.map((g) => g.kind)).toEqual(WEEK_KINDS.filter((k) => WEEK_KIND_SPECS[k].scopes.includes(scope)));
                expect(answer.groups.every((g) => g.state === 'server' && g.rows.length === 1)).toBe(true);
                expect(answer.unit).toEqual(scope === 'unit' ? { name: 'Vanguard' } : null);
            });
        }
    }
});

describe('the Client and the Mine-only parts', () => {
    it.each(SCOPES)('a Client is refused in %s, whatever it holds', async (scope) => {
        await expect(ask('client', scope)).rejects.toMatchObject({ httpStatus: 403 });
    });

    it('the owed tag and the declared week answer in Mine and are not part of another scope\'s answer', async () => {
        const mine = await ask('member', 'mine', ['owed', 'free']);
        expect(mine.owed).toEqual([]);
        expect(mine.freeDays).toBe(0);
        const org = await ask('member', 'org', ['owed', 'free']);
        expect('owed' in org).toBe(false);
        expect('freeDays' in org).toBe(false);
    });
});

import { opsEventsWorld, opId, evId, at, EXPECTED, OPS, EVS, SECRET_WORDS, type EvDef, type OpDef, type Person } from './fixtures/weekOpsWorld';
import type { WeekAnswer } from '../lib/week/kinds';

describe('operation and event: exactly the rows each viewer may read, kind by kind', () => {
    beforeEach(() => { h.fake = { client: opsEventsWorld().supabase }; });
    const read = async (viewer: unknown, scope: WeekScope) => runWeek({
        organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['operation', 'event'], also: [],
        maps: await liveGateMaps(), nowMs: NOW,
    });
    const group = (a: WeekAnswer, kind: WeekKind) => a.groups.find((g) => g.kind === kind);
    const ids = (a: WeekAnswer, kind: WeekKind) => group(a, kind)?.rows.map((r) => r.id);
    const row = (a: WeekAnswer, id: string) => a.groups.flatMap((g) => g.rows).find((r) => r.id === id);

    for (const key of ['member', 'dispatcher', 'recruiter'] as const) {
        for (const scope of SCOPES) {
            it(`${key} / ${scope}`, async () => {
                const a = await read(VIEWERS[key], scope);
                expect(ids(a, 'operation'), 'operation').toEqual(EXPECTED[key][scope].operation);
                expect(ids(a, 'event'), 'event').toEqual(EXPECTED[key][scope].event);
                expect(a.groups.map((g) => [g.kind, g.state, g.more])).toEqual([['operation', 'server', false], ['event', 'server', false]]);
            });
        }
    }

    it("an operations:manage viewer's Mine is what they command, deputise, are rostered or seated on, never the board", async () => {
        expect(ids(await read(VIEWERS.dispatcher, 'mine'), 'operation')).toEqual([OPS.dispCommand]);
        expect(ids(await read(VIEWERS.admin, 'mine'), 'operation')).toEqual([]);
        expect((await read(VIEWERS.admin, 'org')).groups.find((g) => g.kind === 'operation')?.rows).toHaveLength(14);
    });

    it("Mine names the viewer's part by the row's own facts, and their own seat as the board names it", async () => {
        const a = await read(VIEWERS.member, 'mine');
        expect(group(a, 'operation')?.rows.map((r) => [r.id, r.sub, r.mine])).toEqual([
            [OPS.command, 'Commanding', true], [OPS.deputy, 'Deputy', true], [OPS.roster, 'On the roster', true],
            [OPS.seat, 'Your seat: Albatross, pilot', true], [OPS.pinRoster, 'On the roster', true], [OPS.joint, 'On the roster', true],
        ]);
        expect(row(a, OPS.pinRoster)?.classified).toBe(true);
        expect(row(a, OPS.command)).toMatchObject({ title: 'Op Command', at: '2026-11-25T18:00:00.000Z', endsAt: '2026-11-25T21:00:00.000Z', status: 'Scheduled', link: `?view=operation-detail&operation=${OPS.command}` });
        expect(row(a, OPS.command)?.classified).toBeUndefined();
        expect(row(a, OPS.command)?.people).toBeUndefined();
    });

    it('The org: a span over the window edge, an active-only operation by its active times, the classified ones marked', async () => {
        const a = await read(VIEWERS.dispatcher, 'org');
        expect(row(a, OPS.span)).toMatchObject({ at: '2026-11-22T20:00:00.000Z', endsAt: '2026-11-23T02:00:00.000Z', sub: '', mine: false });
        expect(row(a, OPS.activeOnly)).toMatchObject({ at: '2026-11-26T10:00:00.000Z', endsAt: null, status: 'Active' });
        for (const id of [OPS.classified, OPS.marked, OPS.pin, OPS.draft]) expect(row(a, id)?.classified, id).toBe(true);
        expect(row(a, OPS.dispCommand)?.mine).toBe(true);
    });

    it("My unit names the tree's live members on the roster, or going, and nobody else", async () => {
        const a = await read(VIEWERS.member, 'unit');
        expect(row(a, OPS.open)?.people).toEqual([20]);
        expect(row(a, OPS.roster)?.people).toEqual([10]);
        expect(row(a, OPS.joint)?.people).toEqual([10]);
        expect(row(a, EVS.org)?.people).toEqual([10, 20]);
        expect(row(a, EVS.unit2)?.people).toBeUndefined();
        expect(a.unit).toEqual({ name: 'Vanguard' });
        expect(row(await read(VIEWERS.member, 'org'), OPS.open)?.people).toBeUndefined();
    });

    it("an event shows its place, the viewer's own answer and Cancelled; a Can't is theirs, in Mine only", async () => {
        const mine = await read(VIEWERS.member, 'mine');
        expect(row(mine, EVS.org)).toMatchObject({ sub: 'Hangar \u00b7 Going', mine: true, endsAt: null, link: `?view=event-detail&event=${EVS.org}` });
        expect(row(mine, EVS.cancelled)).toMatchObject({ sub: "Port \u00b7 Can't", status: 'Cancelled', mine: true });
        const org = await read(VIEWERS.member, 'org');
        expect(row(org, EVS.cant)).toMatchObject({ sub: 'Belt', mine: false });
        expect(row(org, EVS.maybe)).toMatchObject({ sub: 'Track \u00b7 Maybe', mine: true });
        expect(row(org, EVS.cancelled)?.sub).toBe('Port');
        expect(JSON.stringify(org)).not.toMatch(/Can't/);
    });

    it('no row carries the brief, the notes, the join code, a money figure, an open seat or a head count', async () => {
        for (const key of ['member', 'dispatcher'] as const) {
            for (const scope of SCOPES) {
                const blob = JSON.stringify(await read(VIEWERS[key], scope));
                for (const w of SECRET_WORDS) expect(blob, `${key}/${scope}`).not.toContain(w);
                expect(blob).not.toContain('987654');
                expect(blob).not.toContain('medic');
                expect(blob).not.toContain('Yard');
            }
        }
    });

    it('a viewer without operations:view has neither kind; without the roster My unit is refused', async () => {
        const plain = { ...VIEWERS.member, id: 17, permissions: ['user:manage:self', 'user:view:roster'] };
        expect((await read(plain, 'org')).groups).toEqual([]);
        await expect(read(VIEWERS.noRoster, 'unit')).rejects.toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
    });
});

describe('operation and event: a bounded sub-read cut is partial, never a short list said whole', () => {
    const read = async (scope: WeekScope, fake: ReturnType<typeof opsEventsWorld>) => {
        h.fake = { client: fake.supabase };
        return runWeek({
            organizationId: ORG, viewer: VIEWERS.member as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['operation', 'event'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
    };
    const states = (a: WeekAnswer) => a.groups.map((g) => [g.kind, g.state]);
    const inWeek = { id: '', organization_id: ORG, status: 'Scheduled', scheduled_start: '2026-11-24T10:00:00.000Z', scheduled_end: null, active_start_time: null, active_end_time: null };

    it("the viewer's own roster rows past 200 in a week: the operations are partial", async () => {
        const fake = opsEventsWorld();
        for (let i = 0; i < 201; i++) {
            const id = `0f0f0f0f-0000-4000-8000-${String(i).padStart(12, '0')}`;
            fake.tables.operation_participants.push({ operation_id: id, user_id: 10, op: { ...inWeek, id }, member: { id: 10, unit_id: 2, organization_id: ORG, deleted_at: null, role_id: 2 } });
        }
        expect(states(await read('mine', fake))).toEqual([['operation', 'partial'], ['event', 'server']]);
        expect(states(await read('mine', opsEventsWorld()))).toEqual([['operation', 'server'], ['event', 'server']]);
    });

    it('My unit counts operations and events, never roster rows or Going answers: six of each with the same 200 tree members, all six, whole', async () => {
        const crew: Person[] = Array.from({ length: 200 }, (_, i) => ({ id: 2000 + i, unit_id: 2, deleted_at: null, role_id: 2, organization_id: ORG }));
        const ids = crew.map((p) => p.id);
        const ops: OpDef[] = Array.from({ length: 6 }, (_, i) => ({ id: opId(900 + i), name: `Big ${i}`, roster: ids, start: at(24 + i, 18), end: at(24 + i, 20) }));
        const evs: EvDef[] = Array.from({ length: 6 }, (_, i) => ({ id: evId(900 + i), title: `Night ${i}`, startsAt: at(24 + i, 19), answers: ids.map((u): [number, string] => [u, 'going']) }));
        const a = await read('unit', opsEventsWorld({ base: false, people: crew, ops, evs }));
        expect(a.groups.map((g) => [g.kind, g.state, g.more, g.rows.length])).toEqual([['operation', 'server', false, 6], ['event', 'server', false, 6]]);
        for (const g of a.groups) for (const r of g.rows) expect(r.people, r.id).toEqual(ids);
    });

    it("My unit's legs carry the tree as an inner embed on the gated query, never a roster or answer read beside it", async () => {
        const fake = opsEventsWorld();
        await read('unit', fake);
        // The viewer's own facts read operation_participants for user 10 alone; nothing reads the tree's roster rows or Going answers.
        const sideways = fake.calls.filter((c) => (c.table === 'operation_participants' || c.table === 'org_event_answers')
            && !c.filters.some((f) => f[0] === 'eq' && f[1] === 'user_id' && f[2] === 10));
        expect(sideways).toEqual([]);
        const unitLegs = (table: string, path: string) => fake.calls.filter((c) => c.table === table && c.filters.some((f) => f[0] === 'in' && f[1] === path));
        expect(unitLegs('operations', 'crew.member.unit_id').length).toBeGreaterThan(0);
        expect(unitLegs('org_events', 'going.member.unit_id')).toHaveLength(1);
    });

    it("the viewer's own answers past 200 in a week: the events are partial", async () => {
        const fake = opsEventsWorld();
        for (let i = 0; i < 201; i++) {
            const id = `0f0f0f0f-0000-4000-8000-${String(i).padStart(12, '0')}`;
            fake.tables.org_event_answers.push({ organization_id: ORG, event_id: id, user_id: 10, answer: 'maybe', ev: { id, starts_at: '2026-11-24T10:00:00.000Z' }, member: { id: 10 } });
        }
        expect(states(await read('mine', fake))).toEqual([['operation', 'server'], ['event', 'partial']]);
    });

    it('accepted joint operations past the cap in one week: read at cap+1, so the kind says `more`, past the board\'s 200 links', async () => {
        const many = Array.from({ length: 201 }, (_, i) => ({
            id: `0f0f0f0f-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `Joint ${i}`, org: 'org-ally', owner: 99,
            start: new Date(Date.parse('2026-11-24T00:00:00.000Z') + i * 60_000).toISOString(), ally: { org: ORG, accepted: true },
        }));
        const a = await read('org', opsEventsWorld({ base: false, ops: many }));
        expect(a.groups.find((g) => g.kind === 'operation')).toMatchObject({ state: 'partial', more: true });
        expect(a.groups.find((g) => g.kind === 'operation')?.rows).toHaveLength(200);
    });
});

describe('operation and event: what is not the scope\'s, or not in the week, takes no place before the cut', () => {
    const read = async (viewer: unknown, scope: WeekScope, fake: ReturnType<typeof opsEventsWorld>) => {
        h.fake = { client: fake.supabase };
        return runWeek({
            organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['operation', 'event'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
    };
    const id = (i: number) => `0f0f0f0f-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const early = (i: number) => new Date(Date.parse('2026-11-23T00:00:00.000Z') + i * 60_000).toISOString();
    const later = (i: number) => new Date(Date.parse('2026-11-30T01:00:00.000Z') + i * 60_000).toISOString();

    it("an operations:manage viewer's Mine stays theirs past a board of 201 earlier operations", async () => {
        const board = Array.from({ length: 201 }, (_, i) => ({ id: id(i), name: `Board ${i}`, start: early(i) }));
        const a = await read(VIEWERS.dispatcher, 'mine', opsEventsWorld({ ops: board }));
        expect(a.groups.find((g) => g.kind === 'operation')).toMatchObject({ state: 'server', more: false });
        expect(a.groups.find((g) => g.kind === 'operation')?.rows.map((r) => r.id)).toEqual([OPS.dispCommand]);
    });

    it('201 joint operations and 201 events just past the week take no place: both kinds whole', async () => {
        const joint = Array.from({ length: 201 }, (_, i) => ({ id: id(i), name: `Later ${i}`, org: 'org-ally', owner: 99, roster: [10], start: later(i), ally: { org: ORG, accepted: true } }));
        const evs = Array.from({ length: 201 }, (_, i) => ({ id: id(500 + i), title: `Later ${i}`, startsAt: later(i), postedBy: 10 }));
        for (const scope of ['mine', 'org'] as const) {
            const a = await read(VIEWERS.member, scope, opsEventsWorld({ ops: joint, evs }));
            expect(a.groups.map((g) => [g.kind, g.state, g.more]), scope).toEqual([['operation', 'server', false], ['event', 'server', false]]);
            expect(a.groups.find((g) => g.kind === 'operation')?.rows.map((r) => r.id), scope).toEqual(EXPECTED.member[scope].operation);
        }
    });
});

import { dutyWorld, watchId, shiftId, DUTY_VIEWERS, DUTY_EXPECTED, W, S, CLAIM_AT, type DutyViewerKey, type DutyWorldOpts } from './fixtures/weekDutyWorld';
import { coverLink } from '../lib/db/dutyWatches';

describe('watch and shift: exactly the rows each viewer may read, kind by kind', () => {
    const read = async (viewer: unknown, scope: WeekScope, opts: DutyWorldOpts = {}) => {
        h.fake = { client: dutyWorld(opts).supabase };
        return runWeek({
            organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['watch', 'shift'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
    };
    const row = (a: WeekAnswer, id: string) => a.groups.flatMap((g) => g.rows).find((r) => r.id === id);

    for (const key of Object.keys(DUTY_VIEWERS) as DutyViewerKey[]) {
        for (const scope of SCOPES) {
            it(`${key} / ${scope}`, async () => {
                const want = DUTY_EXPECTED[key][scope];
                if (want === 'refused') {
                    await expect(read(DUTY_VIEWERS[key], scope)).rejects.toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
                    return;
                }
                const a = await read(DUTY_VIEWERS[key], scope);
                expect(Object.fromEntries(a.groups.map((g) => [g.kind, g.rows.map((r) => r.id)]))).toEqual(want);
                expect(a.groups.every((g) => g.state === 'server' && g.more === false)).toBe(true);
            });
        }
    }

    it('a gap says Nobody yet and names nobody: no holder, a departed one, a Client; a holder is named in My unit and The org, never in Mine', async () => {
        const org = await read(DUTY_VIEWERS.member, 'org');
        for (const id of [W.gap, W.departed, W.client]) {
            expect(row(org, id)?.status, id).toBe('Nobody yet');
            expect(row(org, id)?.people, id).toBeUndefined();
        }
        expect(row(org, W.tree)).toMatchObject({ title: 'Watch', sub: '', people: [20], mine: false });
        expect(row(org, W.tree)?.status).toBeUndefined();
        expect(row(org, W.mine)).toMatchObject({ sub: 'Medical', people: [10], mine: true });
        const unit = await read(DUTY_VIEWERS.member, 'unit');
        expect(row(unit, W.tree)?.people).toEqual([20]);
        expect(row(unit, W.disp)?.people).toEqual([11]);
        const mine = await read(DUTY_VIEWERS.member, 'mine');
        expect(row(mine, W.mine)).toMatchObject({
            kind: 'watch', title: 'Watch', sub: 'Medical', at: '2026-11-24T18:00:00.000Z', endsAt: '2026-11-24T20:00:00.000Z', mine: true,
            link: coverLink('2026-11-24T18:00:00.000Z'),
        });
        expect(row(mine, W.mine)?.people).toBeUndefined();
    });

    it("the viewer's own live shift: On duty from its start to its end, the role they went on as, to the roster", async () => {
        const a = await read(DUTY_VIEWERS.member, 'mine');
        expect(row(a, S.mine)).toEqual({
            kind: 'shift', id: S.mine, title: 'On duty', sub: 'Medical', at: '2026-11-25T10:00:00.000Z', endsAt: '2026-11-25T23:00:00.000Z',
            link: '?view=roster', mine: true,
        });
    });

    it('never a claim time, a reminder, a gap notice, a shift\'s place or anyone else\'s shift, in any scope', async () => {
        for (const key of ['member', 'dispatcher'] as const) {
            for (const scope of SCOPES) {
                const blob = JSON.stringify(await read(DUTY_VIEWERS[key], scope));
                expect(blob, `${key}/${scope}`).not.toContain(CLAIM_AT);
                expect(blob).not.toContain('SECRET-PLACE');
                for (const id of [S.other, S.ended, S.expired, S.otherOrg, S.disp]) expect(blob).not.toContain(id);
            }
        }
    });

    it('below Watches the watch is ABSENT and the shift stays; in Off both are absent; no setting reads Availability', async () => {
        for (const mode of ['elements', 'availability', null] as const) {
            const a = await read(DUTY_VIEWERS.member, 'mine', { mode });
            expect(a.groups.map((g) => g.kind), String(mode)).toEqual(['shift']);
        }
        expect((await read(DUTY_VIEWERS.member, 'org', { mode: 'elements' })).groups).toEqual([]);
        expect((await read(DUTY_VIEWERS.member, 'mine', { mode: 'off' })).groups).toEqual([]);
    });

    it('the mode unread: both kinds failed, never absent and never empty', async () => {
        const fake = dutyWorld();
        fake.failOn('settings', 1, '57014');
        fake.failOn('settings', 2, '57014');
        h.fake = { client: fake.supabase };
        const a = await runWeek({
            organizationId: ORG, viewer: DUTY_VIEWERS.member as never, scope: 'mine', window: WINDOW, zoneSource: 'utc', kinds: ['watch', 'shift'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
        expect(a.groups).toEqual([{ kind: 'watch', state: 'failed', rows: [], more: false }, { kind: 'shift', state: 'failed', rows: [], more: false }]);
    });

    it('the mode is read once a call, inside a kind\'s read: 1 settings statement, was 2; none when neither kind runs (Pass 7)', async () => {
        const settingsReads = (fake: ReturnType<typeof dutyWorld>) => fake.calls.filter((c) => c.table === 'settings').length;
        const ask = async (viewer: unknown, scope: WeekScope, kinds: WeekKind[]) => {
            const fake = dutyWorld();
            h.fake = { client: fake.supabase };
            const answer = await runWeek({
                organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds, also: [],
                maps: await liveGateMaps(), nowMs: NOW,
            });
            return { answer, settings: settingsReads(fake) };
        };
        // Mine, both kinds: one mode read where each kind read its own; the answer as the matrix above has it.
        const both = await ask(DUTY_VIEWERS.member, 'mine', ['watch', 'shift']);
        expect(both.settings).toBe(1);
        expect(both.answer.groups.map((g) => [g.kind, g.state, g.rows.map((r) => r.id).sort()])).toEqual([
            ['watch', 'server', [W.ended, W.mine].sort()], ['shift', 'server', [S.mine]],
        ]);
        // One kind: one, as before. Neither kind held (no duty part), or neither asked: nothing read (never an eager read).
        expect((await ask(DUTY_VIEWERS.member, 'org', ['watch', 'shift'])).settings).toBe(1);
        expect((await ask(DUTY_VIEWERS.admin, 'mine', ['watch', 'shift'])).settings).toBe(0);
        expect((await ask(DUTY_VIEWERS.member, 'mine', ['operation'])).settings).toBe(0);
    });

    it('201 slots starting in the week: read at cap+1, so the kind says `more`, the rows cut at the cap', async () => {
        const many = Array.from({ length: 201 }, (_, i) => ({
            id: watchId(1000 + i), holder: 10, start: new Date(Date.parse('2026-11-23T01:00:00.000Z') + i * 1_800_000).toISOString(),
            end: new Date(Date.parse('2026-11-23T01:30:00.000Z') + i * 1_800_000).toISOString(),
        }));
        for (const scope of SCOPES) {
            const a = await read(DUTY_VIEWERS.member, scope, { base: false, watches: many });
            expect(a.groups.find((g) => g.kind === 'watch'), scope).toMatchObject({ state: 'partial', more: true });
            expect(a.groups.find((g) => g.kind === 'watch')?.rows, scope).toHaveLength(200);
        }
        const exact = await read(DUTY_VIEWERS.member, 'org', { base: false, watches: many.slice(0, 200) });
        expect(exact.groups.find((g) => g.kind === 'watch')).toMatchObject({ state: 'server', more: false });
        expect(shiftId(1)).toBe(S.mine);
    });
});

describe("watch: slots past the week's end take no place before the cut", () => {
    const read = async (viewer: unknown, scope: WeekScope, opts: DutyWorldOpts) => {
        h.fake = { client: dutyWorld(opts).supabase };
        return runWeek({
            organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['watch'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
    };
    const halfHour = (base: string, i: number) => new Date(Date.parse(base) + i * 1_800_000).toISOString();
    it.each([['mine', 10], ['unit', 20], ['org', 20]] as const)('%s: 200 in the week and 40 just after it: whole, server, no more', async (scope, holder) => {
        const inWeek = Array.from({ length: 200 }, (_, i) => ({ id: watchId(5000 + i), holder, start: halfHour('2026-11-23T01:00:00.000Z', i), end: halfHour('2026-11-23T01:00:00.000Z', i + 1) }));
        const after = Array.from({ length: 40 }, (_, i) => ({ id: watchId(6000 + i), holder, start: halfHour('2026-11-30T00:00:00.000Z', i), end: halfHour('2026-11-30T00:00:00.000Z', i + 1) }));
        const a = await read(DUTY_VIEWERS.member, scope, { base: false, watches: [...inWeek, ...after] });
        expect(a.groups.map((g) => [g.kind, g.state, g.more, g.rows.length])).toEqual([['watch', 'server', false, 200]]);
    });
});

import { govWorld, GOV_VIEWERS, GOV_EXPECTED, GOV_SECRETS, E, B, M, SEAT, ERA, bill, seat, election, motion, owedVote, type GovViewerKey, type GovWorldOpts } from './fixtures/weekGovWorld';

describe('government and era: exactly the rows each viewer may read, kind by kind', () => {
    const read = async (viewer: unknown, scope: WeekScope, opts: GovWorldOpts = {}, kinds: WeekKind[] = ['government', 'era']) => {
        const fake = govWorld(opts);
        h.fake = { client: fake.supabase };
        return runWeek({
            organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds, also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
    };
    const ids = (a: { groups: Array<{ kind: string; rows: Array<{ id: string }> }> }) =>
        Object.fromEntries(a.groups.map((g) => [g.kind, g.rows.map((r) => r.id).sort()]));
    const row = (a: WeekAnswer, id: string) => a.groups.flatMap((g) => g.rows).find((r) => r.id === id);

    for (const key of Object.keys(GOV_VIEWERS) as GovViewerKey[]) {
        for (const scope of SCOPES) {
            it(`${key} / ${scope}`, async () => {
                const want = GOV_EXPECTED[key][scope];
                if (want === 'refused') {
                    await expect(read(GOV_VIEWERS[key], scope)).rejects.toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
                    return;
                }
                const a = await read(GOV_VIEWERS[key], scope);
                expect(ids(a)).toEqual(want);
                expect(a.groups.every((g) => g.state === 'server' && g.more === false)).toBe(true);
            });
        }
    }

    it('A term is "Your term as …" in Mine and names its holder in The org', async () => {
        const mine = await read(GOV_VIEWERS.member, 'mine');
        expect(row(mine, `election:${E.open}:candidacy_closes`)).toEqual({
            kind: 'government', id: `election:${E.open}:candidacy_closes`, title: 'Candidacy closes', sub: 'Quartermaster election',
            at: '2026-11-24T12:00:00.000Z', endsAt: null, edge: 'candidacy_closes', link: `?view=government&page=elections&election=${E.open}`, mine: true,
        });
        expect(row(mine, `bill:${B.owed}:voting_closes`)).toMatchObject({ title: 'Voting closes', sub: 'Tax bill', edge: 'voting_closes', link: `?view=government&page=bills&bill=${B.owed}` });
        expect(row(mine, `office:5:term_ends:${SEAT.mine}`)).toEqual({
            kind: 'government', id: `office:5:term_ends:${SEAT.mine}`, title: 'Your term as Quartermaster ends', sub: '', at: '2026-11-27T12:00:00.000Z',
            endsAt: null, edge: 'term_ends', link: '?view=government&page=overview&office=5', mine: true,
        });
        const org = await read(GOV_VIEWERS.dispatcher, 'org');
        expect(row(org, `office:5:term_ends:${SEAT.mine}`)).toMatchObject({ title: 'Term ends: Quartermaster', people: [10], mine: false });
        expect(row(org, `office:6:term_ends:${SEAT.admin}`)).toMatchObject({ title: 'Term ends: Speaker', people: [12] });
        expect(row(org, `election:${E.cancelled}:voting_opens`)?.status).toBe('Cancelled');
        expect(row(org, `election:${E.open}:voting_opens`)?.status).toBeUndefined();
        expect(row(org, `bill:${B.passed}:voting_closes`)?.link).toBe(`?view=government&page=statute&bill=${B.passed}`);
        expect(row(org, `bill:${B.notOwed}:voting_opens`)?.mine).toBe(false);
        expect(row(mine, String(ERA.begun))).toMatchObject({ title: 'Era 4 began: Pyro', mine: true });
        expect(row(await read(GOV_VIEWERS.member, 'org', {}, ['era']), String(ERA.begun))).toEqual({
            kind: 'era', id: String(ERA.begun), title: 'Era 4 began: Pyro', sub: '', at: '2026-11-24T10:00:00.000Z', endsAt: null, link: '?view=logistics-era', mine: false,
        });
    });

    it('a step taken early or late is a row on its recorded instant, never on the schedule it left (an election moved by hand, a motion concluded early)', async () => {
        // NOW is Wednesday 25 November, noon. advanceElection moves one step and records it, leaving the schedule as it
        // was; a motion's conclude seals voting_end and leaves closes_at.
        const opts: GovWorldOpts = {
            base: false,
            noNotices: true,
            elections: [
                election(901, { title: 'Closed early', status: 'Counting', voting_start: '2026-11-16T09:00:00.000Z', voting_opened_at: '2026-11-16T09:00:30.000Z', voting_end: at(27, 18), polls_closed_at: at(24, 15) }),
                election(902, { title: 'Opened early', status: 'Voting', candidacy_end: '2026-11-20T09:00:00.000Z', nominations_closed_at: '2026-11-20T09:00:00.000Z', voting_start: at(26, 18), voting_opened_at: at(24, 10), voting_end: '2026-12-03T18:00:00.000Z' }),
                election(903, { title: 'Opened early last week', status: 'Voting', voting_start: at(26, 18), voting_opened_at: '2026-11-19T10:00:00.000Z', voting_end: '2026-12-03T18:00:00.000Z' }),
                election(904, { title: 'Opened early into the week', status: 'Voting', voting_start: '2026-12-02T18:00:00.000Z', voting_opened_at: at(25, 9), voting_end: '2026-12-09T18:00:00.000Z' }),
                election(905, { title: 'Nominations closed early', status: 'Candidacy', candidacy_start: at(28, 0), candidacy_opened_at: '2026-11-20T08:00:00.000Z', candidacy_end: '2026-12-01T00:00:00.000Z', nominations_closed_at: at(25, 11), voting_start: '2026-12-03T00:00:00.000Z' }),
            ],
            motions: [
                motion(911, { title: 'Concluded early', status: 'Passed', voting_start: '2026-11-19T08:00:00.000Z', closes_at: at(27, 8), concluded_at: at(24, 16), voting_end: at(24, 16) }),
                motion(912, { title: 'Concluded early last week', status: 'Failed', voting_start: '2026-11-16T08:00:00.000Z', closes_at: at(26, 8), concluded_at: '2026-11-20T10:00:00.000Z', voting_end: '2026-11-20T10:00:00.000Z' }),
                motion(913, { title: 'Closed by the clock', status: 'Passed', voting_start: '2026-11-19T08:00:00.000Z', closes_at: at(24, 8), concluded_at: '2026-11-24T08:00:05.000Z', voting_end: at(24, 8) }),
            ],
        };
        const edges = (a: WeekAnswer) => a.groups.flatMap((g) => g.rows).map((r) => [r.id, r.at, r.status ?? null]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
        const want = [
            ['election:901:voting_closes', at(24, 15), null],
            ['election:902:voting_opens', at(24, 10), null],
            ['election:904:voting_opens', at(25, 9), null],
            ['election:905:candidacy_closes', at(25, 11), null],
        ];
        expect(edges(await read(GOV_VIEWERS.dispatcher, 'org', opts, ['government']))).toEqual([
            ...want,
            ['motion:911:voting_closes', at(24, 16), null],
            ['motion:913:voting_closes', at(24, 8), null],
        ]);
        // Mine: every election's windows, on the same instants (a motion only while owed: none here).
        expect(edges(await read(GOV_VIEWERS.member, 'mine', opts, ['government']))).toEqual(want);
    });

    it('a bill or motion vote is in Mine only while owed: resolved, it leaves; owed again, it returns', async () => {
        const owed = await read(GOV_VIEWERS.member, 'mine');
        expect(ids(owed).government).toEqual(expect.arrayContaining([`bill:${B.owed}:voting_opens`, `motion:${M.owed}:voting_opens`]));
        // The owed rows resolved: Mine keeps the elections and the term, never the votes.
        const fake = govWorld();
        fake.tables.notifications = fake.tables.notifications.map((n) => ({ ...n, resolved_at: '2026-11-25T11:00:00.000Z' }));
        h.fake = { client: fake.supabase };
        const after = await runWeek({ organizationId: ORG, viewer: GOV_VIEWERS.member as never, scope: 'mine', window: WINDOW, zoneSource: 'utc', kinds: ['government'], also: [], maps: await liveGateMaps(), nowMs: NOW });
        expect(ids(after).government).toEqual([`election:${E.open}:candidacy_closes`, `election:${E.open}:voting_opens`, `election:${E.cancelled}:voting_opens`, `office:5:term_ends:${SEAT.mine}`].sort());
        expect(after.groups[0].state).toBe('server');
        // Another member owed the same vote: theirs, never this viewer's.
        const theirs = await read(GOV_VIEWERS.dispatcher, 'mine', { notifications: [owedVote(11, 'bill', B.notOwed)] });
        expect(ids(theirs).government).toContain(`bill:${B.notOwed}:voting_opens`);
        expect(ids(await read(GOV_VIEWERS.sponsorPlain, 'mine', { notifications: [owedVote(11, 'bill', B.notOwed)] })).government).not.toContain(`bill:${B.notOwed}:voting_opens`);
    });

    it('past 100 owed votes the votes are unread: the kind is partial with the elections and the term, never a short list', async () => {
        // The world already owes the member two votes: 99 more is 101, 98 more exactly 100.
        const many = Array.from({ length: 99 }, (_, i) => owedVote(10, 'bill', 5000 + i));
        const a = await read(GOV_VIEWERS.member, 'mine', { notifications: many }, ['government']);
        expect(a.groups.map((g) => [g.kind, g.state])).toEqual([['government', 'partial']]);
        expect(ids(a).government).toEqual([`election:${E.open}:candidacy_closes`, `election:${E.open}:voting_opens`, `election:${E.cancelled}:voting_opens`, `office:5:term_ends:${SEAT.mine}`].sort());
        const exact = await read(GOV_VIEWERS.member, 'mine', { notifications: many.slice(0, 98) }, ['government']);
        expect(exact.groups[0].state).toBe('server');
    });

    it('one part failing is partial beside the others; every part failing is failed, never an empty week', async () => {
        const fake = govWorld();
        fake.failOn('government_legislation', 1, '57014');
        h.fake = { client: fake.supabase };
        const a = await runWeek({ organizationId: ORG, viewer: GOV_VIEWERS.dispatcher as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds: ['government'], also: [], maps: await liveGateMaps(), nowMs: NOW });
        expect(a.groups[0].state).toBe('partial');
        expect(ids(a).government).not.toContain(`bill:${B.notOwed}:voting_opens`);
        expect(ids(a).government).toContain(`motion:${M.restricted}:voting_opens`);
        const all = govWorld();
        for (const t of ['government_elections', 'government_legislation', 'government_motions', 'government_position_holders']) all.failOn(t, 1, '57014');
        h.fake = { client: all.supabase };
        const b = await runWeek({ organizationId: ORG, viewer: GOV_VIEWERS.dispatcher as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds: ['government'], also: [], maps: await liveGateMaps(), nowMs: NOW });
        expect(b.groups).toEqual([{ kind: 'government', state: 'failed', rows: [], more: false }]);
        // Mine with the owed read failed: the votes unread, the kind partial with the rest.
        const owedDown = govWorld();
        owedDown.failOn('notifications', 1, '57014');
        h.fake = { client: owedDown.supabase };
        const c = await runWeek({ organizationId: ORG, viewer: GOV_VIEWERS.member as never, scope: 'mine', window: WINDOW, zoneSource: 'utc', kinds: ['government'], also: [], maps: await liveGateMaps(), nowMs: NOW });
        expect(c.groups[0].state).toBe('partial');
        expect(ids(c).government.some((id: string) => id.startsWith('bill:') || id.startsWith('motion:'))).toBe(false);
    });

    it('never a tally, a summary, a flag reason, a count outcome or a restriction list, in any scope', async () => {
        for (const key of ['member', 'admin'] as const) {
            for (const scope of ['mine', 'org'] as const) {
                const blob = JSON.stringify(await read(GOV_VIEWERS[key], scope));
                for (const s of GOV_SECRETS) expect(blob, `${key}/${scope} ${s}`).not.toContain(s);
            }
        }
    });

    it("a Draft is its author's alone, in SQL before the cut: 200 of another member's Drafts take no place", async () => {
        const drafts = Array.from({ length: 200 }, (_, i) => bill(7000 + i, { status: 'Draft', author_id: 20, voting_start: '2026-11-23T01:00:00.000Z' }));
        const a = await read(GOV_VIEWERS.dispatcher, 'org', { bills: drafts }, ['government']);
        expect(a.groups[0].state).toBe('server');
        expect(ids(a).government.filter((id: string) => id.startsWith('bill:7'))).toEqual([]);
    });
});

describe('government and era: past the cap is partial, a floor; exactly at it is whole', () => {
    const read = async (opts: GovWorldOpts, kinds: WeekKind[]) => {
        h.fake = { client: govWorld({ base: false, ...opts }).supabase };
        return runWeek({
            organizationId: ORG, viewer: GOV_VIEWERS.dispatcher as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds, also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        });
    };
    const minute = (i: number) => new Date(Date.parse('2026-11-25T13:00:00.000Z') + i * 60_000).toISOString();
    const state = (a: Awaited<ReturnType<typeof read>>) => a.groups.map((g) => [g.kind, g.state, g.more, g.rows.length]);

    it.each([[200, 'server', false], [201, 'partial', true]] as const)('%i eras begun in the week: %s', async (n, s, more) => {
        const eras = Array.from({ length: n }, (_, i) => ({ id: 1000 + i, organization_id: ORG, number: 1000 + i, name: `E${i}`, started_at: minute(i), reversed_at: null }));
        expect(state(await read({ eras }, ['era']))).toEqual([['era', s, more, 200]]);
    });

    it.each([[200, 'server', false], [201, 'partial', true]] as const)('%i live terms ending in the week: %s', async (n, s, more) => {
        const seats = Array.from({ length: n }, (_, i) => seat(2000 + i, 10, 5, minute(i)));
        expect(state(await read({ seats }, ['government']))).toEqual([['government', s, more, 200]]);
    });

    it('a scheduled edge a step already left takes no place before the cut: 200 elections in the week and 40 opened early last week, whole', async () => {
        const left = Array.from({ length: 40 }, (_, i) => election(2500 + i, { status: 'Voting', voting_start: minute(i), voting_opened_at: '2026-11-19T10:00:00.000Z', voting_end: '2026-12-09T18:00:00.000Z' }));
        const inWeek = Array.from({ length: 200 }, (_, i) => election(3000 + i, { voting_start: minute(i), voting_end: '2026-12-09T18:00:00.000Z' }));
        expect(state(await read({ elections: [...left, ...inWeek] }, ['government']))).toEqual([['government', 'server', false, 200]]);
    });
});

import {
    bandBWorld, BANDB_VIEWERS, BANDB_EXPECTED, BANDB_SECRETS, BK, LN, RUN, HULL, COURSE, booking, loan, run as runRow, hull as hullRow, enrolment,
    type BandBViewerKey, type BandBWorldOpts,
} from './fixtures/weekBandBWorld';

const BANDB_KINDS: WeekKind[] = ['booking', 'loan', 'run'];
const readB = async (viewer: unknown, scope: WeekScope, opts: BandBWorldOpts = {}, kinds: WeekKind[] = BANDB_KINDS, window = WINDOW, nowMs = NOW) => {
    h.fake = { client: bandBWorld(opts).supabase };
    return runWeek({ organizationId: ORG, viewer: viewer as never, scope, window, zoneSource: 'utc', kinds, also: [], maps: await liveGateMaps(), nowMs });
};
const idsB = (a: WeekAnswer) => Object.fromEntries(a.groups.map((g) => [g.kind, g.rows.map((r) => r.id).sort()]));
const rowB = (a: WeekAnswer, id: string) => a.groups.flatMap((g) => g.rows).find((r) => r.id === id);

describe('booking, loan and run: exactly the rows each viewer may read, kind by kind', () => {
    for (const key of Object.keys(BANDB_VIEWERS) as BandBViewerKey[]) {
        for (const scope of SCOPES) {
            it(`${key} / ${scope}`, async () => {
                const want = BANDB_EXPECTED[key][scope];
                if (want === 'refused') {
                    await expect(readB(BANDB_VIEWERS[key], scope)).rejects.toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
                    return;
                }
                const a = await readB(BANDB_VIEWERS[key], scope);
                expect(idsB(a)).toEqual(want);
                expect(a.groups.every((g) => g.state === 'server' && g.more === false)).toBe(true);
            });
        }
    }

    it('a booking: the hull, the window, the holder in words, Requested; an operation named only where the viewer reads it', async () => {
        const mine = await readB(BANDB_VIEWERS.member, 'mine', {}, ['booking']);
        expect(rowB(mine, BK.op)).toEqual({
            kind: 'booking', id: BK.op, title: 'Albatross', sub: 'For Op Rusted Crown', at: '2026-11-25T18:00:00.000Z', endsAt: '2026-11-25T22:00:00.000Z',
            link: `?view=fleet&hull=${HULL.albatross}`, mine: true,
        });
        expect(rowB(mine, BK.requested)).toMatchObject({ sub: 'A crew', status: 'Requested' });
        expect(rowB(mine, BK.own)).toMatchObject({ sub: 'Your reservation' });
        const org = await readB(BANDB_VIEWERS.admin, 'org', {}, ['booking']);
        expect(rowB(org, BK.hiddenOp)).toMatchObject({ title: 'Org Carrack', sub: 'For an operation', mine: false });
        expect(rowB(org, BK.own)).toMatchObject({ sub: 'Reserved by the owner', mine: false });
        expect(rowB(org, BK.span)).toMatchObject({ at: '2026-11-20T10:00:00.000Z', endsAt: '2026-11-23T06:00:00.000Z' });
        expect(JSON.stringify(org)).not.toContain('PIN-SECRET');
        // Who asked is never said.
        for (const r of [...mine.groups, ...org.groups].flatMap((g) => g.rows)) expect(r.people).toBeUndefined();
    });

    it("a loan on its due date, Overdue once past it; one overdue before the week on the current week's first day, never a past or future week", async () => {
        const mine = await readB(BANDB_VIEWERS.member, 'mine', {}, ['loan']);
        expect(rowB(mine, LN.out)).toEqual({
            kind: 'loan', id: LN.out, title: 'Due back: Loaner', sub: 'Lent out', at: '2026-11-27T18:00:00.000Z', endsAt: null,
            link: `?view=fleet&hull=${HULL.loaner}`, mine: true,
        });
        expect(rowB(mine, LN.overdue)).toMatchObject({ at: WINDOW.from, status: 'Overdue', sub: 'Lent out' });
        expect(rowB(mine, LN.lentToMember)).toMatchObject({ title: 'Due back: Org Carrack', sub: 'Lent to you' });
        expect(rowB(await readB(BANDB_VIEWERS.dispatcher, 'mine', {}, ['loan']), LN.out)).toMatchObject({ sub: 'Lent to you', mine: true });
        // Past the due date inside the week: Overdue on its day.
        const later = await readB(BANDB_VIEWERS.member, 'mine', {}, ['loan'], WINDOW, Date.parse('2026-11-28T00:00:00.000Z'));
        expect(rowB(later, LN.out)).toMatchObject({ at: '2026-11-27T18:00:00.000Z', status: 'Overdue' });
        // The week before: the overdue loan on its own due date; the week after: not carried.
        const day = 86_400_000;
        const shift = (n: number) => ({ ...WINDOW, from: new Date(WINDOW.startsMs + n * 7 * day).toISOString(), to: new Date(WINDOW.endsMs + n * 7 * day).toISOString(), startsMs: WINDOW.startsMs + n * 7 * day, endsMs: WINDOW.endsMs + n * 7 * day });
        expect(idsB(await readB(BANDB_VIEWERS.member, 'mine', {}, ['loan'], shift(-1))).loan).toEqual([LN.overdue]);
        expect(rowB(await readB(BANDB_VIEWERS.member, 'mine', {}, ['loan'], shift(-1)), LN.overdue)).toMatchObject({ at: '2026-11-18T12:00:00.000Z', status: 'Overdue' });
        expect(idsB(await readB(BANDB_VIEWERS.member, 'mine', {}, ['loan'], shift(1))).loan).toEqual([]);
        expect(idsB(await readB(BANDB_VIEWERS.admin, 'org', {}, ['loan'], shift(1))).loan).toEqual([LN.nextWeek]);
        expect(idsB(await readB(BANDB_VIEWERS.admin, 'org', {}, ['loan'], shift(-1))).loan).toEqual([LN.overdue]);
    });

    it('a run: the course, the run and its place, Teaching, Enrolled or Open intake; a holder opens the run, anyone else what opens for them', async () => {
        expect(rowB(await readB(BANDB_VIEWERS.member, 'mine', {}, ['run']), RUN.intake)).toEqual({
            kind: 'run', id: RUN.intake, title: 'Medic basics', sub: 'Run 01 · Hangar 4', at: '2026-11-25T18:00:00.000Z', endsAt: '2026-11-25T20:00:00.000Z',
            link: `?view=academy&course=${COURSE.pub}`, mine: true, status: 'Enrolled',
        });
        // A learner's completed run of a course since archived: still Enrolled on its day, linked to Learning, never the course.
        expect(rowB(await readB(BANDB_VIEWERS.member, 'mine', {}, ['run']), RUN.archived)).toMatchObject({
            title: 'Retired course', status: 'Enrolled', link: '?view=academy&page=learning', mine: true,
        });
        const teaching = await readB(BANDB_VIEWERS.sponsorProbation, 'mine', {}, ['run']);
        expect(rowB(teaching, RUN.closed)).toMatchObject({ status: 'Teaching', link: `?view=academy&run=${RUN.closed}` });
        expect(rowB(teaching, RUN.draft)).toMatchObject({ title: 'Draft course', status: 'Teaching' });
        expect(rowB(await readB(BANDB_VIEWERS.member, 'org', {}, ['run']), RUN.span)).toMatchObject({ status: 'Open intake', link: `?view=academy&course=${COURSE.pub}`, mine: false });
        // The org for academy:instruct: a run the viewer does not hold opens its published course, a draft course's the Runs
        // page; the runs they hold (of the run, or of its course) open the run; a Learning Manager opens every run.
        const all = await readB(BANDB_VIEWERS.admin, 'org', {}, ['run']);
        expect(rowB(all, RUN.cancelled)).toMatchObject({ status: 'Cancelled', link: `?view=academy&course=${COURSE.pub}` });
        expect(rowB(all, RUN.closed)?.status).toBeUndefined();
        expect(rowB(all, RUN.closed)?.link).toBe(`?view=academy&course=${COURSE.pub}`);
        expect(rowB(all, RUN.draft)?.link).toBe('?view=academy&page=runs');
        const holder = await readB(BANDB_VIEWERS.sponsorProbation, 'org', {}, ['run']);
        expect(rowB(holder, RUN.closed)?.link).toBe(`?view=academy&run=${RUN.closed}`);
        expect(rowB(holder, RUN.draft)?.link).toBe(`?view=academy&run=${RUN.draft}`);
        expect(rowB(holder, RUN.intake)?.link).toBe(`?view=academy&course=${COURSE.pub}`);
        const manager = await readB({ ...BANDB_VIEWERS.admin, permissions: [...BANDB_VIEWERS.admin.permissions, 'academy:manage'] }, 'org', {}, ['run']);
        for (const id of [RUN.cancelled, RUN.closed, RUN.draft, RUN.intake]) expect(rowB(manager, id)?.link).toBe(`?view=academy&run=${id}`);
    });

    it('no answer holds a hull note, a handover or condition note, a partner label or an operation the viewer may not read', async () => {
        for (const key of Object.keys(BANDB_VIEWERS) as BandBViewerKey[]) {
            for (const scope of ['mine', 'org'] as const) {
                const blob = JSON.stringify(await readB(BANDB_VIEWERS[key], scope));
                for (const s of [...BANDB_SECRETS, 'PIN-SECRET']) expect(blob, `${key}/${scope} ${s}`).not.toContain(s);
            }
        }
    });
});

describe('booking, loan and run: past the cap is partial, a floor; exactly at it is whole; what is withheld takes no place before the cut', () => {
    const minute = (i: number) => new Date(Date.parse('2026-11-25T13:00:00.000Z') + i * 60_000).toISOString();
    const state = (a: WeekAnswer) => a.groups.map((g) => [g.kind, g.state, g.more, g.rows.length]);

    it.each([[200, 'server', false], [201, 'partial', true]] as const)('%i dated runs in the week (The org, academy:instruct): %s', async (n, s, more) => {
        const runs = Array.from({ length: n }, (_, i) => runRow(`0a0a0ccc-0000-4000-8000-${String(i).padStart(12, '0')}`, COURSE.pub, minute(i), minute(i + 30)));
        expect(state(await readB(BANDB_VIEWERS.admin, 'org', { base: false, runs }, ['run']))).toEqual([['run', s, more, 200]]);
    });

    it.each([[200, 'server', false], [201, 'partial', true]] as const)('%i open intakes in the week (The org, academy:view): %s', async (n, s, more) => {
        const runs = Array.from({ length: n }, (_, i) => runRow(`0a0a0ddd-0000-4000-8000-${String(i).padStart(12, '0')}`, COURSE.pub, minute(i), null));
        expect(state(await readB(BANDB_VIEWERS.member, 'org', { base: false, runs }, ['run']))).toEqual([['run', s, more, 200]]);
    });

    it('200 open intakes after 60 draft-course and closed runs earlier in the week: whole, the withheld ones never counted', async () => {
        const early = Array.from({ length: 60 }, (_, i) => runRow(`0a0a0eee-0000-4000-8000-${String(i).padStart(12, '0')}`, i % 2 ? COURSE.draft : COURSE.pub, '2026-11-23T01:00:00.000Z', null, i % 2 ? {} : { enrollment_open: false }));
        const open = Array.from({ length: 200 }, (_, i) => runRow(`0a0a0fff-0000-4000-8000-${String(i).padStart(12, '0')}`, COURSE.pub, minute(i), null));
        expect(state(await readB(BANDB_VIEWERS.member, 'org', { base: false, runs: [...early, ...open] }, ['run']))).toEqual([['run', 'server', false, 200]]);
    });

    it.each([[200, 'server', false], [201, 'partial', true]] as const)("%i bookings on the member's own hull: %s", async (n, s, more) => {
        const bookings = Array.from({ length: n }, (_, i) => booking(`0b00b0aa-0000-4000-8000-${String(i).padStart(12, '0')}`, HULL.albatross, 'element', minute(i), minute(i + 1)));
        expect(state(await readB(BANDB_VIEWERS.member, 'mine', { base: false, hulls: [hullRow(HULL.albatross, 10, 'pledged')], bookings }, ['booking']))).toEqual([['booking', s, more, 200]]);
    });

    it('Mine: 300 bookings on hulls that are not the viewer\'s, or private, before 200 of theirs: whole', async () => {
        const hulls = [hullRow(HULL.albatross, 10, 'pledged'), hullRow(HULL.hidden, 10, 'private'), hullRow(HULL.cutlass, 20, 'visible')];
        const withheld = Array.from({ length: 300 }, (_, i) => booking(`0b00b0bb-0000-4000-8000-${String(i).padStart(12, '0')}`, i % 2 ? HULL.hidden : HULL.cutlass, 'element', '2026-11-23T00:30:00.000Z', '2026-11-23T00:45:00.000Z'));
        const theirs = Array.from({ length: 200 }, (_, i) => booking(`0b00b0cc-0000-4000-8000-${String(i).padStart(12, '0')}`, HULL.albatross, 'element', minute(i), minute(i + 1)));
        expect(state(await readB(BANDB_VIEWERS.member, 'mine', { base: false, hulls, bookings: [...withheld, ...theirs] }, ['booking']))).toEqual([['booking', 'server', false, 200]]);
    });

    it('The org: 201 open loans due in the week is partial; loans on hulls the officer may not see are never counted', async () => {
        const hulls = Array.from({ length: 201 }, (_, i) => hullRow(3000 + i, null, 'pledged'));
        const loans = Array.from({ length: 201 }, (_, i) => loan(`01010aaa-0000-4000-8000-${String(i).padStart(12, '0')}`, 3000 + i, 10, minute(i)));
        expect(state(await readB(BANDB_VIEWERS.admin, 'org', { base: false, hulls, loans }, ['loan']))).toEqual([['loan', 'partial', true, 200]]);
        const hidden = Array.from({ length: 40 }, (_, i) => loan(`01010bbb-0000-4000-8000-${String(i).padStart(12, '0')}`, HULL.theirPrivate, 14, '2026-11-23T00:10:00.000Z'));
        const exact = await readB(BANDB_VIEWERS.admin, 'org', { base: false, hulls: [...hulls.slice(0, 200), hullRow(HULL.theirPrivate, 20, 'private')], loans: [...hidden, ...loans.slice(0, 200)] }, ['loan']);
        expect(state(exact)).toEqual([['loan', 'server', false, 200]]);
    });

    it('200 runs in the week and 20 that ended before it: whole, the window in SQL before the cut (the runs list and the intakes)', async () => {
        const ended = Array.from({ length: 20 }, (_, i) => runRow(`0a0a0aed-0000-4000-8000-${String(i).padStart(12, '0')}`, COURSE.pub, '2026-11-20T10:00:00.000Z', '2026-11-22T10:00:00.000Z'));
        const inWeek = Array.from({ length: 200 }, (_, i) => runRow(`0a0a0aee-0000-4000-8000-${String(i).padStart(12, '0')}`, COURSE.pub, minute(i), null));
        expect(state(await readB(BANDB_VIEWERS.admin, 'org', { base: false, runs: [...ended, ...inWeek] }, ['run']))).toEqual([['run', 'server', false, 200]]);
        expect(state(await readB(BANDB_VIEWERS.member, 'org', { base: false, runs: [...ended, ...inWeek] }, ['run']))).toEqual([['run', 'server', false, 200]]);
    });

    it("200 bookings on the member's own hull in the week and 40 after it: whole", async () => {
        const after = Array.from({ length: 40 }, (_, i) => booking(`0b00b0dd-0000-4000-8000-${String(i).padStart(12, '0')}`, HULL.albatross, 'element', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z'));
        const inWeek = Array.from({ length: 200 }, (_, i) => booking(`0b00b0ee-0000-4000-8000-${String(i).padStart(12, '0')}`, HULL.albatross, 'element', minute(i), minute(i + 1)));
        expect(state(await readB(BANDB_VIEWERS.member, 'mine', { base: false, hulls: [hullRow(HULL.albatross, 10, 'pledged')], bookings: [...after, ...inWeek] }, ['booking']))).toEqual([['booking', 'server', false, 200]]);
    });

    it("Mine: the runs the viewer holds take their place before the cut; a run they do not hold never does", async () => {
        const others = Array.from({ length: 250 }, (_, i) => runRow(`0a0a0abc-0000-4000-8000-${String(i).padStart(12, '0')}`, COURSE.pub, '2026-11-23T00:30:00.000Z', null));
        const a = await readB(BANDB_VIEWERS.sponsorProbation, 'mine', { runs: others }, ['run']);
        expect(idsB(a).run).toEqual([RUN.closed, RUN.draft].sort());
        expect(state(a)).toEqual([['run', 'server', false, 2]]);
    });

    it('a learner keeps a finished run and a cancelled one (Cancelled said) in their week; never an implicit run or a withdrawn place', async () => {
        const enrolments = [
            enrolment(40, RUN.cancelled, 15), enrolment(41, RUN.finished, 15, { status: 'completed' }), enrolment(42, RUN.implicit, 15, { status: 'in_progress' }),
            enrolment(43, RUN.intake, 15, { status: 'withdrawn' }),
        ];
        const a = await readB({ ...BANDB_VIEWERS.sponsorPlain, permissions: [...BANDB_VIEWERS.sponsorPlain.permissions, 'academy:view'] }, 'mine', { enrolments }, ['run']);
        expect(idsB(a).run).toEqual([RUN.cancelled, RUN.finished].sort());
        expect(rowB(a, RUN.cancelled)).toMatchObject({ status: 'Cancelled', link: `?view=academy&course=${COURSE.pub}` });
        expect(rowB(a, RUN.finished)).toMatchObject({ status: 'Enrolled', link: `?view=academy&course=${COURSE.pub}` });
    });

    it("a learner's run this week stays theirs once the instructor finishes it, and a past week keeps it", async () => {
        const learner = { ...BANDB_VIEWERS.sponsorPlain, permissions: [...BANDB_VIEWERS.sponsorPlain.permissions, 'academy:view'] };
        const done = { base: false, runs: [runRow(RUN.intake, COURSE.pub, '2026-11-25T18:00:00.000Z', '2026-11-25T20:00:00.000Z', { status: 'completed', enrollment_open: false })], enrolments: [enrolment(44, RUN.intake, 15, { status: 'completed' })] };
        expect(rowB(await readB(learner, 'mine', done, ['run'], WINDOW, Date.parse('2026-11-26T12:00:00.000Z')), RUN.intake)).toMatchObject({ status: 'Enrolled', at: '2026-11-25T18:00:00.000Z' });
        const day = 86_400_000;
        const next = { ...WINDOW, from: new Date(WINDOW.startsMs + 7 * day).toISOString(), to: new Date(WINDOW.endsMs + 7 * day).toISOString(), startsMs: WINDOW.startsMs + 7 * day, endsMs: WINDOW.endsMs + 7 * day };
        expect(idsB(await readB(learner, 'mine', done, ['run'], next, Date.parse('2026-12-01T12:00:00.000Z'))).run).toEqual([]);
        expect(idsB(await readB(learner, 'mine', done, ['run'], WINDOW, Date.parse('2026-12-08T12:00:00.000Z'))).run).toEqual([RUN.intake]);
    });
});

import {
    BANDB2_EXPECTED, IV, TR, APP, OPENING_TITLE, interview as ivRow, application as appRow, track as trRow, milestone as msRow,
} from './fixtures/weekBandBWorld';

const B2_KINDS: WeekKind[] = ['interview', 'onboarding', 'milestone'];
const readFake = async (fake: ReturnType<typeof bandBWorld>, viewer: unknown, scope: WeekScope, kinds: WeekKind[]) => {
    h.fake = { client: fake.supabase };
    return runWeek({ organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds, also: [], maps: await liveGateMaps(), nowMs: NOW });
};

describe('interview, onboarding and milestone: exactly the rows each viewer may read, kind by kind', () => {
    for (const key of Object.keys(BANDB_VIEWERS) as BandBViewerKey[]) {
        for (const scope of SCOPES) {
            it(`${key} / ${scope}`, async () => {
                const want = BANDB2_EXPECTED[key][scope];
                if (want === 'refused') {
                    await expect(readB(BANDB_VIEWERS[key], scope, {}, B2_KINDS)).rejects.toMatchObject({ clientCode: 'WEEK_NO_UNIT' });
                    return;
                }
                const a = await readB(BANDB_VIEWERS[key], scope, {}, B2_KINDS);
                expect(idsB(a)).toEqual(want);
                expect(a.groups.every((g) => g.state === 'server' && g.more === false)).toBe(true);
            });
        }
    }

    it('an interview: "Interview" and the opening, a caseworker\'s seat to Recruitment, a panellist\'s to People Ops; an own application "Your interview", its protocol and lead', async () => {
        const mine = await readB(BANDB_VIEWERS.member, 'mine', {}, ['interview']);
        // A panellist who is no caseworker: Recruitment › Interviews is shut to them, so People Ops (the seat notice's place).
        expect(rowB(mine, IV.panel)).toEqual({
            kind: 'interview', id: IV.panel, title: 'Interview', sub: OPENING_TITLE, at: '2026-11-26T10:00:00.000Z', endsAt: null,
            link: '?view=people-ops', mine: true,
        });
        const caseworker = await readB({ ...BANDB_VIEWERS.member, permissions: [...BANDB_VIEWERS.member.permissions, 'hr:recruiter'] }, 'mine', {}, ['interview']);
        expect(rowB(caseworker, IV.panel)?.link).toBe('?view=people-ops&page=recruitment&tab=interviews');
        expect(rowB(await readB(BANDB_VIEWERS.admin, 'mine', {}, ['interview']), IV.caseFile)?.link).toBe('?view=people-ops&page=recruitment&tab=interviews');
        expect(rowB(mine, IV.own)).toEqual({
            kind: 'interview', id: IV.own, title: 'Your interview', sub: 'Pilot screen', at: '2026-11-27T10:00:00.000Z', endsAt: null,
            link: '?view=me&tab=requests', mine: true, people: [13],
        });
        const org = await readB(BANDB_VIEWERS.recruiter, 'org', {}, ['interview']);
        expect(rowB(org, IV.party)).toMatchObject({ title: 'Interview', sub: OPENING_TITLE, mine: false });
        expect(rowB(org, IV.party)?.people).toBeUndefined();
    });

    it("a recused seat, a party's seat and a candidate on their own panel read none of theirs: the seat's gate", async () => {
        expect(idsB(await readB(BANDB_VIEWERS.sponsorProbation, 'mine', {}, ['interview'])).interview).toEqual([IV.lead]);
        expect(idsB(await readB(BANDB_VIEWERS.sponsorPlain, 'mine', {}, ['interview'])).interview).toEqual([]);
        // The same seat with the statement gone: 16 reads the case they lead.
        const fake = bandBWorld();
        fake.tables.hr_application_logs = [];
        expect(idsB(await readFake(fake, BANDB_VIEWERS.sponsorProbation, 'mine', ['interview'])).interview).toEqual([IV.lead, IV.recused].sort());
        // The party's seat and the candidate's own panel, the complainant and the candidate gone: 15 reads both.
        const open = bandBWorld({ applications: [appRow(APP.party, 20), appRow(APP.selfPanel, 21)], leaveOut: new Set([APP.party, APP.selfPanel]) });
        open.tables.hr_applications.push(appRow(APP.party, 20), appRow(APP.selfPanel, 21));
        expect(idsB(await readFake(open, BANDB_VIEWERS.sponsorPlain, 'mine', ['interview'])).interview).toEqual([IV.party, IV.selfPanel].sort());
    });

    it("a case file about the member is never \"Your interview\"; another org's, a sealed and a restricted case never the org's", async () => {
        expect(idsB(await readB(BANDB_VIEWERS.member, 'mine', {}, ['interview'])).interview).not.toContain(IV.caseFile);
        const all = await readB(BANDB_VIEWERS.admin, 'org', {}, ['interview']);
        for (const id of [IV.other, IV.sealed, IV.restricted]) expect(idsB(all).interview).not.toContain(id);
    });

    it('onboarding: the own review on its end day; a sponsor with a probation grant sees theirs with the member, a plain sponsor none', async () => {
        expect(rowB(await readB(BANDB_VIEWERS.member, 'mine', {}, ['onboarding']), TR.own)).toEqual({
            kind: 'onboarding', id: TR.own, title: 'Onboarding review', sub: '', at: '2026-11-26T12:00:00.000Z', endsAt: null,
            link: '?view=member-record&member=10', mine: true,
        });
        expect(rowB(await readB(BANDB_VIEWERS.sponsorProbation, 'mine', {}, ['onboarding']), TR.sponsored)).toMatchObject({
            title: 'Onboarding review', link: '?view=member-record&member=20', people: [20], mine: true,
        });
        // The plain sponsor sponsors two open tracks ending in the week (TR.own, TR.plain) and reads neither.
        expect(idsB(await readB(BANDB_VIEWERS.sponsorPlain, 'mine', {}, ['onboarding'])).onboarding).toEqual([]);
        // The same sponsor given a probation grant reads both.
        const granted = { ...BANDB_VIEWERS.sponsorPlain, permissions: [...BANDB_VIEWERS.sponsorPlain.permissions, 'admin:user:update'] };
        expect(idsB(await readB(granted, 'mine', {}, ['onboarding'])).onboarding).toEqual([TR.own, TR.plain].sort());
        // A probation grant without what opens another member's record (a staff view permission) reads no sponsored row.
        const noRecord = { ...BANDB_VIEWERS.sponsorProbation, permissions: ['user:manage:self', 'admin:user:update'] };
        expect(idsB(await readB(noRecord, 'mine', {}, ['onboarding'])).onboarding).toEqual([]);
        const org = await readB(BANDB_VIEWERS.recruiter, 'org', {}, ['onboarding']);
        expect(rowB(org, TR.plain)).toMatchObject({ link: '?view=people-ops&page=onboarding', people: [21], mine: false });
    });

    it("a milestone's acts on the days they happened, in the plan's words; the org's side only to a member who may act for it", async () => {
        const mine = await readB(BANDB_VIEWERS.member, 'mine', {}, ['milestone']);
        expect(rowB(mine, '1:delivered')).toEqual({
            kind: 'milestone', id: '1:delivered', title: 'Stage 1 of 3 delivered: Medigel run', sub: 'MKT-0C7C7C7C', at: '2026-11-24T10:00:00.000Z',
            endsAt: null, link: '?view=marketplace&contract=0c7c7c7c-0000-4000-8000-000000000001', mine: true,
        });
        expect(rowB(mine, '3:received')?.title).toBe('Stage 3 of 3 received: Medigel run');
        expect(rowB(mine, '4:done')?.title).toBe('Marked done: Medigel run');
        const org = await readB(BANDB_VIEWERS.admin, 'org', {}, ['milestone']);
        expect(rowB(org, '5:unwound')?.title).toBe('Stage 1 of 1 unwound: Org haul');
        // A member who may not act for the org: the list refuses them the scope, so the kind is absent, never a confident empty.
        expect((await readB(BANDB_VIEWERS.member, 'org', {}, ['milestone'])).groups.map((g) => g.kind)).toEqual([]);
        expect((await readB(BANDB_VIEWERS.dispatcher, 'org', {}, ['milestone'])).groups.map((g) => g.kind)).toEqual([]);
    });
});

describe('interview, onboarding and milestone: past the cap is partial, a floor; what is withheld takes no place before the cut', () => {
    const minute = (i: number) => new Date(Date.parse('2026-11-25T13:00:00.000Z') + i * 60_000).toISOString();
    const state = (a: WeekAnswer) => a.groups.map((g) => [g.kind, g.state, g.more, g.rows.length]);
    const uuidN = (prefix: string, i: number) => `${prefix}-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const OPEN_ONLY = { base: false, applications: [appRow(APP.open, 20)] };

    it.each([[200, 'server', false], [201, 'partial', true]] as const)('%i interviews in the week (The org, hr:recruiter): %s', async (n, s, more) => {
        const interviews = Array.from({ length: n }, (_, i) => ivRow(uuidN('01b01b02', i), APP.open, 20, minute(i)));
        expect(state(await readB(BANDB_VIEWERS.recruiter, 'org', { ...OPEN_ONLY, interviews }, ['interview']))).toEqual([['interview', s, more, 200]]);
    });

    it('The org: 250 sealed and restricted interviews before 200 readable ones: whole, the withheld never counted', async () => {
        const withheld = Array.from({ length: 250 }, (_, i) => ivRow(uuidN('01b01b03', i), i % 2 ? APP.sealed : APP.restricted, 20, '2026-11-23T01:00:00.000Z'));
        const readable = Array.from({ length: 200 }, (_, i) => ivRow(uuidN('01b01b04', i), APP.open, 20, minute(i)));
        const applications = [appRow(APP.open, 20), appRow(APP.sealed, 20, { sensitivity: 'sealed' }), appRow(APP.restricted, 20, { sensitivity: 'restricted' })];
        expect(state(await readB(BANDB_VIEWERS.recruiter, 'org', { base: false, applications, interviews: [...withheld, ...readable] }, ['interview']))).toEqual([['interview', 'server', false, 200]]);
    });

    it.each([[200, 'server', false], [201, 'partial', true]] as const)('%i seats in the week (Mine): %s', async (n, s, more) => {
        const interviews = Array.from({ length: n }, (_, i) => ivRow(uuidN('01b01b05', i), APP.open, 16, minute(i)));
        expect(state(await readB(BANDB_VIEWERS.sponsorProbation, 'mine', { ...OPEN_ONLY, interviews }, ['interview']))).toEqual([['interview', s, more, 200]]);
    });

    it('Mine: 150 recused seats before 200 readable ones: whole, the refused seats taking no place', async () => {
        const recused = Array.from({ length: 150 }, (_, i) => ivRow(uuidN('01b01b06', i), APP.recused, 16, '2026-11-23T01:00:00.000Z'));
        const readable = Array.from({ length: 200 }, (_, i) => ivRow(uuidN('01b01b07', i), APP.open, 16, minute(i)));
        const fake = bandBWorld({ base: false, applications: [appRow(APP.open, 20), appRow(APP.recused, 21)], interviews: [...recused, ...readable] });
        fake.tables.hr_application_logs = [{ id: 'log-1', organization_id: ORG, application_id: APP.recused, statement_by_user_id: 16, named_user_ids: null }];
        expect(state(await readFake(fake, BANDB_VIEWERS.sponsorProbation, 'mine', ['interview']))).toEqual([['interview', 'server', false, 200]]);
    });

    it.each([[200, 'server', false], [201, 'partial', true]] as const)('%i open tracks ending in the week (The org): %s', async (n, s, more) => {
        const tracks = Array.from({ length: n }, (_, i) => trRow(uuidN('0d0d0fff', i), 20, null, minute(i)));
        expect(state(await readB(BANDB_VIEWERS.recruiter, 'org', { base: false, tracks }, ['onboarding']))).toEqual([['onboarding', s, more, 200]]);
    });

    it('The org: 300 tracks decided or ending after the week before 200 in it: whole', async () => {
        const out = Array.from({ length: 300 }, (_, i) => trRow(uuidN('0d0d0aaa', i), 20, null, i % 2 ? '2026-12-01T00:00:00.000Z' : '2026-11-23T00:30:00.000Z', i % 2 ? {} : { verdict: 'passed' }));
        const tracks = Array.from({ length: 200 }, (_, i) => trRow(uuidN('0d0d0bbb', i), 20, null, minute(i)));
        expect(state(await readB(BANDB_VIEWERS.recruiter, 'org', { base: false, tracks: [...out, ...tracks] }, ['onboarding']))).toEqual([['onboarding', 'server', false, 200]]);
    });

    it.each([[200, 'server', false], [201, 'partial', true]] as const)('%i milestones delivered in the week (Mine): %s', async (n, s, more) => {
        const milestones = Array.from({ length: n }, (_, i) => msRow(1000 + i, '0c7c7c7c-0000-4000-8000-000000000001', i + 1, { delivered_at: minute(i) }));
        expect(state(await readB(BANDB_VIEWERS.member, 'mine', { base: false, milestones }, ['milestone']))).toEqual([['milestone', s, more, 200]]);
    });

    it("Mine: 1,200 milestones of another party's or outside the week before 200 of the member's: whole, the window and the side in SQL", async () => {
        const theirs = Array.from({ length: 600 }, (_, i) => msRow(3000 + i, '0c7c7c7c-0000-4000-8000-000000000003', i + 1, { delivered_at: minute(i % 100) }));
        const outside = Array.from({ length: 600 }, (_, i) => msRow(4000 + i, '0c7c7c7c-0000-4000-8000-000000000001', i + 1, { delivered_at: '2026-11-20T10:00:00.000Z' }));
        const mine = Array.from({ length: 200 }, (_, i) => msRow(5000 + i, '0c7c7c7c-0000-4000-8000-000000000001', 700 + i, { delivered_at: minute(i) }));
        expect(state(await readB(BANDB_VIEWERS.member, 'mine', { base: false, milestones: [...theirs, ...outside, ...mine] }, ['milestone']))).toEqual([['milestone', 'server', false, 200]]);
    });
});

describe('The sponsored member kept in the org, the milestone cut by act time, the own leg\'s case tier and kinds', () => {
    const uid = (prefix: string, i: number) => `${prefix}-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const CT_MINE = '0c7c7c7c-0000-4000-8000-000000000001';

    it('a sponsored track whose member embed is another org\'s is never a row (the inner embed keeps the member in the org)', async () => {
        const foreign = trRow(uid('07a07a07', 1), 99, 16, at(27, 13));
        const a = await readB(BANDB_VIEWERS.sponsorProbation, 'mine', { tracks: [foreign] }, ['onboarding']);
        expect(idsB(a).onboarding).toEqual([TR.sponsored]);
        // The same track on a member of this org is read: the embed, not the seed, is what refused it.
        const placed = trRow(uid('07a07a07', 2), 21, 16, at(27, 13));
        expect(idsB(await readB(BANDB_VIEWERS.sponsorProbation, 'mine', { tracks: [placed] }, ['onboarding'])).onboarding).toEqual([TR.sponsored, placed.id].sort());
    });

    it('past the cap the earliest acts are kept by act time, never by milestone id: a Monday act on a high id is drawn first', async () => {
        const saturday = Array.from({ length: 200 }, (_, i) => msRow(1000 + i, CT_MINE, i + 1, { delivered_at: new Date(Date.parse('2026-11-28T10:00:00.000Z') + i * 60_000).toISOString() }));
        const monday = msRow(9000, CT_MINE, 900, { delivered_at: '2026-11-23T09:00:00.000Z' });
        const a = await readB(BANDB_VIEWERS.member, 'mine', { base: false, milestones: [...saturday, monday] }, ['milestone']);
        const g = a.groups.find((x) => x.kind === 'milestone');
        expect([g?.state, g?.more, g?.rows.length]).toEqual(['partial', true, 200]);
        expect(g?.rows.map((r) => r.id)).toContain('9000:delivered');
        expect(g?.rows.map((r) => r.id)).not.toContain('1199:delivered');
    });

    it('past the cap counted in acts: 100 milestones with two acts each in the week are 200 rows, whole; one more act is partial', async () => {
        const two = (n: number) => Array.from({ length: n }, (_, i) => msRow(2000 + i, CT_MINE, i + 1, {
            delivered_at: new Date(Date.parse('2026-11-24T10:00:00.000Z') + i * 60_000).toISOString(),
            received_at: new Date(Date.parse('2026-11-25T10:00:00.000Z') + i * 60_000).toISOString(),
        }));
        const whole = (await readB(BANDB_VIEWERS.member, 'mine', { base: false, milestones: two(100) }, ['milestone'])).groups[0];
        expect([whole.state, whole.more, whole.rows.length]).toEqual(['server', false, 200]);
        const extra = msRow(2999, CT_MINE, 999, { completed_at: '2026-11-27T10:00:00.000Z' });
        const over = (await readB(BANDB_VIEWERS.member, 'mine', { base: false, milestones: [...two(100), extra] }, ['milestone'])).groups[0];
        expect([over.state, over.more, over.rows.length]).toEqual(['partial', true, 200]);
        expect(over.rows.map((r) => r.id)).not.toContain('2999:done');
    });

    it("the own leg: an own application's interview is read only on the v15 case tier and kinds (sealed or another kind, none)", async () => {
        const app = (i: number, extra: Record<string, unknown>) => appRow(uid('0a9a9a9a', i), 10, extra);
        const routine = app(1, {});
        const sealed = app(2, { sensitivity: 'sealed' });
        const restricted = app(3, { sensitivity: 'restricted' });
        const otherKind = app(4, { kind: 'grievance' });
        const iv = (i: number, a: ReturnType<typeof appRow>) => ivRow(uid('01b01b09', i), a.id, 13, at(27, 11), [], { application: { ...a } });
        const rows = [iv(1, routine), iv(2, sealed), iv(3, restricted), iv(4, otherKind)];
        const got = idsB(await readB(BANDB_VIEWERS.member, 'mine', { applications: [routine, sealed, restricted, otherKind], interviews: rows }, ['interview'])).interview;
        expect(got).toContain(rows[0].id);
        for (const r of rows.slice(1)) expect(got).not.toContain(r.id);
        // Each of the v15 kinds is read (the list is the self projection's own).
        const kinds = ['application', 'transfer', 'vetting', 'conduct'].map((kind, i) => app(10 + i, { kind }));
        const kindRows = kinds.map((a, i) => iv(10 + i, a));
        const gotKinds = idsB(await readB(BANDB_VIEWERS.member, 'mine', { applications: kinds, interviews: kindRows }, ['interview'])).interview;
        for (const r of kindRows) expect(gotKinds).toContain(r.id);
    });
});
