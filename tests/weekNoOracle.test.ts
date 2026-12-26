import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The week: the same week with and without withheld rows answers byte-identically, `more` and `state` included. The shell's
// first rows: a kind switched off and a kind the viewer may not read answer alike; the owed tag is the same whether or not the
// member owes work on records the week does not read, and past its cap it is null whatever lies past it; a group's `more` and
// `state` come from the rows the reader gives, never a count of the rest. Each kind's lane adds its withheld rows here (each at
// the earliest instant in its table, each kind filled to its cap).
// =============================================================================

const h = vi.hoisted(() => ({
    fake: null as null | { client: { from: (t: string) => unknown } },
    switches: {} as Record<string, boolean | null>,
    owed: [] as Array<{ link: string | null; source: string | null; type: string }>,
}));

vi.mock('../lib/supabaseServer', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/supabaseServer')>();
    return { ...actual, supabase: { from: (t: string) => { if (!h.fake) throw new Error('no fake'); return h.fake.client.from(t); } } };
});
vi.mock('../lib/db/common', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/common')>()),
    isClientCaller: async () => false,
    placedClientRoleId: async () => 1,
    moduleSwitchOf: async (_o: unknown, key: string) => (key in h.switches ? h.switches[key] : true),
}));

import { runWeek } from '../lib/db/week/run';
import { liveGateMaps } from '../api/actions/search';
import { _resetSearchSlots } from '../lib/db/search/limits';
import { WEEK_KIND_CAP } from '../lib/week/kinds';
import { fixtureAdapter, filterOf, recordingClient, registryOf, rowOf, VIEWERS, WINDOW, NOW, ORG } from './fixtures/weekWorld';

const OP = '0b0b0b0b-0000-4000-8000-000000000001';
const REQ = '0c0c0c0c-0000-4000-8000-000000000002';
const CASE = '0d0d0d0d-0000-4000-8000-000000000003';

beforeEach(() => {
    h.switches = {};
    h.owed = [];
    _resetSearchSlots();
    h.fake = recordingClient((q) => {
        if (q.table === 'notifications') {
            const limit = filterOf(q, 'limit') as number;
            return { data: h.owed.slice(0, limit), error: null };
        }
        if (q.table === 'member_profiles') return { data: { week_days: 5 }, error: null };
        return { data: [], error: null };
    });
});

const opsKind = () => fixtureAdapter('operation', {
    parts: [{ key: 'board', mirrors: { subset: 'operations' }, scopes: ['mine', 'unit', 'org'] }],
    rows: () => [rowOf('operation', 'a', '2026-11-24T20:00:00.000Z')],
});
const ask = async (viewer: unknown, also: Array<'owed' | 'free'> = [], scope: 'mine' | 'org' = 'mine') => JSON.stringify(await runWeek({
    organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: null, also,
    maps: await liveGateMaps(), nowMs: NOW, adapters: registryOf({ operation: opsKind() }),
}));

describe('absent is absent, whatever the reason', () => {
    it('switched off and not permitted answer byte-identically', async () => {
        const noPermission = await ask({ ...VIEWERS.member, permissions: ['user:manage:self'] });
        h.switches = { operations: false };
        const switchedOff = await ask(VIEWERS.member);
        expect(switchedOff).toBe(noPermission);
        expect(JSON.parse(switchedOff).groups).toEqual([]);
    });
});

describe('the owed tag tells nothing past the week\'s records', () => {
    it('owed work on a request, a case or a page leaves the answer byte-identical', async () => {
        h.owed = [{ link: `?view=operation-detail&operation=${OP}`, source: 'operation', type: 'readiness' }];
        const plain = await ask(VIEWERS.member, ['owed']);
        h.owed = [
            { link: `?view=request-detail&request=${REQ}`, source: 'request', type: 'claim' },
            { link: `?view=operation-detail&operation=${OP}`, source: 'operation', type: 'readiness' },
            { link: `?view=people-ops&case=${CASE}`, source: 'hr', type: 'case' },
            { link: 'finances', source: 'finance', type: 'approve' },
            { link: null, source: 'support', type: 'x' },
        ];
        expect(await ask(VIEWERS.member, ['owed'])).toBe(plain);
        expect(JSON.parse(plain).owed).toEqual([{ link: `?view=operation-detail&operation=${OP}`, verb: 'Answer' }]);
    });

    it('past 100 owed rows the tag is null, whatever the rows past it are', async () => {
        const ops = Array.from({ length: 101 }, () => ({ link: `?view=operation-detail&operation=${OP}`, source: 'operation', type: 'r' }));
        h.owed = ops;
        const a = await ask(VIEWERS.member, ['owed']);
        h.owed = [...ops.slice(0, 100), { link: `?view=request-detail&request=${REQ}`, source: 'request', type: 'claim' }];
        expect(await ask(VIEWERS.member, ['owed'])).toBe(a);
        expect(JSON.parse(a).owed).toBeNull();
        h.owed = ops.slice(0, 100);
        expect(JSON.parse(await ask(VIEWERS.member, ['owed'])).owed).toHaveLength(1);
    });
});

describe('`more` and `state` come from the rows given, never a count', () => {
    it('a kind at its cap is server; one more readable row is partial with `more`, the rows cut at the cap', async () => {
        const rows = (n: number) => Array.from({ length: n }, (_, i) => rowOf('operation', `r${String(i).padStart(4, '0')}`, '2026-11-24T20:00:00.000Z'));
        const at = async (n: number) => (await runWeek({
            organizationId: ORG, viewer: VIEWERS.member as never, scope: 'org', window: WINDOW, zoneSource: 'utc', kinds: null, also: [],
            maps: await liveGateMaps(), nowMs: NOW, adapters: registryOf({ operation: fixtureAdapter('operation', { rows: () => rows(n) }) }),
        })).groups[0];
        expect(await at(WEEK_KIND_CAP)).toMatchObject({ state: 'server', more: false });
        const over = await at(WEEK_KIND_CAP + 1);
        expect(over).toMatchObject({ state: 'partial', more: true });
        expect(over.rows).toHaveLength(WEEK_KIND_CAP);
    });
});

import { opsEventsWorld, opId, evId, WITHHELD_FROM_MEMBER, ALLY, OTHER, type OpDef, type EvDef, type Person } from './fixtures/weekOpsWorld';

describe('operation and event: rows the viewer may not read leave the answer byte-identical', () => {
    const read = async (scope: 'mine' | 'unit' | 'org') => JSON.stringify(await runWeek({
        organizationId: ORG, viewer: VIEWERS.member as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['operation', 'event'], also: [],
        maps: await liveGateMaps(), nowMs: NOW,
    }));

    it.each(['mine', 'unit', 'org'] as const)('%s: the world with and without every row the member may not read', async (scope) => {
        h.fake = { client: opsEventsWorld().supabase };
        const withThem = await read(scope);
        h.fake = { client: opsEventsWorld({ leaveOut: WITHHELD_FROM_MEMBER }).supabase };
        expect(await read(scope)).toBe(withThem);
    });

    // Each kind filled to its cap with rows the member reads in every scope (theirs, a tree member on the roster, their unit's
    // events); the withheld rows at the earliest instant in their tables, where a cut taken before the gate would keep them.
    const minute = (i: number) => new Date(Date.parse('2026-11-23T01:00:00.000Z') + i * 60_000).toISOString();
    const readable = (n: number): { ops: OpDef[]; evs: EvDef[] } => ({
        ops: Array.from({ length: n }, (_, i) => ({ id: opId(1000 + i), name: `Op ${i}`, owner: 10, roster: [20], start: minute(i) })),
        evs: Array.from({ length: n }, (_, i) => ({ id: evId(1000 + i), title: `Ev ${i}`, startsAt: minute(i), postedBy: 10, audience: 'unit', unit: 2 })),
    });
    const first = '2026-11-23T00:00:00.000Z';
    const withheld: { ops: OpDef[]; evs: EvDef[] } = {
        ops: [
            { id: opId(900), name: 'Above', clearance: 3, roster: [20], start: first },
            { id: opId(901), name: 'Caveat', markers: [7], roster: [20], start: first },
            { id: opId(902), name: 'Pin', special: true, roster: [20], start: first },
            { id: opId(903), name: 'Draft', status: 'Planning', roster: [20], start: first },
            { id: opId(904), name: 'Elsewhere', org: OTHER, owner: 10, roster: [20], start: first },
            { id: opId(905), name: 'Invite', org: ALLY, owner: 99, roster: [20], start: first, ally: { org: ORG, accepted: false } },
            { id: opId(906), name: 'Joint above', org: ALLY, owner: 99, clearance: 3, roster: [10, 20], start: first, ally: { org: ORG, accepted: true } },
        ],
        evs: [
            { id: evId(900), title: 'Sub-unit', startsAt: first, audience: 'unit', unit: 3, answers: [[20, 'going']] },
            { id: evId(901), org: OTHER, title: 'Elsewhere', startsAt: first, postedBy: 10 },
            { id: evId(902), kind: 'patch_day', offer: 'offered', title: 'On offer', startsAt: first },
        ],
    };

    it.each(['mine', 'unit', 'org'] as const)('%s: each kind at its cap, the withheld rows earliest: identical, server, no more', async (scope) => {
        const full = readable(WEEK_KIND_CAP);
        h.fake = { client: opsEventsWorld({ base: false, ops: [...withheld.ops, ...full.ops], evs: [...withheld.evs, ...full.evs] }).supabase };
        const withThem = await read(scope);
        h.fake = { client: opsEventsWorld({ base: false, ops: full.ops, evs: full.evs }).supabase };
        expect(await read(scope)).toBe(withThem);
        const answer = JSON.parse(withThem) as { groups: Array<{ kind: string; state: string; more: boolean; rows: unknown[] }> };
        expect(answer.groups.map((g) => [g.kind, g.state, g.more, g.rows.length])).toEqual([['operation', 'server', false, WEEK_KIND_CAP], ['event', 'server', false, WEEK_KIND_CAP]]);
    });

    it('one more readable row is partial with `more`, the rows cut at the cap (a floor, never a count)', async () => {
        const over = readable(WEEK_KIND_CAP + 1);
        h.fake = { client: opsEventsWorld({ base: false, ops: [...withheld.ops, ...over.ops], evs: [...withheld.evs, ...over.evs] }).supabase };
        const answer = JSON.parse(await read('org')) as { groups: Array<{ kind: string; state: string; more: boolean; rows: unknown[] }> };
        expect(answer.groups.map((g) => [g.kind, g.state, g.more, g.rows.length])).toEqual([['operation', 'partial', true, WEEK_KIND_CAP], ['event', 'partial', true, WEEK_KIND_CAP]]);
    });
});

// My unit reaches the tree by an inner embed on the gated legs, so a withheld record never counts: here the withheld operations
// and events carry 1,600 and 1,400 of the tree's roster rows and Going answers, earliest in the week, where a roster or answer
// read taken before the gate (cut at 1,000) would be full of them and push the readable records out.
describe('My unit: withheld records past 1,000 of the tree\'s roster rows or Going answers move nothing', () => {
    const crew: Person[] = Array.from({ length: 200 }, (_, i) => ({ id: 3000 + i, unit_id: 3, deleted_at: null, role_id: 2, organization_id: ORG }));
    const ids = crew.map((p) => p.id);
    const goingAll = ids.map((u): [number, string] => [u, 'going']);
    const early = (i: number) => new Date(Date.parse('2026-11-23T00:00:00.000Z') + i * 60_000).toISOString();
    const later = (i: number) => new Date(Date.parse('2026-11-25T00:00:00.000Z') + i * 60_000).toISOString();
    const readable: { ops: OpDef[]; evs: EvDef[] } = {
        ops: Array.from({ length: 4 }, (_, i) => ({ id: opId(3000 + i), name: `Crewed ${i}`, roster: ids, start: later(i) })),
        evs: Array.from({ length: 4 }, (_, i) => ({ id: evId(3000 + i), title: `Crewed ${i}`, startsAt: later(i), answers: goingAll })),
    };
    const withheld: { ops: OpDef[]; evs: EvDef[] } = {
        ops: [
            { id: opId(3100), name: 'Above', clearance: 3, roster: ids, start: early(0) },
            { id: opId(3101), name: 'Above too', clearance: 3, roster: ids, start: early(1) },
            { id: opId(3102), name: 'Caveat', markers: [7], roster: ids, start: early(2) },
            { id: opId(3103), name: 'Pin', special: true, roster: ids, start: early(3) },
            { id: opId(3104), name: 'Draft', status: 'Planning', roster: ids, start: early(4) },
            { id: opId(3105), name: 'Elsewhere', org: OTHER, roster: ids, start: early(5) },
            { id: opId(3106), name: 'Invite', org: ALLY, owner: 99, roster: ids, start: early(6), ally: { org: ORG, accepted: false } },
            { id: opId(3107), name: 'Joint above', org: ALLY, owner: 99, clearance: 3, roster: ids, start: early(7), ally: { org: ORG, accepted: true } },
        ],
        evs: [
            ...Array.from({ length: 6 }, (_, i): EvDef => ({ id: evId(3100 + i), title: `Sub-unit ${i}`, startsAt: early(i), audience: 'unit', unit: 3, answers: goingAll })),
            { id: evId(3110), kind: 'patch_day', offer: 'offered', title: 'On offer', startsAt: early(6), answers: goingAll },
        ],
    };
    const read = async () => JSON.stringify(await runWeek({
        organizationId: ORG, viewer: VIEWERS.member as never, scope: 'unit', window: WINDOW, zoneSource: 'utc', kinds: ['operation', 'event'], also: [],
        maps: await liveGateMaps(), nowMs: NOW,
    }));

    it('the same answer with and without them, byte for byte: server, every readable record, the tree named in full', async () => {
        h.fake = { client: opsEventsWorld({ base: false, people: crew, ops: [...withheld.ops, ...readable.ops], evs: [...withheld.evs, ...readable.evs] }).supabase };
        const withThem = await read();
        h.fake = { client: opsEventsWorld({ base: false, people: crew, ops: readable.ops, evs: readable.evs }).supabase };
        expect(await read()).toBe(withThem);
        const answer = JSON.parse(withThem) as { groups: Array<{ kind: string; state: string; more: boolean; rows: Array<{ id: string; people?: number[] }> }> };
        expect(answer.groups.map((g) => [g.kind, g.state, g.more, g.rows.map((r) => r.id)])).toEqual([
            ['operation', 'server', false, readable.ops.map((o) => o.id)], ['event', 'server', false, readable.evs.map((e) => e.id)],
        ]);
        for (const g of answer.groups) for (const r of g.rows) expect(r.people, r.id).toEqual(ids);
    });
});

import { dutyWorld, DUTY_VIEWERS, DUTY_NEVER, W, watchId, shiftId, type WatchDef, type ShiftDef } from './fixtures/weekDutyWorld';

describe('watch and shift: rows the viewer may not read leave the answer byte-identical', () => {
    const read = async (scope: 'mine' | 'unit' | 'org', viewer: unknown = DUTY_VIEWERS.member) => JSON.stringify(await runWeek({
        organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['watch', 'shift'], also: [],
        maps: await liveGateMaps(), nowMs: NOW,
    }));

    // What the plain member may not see in each scope: Mine every slot they do not hold; My unit every slot no live tree member
    // holds (over the unit, departed, a Client, a gap); and in every scope another org's, outside the week, anyone else's shift.
    const NOT_MINE = new Set<string>([W.tree, W.over, W.departed, W.gap, W.client, W.disp, ...DUTY_NEVER]);
    const NOT_UNIT = new Set<string>([W.over, W.departed, W.gap, W.client, ...DUTY_NEVER]);
    it.each([['mine', NOT_MINE], ['unit', NOT_UNIT], ['org', DUTY_NEVER]] as const)('%s: the world with and without every row the member may not read', async (scope, withheld) => {
        h.fake = { client: dutyWorld().supabase };
        const withThem = await read(scope);
        h.fake = { client: dutyWorld({ leaveOut: withheld }).supabase };
        expect(await read(scope)).toBe(withThem);
    });

    // Each scope filled to the cap with slots the member reads, the withheld ones at the earliest instant in the table (the
    // week's first minute and the minutes before it), where a cut taken before the gate would keep them.
    const first = '2026-11-23T00:00:00.000Z';
    const halfHour = (i: number) => new Date(Date.parse('2026-11-23T01:00:00.000Z') + i * 1_800_000).toISOString();
    const readable = (n: number, holder: number): WatchDef[] =>
        Array.from({ length: n }, (_, i) => ({ id: watchId(2000 + i), holder, start: halfHour(i), end: halfHour(i + 1) }));
    const withheld: WatchDef[] = [
        { id: watchId(900), holder: 21, start: first, end: halfHour(0) },
        { id: watchId(901), holder: 22, start: first, end: halfHour(0) },
        { id: watchId(902), holder: 23, start: first, end: halfHour(0) },
        { id: watchId(903), holder: null, start: first, end: halfHour(0) },
        { id: watchId(904), org: 'org-other', holder: 10, start: first, end: halfHour(0) },
        { id: watchId(905), holder: 10, start: '2026-11-22T23:30:00.000Z', end: '2026-11-23T00:30:00.000Z' },
    ];
    it.each([['mine', 10], ['unit', 20]] as const)('%s at the cap, the withheld slots earliest: identical, server, no more', async (scope, holder) => {
        const full = readable(200, holder);
        h.fake = { client: dutyWorld({ base: false, watches: [...withheld, ...full] }).supabase };
        const withThem = await read(scope);
        h.fake = { client: dutyWorld({ base: false, watches: full }).supabase };
        expect(await read(scope)).toBe(withThem);
        const answer = JSON.parse(withThem) as { groups: Array<{ kind: string; state: string; more: boolean; rows: unknown[] }> };
        expect(answer.groups.find((g) => g.kind === 'watch')).toMatchObject({ state: 'server', more: false });
        expect(answer.groups.find((g) => g.kind === 'watch')?.rows).toHaveLength(200);
    });

    it('The org at the cap: another org\'s slot and one starting before the week take no place', async () => {
        const full = readable(200, 20);
        const outside = withheld.filter((w) => w.org !== undefined || w.start !== first);
        h.fake = { client: dutyWorld({ base: false, watches: [...outside, ...full] }).supabase };
        const withThem = await read('org');
        h.fake = { client: dutyWorld({ base: false, watches: full }).supabase };
        expect(await read('org')).toBe(withThem);
        expect(JSON.parse(withThem).groups.find((g: { kind: string }) => g.kind === 'watch')).toMatchObject({ state: 'server', more: false });
    });

    it("the shift: anyone else's live shift, the viewer's ended one and another org's leave Mine identical", async () => {
        const others: ShiftDef[] = Array.from({ length: 300 }, (_, i) => ({ id: shiftId(3000 + i), user: 20, started: '2026-11-25T09:00:00.000Z', ends: '2026-11-25T21:00:00.000Z' }));
        h.fake = { client: dutyWorld({ shifts: others }).supabase };
        const withThem = await read('mine');
        h.fake = { client: dutyWorld({ leaveOut: DUTY_NEVER }).supabase };
        expect(await read('mine')).toBe(withThem);
    });

    it('below Watches and not permitted answer alike: the watch absent either way', async () => {
        h.fake = { client: dutyWorld({ mode: 'elements' }).supabase };
        const below = await read('org');
        h.fake = { client: dutyWorld().supabase };
        expect(await read('org', DUTY_VIEWERS.admin)).toBe(below);
    });
});


import { govWorld, GOV_VIEWERS, NOTIFICATIONS, E, B, M, SEAT, ERA, election, bill, era, owedVote } from './fixtures/weekGovWorld';

describe('government and era: rows the viewer may not read leave the answer byte-identical', () => {
    const read = async (scope: 'mine' | 'org', viewer: unknown = GOV_VIEWERS.member) => JSON.stringify(await runWeek({
        organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['government', 'era'], also: [],
        maps: await liveGateMaps(), nowMs: NOW,
    }));

    // Every scope: another org's, a span with no edge inside, another member's Draft, a lapsed, ended, abolished, later, open-ended
    // or foreign seat, a reversed era, one begun before the week, another org's era. Mine adds every vote not owed and every
    // other member's term.
    const NEVER = new Set<number>([E.other, E.spans, B.draftOther, B.other, M.other, SEAT.lapsed, SEAT.ended, SEAT.abolished, SEAT.after, SEAT.open, SEAT.other, ERA.reversed, ERA.before, ERA.other]);
    const NOT_MINE = new Set<number>([...NEVER, B.notOwed, B.draftMine, B.passed, M.restricted, SEAT.admin]);
    it.each([['mine', NOT_MINE], ['org', NEVER]] as const)('%s: the world with and without every row the member may not read', async (scope, withheld) => {
        h.fake = { client: govWorld().supabase };
        const withThem = await read(scope);
        h.fake = { client: govWorld({ leaveOut: withheld }).supabase };
        expect(await read(scope)).toBe(withThem);
    });

    it("Mine: another member's owed vote, a resolved one, another org's and a row that is not a vote leave it identical", async () => {
        h.fake = { client: govWorld().supabase };
        const withThem = await read('mine');
        h.fake = { client: govWorld({ noNotices: true, notifications: NOTIFICATIONS.slice(0, 2) }).supabase };
        expect(await read('mine')).toBe(withThem);
    });

    // The org filled to the cap with readable edges; the withheld ones carry the lowest ids (the legs' order), where a cut
    // taken before the gate would keep them.
    const hour = (i: number) => new Date(Date.parse('2026-11-23T01:00:00.000Z') + i * 1_800_000).toISOString();
    it('The org at the cap, the withheld records first in order: identical, server, no more', async () => {
        const full = Array.from({ length: 200 }, (_, i) => election(10_000 + i, { voting_start: hour(i) }));
        const withheld = [
            election(1, { organization_id: 'org-other', voting_start: '2026-11-23T00:00:00.000Z' }),
            election(2, { candidacy_start: '2026-11-01T00:00:00.000Z', voting_end: '2026-12-15T00:00:00.000Z' }),
            election(3, { voting_start: '2026-11-22T23:59:00.000Z' }),
        ];
        const drafts = Array.from({ length: 50 }, (_, i) => bill(1 + i, { status: 'Draft', author_id: 20, voting_start: '2026-11-23T00:00:00.000Z' }));
        const eras = [era(1, '2026-11-23T00:00:00.000Z', { reversed_at: '2026-11-23T01:00:00.000Z' }), era(2, '2026-11-23T00:00:00.000Z', { organization_id: 'org-other' })];
        h.fake = { client: govWorld({ base: false, elections: [...withheld, ...full], bills: drafts, eras }).supabase };
        const withThem = await read('org');
        h.fake = { client: govWorld({ base: false, elections: full }).supabase };
        expect(await read('org')).toBe(withThem);
        const answer = JSON.parse(withThem) as { groups: Array<{ kind: string; state: string; more: boolean; rows: unknown[] }> };
        expect(answer.groups.find((g) => g.kind === 'government')).toMatchObject({ state: 'server', more: false });
        expect(answer.groups.find((g) => g.kind === 'government')?.rows).toHaveLength(200);
    });

    it('Mine: 300 votes owed to another member leave the member\'s week identical', async () => {
        const theirs = Array.from({ length: 300 }, (_, i) => owedVote(11, 'bill', B.notOwed, { id: 50_000 + i }));
        h.fake = { client: govWorld({ notifications: theirs }).supabase };
        const withThem = await read('mine');
        h.fake = { client: govWorld().supabase };
        expect(await read('mine')).toBe(withThem);
    });

    it('switched off and not permitted answer alike: absent either way', async () => {
        h.switches = { government: false, logistics: false };
        h.fake = { client: govWorld().supabase };
        const off = await read('org');
        h.switches = { logistics: false };
        expect(await read('org', GOV_VIEWERS.recruiter)).toBe(off);
        expect(JSON.parse(off).groups).toEqual([]);
    });
});

import {
    bandBWorld, BANDB_VIEWERS, BK, LN, RUN, HULL, COURSE, booking as bkRow, loan as lnRow, run as runRow, hull as hullRow,
    type BandBWorldOpts,
} from './fixtures/weekBandBWorld';

describe('booking, loan and run: rows the viewer may not read leave the answer byte-identical', () => {
    const readB = async (scope: 'mine' | 'org', viewer: unknown, opts: BandBWorldOpts = {}) => {
        h.fake = { client: bandBWorld(opts).supabase };
        return JSON.stringify(await runWeek({
            organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: ['booking', 'loan', 'run'], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        }));
    };
    // Every scope: a private hull's (its owner's too), an archived hull's, a departed owner's, a Client's, another org's, a loan's
    // hold, a cancelled booking, one next week; a loan next week, returned, unrecorded, another org's, on a private or a departed
    // owner's hull; an implicit run, another org's, one next week, one with no date.
    const NEVER: Array<number | string> = [
        BK.hidden, BK.retired, BK.departed, BK.client, BK.other, BK.theirPrivate, BK.loanHold, BK.cancelled, BK.outside, BK.adminPrivate,
        LN.nextWeek, LN.returned, LN.unrecorded, LN.other, LN.privateHull, LN.departed,
        RUN.implicit, RUN.outside, RUN.other, RUN.noDate,
    ];
    // Mine adds every booking on another member's or the org's hull, and every run the member is not enrolled on.
    const NOT_MINE = [...NEVER, BK.hiddenOp, BK.crew, BK.span, RUN.closed, RUN.draft, RUN.cancelled, RUN.span, RUN.finished];
    // The intakes add every run that is not an open intake on a published course.
    const NOT_INTAKE = [...NEVER, RUN.closed, RUN.draft, RUN.cancelled, RUN.finished, RUN.archived];
    it.each([
        ['member', 'mine', NOT_MINE], ['admin', 'org', NEVER], ['member', 'org', NOT_INTAKE], ['sponsorProbation', 'mine', [...NEVER, RUN.intake, RUN.span, RUN.cancelled, RUN.finished, RUN.archived]],
    ] as const)('%s / %s: the world with and without every row they may not read', async (key, scope, withheld) => {
        const withThem = await readB(scope, BANDB_VIEWERS[key]);
        expect(await readB(scope, BANDB_VIEWERS[key], { leaveOut: new Set(withheld) })).toBe(withThem);
        expect(JSON.parse(withThem).groups.length).toBeGreaterThan(0);
    });

    // Each kind filled to the cap with readable rows; the withheld ones at the earliest instant in their table, where a cut taken
    // before the gate would keep them.
    const minute = (i: number) => new Date(Date.parse('2026-11-25T13:00:00.000Z') + i * 60_000).toISOString();
    const EARLY = '2026-11-23T00:00:00.000Z';
    const id = (prefix: string, i: number) => `${prefix}-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const states = (blob: string) => (JSON.parse(blob) as { groups: Array<{ kind: string; state: string; more: boolean; rows: unknown[] }> }).groups.map((g) => [g.kind, g.state, g.more, g.rows.length]);

    it('The org at the cap (academy:instruct): implicit, foreign and undated runs first in order, identical, server, no more', async () => {
        const full = Array.from({ length: 200 }, (_, i) => runRow(id('0a0a1111', i), COURSE.pub, minute(i), null));
        const withheld = [
            runRow(id('0a0a2222', 1), COURSE.pub, EARLY, null, { is_implicit: true }), runRow(id('0a0a2222', 2), COURSE.other, EARLY, null),
            runRow(id('0a0a2222', 3), COURSE.pub, null, null), runRow(id('0a0a2222', 4), COURSE.pub, '2026-11-22T23:00:00.000Z', '2026-11-22T23:59:00.000Z'),
        ];
        const withThem = await readB('org', BANDB_VIEWERS.admin, { base: false, runs: [...withheld, ...full] });
        expect(await readB('org', BANDB_VIEWERS.admin, { base: false, runs: full })).toBe(withThem);
        expect(states(withThem).find((x) => x[0] === 'run')).toEqual(['run', 'server', false, 200]);
    });

    it('The org at the cap (academy:view): closed, draft-course, finished and cancelled runs first in order, identical', async () => {
        const full = Array.from({ length: 200 }, (_, i) => runRow(id('0a0a3333', i), COURSE.pub, minute(i), null));
        const withheld = [
            ...Array.from({ length: 30 }, (_, i) => runRow(id('0a0a4444', i), COURSE.draft, EARLY, null)),
            runRow(id('0a0a5555', 1), COURSE.pub, EARLY, null, { enrollment_open: false }), runRow(id('0a0a5555', 2), COURSE.pub, EARLY, null, { status: 'completed' }),
            runRow(id('0a0a5555', 3), COURSE.pub, EARLY, null, { status: 'cancelled' }),
        ];
        const withThem = await readB('org', BANDB_VIEWERS.member, { base: false, runs: [...withheld, ...full] });
        expect(await readB('org', BANDB_VIEWERS.member, { base: false, runs: full })).toBe(withThem);
        expect(states(withThem)).toEqual([['run', 'server', false, 200]]);
    });

    it("Mine at the cap: bookings on a private hull of the member's, an archived one and another member's first in order, identical", async () => {
        const hulls = [hullRow(HULL.albatross, 10, 'pledged'), hullRow(HULL.hidden, 10, 'private'), hullRow(HULL.retired, 10, 'pledged', { archived_at: '2026-11-01T00:00:00.000Z' }), hullRow(HULL.cutlass, 20, 'visible')];
        const full = Array.from({ length: 200 }, (_, i) => bkRow(id('0b0b1111', i), HULL.albatross, 'element', minute(i), minute(i + 1)));
        const withheld = [HULL.hidden, HULL.retired, HULL.cutlass].flatMap((hid, j) => Array.from({ length: 20 }, (_, i) => bkRow(id('0b0b2222', j * 100 + i), hid, 'element', EARLY, '2026-11-23T00:30:00.000Z')));
        const loanHold = bkRow(id('0b0b3333', 1), HULL.albatross, 'loan', EARLY, '2026-11-23T00:30:00.000Z');
        const withThem = await readB('mine', BANDB_VIEWERS.member, { base: false, hulls, bookings: [...withheld, loanHold, ...full] });
        expect(await readB('mine', BANDB_VIEWERS.member, { base: false, hulls, bookings: full })).toBe(withThem);
        expect(states(withThem)).toEqual([['booking', 'server', false, 200], ['loan', 'server', false, 0], ['run', 'server', false, 0]]);
    });

    it('The org at the cap: loans on a private hull and a departed owner\'s first in order, identical', async () => {
        const hulls = [...Array.from({ length: 200 }, (_, i) => hullRow(4000 + i, null, 'pledged')), hullRow(HULL.theirPrivate, 20, 'private'), hullRow(HULL.departed, 22, 'pledged')];
        const full = Array.from({ length: 200 }, (_, i) => lnRow(id('01011111', i), 4000 + i, 10, minute(i)));
        const withheld = [
            ...Array.from({ length: 20 }, (_, i) => lnRow(id('01012222', i), HULL.theirPrivate, 14, EARLY)),
            ...Array.from({ length: 20 }, (_, i) => lnRow(id('01013333', i), HULL.departed, 14, EARLY)),
        ];
        const withThem = await readB('org', BANDB_VIEWERS.admin, { base: false, hulls, loans: [...withheld, ...full] });
        expect(await readB('org', BANDB_VIEWERS.admin, { base: false, hulls, loans: full })).toBe(withThem);
        expect(states(withThem).find((s) => s[0] === 'loan')).toEqual(['loan', 'server', false, 200]);
    });

    it('Fleet and the Academy switched off answer as not permitted: absent either way, no word', async () => {
        h.switches = { fleet: false, academy: false };
        const off = await readB('mine', BANDB_VIEWERS.member);
        h.switches = {};
        expect(await readB('mine', { ...BANDB_VIEWERS.member, permissions: ['user:manage:self', 'operations:view'] })).toBe(off);
        expect(JSON.parse(off).groups).toEqual([]);
        h.switches = { fleet: false };
        expect((JSON.parse(await readB('org', BANDB_VIEWERS.admin)) as { groups: Array<{ kind: string }> }).groups.map((g) => g.kind)).toEqual(['run']);
    });
});

import {
    IV, TR, APP, interview as ivRow, application as appRow, track as trRow, milestone as msRow,
} from './fixtures/weekBandBWorld';

describe('interview, onboarding and milestone: rows the viewer may not read leave the answer byte-identical', () => {
    const KINDS = ['interview', 'onboarding', 'milestone'] as const;
    const readB = async (scope: 'mine' | 'org', viewer: unknown, opts: BandBWorldOpts = {}, logs = true) => {
        const fake = bandBWorld(opts);
        if (!logs) fake.tables.hr_application_logs = [];
        h.fake = { client: fake.supabase };
        return JSON.stringify(await runWeek({
            organizationId: ORG, viewer: viewer as never, scope, window: WINDOW, zoneSource: 'utc', kinds: [...KINDS], also: [],
            maps: await liveGateMaps(), nowMs: NOW,
        }));
    };
    // Every scope: a sealed and a restricted case's interview, one next week, another org's, one with no slot; a decided, an
    // unstarted, a next week's and another org's track; another member's, another org's and a next week's milestone act.
    const NEVER: Array<number | string> = [
        IV.sealed, IV.restricted, IV.outside, IV.other, IV.unscheduled, TR.decided, TR.notStarted, TR.outside, TR.other, 6, 7, 8,
    ];
    // Mine adds every interview the member neither sits on nor applied for (a case file about them included), every track but
    // their own, and every act on a side not theirs.
    const NOT_MINE = [...NEVER, IV.lead, IV.caseFile, IV.recused, IV.party, IV.selfPanel, TR.sponsored, TR.plain, TR.departed, TR.client, 5, 9];
    it.each([
        ['member', 'mine', NOT_MINE],
        ['admin', 'org', [...NEVER, 1, 2, 3, 4, 9]],
        // The plain sponsor: the two tracks they sponsor, the party's seat and their own panel.
        ['sponsorPlain', 'mine', [...NEVER, TR.own, TR.plain, IV.party, IV.selfPanel, IV.lead, IV.panel, IV.own, IV.caseFile, IV.recused]],
        // The probation sponsor: the seat they are recused from, a departed member's and a Client's track they sponsor.
        ['sponsorProbation', 'mine', [...NEVER, IV.recused, TR.departed, TR.client, TR.own, TR.plain, IV.panel, IV.own, IV.caseFile, IV.party, IV.selfPanel]],
    ] as const)('%s / %s: the world with and without every row they may not read', async (key, scope, withheld) => {
        const withThem = await readB(scope, BANDB_VIEWERS[key]);
        expect(await readB(scope, BANDB_VIEWERS[key], { leaveOut: new Set(withheld) })).toBe(withThem);
        expect(JSON.parse(withThem).groups.length).toBeGreaterThan(0);
    });

    const minute = (i: number) => new Date(Date.parse('2026-11-25T13:00:00.000Z') + i * 60_000).toISOString();
    const EARLY = '2026-11-23T00:00:00.000Z';
    const id = (prefix: string, i: number) => `${prefix}-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const states = (blob: string) => (JSON.parse(blob) as { groups: Array<{ kind: string; state: string; more: boolean; rows: unknown[] }> }).groups.map((g) => [g.kind, g.state, g.more, g.rows.length]);
    const CASES = [appRow(APP.open, 20), appRow(APP.recused, 21), appRow(APP.sealed, 20, { sensitivity: 'sealed' }), appRow(APP.restricted, 20, { sensitivity: 'restricted' })];

    it('The org at the cap (hr:recruiter): sealed and restricted cases\' interviews first in order, identical, server, no more', async () => {
        const full = Array.from({ length: 200 }, (_, i) => ivRow(id('01b0aaaa', i), APP.open, 20, minute(i)));
        const withheld = Array.from({ length: 30 }, (_, i) => ivRow(id('01b0bbbb', i), i % 2 ? APP.sealed : APP.restricted, 20, EARLY));
        const withThem = await readB('org', BANDB_VIEWERS.recruiter, { base: false, applications: CASES, interviews: [...withheld, ...full] });
        expect(await readB('org', BANDB_VIEWERS.recruiter, { base: false, applications: CASES, interviews: full })).toBe(withThem);
        expect(states(withThem).find((s) => s[0] === 'interview')).toEqual(['interview', 'server', false, 200]);
    });

    it('Mine at the cap: seats the member is recused from first in order, identical, server, no more', async () => {
        const full = Array.from({ length: 200 }, (_, i) => ivRow(id('01b0cccc', i), APP.open, 16, minute(i)));
        const withheld = Array.from({ length: 30 }, (_, i) => ivRow(id('01b0dddd', i), APP.recused, 16, EARLY));
        const opts = { base: false, applications: CASES };
        const withThem = await readB('mine', BANDB_VIEWERS.sponsorProbation, { ...opts, interviews: [...withheld, ...full] });
        // The statement recuses them: without the recused seats the answer is the same bytes.
        expect(await readB('mine', BANDB_VIEWERS.sponsorProbation, { ...opts, interviews: full })).toBe(withThem);
        expect(states(withThem).find((s) => s[0] === 'interview')).toEqual(['interview', 'server', false, 200]);
        // Without the statement those seats are theirs, and the cap is reached.
        expect(states(await readB('mine', BANDB_VIEWERS.sponsorProbation, { ...opts, interviews: [...withheld, ...full] }, false)).find((s) => s[0] === 'interview')).toEqual(['interview', 'partial', true, 200]);
    });

    it("Mine at the cap: a departed member's and a Client's tracks the sponsor sponsors first in order, identical", async () => {
        const full = Array.from({ length: 200 }, (_, i) => trRow(id('0d0daaaa', i), 20, 16, minute(i)));
        const withheld = [...Array.from({ length: 20 }, (_, i) => trRow(id('0d0dbbbb', i), 22, 16, EARLY)), ...Array.from({ length: 20 }, (_, i) => trRow(id('0d0dcccc', i), 23, 16, EARLY))];
        const withThem = await readB('mine', BANDB_VIEWERS.sponsorProbation, { base: false, tracks: [...withheld, ...full] });
        expect(await readB('mine', BANDB_VIEWERS.sponsorProbation, { base: false, tracks: full })).toBe(withThem);
        expect(states(withThem).find((s) => s[0] === 'onboarding')).toEqual(['onboarding', 'server', false, 200]);
    });

    it("Mine at the cap: another member's and another org's milestone acts first in order, identical", async () => {
        const full = Array.from({ length: 200 }, (_, i) => msRow(2000 + i, '0c7c7c7c-0000-4000-8000-000000000001', i + 1, { delivered_at: minute(i) }));
        const withheld = Array.from({ length: 40 }, (_, i) => msRow(100 + i, i % 2 ? '0c7c7c7c-0000-4000-8000-000000000003' : '0c7c7c7c-0000-4000-8000-000000000004', i + 1, { delivered_at: EARLY }));
        const withThem = await readB('mine', BANDB_VIEWERS.member, { base: false, milestones: [...withheld, ...full] });
        expect(await readB('mine', BANDB_VIEWERS.member, { base: false, milestones: full })).toBe(withThem);
        expect(states(withThem).find((s) => s[0] === 'milestone')).toEqual(['milestone', 'server', false, 200]);
    });

    it('People Ops switched off answers as not permitted: absent either way, no word; the Marketplace off leaves the milestones', async () => {
        h.switches = { hr: false };
        const off = await readB('mine', BANDB_VIEWERS.member);
        expect((JSON.parse(off) as { groups: Array<{ kind: string }> }).groups.map((g) => g.kind)).toEqual(['milestone']);
        // The record's switch unread: the onboarding is failed, never read (the interview's gate says the same).
        h.switches = { hr: null };
        expect((JSON.parse(await readB('mine', BANDB_VIEWERS.member)) as { groups: Array<{ kind: string; state: string; rows: unknown[] }> }).groups.map((g) => [g.kind, g.state, g.rows.length])).toEqual([['interview', 'failed', 0], ['onboarding', 'failed', 0], ['milestone', 'server', 5]]);
        h.switches = { marketplace: false };
        expect(await readB('mine', BANDB_VIEWERS.member)).toBe(await (async () => { h.switches = {}; return readB('mine', BANDB_VIEWERS.member); })());
        h.switches = { hr: false };
        const offOrg = await readB('org', BANDB_VIEWERS.recruiter);
        h.switches = {};
        expect(await readB('org', { ...BANDB_VIEWERS.recruiter, permissions: ['user:manage:self', 'operations:view'] })).toBe(offOrg);
        expect(JSON.parse(offOrg).groups).toEqual([]);
    });
});
