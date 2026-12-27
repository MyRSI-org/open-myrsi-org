// What an org on myrsi.org is told of our members on joint operations and in messages, and that it is taken off there again
// (lib/myrsiAlly/ops.ts, people.ts, memberGone.ts, messages.ts).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakePostgrest } from './helpers/fakePostgrest';

const w = vi.hoisted(() => ({ fake: null as unknown, on: true as boolean | null, marks: [] as string[], banned: [] as string[], pushed: [] as string[], bumped: [] as string[], plans: true, said: [] as Array<Record<string, unknown>>, name: 'Lyra Guild', broken: false, linked: true }));
vi.mock('../lib/supabaseServer.js', async () => {
    const { makeFakePostgrest } = await import('./helpers/fakePostgrest');
    const fake = makeFakePostgrest(); w.fake = fake;
    const from = fake.supabase.from as (t: string) => Record<string, unknown>;
    return {
        supabase: {
            ...fake.supabase,
            from: (table: string) => Object.assign(from(table), {
                upsert: (row: Record<string, unknown>) => ({ select: async () => { w.said.push(row); (fake.tables[table] ??= []).push({ said_at: new Date().toISOString(), read_at: null, ...row }); return { data: [{ id: row.id }], error: null }; } }),
            }),
            rpc: async (name: string, a: { p_peer: string; p_kind: string; p_ref: string }) => { if (name === 'myrsi_ally_mark') w.marks.push(`${a.p_kind}:${a.p_ref}`); return { data: true, error: null }; },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});
vi.mock('../lib/db/common.js', async (real) => ({ ...(await real<object>()), moduleSwitchOf: async () => w.on, getSystemRoles: async () => ({ client: { id: CLIENT } }) }));
vi.mock('../lib/db/platformBanList.js', () => ({ platformBanned: async (id: string) => w.banned.includes(id), forgetPlatformBans: () => undefined }));
vi.mock('../lib/myrsiLink/wire.js', async (real) => ({ ...(await real<object>()), linkIsOn: () => w.linked }));
vi.mock('../lib/link/store.js', async (real) => ({ ...(await real<object>()), readSetting: async () => ({ name: w.name }) }));
vi.mock('../lib/myrsiAlly/notices.js', () => ({ tellMessage: async () => {}, settleMessages: async () => {} }));
vi.mock('../lib/link/host.js', async (real) => ({
    ...(await real<object>()),
    bump: async (op: string) => { if (w.broken) throw new Error('away'); w.bumped.push(op); return 2; }, pushToPartners: async (op: string) => { w.pushed.push(op); }, listForAlly: async () => [{ op: OURS, version: 1 + w.bumped.length }],
    planForAlly: async () => (w.plans ? { version: 1, snapshot: { name: 'Run' }, names: [1, 2] } : null), peopleOfAlly: async () => { w.pushed.push('filed'); }, acceptedBy: async () => { w.pushed.push('accepted'); },
}));
import { NotNow } from '../lib/myrsiAlly/kind';
import { takesNow } from '../lib/myrsiAlly/kinds';
import { forgetHanded } from '../lib/myrsiAlly/handed';
import { forgetPasses, mendMinute, myrsiRightsChanged } from '../lib/myrsiAlly/memberGone';
import { SAY_KINDS } from '../lib/myrsiAlly/messages';
import { OP_KINDS } from '../lib/myrsiAlly/ops';
import { waitingMarks, type AllyRow, type Mark } from '../lib/myrsiAlly/store';
import { KEPT_SIZE } from '../lib/link/projection';
import { ORG } from '../lib/link/store';

const CLIENT = 9, MEMBER = 5;
const A = 'a0000000-0000-4000-8000-0000000000a1', THEIRS = 'd0000000-0000-4000-8000-0000000000d1', OURS = 'e0000000-0000-4000-8000-0000000000e1';
const fake = () => w.fake as FakePostgrest;
const ally = (more = {}) => ({ id: A, organization_id: ORG, via: 'myrsi', label: 'Bluewake', status: 'Active', held_why: null, channels: { operations: true }, their_share: { operations: true }, outbound_max_clearance: 0, ...more }) as unknown as AllyRow;
const member = (id: number, more = {}) => ({
    id, organization_id: ORG, name: `Name ${id}`, rsi_handle: `Pilot_${id}`, discord_id: `10000000${id}`, role_id: MEMBER, deleted_at: null, departed_at: null, clearance_reviewed_at: null,
    role: { id: MEMBER, role_permissions: [{ permission: { name: 'operations:view' } }] }, clearance_level: { id: 1, level: 1, name: 'One', description: null }, limiting_markers: [], ...more,
});
const answer = (user_id: number, mirror_op_id = THEIRS) => ({ organization_id: ORG, mirror_op_id, user_id, rsvp_status: 'Accepted', ship_text: null, is_ready: false, updated_at: `2026-01-01T00:00:0${user_id % 10}Z` });
const copy = (plan = {}, more = {}) => ({ id: THEIRS, organization_id: ORG, host_peer_id: A, version: 1, accepted: true, revoked_at: null, wanted_version: 0, snapshot: { [KEPT_SIZE]: 10, name: 'Blue Moon', type: 'Mixed', status: 'Scheduled', clearanceLevel: 0, limitingMarkers: [], ...plan }, ...more });
const mark = (kind: string, ref: string, payload: Record<string, unknown> | null = null): Mark => ({ n: 1, peer_id: A, kind, ref, payload });
const people = async (row = ally()) => { const said = await OP_KINDS.op_people.collect(row, mark('op_people', THEIRS), 1e6); return typeof said === 'string' ? said : said.people.map((p) => p.name); };
const users = () => fake().tables.users;

beforeEach(() => {
    fake().reset();
    forgetHanded(); forgetPasses();
    Object.assign(w, { on: true, marks: [], banned: [], pushed: [], bumped: [], plans: true, said: [], name: 'Lyra Guild', broken: false, linked: true });
    fake().tables = {
        organizations: [{ id: ORG, features: {} }], settings: [], myrsi_ally_state: [{ ticket: null }], alliance_peers: [ally() as never], users: [member(1), member(2), member(3)], member_profiles: [], organization_bans: [], myrsi_ally_marks: [], myrsi_ally_messages: [],
        mirrored_operations: [copy()], mirrored_operation_participation: [answer(1), answer(2)], operation_federated_orgs: [{ id: 1, organization_id: ORG, operation_id: OURS, peer_id: A, accepted: true }],
        operations: [{ id: OURS, organization_id: ORG, owner_id: 1 }], operation_participants: [{ operation_id: OURS, user_id: 2 }],
    };
});

describe('who of ours is named on an operation of theirs', () => {
    it('whoever answered and may read it', async () => { expect(await people()).toEqual(['Pilot_1', 'Pilot_2']); });
    it.each([
        ['left', { departed_at: '2026-01-01' }], ['was deleted', { deleted_at: '2026-01-01' }], ['became a Client', { role_id: CLIENT }],
        ['may not see operations any more', { role: { id: MEMBER, role_permissions: [] } }], ['lost the level', { clearance_level: null }],
    ])('never one who %s', async (_what, more) => {
        fake().tables.mirrored_operations = [copy({ clearanceLevel: 1 })];
        Object.assign(users()[1], more);
        expect(await people()).toEqual(['Pilot_1']);
    });
    it('a marker is known by its code', async () => {
        fake().tables.mirrored_operations = [copy({ limitingMarkers: [{ code: 'NOFORN', name: 'x' }] })];
        users()[0].limiting_markers = [{ marker: { id: 1, code: 'NOFORN' } }];
        users()[1].limiting_markers = [{ marker: { id: 2, code: 'OTHER' } }];
        expect(await people()).toEqual(['Pilot_1']);
    });
    const ban = (more: object) => ({ id: 1, organization_id: ORG, reason: 'x', lifted_at: null, banned_at: '2026-01-01', expires_at: null, user_id: null, discord_id: null, ...more });
    it.each([['the account', { user_id: 2 }], ['the Discord id', { discord_id: '100000002' }]])('nor one banned for good, by %s; a ban with an end takes nobody off', async (_what, who) => {
        fake().tables.organization_bans = [ban(who)];
        expect(await people()).toEqual(['Pilot_1']);
        fake().tables.organization_bans = [ban({ ...who, expires_at: new Date(Date.now() + 1e6).toISOString() })];
        expect(await people()).toEqual(['Pilot_1', 'Pilot_2']);
    });
    it('nor one banned on this server', async () => {
        w.banned = ['100000001'];
        expect(await people()).toEqual(['Pilot_2']);
    });
    it('a new version of their plan may be for others: the list is said again, until it is over', async () => {
        const plan = (version: number, status: string) => OP_KINDS.op.file(ally(), { op: THEIRS, version, snapshot: { name: 'Blue Moon', status } } as never);
        await plan(2, 'Scheduled');
        expect(w.marks).toEqual([`op_people:${THEIRS}`]);
        await plan(3, 'Concluded');
        expect(w.marks).toHaveLength(1);
    });
    it('the bans cannot be read: nothing is said', async () => {
        fake().failOn('organization_bans', 1);
        await expect(people()).rejects.toThrow();
    });
});

describe('a member is gone', () => {
    it('their answers go here, and the list and every plan that names them are said again without them', async () => {
        Object.assign(users()[1], { departed_at: '2026-01-01' });
        await myrsiRightsChanged([2]);
        expect(fake().tables.mirrored_operation_participation.map((a) => a.user_id)).toEqual([1]);
        expect([w.marks, w.bumped, w.pushed]).toEqual([[`op_people:${THEIRS}`], [OURS], [OURS]]);
    });
    it('one who leads an operation of ours too', async () => {
        Object.assign(users()[0], { deleted_at: '2026-01-01' });
        await myrsiRightsChanged([1]);
        expect(w.bumped).toEqual([OURS]);
    });
    it('one whose rights changed and who is still here: the list is said again, and the answer stays', async () => {
        await myrsiRightsChanged([2]);
        expect([w.marks, w.bumped, fake().tables.mirrored_operation_participation.length]).toEqual([[`op_people:${THEIRS}`], [], 2]);
        await myrsiRightsChanged([3]);
        expect(w.marks).toHaveLength(1);
    });
    it('a role was changed for everybody', async () => {
        await myrsiRightsChanged(null);
        expect(w.marks).toEqual([`op_people:${THEIRS}`]);
    });
    it('no answer is missed past the thousandth', async () => {
        const id = (i: number) => `d0000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
        fake().tables.mirrored_operations = Array.from({ length: 1_250 }, (_, i) => copy({}, { id: id(i) }));
        fake().tables.mirrored_operation_participation = Array.from({ length: 1_250 }, (_, i) => answer(2, id(i)));
        Object.assign(users()[1], { departed_at: '2026-01-01' });
        await myrsiRightsChanged([2]);
        expect([new Set(w.marks).size, fake().tables.mirrored_operation_participation.length]).toEqual([1_250, 0]);
    });
    it('one pass at a time: what comes while it runs is the next, together', async () => {
        const first = myrsiRightsChanged([1]);
        await Promise.resolve();
        const [second, third] = [myrsiRightsChanged([2]), myrsiRightsChanged([3])];
        expect(third).toBe(second);
        await Promise.all([first, second]);
        expect(fake().calls.filter((c) => c.table === 'alliance_peers')).toHaveLength(2);
    });
    it('never throws into the write it follows', async () => {
        fake().failOn('alliance_peers', 1);
        await expect(myrsiRightsChanged([2])).resolves.toBeUndefined();
        expect(w.marks).toEqual([]);
        // One operation that cannot be sent again leaves the answers done
        Object.assign(users()[1], { departed_at: '2026-01-01' });
        w.broken = true;
        await expect(myrsiRightsChanged([2])).resolves.toBeUndefined();
        expect(w.marks).toEqual([`op_people:${THEIRS}`]);
    });
    it('a server that is not connected reads nothing', async () => {
        w.linked = false;
        await myrsiRightsChanged([2]);
        await mendMinute();
        expect(fake().calls).toEqual([]);
    });
});

describe('a member may not read an operation of ours any more', () => {
    const needs = (more: object) => { fake().tables.operations = [{ id: OURS, organization_id: ORG, owner_id: 1, status: 'Scheduled', type: 'Mixed', is_special: false, clearance_level: 0, limiting_markers: [], ...more }]; };
    const lose = { clearance_level: null };
    it.each([['the level', { clearance_level: 1 }, lose], ['a marker', { limiting_markers: [{ marker_id: 7 }] }, {}], ['operations altogether', {}, { role: { id: MEMBER, role_permissions: [] } }]])('%s: the plan goes again without them', async (_what, op, more) => {
        needs(op);
        Object.assign(users()[1], more);
        await myrsiRightsChanged([2]);
        expect([w.bumped, w.pushed]).toEqual([[OURS], [OURS]]);
        // On the roster here they stay, and so does their answer to an operation of an ally
        expect(fake().tables.operation_participants).toHaveLength(1);
        expect(fake().tables.mirrored_operation_participation).toHaveLength(2);
    });
    it('a role changed for everybody, and the hourly pass: each plan goes once', async () => {
        needs({ clearance_level: 1 });
        await mendMinute(0);
        expect(w.bumped).toEqual([]);
        Object.assign(users()[1], lose);
        await myrsiRightsChanged(null);
        expect(w.bumped).toEqual([OURS]);
        await mendMinute(3_600_000);
        await myrsiRightsChanged(null);
        expect(w.bumped).toEqual([OURS]);
    });
    it('many at once are looked for in the whole roster', async () => {
        needs({ clearance_level: 1 });
        Object.assign(users()[1], lose);
        await myrsiRightsChanged(Array.from({ length: 101 }, (_, i) => i + 2));
        expect(w.bumped).toEqual([OURS]);
        expect(fake().calls.filter((c) => c.table === 'operation_participants').every((c) => !c.filters.some(([op, col]) => op === 'in' && col === 'user_id'))).toBe(true);
    });
    it('one who cannot be judged changes nothing until they can be', async () => {
        needs({ clearance_level: 1 });
        Object.assign(users()[1], lose);
        fake().failOn('office_grant_policy', 1);
        await myrsiRightsChanged([2]);
        expect(w.bumped).toEqual([]);
        await mendMinute(0);
        expect(w.bumped).toEqual([OURS]);
    });
});

describe('every hour', () => {
    const HOUR = 3_600_000;
    it('finds one who is gone and whom no write told of', async () => {
        await mendMinute(0);
        expect([w.marks, w.bumped]).toEqual([[`op_people:${THEIRS}`, 'ops:'], []]);
        await OP_KINDS.op.collect(ally(), mark('op', OURS), 1e6);
        await OP_KINDS.ops.collect(ally(), mark('ops', ''), 1e6);
        w.marks = [];
        // Taken off the roster and deleted by hand
        fake().tables.operation_participants = [];
        fake().tables.users = users().filter((u) => u.id !== 2);
        await mendMinute(HOUR - 1);
        expect([w.marks, w.bumped]).toEqual([[], []]);
        await mendMinute(HOUR);
        expect([w.marks, w.bumped]).toEqual([[`op_people:${THEIRS}`, 'ops:'], [OURS]]);
        await mendMinute(2 * HOUR);
        expect(w.bumped).toEqual([OURS]);
    });
    it('after a restart the roster says who may be named there', async () => {
        Object.assign(users()[1], { departed_at: '2026-01-01' });
        w.broken = true;
        await mendMinute(0);
        w.broken = false;
        await mendMinute(HOUR);
        await mendMinute(2 * HOUR);
        expect(w.bumped).toEqual([OURS]);
    });
    it('a list they have as it is goes to nobody, and one that is over takes no names', async () => {
        await OP_KINDS.ops.collect(ally(), mark('ops', ''), 1e6);
        fake().tables.mirrored_operations = [copy({ status: 'Concluded' })];
        await mendMinute(0);
        expect(w.marks).toEqual([]);
    });
});

describe('while something is switched off', () => {
    const waiting = async (row: AllyRow) => [await OP_KINDS.op_answer.collect(row, mark('op_answer', THEIRS, { yes: true }), 1e6), await people(row), await OP_KINDS.op.collect(row, mark('op', OURS), 1e6)];
    const passes = [{ op: THEIRS, yes: true }, ['Pilot_1', 'Pilot_2'], { op: OURS, version: 1, snapshot: { name: 'Run' } }];
    const off = ['off', 'off', 'off'];
    it.each([['ours', { channels: { operations: false } }], ['theirs', { their_share: { operations: false } }], ['theirs, not heard yet', { their_share: null }]])('%s: answers, names and plans wait', async (_what, more) => {
        expect(await waiting(ally())).toEqual(passes);
        expect(await waiting(ally(more))).toEqual(off);
    });
    it.each([['off', false], ['unreadable', null]])('the module %s: they wait, and theirs stay with them', async (_what, on) => {
        w.on = on;
        expect(await waiting(ally())).toEqual(off);
        expect(await takesNow()).not.toEqual(expect.arrayContaining(['op_people']));
        expect((await takesNow()).filter((k) => /^ops?(_|$)/.test(k))).toEqual([]);
        // They are told that nothing of ours is there, but only when it is certain
        expect(await OP_KINDS.ops.collect(ally(), mark('ops', ''), 1e6)).toEqual(on === false ? { ops: [] } : 'off');
        w.on = true;
        expect(await waiting(ally())).toEqual(passes);
        expect(await takesNow()).toEqual(expect.arrayContaining(['ops', 'op', 'op_answer', 'op_people', 'say']));
    });
    it('the list of ours follows the module within the minute', async () => {
        await OP_KINDS.ops.collect(ally(), mark('ops', ''), 1e6);
        await mendMinute(0);
        w.marks = [];
        w.on = false; await mendMinute(60_000);
        expect(w.marks).toEqual(['ops:']);
        await OP_KINDS.ops.collect(ally(), mark('ops', ''), 1e6);
        w.on = null; await mendMinute(120_000);
        w.on = true; await mendMinute(180_000);
        expect(w.marks.filter((m) => m === 'ops:')).toHaveLength(2);
    });
    it('their answer and their people are not taken, and not refused for good', async () => {
        const says = async (row: AllyRow) => {
            await OP_KINDS.op_answer.file(row, { op: OURS, yes: true } as never);
            await OP_KINDS.op_people.file(row, { op: OURS, people: [] } as never);
        };
        await expect(says(ally({ channels: { operations: false } }))).rejects.toBeInstanceOf(NotNow);
        w.on = false;
        await expect(says(ally())).rejects.toBeInstanceOf(NotNow);
        expect(w.pushed).toEqual([]);
        w.on = true;
        await says(ally());
        expect(w.pushed).toEqual(['accepted', 'filed']);
    });
    it('what has waited for long holds up nothing behind it', async () => {
        fake().tables.myrsi_ally_marks = Array.from({ length: 1_100 }, (_, i) => ({ n: i + 1, organization_id: ORG, peer_id: A, kind: i < 1_099 ? 'op_people' : 'say', ref: String(i), payload: null }));
        expect((await waitingMarks()).at(-1)?.kind).toBe('say');
    });
});

describe('a message', () => {
    it('goes out under the name of the org, and no member is in it', async () => {
        fake().tables.myrsi_ally_messages = [{ peer_id: A, id: OURS, organization_id: ORG, ours: true, by_name: 'Pilot_1', user_id: 1, body: 'Hello', said_at: '2026-01-01T00:00:00Z' }];
        const said = () => SAY_KINDS.say.collect(ally(), mark('say', OURS), 1e6);
        expect(await said()).toEqual({ id: OURS, by: 'Lyra Guild', text: 'Hello', at: Date.parse('2026-01-01T00:00:00Z') });
        w.name = '';
        expect(await said()).toMatchObject({ by: 'Self-hosted org' });
        expect(JSON.stringify(await said())).not.toContain('Pilot');
    });
    const says = (i: number, at = 0) => SAY_KINDS.say.file(ally(), { id: `m${i}`, by: 'Bluewake', text: 'Hi', at } as never);
    it('is dated by its arrival, so that thirty days hold two hundred for each whatever they say of the time', async () => {
        const days = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
        fake().tables.myrsi_ally_messages = Array.from({ length: 6_097 }, (_, i) => ({ peer_id: A, id: `old${i}`, organization_id: ORG, ours: false, said_at: days(i < 100 ? 31 : 29) }));
        for (let i = 0; i < 8; i += 1) await says(i, i % 2 ? 0 : 9e14);
        expect(w.said).toHaveLength(3);
        expect(w.said.every((m) => !('said_at' in m) && m.by_name === 'Bluewake')).toBe(true);
    });
    it('days of them come at once after this server was away, and none is lost', async () => {
        for (let i = 0; i < 300; i += 1) await says(i);
        expect(w.said).toHaveLength(300);
    });
});
