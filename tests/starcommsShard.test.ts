import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

// lib/starcomms.ts: the calls to the shard and what is let through from its answers. The fixtures
// follow the published Owner API (star-comms.org/api-docs.html): a roster operator lists its nets by
// SLOT NUMBER, and every Star Comms user id is a Discord id.

const h = vi.hoisted(() => ({
    fetch: null as unknown as Mock<(...args: any[]) => any>,
    config: null as unknown,
    members: null as unknown as Mock<(...args: any[]) => any>,
    discordId: null as unknown as Mock<(...args: any[]) => any>,
    logs: [] as unknown[][],
}));

vi.mock('../lib/ssrf.js', () => ({ ssrfSafeFetch: (...a: unknown[]) => h.fetch(...a) }));
vi.mock('../lib/db/starcomms.js', () => ({
    readStarCommsConfig: async () => h.config,
    findUserIdsByDiscordIds: (ids: string[]) => h.members(ids),
    findDiscordIdForUser: (id: number) => h.discordId(id),
}));
// Captured the way the real logger would write it: an Error keeps its message, so a key inside one shows.
vi.mock('../lib/log.js', async (orig) => {
    const { redactFields } = await orig<typeof import('../lib/log')>();
    const write = (msg: string, fields: Record<string, unknown> = {}) => { h.logs.push([msg, redactFields(fields)]); };
    return { redactFields, log: { child: () => ({ info: write, warn: write, error: write }) } };
});

import {
    getStarCommsStatus, setStarCommsOperation, sendStarCommsAlert, assignStarCommsOperator,
    parseStatus, parseRoster, mayHaveLanded, __resetStarCommsForTest, MAX_NETS, MAX_OPERATORS, MAX_SHARD_BODY_CHARS,
} from '../lib/starcomms';

const KEY = 'scok_live_0123456789abcdef';
const BASE = 'https://shard.example.org';
const KITTY = '100000000000000001';
const GUEST = '100000000000000002';
const BOT = '100000000000000003';

const statusBody = () => ({
    ok: true, guildId: '900000000000000000', guildName: 'Org', operationOpen: true,
    shard: { name: 's', publicUrl: 'https://secret-host.example', version: '1', connectedOperators: 3 },
    features: { maxNets: 50, acarsEnabled: true },
    nets: [
        { id: 1, uid: 'cmd-uid', netUid: 'cmd-uid', name: 'Command', occupancy: 2, transmitting: [KITTY] },
        { id: 2, uid: 'alpha-uid', netUid: 'alpha-uid', name: ' <Alpha>\n\u0007x ', occupancy: 0, transmitting: [] },
    ],
});
const rosterBody = () => ({
    ok: true, guildId: '900000000000000000',
    operators: [
        { userId: KITTY, displayName: 'Kitty', nets: [1, 2], transport: 'udp', transmitting: true, since: 1, service: false, roles: ['555'] },
        { userId: GUEST, displayName: 'Guest', nets: [], transmitting: false },
        { userId: BOT, displayName: 'Recorder', nets: [1], transmitting: false, service: true },
    ],
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
/** Answer each endpoint with a factory; an Error is thrown as a transport failure. */
function shard(routes: Partial<Record<string, () => Response | Error>>) {
    h.fetch = vi.fn(async (url: string) => {
        const make = routes[url.split('/api/v1/')[1]];
        const out = make ? make() : json({ error: 'not found' }, 404);
        if (out instanceof Error) throw out;
        return out;
    });
}
/** Healthy, except that the FIRST /status answer waits for the returned function to be called. */
function holdStatus(first: () => Response): () => void {
    let release = () => {};
    const gate = new Promise<void>(r => { release = r; });
    let n = 0;
    h.fetch = vi.fn(async (url: string) => {
        if (url.endsWith('/roster')) return json(rosterBody());
        if (url.endsWith('/status') && n++ === 0) { await gate; return first(); }
        return url.endsWith('/status') ? json({ ...statusBody(), operationOpen: false }) : json({ ok: true });
    });
    return release;
}
const healthy = () => ({ status: () => json(statusBody()), roster: () => json(rosterBody()) });
const calls = () => h.fetch.mock.calls as Array<[string, { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal }]>;

beforeEach(() => {
    __resetStarCommsForTest();
    h.logs = [];
    h.config = { state: 'configured', source: 'settings', baseUrl: BASE, apiKey: KEY };
    h.members = vi.fn(async () => new Map([[KITTY, 7]]));
    h.discordId = vi.fn(async () => KITTY);
    shard(healthy());
});

describe('reading the shard', () => {
    it('matches operators to nets by slot number and to members by Discord id', async () => {
        const s = await getStarCommsStatus();
        expect(s).toEqual({
            state: 'live', asOf: expect.any(String), operationOpen: true, acarsEnabled: true, membersMatched: true,
            nets: [
                { uid: 'cmd-uid', name: 'Command', occupancy: 2 },
                { uid: 'alpha-uid', name: '<Alpha> x', occupancy: 0 },
            ],
            operators: [
                { name: 'Kitty', netUids: ['cmd-uid', 'alpha-uid'], onUnlistedNet: false, transmitting: true, service: false, userId: 7 },
                { name: 'Guest', netUids: [], onUnlistedNet: false, transmitting: false, service: false },
                { name: 'Recorder', netUids: ['cmd-uid'], onUnlistedNet: false, transmitting: false, service: true },
            ],
        });
        // A recorder's id is not looked up as a member.
        expect(h.members).toHaveBeenCalledWith([KITTY, GUEST]);
    });

    it('lets no Discord id, guild id, role, host or key through', async () => {
        const wire = JSON.stringify(await getStarCommsStatus());
        for (const secret of [KITTY, GUEST, BOT, '900000000000000000', '555', 'secret-host', 'shard.example', 'scok_']) {
            expect(wire).not.toContain(secret);
        }
    });

    it('sends the key only as a bearer header, to the two documented reads, with a timeout', async () => {
        await getStarCommsStatus();
        expect(calls().map(c => c[0]).sort()).toEqual([`${BASE}/api/v1/roster`, `${BASE}/api/v1/status`]);
        for (const [url, init] of calls()) {
            expect(url).not.toContain('scok_');
            expect(init.method).toBe('GET');
            expect(init.headers).toEqual({ Authorization: `Bearer ${KEY}`, Accept: 'application/json' });
            expect(init.body).toBeUndefined();
            expect(init.signal).toBeInstanceOf(AbortSignal);
        }
    });

    it('asks nothing when it is not set up or the settings cannot be read', async () => {
        h.config = { state: 'unconfigured' };
        await expect(getStarCommsStatus()).resolves.toEqual({ state: 'unconfigured' });
        h.config = { state: 'unreadable', source: 'settings', problem: 'decrypt_failed', baseUrl: BASE };
        await expect(getStarCommsStatus()).resolves.toEqual({ state: 'unavailable', reason: 'settings_unreadable' });
        expect(h.fetch).not.toHaveBeenCalled();
    });

    const coded = (code: string) => Object.assign(new TypeError('fetch failed'), { cause: { code } });
    it.each<[string, () => Response | Error, string]>([
        ['401', () => json({ error: `bad key ${KEY}` }, 401), 'refused'],
        ['403', () => json({ error: 'scope' }, 403), 'refused'],
        ['500', () => json({ error: 'boom' }, 500), 'unreadable'],
        ['HTML instead of JSON', () => new Response('<html>'), 'unreadable'],
        ['an empty answer', () => new Response(''), 'unreadable'],
        ['a body too large to parse', () => json({ ...statusBody(), pad: 'x'.repeat(MAX_SHARD_BODY_CHARS) }), 'unreadable'],
        ['a refused connection', () => coded('ECONNREFUSED'), 'unreachable'],
        ['a timeout', () => Object.assign(new Error('aborted'), { name: 'TimeoutError' }), 'unreachable'],
        ['a private address', () => new Error('Peer host resolves to a private/reserved address'), 'address_refused'],
        ['a redirect', () => new Error('Peer responded with a redirect (302) — refused (SSRF guard)'), 'address_refused'],
        ['an over-size body', () => new Error('Peer response exceeds 16777216 bytes once decoded — refused (SSRF guard)'), 'unreadable'],
    ])('reports %s as a code, never the shard\'s own words', async (_what, status, reason) => {
        shard({ ...healthy(), status });
        const s = await getStarCommsStatus();
        expect(s).toEqual({ state: 'unavailable', reason });
        expect(JSON.stringify(h.logs)).not.toContain('scok_');
        expect(JSON.stringify(h.logs)).toContain(`status:${reason}`);
    });

    it('keeps the nets when only the roster is refused', async () => {
        shard({ ...healthy(), roster: () => json({ error: 'missing scope' }, 403) });
        const s = await getStarCommsStatus();
        expect(s).toMatchObject({ state: 'live', operators: null, rosterReason: 'refused', membersMatched: false });
        expect(s).toHaveProperty('nets.length', 2);
        expect(h.members).not.toHaveBeenCalled();
    });

    it('never presents a recorder as the member whose account it runs under', async () => {
        const body = rosterBody();
        body.operators[2].userId = KITTY;
        shard({ ...healthy(), roster: () => json(body) });
        const s = await getStarCommsStatus() as { operators: Array<{ name: string; userId?: number }> };
        expect(s.operators.filter(o => o.userId === 7).map(o => o.name)).toEqual(['Kitty']);
    });

    it('still names operators when the member lookup fails, and says so', async () => {
        h.members = vi.fn(async () => { throw new Error('db down'); });
        const s = await getStarCommsStatus();
        expect(s).toMatchObject({ state: 'live', membersMatched: false });
        expect(JSON.stringify(s)).not.toContain('userId');
    });

    it('shares one read between simultaneous polls, then reads again', async () => {
        await Promise.all([getStarCommsStatus(), getStarCommsStatus(), getStarCommsStatus()]);
        expect(h.fetch).toHaveBeenCalledTimes(2);
        await getStarCommsStatus();
        expect(h.fetch).toHaveBeenCalledTimes(4);
    });

    it.each([
        ['address', { baseUrl: 'https://new.example.org', apiKey: KEY }],
        ['key', { baseUrl: BASE, apiKey: 'scok_replacement_9876543210' }],
    ])('does not hand a poll the read made with the previous %s', async (_what, next) => {
        const release = holdStatus(() => json({}, 401));
        const before = getStarCommsStatus();
        await vi.waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(2));
        h.config = { state: 'configured', source: 'settings', ...next };
        await expect(getStarCommsStatus()).resolves.toMatchObject({ state: 'live' });
        const [url, init] = calls().at(-1)!;
        expect(url).toContain(`${next.baseUrl}/api/v1/`);
        expect(init.headers.Authorization).toBe(`Bearer ${next.apiKey}`);
        release();
        await expect(before).resolves.toEqual({ state: 'unavailable', reason: 'refused' });
    });

    it('is not slowed down by a hostile name', async () => {
        const body = rosterBody();
        body.operators[0].displayName = '<'.repeat(400_000);
        shard({ ...healthy(), roster: () => json(body) });
        const started = performance.now();
        const s = await getStarCommsStatus() as { operators: Array<{ name: string }> };
        // The HTML stripper takes minutes on this input; the limit only has to tell the two apart.
        expect(performance.now() - started).toBeLessThan(2_000);
        expect(s.operators[0].name).toBe('<'.repeat(80));
    });

    it('logs a change of state once, not once per poll', async () => {
        shard({ ...healthy(), status: () => json({}, 401) });
        await getStarCommsStatus();
        await getStarCommsStatus();
        expect(h.logs).toHaveLength(1);
        shard(healthy());
        await getStarCommsStatus();
        await getStarCommsStatus();
        expect(h.logs).toHaveLength(2);
        expect(h.logs[1][1]).toEqual({ was: 'status:refused' });
    });
});

describe('parsing', () => {
    it('refuses a status answer it could only show part of', () => {
        const net = (over: object) => ({ nets: [{ id: 1, netUid: 'a', name: 'A', occupancy: 1, ...over }] });
        for (const bad of [null, [], {}, { nets: {} }, net({ netUid: undefined, uid: undefined }), net({ netUid: '../x' }), { nets: Array.from({ length: MAX_NETS + 1 }, (_, i) => ({ netUid: `n${i}` })) }]) {
            expect(() => parseStatus(bad)).toThrow(/unreadable/);
        }
    });

    it('fills in what is missing without inventing facts', () => {
        const s = parseStatus({ nets: [{ uid: 'only-uid', occupancy: -1 }] });
        expect(s).toMatchObject({ operationOpen: null, acarsEnabled: true, nets: [{ uid: 'only-uid', name: 'only-uid', occupancy: null }] });
        expect(parseStatus({ nets: [], features: { acarsEnabled: false } }).acarsEnabled).toBe(false);
    });

    it('does not confuse slot 2 with a net whose uid is "2"', () => {
        const { uidByRef } = parseStatus({ nets: [{ id: 2, netUid: 'b', name: 'Slot two' }, { id: 1, netUid: '2', name: 'Uid two' }] });
        const roster = parseRoster({ operators: [{ userId: KITTY, displayName: 'K', nets: [2, 99, null, 2] }, { nets: '2' }] }, uidByRef);
        expect(roster[0].operator).toMatchObject({ netUids: ['b'], onUnlistedNet: true });
        expect(roster[1]).toEqual({ discordId: '', operator: { name: 'Operator', netUids: [], onUnlistedNet: false, transmitting: false, service: false } });
    });

    it('says when someone is on a net the shard\'s own list leaves out', () => {
        const { uidByRef } = parseStatus({ nets: [{ id: 1, netUid: 'a' }] });
        const [on255, onNone] = parseRoster({ operators: [{ userId: '1', nets: [255] }, { userId: '2', nets: [] }] }, uidByRef);
        expect(on255.operator).toMatchObject({ netUids: [], onUnlistedNet: true });
        expect(onNone.operator).toMatchObject({ netUids: [], onUnlistedNet: false });
    });

    it('counts someone connected twice once, on all their nets, and keeps a recorder apart', () => {
        const { uidByRef } = parseStatus({ nets: [{ id: 1, netUid: 'a' }, { id: 2, netUid: 'b' }] });
        const roster = parseRoster({ operators: [
            { userId: KITTY, displayName: 'Kitty', nets: [1] },
            { userId: KITTY, displayName: 'Kitty (2)', nets: [1, 2], transmitting: true },
            { userId: KITTY, displayName: 'Recorder', nets: [1], service: true },
            { displayName: 'No id' }, { displayName: 'No id' },
        ] }, uidByRef);
        expect(roster.map(r => r.operator.name)).toEqual(['Kitty', 'Recorder', 'No id', 'No id']);
        expect(roster[0].operator).toMatchObject({ netUids: ['a', 'b'], transmitting: true, service: false });
    });

    it('refuses a roster that is not a list, or is past any real shard', () => {
        for (const bad of [{}, { operators: 'x' }, { operators: Array.from({ length: MAX_OPERATORS + 1 }, () => ({})) }]) {
            expect(() => parseRoster(bad, new Map())).toThrow(/unreadable/);
        }
    });
});

describe('commands', () => {
    beforeEach(() => shard({ ...healthy(), operation: () => json({ ok: true }), acars: () => json({ ok: true, id: 'a' }), assignments: () => new Response(null, { status: 204 }) }));
    const sent = () => { const [url, init] = calls().at(-1)!; expect(init.signal, 'every command has a timeout').toBeInstanceOf(AbortSignal); return { url, method: init.method, type: init.headers['Content-Type'], body: JSON.parse(init.body!) }; };

    it('opens and closes the operation', async () => {
        await setStarCommsOperation(false);
        expect(sent()).toEqual({ url: `${BASE}/api/v1/operation`, method: 'POST', type: 'application/json', body: { open: false } });
        await expect(setStarCommsOperation('true')).rejects.toThrow(/open or close/);
        expect(h.fetch).toHaveBeenCalledTimes(1);
    });

    it('sends an alert with its type and sender always stated', async () => {
        // The words are an order: < and > must arrive as typed.
        await sendStarCommsAlert(' Hold at <5km\nfrom Command, shields >50% ', 'non-emergency', 'Kitty');
        expect(sent().body).toEqual({ text: 'Hold at <5km from Command, shields >50%', senderName: 'Kitty', alertType: 'non-emergency' });
        await sendStarCommsAlert('x'.repeat(280), 'critical', '');
        expect(sent().body).toMatchObject({ senderName: 'Dispatch', alertType: 'critical' });
        expect(h.fetch).toHaveBeenCalledTimes(2);
        await expect(sendStarCommsAlert('x'.repeat(281), 'critical', 'K')).rejects.toThrow(/280/);
        await expect(sendStarCommsAlert('  ', 'critical', 'K')).rejects.toThrow(/message first/);
        // Left out, the shard would treat it as an emergency.
        await expect(sendStarCommsAlert('hi', undefined, 'K')).rejects.toThrow(/alert type/);
        expect(h.fetch).toHaveBeenCalledTimes(2);
    });

    it('assigns a member by the Discord id looked up here', async () => {
        await assignStarCommsOperator(7, 'cmd-uid', 'assign');
        expect(h.discordId).toHaveBeenCalledWith(7);
        expect(sent()).toMatchObject({ url: `${BASE}/api/v1/assignments`, body: { userId: KITTY, netUid: 'cmd-uid', action: 'assign' } });
        await assignStarCommsOperator(7, 'cmd-uid', 'unassign');
        expect(sent().body.action).toBe('unassign');
    });

    it('refuses a bad target, net or mode, and someone who is not a member, before calling the shard', async () => {
        await expect(assignStarCommsOperator(7, 'cmd-uid', 'kick')).rejects.toThrow(/add or remove/);
        for (const id of [KITTY, 0, 1.5, null]) await expect(assignStarCommsOperator(id, 'cmd-uid', 'assign')).rejects.toThrow(/Choose an operator/);
        for (const net of ['../operation', '', 3]) await expect(assignStarCommsOperator(7, net, 'assign')).rejects.toThrow(/Choose a net/);
        h.discordId = vi.fn(async () => null);
        await expect(assignStarCommsOperator(7, 'cmd-uid', 'assign')).rejects.toThrow(/not a member here/);
        expect(h.fetch).not.toHaveBeenCalled();
    });

    it.each<[string, () => Response | Error, RegExp]>([
        ['403', () => json({ error: 'missing write:operation, key scok_x' }, 403), /has the write:operation permission/],
        ['404', () => json({}, 404), /no longer has/],
        ['429', () => json({}, 429), /limiting how often/],
        ['400', () => json({ error: 'internal' }, 400), /couldn't do that/],
        ['502 from a proxy, which may have landed', () => json({ error: 'internal' }, 502), /may not have gone through/],
        ['a timeout, which may have landed', () => new Error('timeout'), /may not have gone through/],
        ['a private address', () => new Error('Peer host resolves to a private/reserved address'), /isn't a public one/],
    ])('explains %s in our own words', async (_what, operation, copy) => {
        shard({ operation });
        const err = await setStarCommsOperation(true).catch((e: Error) => e) as Error;
        expect(err.message).toMatch(copy);
        expect(err.message).not.toMatch(/scok_|internal/);
        expect(JSON.stringify(h.logs)).not.toContain('scok_');
    });

    it('does not send people to the board to look for an alert it cannot show', async () => {
        shard({ acars: () => new Error('timeout') });
        await expect(sendStarCommsAlert('hi', 'critical', 'K')).rejects.toThrow(/may or may not have been shown/);
    });

    it('takes a 2xx as done, whatever the body says', async () => {
        shard({ operation: () => new Response('OK') });
        await expect(setStarCommsOperation(true)).resolves.toBeUndefined();
    });

    it('knows which failures may have taken effect', async () => {
        const failure = async (operation: () => Response | Error) => { shard({ operation }); return setStarCommsOperation(true).catch((e: unknown) => e); };
        expect(mayHaveLanded(await failure(() => new Error('timeout')))).toBe(true);
        expect(mayHaveLanded(await failure(() => json({}, 504)))).toBe(true);
        for (const status of [400, 401, 403, 404, 429]) expect(mayHaveLanded(await failure(() => json({}, status))), String(status)).toBe(false);
        expect(mayHaveLanded(await failure(() => new Error('Peer host resolves to a private/reserved address')))).toBe(false);
        expect(mayHaveLanded(new Error('Choose a net.'))).toBe(false);
    });

    it('says so when there is no key, or the settings cannot be read', async () => {
        h.config = { state: 'unconfigured' };
        await expect(setStarCommsOperation(true)).rejects.toThrow(/no shard key yet/);
        h.config = { state: 'unreadable', source: 'env', problem: 'env_invalid', baseUrl: null };
        await expect(setStarCommsOperation(true)).rejects.toThrow(/settings can't be read/);
        expect(h.fetch).not.toHaveBeenCalled();
    });

    it('does not hand the next poll a read that began before the command', async () => {
        const release = holdStatus(() => json(statusBody()));
        const before = getStarCommsStatus();
        await vi.waitFor(() => expect(h.fetch).toHaveBeenCalledTimes(2));
        await setStarCommsOperation(false);
        await expect(getStarCommsStatus()).resolves.toMatchObject({ operationOpen: false });
        release();
        await expect(before).resolves.toMatchObject({ operationOpen: true });
    });
});
