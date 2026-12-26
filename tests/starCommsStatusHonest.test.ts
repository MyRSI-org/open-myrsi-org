// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// starcomms:status and starcomms:roster say when they cannot tell.
//
// Both used to THROW on any shard failure: "Star Comms request failed (503).", "Shard request timed
// out.", even our SSRF guard's "host resolves to a private/reserved address" reached a manager
// verbatim (plain Errors pass isOpaqueServerError), and the panel blanked. A settings read that failed
// read as "not configured". A net whose count the shard left out read as 0.
//
// Now each answers `{ configured: false }` | `live` + `asOf` | `unavailable` + a reason code + `checkedAt`,
// with the real readCarrierConfig over tests/fixtures/carrierDb.ts and a fake shard behind
// safeShardFetch (the real SSRF string guard still runs first).
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, { status: number; body: string } | Error>,
    fetches: [] as Array<{ url: string; timeoutMs: number | undefined; auth: string | undefined; maxBytes?: number }>,
    hold: null as null | Promise<void>,
    logs: [] as Array<{ level: string; msg: string; fields: Record<string, unknown> }>,
    secretBody: '<<<SHARD INTERNAL BODY scok_live_key>>>',
}));

vi.mock('../lib/supabaseServer.js', async () => {
    const { carrierDb } = await import('./fixtures/carrierDb');
    return {
        supabase: { from: (t: string) => carrierDb.from(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

vi.mock('../lib/log.js', () => {
    const mk = (ctx: Record<string, unknown>): unknown => ({
        debug: (msg: string, fields?: Record<string, unknown>) => h.logs.push({ level: 'debug', msg, fields: { ...ctx, ...fields } }),
        info: (msg: string, fields?: Record<string, unknown>) => h.logs.push({ level: 'info', msg, fields: { ...ctx, ...fields } }),
        warn: (msg: string, fields?: Record<string, unknown>) => h.logs.push({ level: 'warn', msg, fields: { ...ctx, ...fields } }),
        error: (msg: string, fields?: Record<string, unknown>) => h.logs.push({ level: 'error', msg, fields: { ...ctx, ...fields } }),
        child: (more: Record<string, unknown>) => mk({ ...ctx, ...more }),
    });
    return { log: mk({}), refreshLogLevel: () => undefined };
});

vi.mock('../lib/ssrfGuard.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/ssrfGuard')>();
    return {
        ...real,
        safeShardFetch: async (url: string, opts: { headers?: Record<string, string>; timeoutMs?: number; allowAnyHttpsPort?: boolean; maxBytes?: number }) => {
            real.assertPublicShardUrl(url, { allowAnyHttpsPort: opts.allowAnyHttpsPort });
            h.fetches.push({ url, timeoutMs: opts.timeoutMs, auth: opts.headers?.Authorization, maxBytes: opts.maxBytes });
            if (h.hold) await h.hold;
            const endpoint = url.split('/').pop() ?? '';
            const answer = h.answers[endpoint];
            if (answer instanceof Error) throw answer;
            return answer ?? { status: 404, body: h.secretBody };
        },
    };
});

import { carrierDb, DB_SECRET_TEXT } from './fixtures/carrierDb';
import {
    getStarCommsStatus, getStarCommsRoster, setStarCommsOperation, MAX_ROSTER_OPERATORS, STARCOMMS_READ_TIMEOUT_MS,
    STARCOMMS_READ_MAX_BYTES, STARCOMMS_JSON_ELEMENTS_MAX, STARCOMMS_JSON_DEPTH_MAX,
} from '../lib/starcomms';
import { vetAndShapeAddresses } from '../lib/ssrfGuard';
import { encryptSecret } from '../lib/crypto';
import type { StarCommsRosterRead, StarCommsStatusRead } from '../types';

const ORG = 'aaaaaaaa-0000-4000-8000-00000000000a';
const OTHER = 'bbbbbbbb-0000-4000-8000-00000000000b';
const SECRET_BODY = h.secretBody;
const GOOD = { baseUrl: 'https://shard.example.org', apiKey: 'scok_test_key' };
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function seedConfig(value: unknown): void {
    carrierDb.tables.settings = [{ organization_id: ORG, key: 'starCommsConfig', value }];
}

const STATUS_OK = { status: 200, body: JSON.stringify({ operation: { open: true }, nets: [{ netUid: 'n1', name: 'Alpha', occupancy: 2 }] }) };
const ROSTER_OK = { status: 200, body: JSON.stringify({ operators: [{ displayName: 'Ghost', userId: '100000000000000001', nets: ['n1'], transmitting: false }] }) };

beforeEach(() => {
    carrierDb.reset();
    h.answers = {};
    h.fetches = [];
    h.logs = [];
    h.hold = null;
});

type Read = StarCommsStatusRead | StarCommsRosterRead;

function expectUnavailable(read: Read, reason: string): void {
    expect(Object.keys(read).sort()).toEqual(['checkedAt', 'configured', 'reason', 'source']);
    expect(read).toMatchObject({ configured: true, source: 'unavailable', reason });
    expect((read as { checkedAt: string }).checkedAt).toMatch(ISO);
    expect(read).not.toHaveProperty('nets');
    expect(read).not.toHaveProperty('operators');
    const wire = JSON.stringify(read);
    for (const leak of [SECRET_BODY, DB_SECRET_TEXT, 'SSRF', 'Shard', 'Star Comms request failed', 'scok_', 'shard.example.org']) {
        expect(wire).not.toContain(leak);
    }
}

const readers = [
    ['starcomms:status', (org?: string) => getStarCommsStatus(org)],
    ['starcomms:roster', (org?: string) => getStarCommsRoster(org)],
] as const;

describe.each(readers)('%s — the three answers', (_name, read) => {
    it('not set up ⇒ exactly { configured: false }, and the shard is never called', async () => {
        expect(await read(ORG)).toStrictEqual({ configured: false });
        seedConfig({ baseUrl: GOOD.baseUrl });
        expect(await read(ORG)).toStrictEqual({ configured: false });
        expect(h.fetches).toEqual([]);
    });

    it('the settings read fails ⇒ settings_unreadable, never configured:false', async () => {
        seedConfig(GOOD);
        carrierDb.fail.settings = true;
        expectUnavailable(await read(ORG), 'settings_unreadable');
        expect(h.fetches).toEqual([]);
    });

    it('a key that will not decrypt ⇒ settings_unreadable', async () => {
        const realKey = process.env.SECRETS_ENCRYPTION_KEY;
        process.env.SECRETS_ENCRYPTION_KEY = 'some-other-server-key';
        const foreign = encryptSecret('scok_test_key');
        process.env.SECRETS_ENCRYPTION_KEY = realKey;
        seedConfig({ ...GOOD, apiKey: foreign });
        expectUnavailable(await read(ORG), 'settings_unreadable');
    });

    it('an address the guard refuses, or no address at all ⇒ address_refused, and nothing is called', async () => {
        for (const baseUrl of ['https://10.0.0.1', 'https://localhost', 'not a url', 'http://shard.example.org']) {
            seedConfig({ ...GOOD, baseUrl });
            expectUnavailable(await read(ORG), 'address_refused');
        }
        expect(h.fetches).toEqual([]);
    });

    it('transport failures map to their codes, with no guard text on the wire', async () => {
        seedConfig(GOOD);
        let privateRefusal: unknown;
        try { vetAndShapeAddresses([{ address: '192.168.1.9', family: 4 }], true); } catch (e) { privateRefusal = e; }
        const cases: Array<[Error, string]> = [
            [privateRefusal as Error, 'address_refused'],
            [new Error('Shard returned a redirect — refusing to follow.'), 'address_refused'],
            [new Error('Shard response exceeded size limit.'), 'unreadable'],
            [new Error('Shard request timed out.'), 'unreachable'],
            [Object.assign(new Error(`connect ECONNREFUSED ${SECRET_BODY}`), { code: 'ECONNREFUSED' }), 'unreachable'],
        ];
        for (const [err, reason] of cases) {
            h.answers = { status: err, roster: err };
            expectUnavailable(await read(ORG), reason);
        }
    });

    it('401 / 403 ⇒ refused; any other non-2xx ⇒ unreadable', async () => {
        seedConfig(GOOD);
        for (const [status, reason] of [[401, 'refused'], [403, 'refused'], [404, 'unreadable'], [500, 'unreadable'], [503, 'unreadable']] as const) {
            h.answers = { status: { status, body: SECRET_BODY }, roster: { status, body: SECRET_BODY } };
            expectUnavailable(await read(ORG), reason);
        }
    });

    it('a body that is not JSON, is empty, or is not the endpoint\'s shape ⇒ unreadable, never an empty list', async () => {
        seedConfig(GOOD);
        for (const body of [SECRET_BODY, '', 'null', '42', '"nets"', JSON.stringify({ unrelated: true })]) {
            h.answers = { status: { status: 200, body }, roster: { status: 200, body } };
            expectUnavailable(await read(ORG), 'unreadable');
        }
    });

    it('a read gets the 4 s deadline and the org\'s key', async () => {
        seedConfig(GOOD);
        h.answers = { status: STATUS_OK, roster: ROSTER_OK };
        await read(ORG);
        expect(h.fetches).toHaveLength(1);
        expect(h.fetches[0].timeoutMs).toBe(STARCOMMS_READ_TIMEOUT_MS);
        expect(h.fetches[0].auth).toBe('Bearer scok_test_key');
    });

    it('an answer past the shape bounds is unreadable, never parsed; the wire is capped', async () => {
        seedConfig(GOOD);
        const parse = vi.spyOn(JSON, 'parse');
        try {
            const swollen = '[' + '{},'.repeat(STARCOMMS_JSON_ELEMENTS_MAX) + '{}]';
            const deep = '['.repeat(STARCOMMS_JSON_DEPTH_MAX + 1) + ']'.repeat(STARCOMMS_JSON_DEPTH_MAX + 1);
            for (const body of [swollen, deep, `{"nets":${swollen}}`, `{"operators":${swollen}}`]) {
                h.answers = { status: { status: 200, body }, roster: { status: 200, body } };
                parse.mockClear();
                expectUnavailable(await read(ORG), 'unreadable');
                expect(parse.mock.calls.filter(([text]) => text === body)).toEqual([]);
            }
        } finally {
            parse.mockRestore();
        }
        expect(h.fetches.every(f => f.maxBytes === STARCOMMS_READ_MAX_BYTES)).toBe(true);
    });

    it('panels polling at once share one read of the org\'s endpoint', async () => {
        seedConfig(GOOD);
        h.answers = { status: STATUS_OK, roster: ROSTER_OK };
        let open!: () => void;
        h.hold = new Promise<void>((r) => { open = r; });
        const reads = Array.from({ length: 25 }, () => read(ORG));
        await new Promise((r) => setTimeout(r, 0));
        open();
        const answers = await Promise.all(reads);
        expect(h.fetches).toHaveLength(1);
        for (const a of answers) expect(a).toMatchObject({ configured: true, source: 'live' });
        h.hold = null;
        await read(ORG);
        expect(h.fetches).toHaveLength(2); // the next poll reads afresh
    });

    it('a missing org throws before any read', async () => {
        await expect(read(undefined)).rejects.toThrow(/organizationId is required/);
        expect(carrierDb.calls).toEqual([]);
    });
});

describe('starcomms:status — live', () => {
    beforeEach(() => { seedConfig(GOOD); });

    it('is a literal with exactly its five keys and the time the shard answered', async () => {
        h.answers.status = STATUS_OK;
        const read = await getStarCommsStatus(ORG);
        expect(Object.keys(read).sort()).toEqual(['asOf', 'configured', 'nets', 'operationOpen', 'source']);
        expect(read).toMatchObject({ configured: true, source: 'live', operationOpen: true, nets: [{ uid: 'n1', name: 'Alpha', occupancy: 2 }] });
        expect((read as { asOf: string }).asOf).toMatch(ISO);
    });

    it('a count the shard did not state is null, never 0; a stated 0 stays 0', async () => {
        h.answers.status = {
            status: 200,
            body: JSON.stringify({ nets: [
                { uid: 'said-zero', name: 'Zero', occupancy: 0 },
                { uid: 'said-three', name: 'Three', count: '3' },
                { uid: 'silent', name: 'Silent' },
                { uid: 'garbage', name: 'Garbage', occupancy: 'lots' },
                { uid: 'negative', name: 'Negative', occupancy: -2 },
                { uid: 'fraction', name: 'Fraction', occupancy: 1.5 },
            ] }),
        };
        const read = await getStarCommsStatus(ORG);
        const occ = Object.fromEntries(('nets' in read ? read.nets : []).map(n => [n.uid, n.occupancy]));
        expect(occ).toEqual({ 'said-zero': 0, 'said-three': 3, silent: null, garbage: null, negative: null, fraction: null });
    });

    it('a net the shard sent without an id we recognise ⇒ unreadable, logged as net_without_uid with no shard text', async () => {
        const org = 'ffffffff-0000-4000-8000-00000000000f';
        carrierDb.tables.settings = [{ organization_id: org, key: 'starCommsConfig', value: GOOD }];
        const good = { netUid: 'n1', name: 'Alpha', occupancy: 2 };
        for (const nameless of [
            { name: 'Command Deck', occupancy: 3 },
            { key: 'k1', name: 'Command Deck' },
            { net_id: 'k2', name: 'Command Deck' },
            { uid: '', name: 'Command Deck' },
            { uid: null, name: 'Command Deck' },
            'Command Deck',
        ]) {
            h.answers.status = { status: 200, body: JSON.stringify({ operationOpen: true, nets: [good, nameless] }) };
            expectUnavailable(await getStarCommsStatus(org), 'unreadable');
        }
        const warn = h.logs.filter(l => l.level === 'warn' && l.fields.organizationId === org);
        expect(warn).toHaveLength(1);
        expect(warn[0].fields).toMatchObject({ reason: 'unreadable', why: 'net_without_uid' });
        expect(JSON.stringify(h.logs)).not.toContain('Command Deck');
    });

    it('every net id the mapper knows still reads live, with that id', async () => {
        h.answers.status = {
            status: 200,
            body: JSON.stringify({ operationOpen: false, nets: [
                { netUid: 'a', name: 'A' }, { uid: 'b', name: 'B' }, { id: 'c', name: 'C' }, { netId: 'd', name: 'D' }, { id: 5, name: 'E' },
            ] }),
        };
        const read = await getStarCommsStatus(ORG);
        expect(read).toMatchObject({ configured: true, source: 'live' });
        expect(('nets' in read ? read.nets : []).map(n => n.uid)).toEqual(['a', 'b', 'c', 'd', '5']);
    });

    it('an empty net list the shard stated IS a live answer', async () => {
        h.answers.status = { status: 200, body: JSON.stringify({ operationOpen: false, nets: [] }) };
        expect(await getStarCommsStatus(ORG)).toMatchObject({ source: 'live', nets: [], operationOpen: false });
    });

    it('logs once per change of state, never the shard body', async () => {
        h.answers.status = { status: 503, body: SECRET_BODY };
        await getStarCommsStatus(ORG);
        await getStarCommsStatus(ORG);
        expect(h.logs.filter(l => l.level === 'warn')).toHaveLength(1);
        h.answers.status = STATUS_OK;
        await getStarCommsStatus(ORG);
        await getStarCommsStatus(ORG);
        expect(h.logs.filter(l => l.level === 'info')).toHaveLength(1);
        expect(JSON.stringify(h.logs)).not.toContain(SECRET_BODY);
    });

    it('status and roster keep their own state: one unreadable beside one live logs once, not on every poll', async () => {
        // The panel polls both reads side by side.
        const org = 'dddddddd-0000-4000-8000-00000000000d';
        carrierDb.tables.settings = [{ organization_id: org, key: 'starCommsConfig', value: GOOD }];
        h.answers.status = { status: 200, body: JSON.stringify({ operationOpen: true, nets: [{ name: 'Command Deck' }] }) };
        h.answers.roster = { status: 200, body: JSON.stringify({ operators: [] }) };
        for (let poll = 0; poll < 4; poll++) {
            expectUnavailable(await getStarCommsStatus(org), 'unreadable');
            expect(await getStarCommsRoster(org)).toMatchObject({ source: 'live' });
        }
        const mine = h.logs.filter(l => l.fields.organizationId === org);
        expect(mine.filter(l => l.level === 'warn')).toHaveLength(1);
        expect(mine.filter(l => l.level === 'warn')[0].fields).toMatchObject({ carrier: 'starcomms', read: 'status', reason: 'unreadable', why: 'net_without_uid' });
        expect(mine.filter(l => l.level === 'info')).toEqual([]);
        // The status read recovering is its own one line; the roster never changed, so it says nothing.
        h.answers.status = STATUS_OK;
        await getStarCommsStatus(org);
        await getStarCommsRoster(org);
        const infos = h.logs.filter(l => l.fields.organizationId === org && l.level === 'info');
        expect(infos).toHaveLength(1);
        expect(infos[0].fields).toMatchObject({ read: 'status', was: 'unreadable', now: 'live' });
    });
});

describe('starcomms:roster — live', () => {
    beforeEach(() => { seedConfig(GOOD); });

    function operators(ids: string[]) {
        return { status: 200, body: JSON.stringify({ operators: ids.map((id, i) => ({ displayName: `Op ${i}`, userId: id, nets: ['n1'], transmitting: i === 0 })) }) };
    }

    it('is a literal with exactly its four keys; members resolve org-scoped, never to a Discord id', async () => {
        carrierDb.tables.users = [
            { id: 42, organization_id: ORG, discord_id: '100000000000000001', deleted_at: null },
            { id: 77, organization_id: OTHER, discord_id: '100000000000000002', deleted_at: null },
            { id: 78, organization_id: ORG, discord_id: '100000000000000003', deleted_at: '2026-01-01T00:00:00Z' },
        ];
        h.answers.roster = operators(['100000000000000001', '100000000000000002', '100000000000000003']);
        const read = await getStarCommsRoster(ORG);
        expect(Object.keys(read).sort()).toEqual(['asOf', 'configured', 'operators', 'source']);
        const ops = 'operators' in read ? read.operators : [];
        expect(ops.map(o => o.userId)).toEqual([42, undefined, undefined]);
        expect(JSON.stringify(read)).not.toMatch(/10000000000000000[123]/);
    });

    it('a max-rows below the chunk size resolves every member (the lookup pages)', async () => {
        const ids = Array.from({ length: 150 }, (_, i) => String(200000000000000000n + BigInt(i)));
        carrierDb.tables.users = ids.map((d, i) => ({ id: 1000 + i, organization_id: ORG, discord_id: d, deleted_at: null }));
        h.answers.roster = operators(ids);
        for (const maxRows of [7, 1000]) {
            carrierDb.maxRows = maxRows;
            const read = await getStarCommsRoster(ORG);
            const ops = 'operators' in read ? read.operators : [];
            expect(ops.map(o => o.userId)).toEqual(ids.map((_, i) => 1000 + i));
        }
        for (const c of carrierDb.calls.filter(x => x.table === 'users')) {
            expect(c.eqs).toContainEqual(['organization_id', ORG]);
            for (const [, v] of c.ins) expect(v.length).toBeLessThanOrEqual(100);
        }
    });

    it('a failed member match throws a fixed message, never operators silently marked non-members', async () => {
        carrierDb.tables.users = [{ id: 42, organization_id: ORG, discord_id: '100000000000000001', deleted_at: null }];
        carrierDb.fail.users = true;
        h.answers.roster = operators(['100000000000000001']);
        const err = await getStarCommsRoster(ORG).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toBe('MyRSI could not match the Star Comms operators to members. Try again.');
    });

    it('more distinct operators than one read matches ⇒ over_limit (MyRSI\'s bound, not Star Comms failing), and no member lookup runs', async () => {
        const org = 'eeeeeeee-0000-4000-8000-00000000000e';
        carrierDb.tables.settings = [{ organization_id: org, key: 'starCommsConfig', value: GOOD }];
        const ids = Array.from({ length: MAX_ROSTER_OPERATORS + 1 }, (_, i) => String(300000000000000000n + BigInt(i)));
        h.answers.roster = operators(ids);
        expectUnavailable(await getStarCommsRoster(org), 'over_limit');
        expect(carrierDb.calls.filter(c => c.table === 'users')).toEqual([]);
        const warn = h.logs.filter(l => l.level === 'warn' && l.fields.organizationId === org);
        expect(warn).toHaveLength(1);
        expect(warn[0].fields).toMatchObject({ read: 'roster', reason: 'over_limit', operators: MAX_ROSTER_OPERATORS + 1, cap: MAX_ROSTER_OPERATORS });
        expect(JSON.stringify(h.logs)).not.toContain('300000000000000000');
    });

    it('exactly the ceiling of distinct operators is read live; a repeated id counts once', async () => {
        const ids = Array.from({ length: MAX_ROSTER_OPERATORS }, (_, i) => String(300000000000000000n + BigInt(i)));
        h.answers.roster = operators([...ids, ids[0], ids[1]]);
        const read = await getStarCommsRoster(ORG);
        expect(read).toMatchObject({ configured: true, source: 'live' });
        expect('operators' in read ? read.operators : []).toHaveLength(MAX_ROSTER_OPERATORS + 2);
        expect(carrierDb.calls.filter(c => c.table === 'users').length).toBeGreaterThan(0);
    });

    it('an id that is not a Discord id is never sent to the database', async () => {
        h.answers.roster = operators(['abc"),organization_id.neq.(x', '100000000000000001']);
        await getStarCommsRoster(ORG);
        const sent = carrierDb.calls.filter(c => c.table === 'users').flatMap(c => c.ins.flatMap(([, v]) => v));
        expect(sent).toEqual(['100000000000000001']);
    });
});

describe('the control plane refuses a missing org', () => {
    it('setStarCommsOperation(undefined) throws before any read', async () => {
        await expect(setStarCommsOperation(undefined, true)).rejects.toThrow('loadShard: organizationId is required');
        expect(h.fetches).toEqual([]);
    });
});
