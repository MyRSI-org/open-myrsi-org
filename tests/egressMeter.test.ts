import { describe, it, expect, beforeEach } from 'vitest';
import { gzipSync } from 'node:zlib';
import { makeFakePostgrest, jsonPathOf, jsonbText, type FakePostgrest } from './helpers/fakePostgrest';
import { meterOf, bodyOf, HEADER_BYTES_PER_CALL } from './helpers/egressMeter';

// =============================================================================
// The egress meter and what it stands on.
//
// Wave 6 measures each batch as "reads N bytes, was M" on fakePostgrest, so the fake must answer what PostgREST answers:
// a JSON path in a select (`alias:col->a->>b`) the way Postgres evaluates it over a jsonb column and named the way PostgREST
// names it, an embed projected to its own select, and a write's `.select(...)` to its columns. Everything new is opt-in:
// with `project` off a row comes back whole as before, and with `projectEmbeds` off an embed and a write's rows do too.
// =============================================================================

type Row = Record<string, unknown>;

let fake: FakePostgrest;
const from = (table: string) => fake.supabase.from(table) as any;

beforeEach(() => {
    fake = makeFakePostgrest();
});

// -----------------------------------------------------------------------------
// JSON paths: Postgres's own answers.
//
// Every expected value below is what Postgres answered (PGlite 0.6.3, PostgreSQL 19.0, 17 Dec 2026) for
// `select ($1::jsonb)<the SQL path in the comment>` with the value bound as jsonb: for a `->` path the jsonb printed and
// parsed back (what PostgREST puts in its JSON answer), for a `->>` path the text, and null for SQL NULL. Every JSON column
// the code selects a path from is jsonb (settings.value, organizations.features, *.details, *.envelope, *.metadata).
// The fake is asked the same path in PostgREST's spelling (an operand of digits is an index, `->"0"` a quoted key).
// -----------------------------------------------------------------------------

const OBJ = JSON.parse('{"a":{"b":"x","n":5,"t":true,"z":null,"o":{"bb":1,"a":[1,2]},"arr":[{"k":"v0"},{"k":"v1"}]}}');
const STR = 'plain';
const NUM = 42;
const BOOL = false;
/** A JSON null (and, below, a SQL NULL column): the fake holds both as null, and Postgres answers every path over them null. */
const JNULL = null;
const ARR = JSON.parse('[{"a":1},{"a":2}]');
const EMPTY = {};
const SQLNULL = null;
const NESTED_STR = { a: 'not-an-object' };
const NESTED_ARR = { a: [1, 2, 3] };
const KEY0 = { 0: 'zero' };
const UNICODE = JSON.parse('{"u":"caf\\u00e9 \\"q\\"","k":{"\\u00e9":1,"z":2,"ab":3,"Z":4}}');
/** A Discord channel id written by hand as a number: `->` keeps it a number, so a `typeof === 'string'` test still refuses it. */
const CHANNEL_NUM = { commsLogChannelId: 123456789012345 };

const POSTGRES_ANSWERS: Array<[unknown, string, unknown]> = [
    // Well-formed paths.
    [OBJ, '->a->>b', 'x'], // v->'a'->>'b'
    [OBJ, '->a->b', 'x'], // v->'a'->'b'
    [OBJ, '->a->>n', '5'], // v->'a'->>'n'
    [OBJ, '->a->n', 5], // v->'a'->'n'
    [OBJ, '->a->>t', 'true'], // v->'a'->>'t'
    [OBJ, '->a->t', true], // v->'a'->'t'
    [OBJ, '->a->z', null], // v->'a'->'z' (a JSON null)
    [OBJ, '->a->>z', null], // v->'a'->>'z' (SQL NULL)
    [OBJ, '->a->o', { a: [1, 2], bb: 1 }], // v->'a'->'o'
    [OBJ, '->a->>o', '{"a": [1, 2], "bb": 1}'], // v->'a'->>'o' (jsonb's print: keys shorter first, ", " and ": ")
    [OBJ, '->a->arr->0->>k', 'v0'], // v->'a'->'arr'->(0)->>'k'
    [OBJ, '->a->arr->-1->>k', 'v1'], // v->'a'->'arr'->(-1)->>'k'
    [OBJ, '->a->arr->1', { k: 'v1' }], // v->'a'->'arr'->(1)
    [KEY0, '->"0"', 'zero'], // v->'0'
    [UNICODE, '->>u', 'café "q"'], // v->>'u'
    [UNICODE, '->u', 'café "q"'], // v->'u'
    [UNICODE, '->>k', '{"Z": 4, "z": 2, "ab": 3, "é": 1}'], // v->>'k' (key order by byte length, then bytes)
    [CHANNEL_NUM, '->commsLogChannelId', 123456789012345], // v->'commsLogChannelId'
    [CHANNEL_NUM, '->>commsLogChannelId', '123456789012345'], // v->>'commsLogChannelId'
    // Malformed values and paths that do not fit them: null, never an error.
    [OBJ, '->a->missing', null], // v->'a'->'missing'
    [OBJ, '->a->>missing', null], // v->'a'->>'missing'
    [OBJ, '->a->arr->5', null], // v->'a'->'arr'->(5)
    [OBJ, '->a->arr->-3', null], // v->'a'->'arr'->(-3)
    [OBJ, '->0', null], // v->(0) (an index over an object)
    [OBJ, '->a->b->c', null], // v->'a'->'b'->'c' (a key over a string)
    [OBJ, '->a->arr->k', null], // v->'a'->'arr'->'k' (a key over an array)
    [KEY0, '->0', null], // v->(0) (an index is never a key, even "0")
    [STR, '->a', null], // v->'a'
    [STR, '->>a', null], // v->>'a'
    [STR, '->0', 'plain'], // v->(0) (jsonb: a scalar is itself at 0 and -1)
    [STR, '->-1', 'plain'], // v->(-1)
    [STR, '->>0', 'plain'], // v->>(0)
    [STR, '->1', null], // v->(1)
    [NUM, '->a', null], // v->'a'
    [NUM, '->>0', '42'], // v->>(0)
    [BOOL, '->a', null], // v->'a'
    [BOOL, '->>0', 'false'], // v->>(0)
    [JNULL, '->a', null], // v->'a'
    [JNULL, '->0', null], // v->(0) (jsonb 'null', answered as null)
    [JNULL, '->>0', null], // v->>(0)
    [ARR, '->a', null], // v->'a'
    [ARR, '->0', { a: 1 }], // v->(0)
    [ARR, '->>0', '{"a": 1}'], // v->>(0)
    [ARR, '->-1->>a', '2'], // v->(-1)->>'a'
    [ARR, '->2', null], // v->(2)
    [EMPTY, '->a', null], // v->'a'
    [EMPTY, '->>a', null], // v->>'a'
    [SQLNULL, '->a', null], // v->'a'
    [SQLNULL, '->>a', null], // v->>'a'
    [SQLNULL, '->0', null], // v->(0)
    [NESTED_STR, '->a->b', null], // v->'a'->'b'
    [NESTED_STR, '->a->>b', null], // v->'a'->>'b'
    [NESTED_STR, '->a->0', 'not-an-object'], // v->'a'->(0)
    [NESTED_STR, '->>a', 'not-an-object'], // v->>'a'
    [NESTED_ARR, '->a->b', null], // v->'a'->'b'
    [NESTED_ARR, '->a->0', 1], // v->'a'->(0)
    [NESTED_ARR, '->a->>0', '1'], // v->'a'->>(0)
    [NESTED_ARR, '->>a', '[1, 2, 3]'], // v->>'a'
    [CHANNEL_NUM, '->channel', null], // v->'channel'
];

describe('fakePostgrest: a JSON path answers what Postgres answers over jsonb', () => {
    it.each(POSTGRES_ANSWERS.map(([value, path, expected], i) => ({ i, value, path, expected })))('case $i: v$path', async ({ value, path, expected }) => {
        fake.tables.t = [{ id: 1, v: value }];
        fake.project = true;
        const { data, error } = await from('t').select(`id, x:v${path}`);
        expect(error).toBeNull();
        expect(data).toEqual([{ id: 1, x: expected }]);
        // The key is there, null or not: PostgREST answers every selected item.
        expect(Object.keys(data[0])).toEqual(['id', 'x']);
    });

    it('a `->` answer keeps its JSON type and a `->>` answer is always text or null', async () => {
        fake.tables.t = [{ id: 1, v: { n: 5, t: true, o: { p: 1 }, s: 'x', z: null } }];
        fake.project = true;
        const { data } = await from('t').select('kept_n:v->n, kept_t:v->t, kept_o:v->o, text_n:v->>n, text_t:v->>t, text_o:v->>o, text_s:v->>s, text_z:v->>z');
        expect(data[0]).toEqual({ kept_n: 5, kept_t: true, kept_o: { p: 1 }, text_n: '5', text_t: 'true', text_o: '{"p": 1}', text_s: 'x', text_z: null });
    });

    it('jsonb prints its empty object and array as {} and []', () => {
        // Postgres: '{}'::jsonb::text = '{}', '[]'::jsonb::text = '[]'.
        expect(jsonbText({})).toBe('{}');
        expect(jsonbText([])).toBe('[]');
    });
});

// -----------------------------------------------------------------------------
// JSON paths: PostgREST's names and syntax.
//
// PostgREST (docs, "JSON Columns"; its pgFmtAs) names an unaliased path after the path's last KEY: `json_data->>blood_type`
// answers `blood_type`, `json_data->phones->0->>number` answers `number`, and a path whose operands are all indexes
// answers the column's own name (`data->3` answers `data`). An alias wins. An operand of digits (with an optional `-`) is an
// array index; `->>` answers text, so nothing can follow it.
// -----------------------------------------------------------------------------

describe('fakePostgrest: a JSON path is named and parsed as PostgREST does', () => {
    it.each([
        ['v->>blood_type', 'blood_type'],
        ['v->phones->0->>number', 'number'],
        ['v->3', 'v'],
        ['v->a->arr->1', 'arr'],
        ['v->a->>2', 'a'],
        ['x:v->a->>b', 'x'],
        ['channel:value->commsLogChannelId', 'channel'],
        ['v->"two words"', 'two words'],
        ['v->my-key', 'my-key'],
    ])('%s answers under %s', (item, name) => {
        expect(jsonPathOf(item).name).toBe(name);
    });

    it('parses indexes, negative indexes, keys of digits and letters, and quoted keys', () => {
        expect(jsonPathOf('alias:col->a->-1->0->"0"->1a->>b').steps).toEqual([
            { arrow: '->', key: 'a' },
            { arrow: '->', index: -1 },
            { arrow: '->', index: 0 },
            { arrow: '->', key: '0' },
            { arrow: '->', key: '1a' },
            { arrow: '->>', key: 'b' },
        ]);
        expect(jsonPathOf('alias:col->a').column).toBe('col');
    });

    it('refuses what PostgREST or Postgres would refuse, and the cast it does not model', () => {
        expect(() => jsonPathOf('v->>a->b')).toThrow(/->> may only end/);
        expect(() => jsonPathOf('v->a::text')).toThrow(/cast/);
        expect(() => jsonPathOf('v->"open')).toThrow(/unclosed/);
    });

    it('a path over a column the row does not hold is left out, as a missing plain column is', async () => {
        fake.tables.t = [{ id: 1 }];
        fake.project = true;
        const { data } = await from('t').select('id, x:v->a, w');
        expect(data).toEqual([{ id: 1 }]);
    });

    it('with `project` off a row still comes back whole, and each JSON path the select names answers beside it', async () => {
        fake.tables.t = [{ id: 1, v: { a: 1, b: 2 } }];
        const { data } = await from('t').select('id, x:v->a');
        expect(data).toEqual([{ id: 1, v: { a: 1, b: 2 }, x: 1 }]);
        const { data: plain } = await from('t').select('id');
        expect(plain).toEqual([{ id: 1, v: { a: 1, b: 2 } }]);
    });
});

// -----------------------------------------------------------------------------
// Embeds and writes: `projectEmbeds`.
// -----------------------------------------------------------------------------

describe('fakePostgrest: projectEmbeds projects an embed to its own select, and a write to its columns', () => {
    const seed = () => {
        fake.tables.ops = [{
            id: 1, title: 'Op', secret: 's',
            unit: { id: 9, name: 'Unit', motto: 'long words', parent: { id: 8, name: 'Wing', notes: 'n' } },
            seats: [{ id: 1, user_id: 5, note: 'a' }, { id: 2, user_id: 6, note: 'b' }],
            lead: null,
        }];
        fake.project = true;
    };
    const SELECT = 'id, title, unit:units!fk(id, name, parent:units(name)), seats:op_seats(id, uid:user_id), lead:users(id)';

    it('off (the default), an embed comes back whole as seeded', async () => {
        seed();
        const { data } = await from('ops').select(SELECT);
        expect(data[0].unit).toEqual(fake.tables.ops[0].unit);
        expect(data[0].seats).toEqual(fake.tables.ops[0].seats);
        expect(data[0]).not.toHaveProperty('secret');
    });

    it('on, each embed answers its own select, nested ones too, and a null to-one stays null', async () => {
        seed();
        fake.projectEmbeds = true;
        const { data } = await from('ops').select(SELECT);
        expect(data).toEqual([{
            id: 1, title: 'Op',
            unit: { id: 9, name: 'Unit', parent: { name: 'Wing' } },
            seats: [{ id: 1, uid: 5 }, { id: 2, uid: 6 }],
            lead: null,
        }]);
    });

    it('on, a JSON path inside an embed answers as at the top', async () => {
        fake.tables.users = [{ id: 1, role: { id: 2, config: { colour: 'red', grants: ['a'] } } }];
        fake.project = true;
        fake.projectEmbeds = true;
        const { data } = await from('users').select('id, role:roles(id, colour:config->>colour)');
        expect(data).toEqual([{ id: 1, role: { id: 2, colour: 'red' } }]);
    });

    it('on, an embed the fake builds from its child table is projected once (an alias inside it survives)', async () => {
        fake.tables.ops = [{ id: 1, title: 'Op' }];
        fake.tables.op_seats = [{ id: 1, op_id: 1, user_id: 5, note: 'a' }, { id: 2, op_id: 1, user_id: 6, note: 'b' }];
        fake.children.ops = 'op_id';
        fake.project = true;
        const off = await from('ops').select('id, seats:op_seats(id, uid:user_id)');
        fake.projectEmbeds = true;
        const on = await from('ops').select('id, seats:op_seats(id, uid:user_id)');
        expect(on.data).toEqual(off.data);
        expect(on.data).toEqual([{ id: 1, seats: [{ id: 1, uid: 5 }, { id: 2, uid: 6 }] }]);
    });

    it("on, a write's `.select(...)` answers only its columns; off, the whole row (as before)", async () => {
        fake.tables.t = [{ id: 1, a: 'x', b: 'y' }];
        fake.project = true;
        const off = await from('t').update({ a: 'z' }).eq('id', 1).select('id');
        expect(off.data).toEqual([{ id: 1, a: 'z', b: 'y' }]);
        fake.projectEmbeds = true;
        const on = await from('t').update({ a: 'w' }).eq('id', 1).select('id');
        expect(on.data).toEqual([{ id: 1 }]);
        const all = await from('t').delete().eq('id', 1).select();
        expect(all.data).toEqual([{ id: 1, a: 'w', b: 'y' }]);
    });

    it('on, `*` (top level or in an embed) answers every column, as the server does', async () => {
        seed();
        fake.projectEmbeds = true;
        const { data } = await from('ops').select('*, unit:units(*)');
        expect(data).toEqual(fake.tables.ops);
    });

    it('reset() turns projectEmbeds off again', () => {
        fake.projectEmbeds = true;
        fake.reset();
        expect(fake.projectEmbeds).toBe(false);
    });
});

// -----------------------------------------------------------------------------
// Filters on a JSON path, in the meter's mode.
//
// A reader that filters on a JSON path (`.eq('value->>enabled', 'true')`) must get Postgres's rows in the meter's mode, or a
// "same answer" proof could compare two empty answers. Every expected id list below is what Postgres answered (PGlite
// 0.6.3) for the WHERE clause in the comment over the same eleven jsonb values. Off the meter's mode the fake behaves as
// before (it reads a key named after the literal path and matches nothing), so no existing test moves.
// -----------------------------------------------------------------------------

describe('fakePostgrest: in the meter\'s mode a filter on a ->> path answers what Postgres answers', () => {
    const seedValues = () => {
        fake.tables.t = [
            { id: 1, v: { a: { enabled: true } } }, { id: 2, v: { a: { enabled: 'true' } } }, { id: 3, v: { a: { enabled: false } } },
            { id: 4, v: { a: {} } }, { id: 5, v: null }, { id: 6, v: { a: { enabled: null } } }, { id: 7, v: 'str' },
            { id: 8, v: [{ enabled: true }] }, { id: 9, v: { a: 'enabled' } }, { id: 10, v: { a: { enabled: 10 } } }, { id: 11, v: { a: { enabled: 9 } } },
        ];
        fake.project = true;
        fake.projectEmbeds = true;
    };
    const ids = async (q: any) => ((await q).data as Row[]).map((r) => r.id);
    const P = 'v->a->>enabled';

    it.each([
        ['eq', (q: any) => q.eq(P, 'true'), [1, 2]], // v->'a'->>'enabled' = 'true'
        ['is null', (q: any) => q.is(P, null), [4, 5, 6, 7, 8, 9]], // ... is null
        ['neq', (q: any) => q.neq(P, 'false'), [1, 2, 10, 11]], // ... <> 'false'
        ['in', (q: any) => q.in(P, ['false', 10]), [3, 10]], // ... in ('false', '10')
        ['gt (text)', (q: any) => q.gt(P, '1'), [1, 2, 3, 10, 11]], // ... > '1'
        ['like', (q: any) => q.like(P, 't%'), [1, 2]], // ... like 't%'
        ['ilike', (q: any) => q.ilike(P, 'T%'), [1, 2]], // ... ilike 'T%'
        ['not is null', (q: any) => q.not(P, 'is', null), [1, 2, 3, 10, 11]], // ... is not null
        ['not in', (q: any) => q.not(P, 'in', '(true,false)'), [10, 11]], // ... not in ('true', 'false')
    ])('%s', async (_name, filter, expected) => {
        seedValues();
        expect(await ids(filter(from('t').select('id').order('id')))).toEqual(expected);
    });

    it('an `or` tree on a ->> path (with `logic`), as the alliances switch filters', async () => {
        seedValues();
        fake.logic = true;
        // (v->'a'->>'enabled' is null or v->'a'->>'enabled' <> 'false')
        expect(await ids(from('t').select('id').or(`${P}.is.null,${P}.neq.false`).order('id'))).toEqual([1, 2, 4, 5, 6, 7, 8, 9, 10, 11]);
    });

    it('refuses what it cannot answer as Postgres would: a -> path, an `is` other than null, an order on a path', () => {
        seedValues();
        expect(() => from('t').select('id').is('v->a', null)).toThrow(/->> /);
        expect(() => from('t').select('id').is(P, true)).toThrow(/not modelled/);
        expect(() => from('t').select('id').contains(P, 'x')).toThrow(/not modelled/);
        expect(() => from('t').select('id').order(P)).toThrow(/order on a JSON path/);
    });

    it('off the meter\'s mode a JSON path filter behaves as before: it matches nothing', async () => {
        seedValues();
        fake.projectEmbeds = false;
        expect(await ids(from('t').select('id').eq(P, 'true'))).toEqual([]);
        expect(() => from('t').select('id').order(P)).not.toThrow();
    });
});

// -----------------------------------------------------------------------------
// The meter.
// -----------------------------------------------------------------------------

const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v));
const gz = (v: unknown) => gzipSync(JSON.stringify(v)).length;

describe('egressMeter: the bytes the database sends back', () => {
    beforeEach(() => {
        fake.tables.users = [
            { id: 1, name: 'Ana', bio: 'é'.repeat(50), org: 'o' },
            { id: 2, name: 'Ben', bio: 'b'.repeat(50), org: 'o' },
        ];
        fake.tables.settings = [{ key: 'k', value: { a: 1, secret: 'x'.repeat(200) }, org: 'o' }];
        fake.project = true;
        fake.projectEmbeds = true;
    });

    it('a read adds its rows as JSON, in bytes (not characters), and their gzip', async () => {
        const { data } = await from('users').select('id, name, bio');
        const m = meterOf(fake);
        expect(m.tables.users).toEqual({ calls: 1, body: bytes(data), gzip: gz(data) });
        expect(m.tables.users.body).toBeGreaterThan(JSON.stringify(data).length); // é is two bytes
        expect(m.total).toEqual(m.tables.users);
    });

    it('a narrower select reads fewer bytes, and a JSON path fewer still', async () => {
        await from('settings').select('key, value');
        const whole = meterOf(fake).total.body;
        const mark = fake.calls.length;
        const { data } = await from('settings').select('key, a:value->a');
        expect(data).toEqual([{ key: 'k', a: 1 }]);
        const one = meterOf(fake, { from: mark });
        expect(one.total.body).toBe(bytes([{ key: 'k', a: 1 }]));
        expect(one.total.body).toBeLessThan(whole);
    });

    it('a head count and a write without `.select()` add no body; each still counts as a response with headers', async () => {
        await from('users').select('id', { count: 'exact', head: true }).eq('org', 'o');
        await from('users').update({ name: 'Al' }).eq('id', 1);
        await from('users').delete().eq('id', 2);
        const m = meterOf(fake);
        expect(m.total).toEqual({ calls: 3, body: 0, gzip: 0 });
        expect(m.headers).toBe(3 * HEADER_BYTES_PER_CALL);
    });

    it('a write with `.select(...)` adds the rows it answered', async () => {
        await from('users').update({ name: 'Al' }).eq('id', 1).select('id, name');
        expect(meterOf(fake).total.body).toBe(bytes([{ id: 1, name: 'Al' }]));
    });

    it('a `.single()` answer is one object; a `.maybeSingle()` answer is still an array on the wire', async () => {
        await from('users').select('id').eq('id', 1).single();
        const single = meterOf(fake);
        expect(single.total.body).toBe(bytes({ id: 1 }));
        const mark = fake.calls.length;
        await from('users').select('id').eq('id', 1).maybeSingle();
        expect(meterOf(fake, { from: mark }).total.body).toBe(bytes([{ id: 1 }]));
    });

    it('a failed read adds no body', async () => {
        fake.failOn('users', 1);
        const { error } = await from('users').select('id, name');
        expect(error).not.toBeNull();
        expect(meterOf(fake).total).toEqual({ calls: 1, body: 0, gzip: 0 });
    });

    it('splits by table, sums the total, and keeps headers out of the body', async () => {
        const u = await from('users').select('id, name');
        const s = await from('settings').select('key');
        const m = meterOf(fake);
        expect(m.tables.users.body).toBe(bytes(u.data));
        expect(m.tables.settings.body).toBe(bytes(s.data));
        expect(m.total.body).toBe(bytes(u.data) + bytes(s.data));
        expect(m.total.gzip).toBe(gz(u.data) + gz(s.data));
        expect(m.total.calls).toBe(2);
        expect(m.headers).toBe(2 * HEADER_BYTES_PER_CALL);
    });

    it('measures what was answered: with projection off the whole row counts', async () => {
        fake.project = false;
        await from('users').select('id');
        expect(meterOf(fake).total.body).toBe(bytes(fake.tables.users));
    });

    it('bodyOf: null when a call answered nothing', () => {
        expect(bodyOf({})).toBeNull();
        expect(bodyOf({ rows: [], object: true })).toBeNull();
        expect(bodyOf({ rows: [] })).toBe('[]');
        expect(bodyOf({ rows: [{ a: 1 } as Row], object: true })).toBe('{"a":1}');
    });
});
