// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { gzipSync } from 'node:zlib';
import express from 'express';
import { bodyPlaceOf } from '../api/importBody';
import { signToken } from '../lib/auth';
import { SESSION_COOKIE_HOST } from '../lib/sessionCookie';
import { fullPermissionMap, PROTECTED_PREFIXES } from '../api/services';
import { IMPORT_ACTIONS, IMPORT_ACTION_HEADER } from '../lib/importActions';
import { sanitizeTiptapJson } from '../lib/tiptapValidate';
import { pageText, pageTextChars, WIKI_PAGE_TEXT_MAX } from '../lib/wiki/bodyText';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// What the server holds of a body before it knows who sent it, over the REAL server.ts. A JSON body: 64 kB from anyone, 4 MB from
// a signed session at the dispatcher, 10 MB for a file import named in the header by a member who holds that import's permission.
// An upload: the handler reads it once the caller is known, so a refusal never waits for a body.
// =============================================================================

const h = vi.hoisted(() => ({
    dispatched: [] as string[],
    held: false,
    ctx: { type: 'TENANT', organizationId: 'org-1', slug: 'org', ownerId: null } as Record<string, unknown>,
    user: null as null | Record<string, unknown>,
    userReads: 0,
    readFails: false,
    watermark: null as string | null,
    stored: [] as number[],
    /** While set, the dispatcher keeps its answer back until it settles. */
    gate: null as Promise<void> | null,
}));
vi.mock('../api/services', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    default: async (req: { body?: { action?: string } }, res: { status: (n: number) => { json: (b: unknown) => void } }) => {
        h.dispatched.push(String(req.body?.action));
        if (h.gate) await h.gate;
        res.status(200).json({ success: true });
    },
}));
vi.mock('../lib/context', async (importOriginal) => ({ ...(await importOriginal<object>()), resolveContext: async () => h.ctx }));
vi.mock('../lib/db', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getUserById: async () => {
        h.userReads += 1;
        if (h.readFails) throw new Error('read failed');
        return h.user;
    },
    resolveActingUser: async (u: unknown) => u,
    findActiveBan: async () => null,
    getSessionRevocationWatermark: async () => ({ timestamp: h.watermark, degraded: false }),
    getOrgEnforcement: async () => ({ suspended: false, locked: false, lockedSince: null }),
    isModuleOn: async () => true,
    isClientCallerFailClosed: async () => false,
}));
vi.mock('../lib/maintenanceAdmin', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    holdUploads: () => (_q: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) =>
        (h.held ? res.status(503).json({ code: 'PLATFORM_CLOSED' }) : next()),
}));
vi.mock('../lib/storage', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    uploadOrgMedia: async (_o: string, _f: string, buf: Buffer) => { h.stored.push(buf.length); return { url: 'u', key: 'k', visibility: 'public' }; },
}));

let port = 0;
let server: http.Server | undefined;
const priorEnv: Record<string, string | undefined> = { PORT: process.env.PORT, CRON_DISABLED: process.env.CRON_DISABLED, TRUST_CF_PROXY: process.env.TRUST_CF_PROXY };

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', () => {
            const p = (probe.address() as net.AddressInfo).port;
            probe.close(() => resolve(p));
        });
    });
}

interface Answer { status: number; body: Record<string, unknown> }
let address = 0;
/** Each request from its own address, so the limiters never speak. `body: null` sends the headers alone and waits for the answer. */
function post(path: string, headers: Record<string, string>, body: Buffer | string | null): Promise<Answer> {
    address += 1;
    // Kept open, as the proxy in front keeps it: an answer ahead of the body is read, and the rest of the body is thrown away.
    const agent = new http.Agent({ keepAlive: true });
    return new Promise<Answer>((resolve, reject) => {
        const req = http.request({
            host: '127.0.0.1', port, method: 'POST', path, agent,
            headers: {
                host: 'org.myrsi.org', 'cf-connecting-ip': `203.0.${113 + Math.floor(address / 250)}.${1 + (address % 250)}`,
                ...(body === null ? {} : { 'content-length': String(Buffer.byteLength(body)) }), ...headers,
            },
        }, (res) => {
            let text = '';
            res.on('data', (c) => { text += String(c); });
            res.on('end', () => {
                req.destroy();
                let parsed: Record<string, unknown> = {};
                try { parsed = JSON.parse(text) as Record<string, unknown>; } catch { /* not ours */ }
                resolve({ status: res.statusCode ?? 0, body: parsed });
            });
        });
        req.setTimeout(timeBudget(4000), () => { req.destroy(new Error('no answer')); });
        // After the answer an error is the refused body's reset and the promise is settled; before it, it is a failure.
        req.on('error', reject);
        if (body === null) req.flushHeaders(); else req.end(body);
    }).finally(() => agent.destroy());
}

const COOKIE = () => ({ cookie: `${SESSION_COOKIE_HOST}=${signToken({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00+00:00' })}` });
const BEARER = () => ({ authorization: `Bearer ${signToken({ userId: 5, memberCreatedAt: '2026-01-01T00:00:00+00:00' })}` });
const KB = 1024;
const MEMBER = 4 * KB * KB;
/** A JSON body of exactly `size` bytes. */
const json = (action: string, size: number) => {
    const bare = JSON.stringify({ action, payload: { filler: '' } });
    return JSON.stringify({ action, payload: { filler: 'x'.repeat(Math.max(0, size - bare.length)) } });
};
const rpc = (headers: Record<string, string>, body: string) => post('/api/services', { 'content-type': 'application/json', ...headers }, body);
const naming = (action: string) => ({ [IMPORT_ACTION_HEADER]: action });
const TENANT = { type: 'TENANT', organizationId: 'org-1', slug: 'org', ownerId: null };
const member = (permissions: string[], more: Record<string, unknown> = {}) => ({ id: 5, organizationId: 'org-1', permissions, roleId: 3, ...more });

beforeAll(async () => {
    port = await freePort();
    process.env.PORT = String(port);
    process.env.CRON_DISABLED = '1';
    process.env.TRUST_CF_PROXY = '1';
    const realOn = process.on.bind(process);
    const onSpy = vi.spyOn(process, 'on').mockImplementation(((event: string, fn: (...a: unknown[]) => void) =>
        (event === 'SIGTERM' || event === 'SIGINT' ? process : realOn(event, fn))) as typeof process.on);
    const realCreate = http.createServer;
    const spy = vi.spyOn(http, 'createServer').mockImplementation(((...args: Parameters<typeof http.createServer>) => {
        const s = realCreate(...args);
        server = s;
        return s;
    }) as typeof http.createServer);
    try {
        await import('../server');
    } finally {
        spy.mockRestore();
        onSpy.mockRestore();
    }
    for (let i = 0; i < 100; i += 1) {
        try { await post('/api/realtime-health', { 'content-type': 'application/json' }, '{}'); break; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
}, timeBudget(60_000));

afterAll(async () => {
    if (server?.listening) await new Promise<void>((resolve) => { server?.closeAllConnections(); server?.close(() => resolve()); });
    for (const [k, v] of Object.entries(priorEnv)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
});
beforeEach(() => {
    h.dispatched.length = 0;
    h.stored.length = 0;
    h.held = false;
    h.gate = null;
    h.userReads = 0;
    h.readFails = false;
    h.watermark = null;
    h.ctx = TENANT;
    h.user = member(['warehouse:admin']);
});

describe('a JSON body is held up to a size its sender has earned', () => {
    it('no session, a forged or an expired one, or a live one in the header (16.0.6: no session): 64 kB, and nothing is read to say so', async () => {
        const strangers: Record<string, string>[] = [
            {}, { authorization: 'Bearer forged.token' }, { cookie: `${SESSION_COOKIE_HOST}=forged.token` },
            { ...naming('warehouse:import_catalog'), authorization: 'Bearer forged.token' }, naming('warehouse:import_catalog'),
            BEARER(), { ...naming('warehouse:import_catalog'), ...BEARER() },
        ];
        for (const headers of strangers) {
            expect((await rpc(headers, json('user:heartbeat', 64 * KB))).status).toBe(200);
            const over = await rpc(headers, json('user:heartbeat', 64 * KB + 1));
            expect([over.status, over.body.message]).toEqual([413, 'Request body too large. This request may carry at most 64 kB.']);
        }
        expect(h.userReads).toBe(0);
        expect(h.dispatched).toHaveLength(strangers.length);
    });

    // A declared length over the door's cap is answered at once, the body still unsent; the parser alone waited for the whole
    // declared body before its 413 (declared 5 MB, 10 bytes sent; no answer, before any sign-in).
    it('a declared length over the cap is refused before the body is sent, at every parser', async () => {
        const declared = (n: number) => ({ 'content-type': 'application/json', 'content-length': String(n) });
        const anyone = await post('/api/services', declared(5 * 1024 * KB), null);
        expect([anyone.status, anyone.body.message]).toEqual([413, 'Request body too large. This request may carry at most 64 kB.']);
        const session = await post('/api/services', { ...declared(MEMBER + 1), ...COOKIE() }, null);
        expect([session.status, session.body.message]).toEqual([413, 'Request body too large. This request may carry at most 4 MB.']);
        const beacon = await post('/api/csp-report', { 'content-type': 'application/csp-report', 'content-length': String(16 * KB + 1) }, null);
        expect([beacon.status, beacon.body.message]).toEqual([413, 'Request body too large. This request may carry at most 16 kB.']);
        expect(h.dispatched).toEqual([]);
    });

    it('a session in the cookie: a save up to 4 MB, and no more', async () => {
        for (const headers of [COOKIE()]) {
            expect((await rpc(headers, json('wiki:update_page', MEMBER))).status).toBe(200);
            expect((await rpc(headers, json('wiki:update_page', MEMBER + 1))).status).toBe(413);
            // An import not named in the header is any other action.
            expect((await rpc(headers, json('warehouse:import_catalog', MEMBER + 1))).status).toBe(413);
        }
        expect(h.dispatched).toEqual(['wiki:update_page']);
        expect(h.userReads).toBe(0);
    });

    // A page is held by its words and its nodes, never by its bytes: what those two accept, a session may send.
    it('the largest page the page rules accept is a save that fits', async () => {
        const cell = (text: string, marks?: unknown[]) => ({
            type: 'tableCell', attrs: { colspan: 1, rowspan: 1, colwidth: null },
            content: [{ type: 'paragraph', attrs: { textAlign: null }, content: [{ type: 'text', ...(marks ? { marks } : {}), text }] }],
        });
        const linked = (n: number) => [{
            type: 'link',
            attrs: { href: `https://finder.cstone.space/ShipWeapons1/${'0123456789abcdef'.repeat(2)}${n}`, target: '_blank', rel: 'noopener noreferrer nofollow', class: 'wiki-link', title: null },
        }, { type: 'bold' }, { type: 'italic' }];
        const page = (rows: number, cols: number, links: number) => ({
            type: 'doc',
            content: [{
                type: 'table',
                content: Array.from({ length: rows }, (_, r) => ({
                    type: 'tableRow',
                    content: Array.from({ length: cols }, (_c, c) => cell(c === 0 ? `Component ${r}` : `${(r * 37 + c * 11) % 9999} aUEC`, c < links ? linked(r * cols + c) : undefined)),
                })),
            }],
        });
        // 600 by 8 with four linked columns, and the most rows of eight linked columns the node rule takes.
        for (const [rows, cols, links] of [[600, 8, 4], [799, 8, 8]] as const) {
            const doc = page(rows, cols, links);
            const clean = sanitizeTiptapJson(doc, 'wikiPage');
            expect(pageTextChars(pageText(clean))).toBeLessThanOrEqual(WIKI_PAGE_TEXT_MAX);
            const body = JSON.stringify({ action: 'wiki:update_page', payload: { id: 'p', data: { title: 'Components', content: doc } } });
            expect(Buffer.byteLength(body)).toBeGreaterThan(KB * KB);
            expect((await rpc(COOKIE(), body)).status, `${rows} by ${cols}`).toBe(200);
        }
        expect(() => sanitizeTiptapJson(page(801, 8, 8), 'wikiPage')).toThrow();
        expect(h.dispatched).toEqual(['wiki:update_page', 'wiki:update_page']);
    });

    // The counts are added to after the parse, so bodies sent together all passed and were held at once.
    it('a burst of the largest saves is held to three for one member, small saves pass meanwhile, and the room comes back', async () => {
        let open: () => void = () => undefined;
        h.gate = new Promise<void>((resolve) => { open = resolve; });
        const body = json('wiki:update_page', MEMBER);
        const burst = Array.from({ length: 20 }, () => rpc(COOKIE(), body).then((a) => a, () => ({ status: 0, body: {} })));
        await vi.waitFor(() => { expect(h.dispatched).toHaveLength(3); }, { timeout: timeBudget(4000) });
        const late = await post('/api/services', { 'content-type': 'application/json', 'content-length': String(MEMBER), ...COOKIE() }, null);
        expect([late.status, late.body]).toEqual([429, { success: false, message: 'Too many large requests at once. Try again in a moment.' }]);
        // A length left unsaid may be the largest: it is held to the same room.
        const unsaid = await post('/api/services', { 'content-type': 'application/json', 'transfer-encoding': 'chunked', ...COOKIE() }, null);
        expect(unsaid.status).toBe(429);
        // So is an import; and what the anyone's size takes is never held back.
        const named = await post('/api/services', { 'content-type': 'application/json', 'content-length': String(MEMBER), ...COOKIE(), ...naming('warehouse:import_catalog') }, null);
        expect(named.status).toBe(429);
        const small = rpc(COOKIE(), json('user:heartbeat', 64 * KB));
        await vi.waitFor(() => { expect(h.dispatched).toContain('user:heartbeat'); }, { timeout: timeBudget(4000) });
        open();
        h.gate = null;
        expect((await small).status).toBe(200);
        const seen = (await Promise.all(burst)).map((a) => a.status);
        expect(seen.filter((s) => s === 200)).toHaveLength(3);
        // Every refused sender reads the words: no connection is closed on a body half sent.
        expect(seen.filter((s) => s === 429)).toHaveLength(17);
        for (let i = 0; i < 4; i += 1) expect((await rpc(COOKIE(), body)).status).toBe(200);
    }, timeBudget(20_000));

    // Hundreds of bodies just under the anyone's size filled the process as well as a few large ones did.
    it('middling saves are held to 2 MB for one member, and a large save, a small one and another member still pass', async () => {
        let open: () => void = () => undefined;
        h.gate = new Promise<void>((resolve) => { open = resolve; });
        const burst = Array.from({ length: 60 }, () => rpc(COOKIE(), json('a:b', 64 * KB)));
        await vi.waitFor(() => { expect(h.dispatched).toHaveLength(32); }, { timeout: timeBudget(4000) });
        const held = [rpc(COOKIE(), json('wiki:update_page', MEMBER)), rpc(COOKIE(), json('user:heartbeat', 8 * KB))];
        await vi.waitFor(() => { expect(h.dispatched).toHaveLength(34); }, { timeout: timeBudget(4000) });
        open();
        h.gate = null;
        expect((await Promise.all(held)).map((a) => a.status)).toEqual([200, 200]);
        const seen = (await Promise.all(burst)).map((a) => a.status);
        expect([seen.filter((s) => s === 200).length, seen.filter((s) => s === 429).length]).toEqual([32, 28]);
        expect((await rpc(COOKIE(), json('a:b', 64 * KB))).status).toBe(200);
    }, timeBudget(20_000));

    describe('the room each request takes', () => {
        /** As Node hands them over. */
        const lower = (h: Record<string, string>) => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
        const at = (headers: Record<string, string>, path = '/api/services', method = 'POST') => {
            const req = Object.assign(Object.create(express.request), { method, url: path, headers: lower({ 'content-type': 'application/json', ...headers }) });
            return bodyPlaceOf(req, () => 'here');
        };
        const long = (n: number) => ({ 'content-length': String(n) });
        it.each<[string, Record<string, string>, unknown]>([
            ['no body', {}, null],
            ['a sign-out', { ...long(KB) }, null],
            ['a signed-out body', { ...long(KB + 1) }, { room: 'anyone', who: 'here', bytes: KB + 1 }],
            ['a signed-out body past its cap', { ...long(5000 * KB) }, { room: 'anyone', who: 'here', bytes: 64 * KB }],
            ['a signed-out body in chunks', { 'transfer-encoding': 'chunked' }, { room: 'anyone', who: 'here', bytes: 64 * KB }],
            ['a picture', { ...long(5000 * KB), 'content-type': 'image/png' }, null],
            ['a report of the browser', { ...long(9 * KB), 'content-type': 'application/csp-report' }, { room: 'anyone', who: 'here', bytes: 9 * KB }],
        ])('%s', (_what, headers, place) => { expect(at(headers)).toEqual(place); });
        it('only a POST: no other request has its body read', () => {
            for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE']) expect(at({ ...COOKIE(), ...long(64 * KB) }, '/api/live', method), method).toBeNull();
        });
        it('a member: by size, and on their own share', () => {
            const me = (at({ ...COOKIE(), ...long(64 * KB) }) as { who: string }).who;
            expect(me).toMatch(/^\d+$/);
            expect(at({ ...COOKIE(), ...long(KB) })).toBeNull();
            expect(at({ ...COOKIE(), ...long(KB + 1) })).toEqual({ room: 'small', who: me, bytes: KB + 1 });
            expect(at({ ...COOKIE(), ...long(8 * KB) })).toEqual({ room: 'small', who: me, bytes: 8 * KB });
            expect(at({ ...COOKIE(), ...long(8 * KB + 1) })).toEqual({ room: 'middling', who: me, bytes: 8 * KB + 1 });
            expect(at({ ...COOKIE(), ...long(64 * KB) })).toEqual({ room: 'middling', who: me, bytes: 64 * KB });
            expect(at({ ...COOKIE(), ...long(64 * KB + 1) })).toEqual({ room: 'large', who: me, bytes: 64 * KB + 1 });
            expect(at({ ...COOKIE(), 'transfer-encoding': 'chunked' })).toEqual({ room: 'large', who: me, bytes: MEMBER });
            expect(at({ ...COOKIE(), ...naming('warehouse:import_catalog'), ...long(9000 * KB) })).toEqual({ room: 'large', who: me, bytes: 9000 * KB });
            // Off the dispatcher the session earns no more than the anyone's size.
            expect(at({ ...COOKIE(), ...long(5000 * KB) }, '/api/portal')).toEqual({ room: 'middling', who: me, bytes: 64 * KB });
        });
    });

    it('a compressed body is refused at every size: 4 kB sent could be 4 MB held', async () => {
        const packed = gzipSync(json('wiki:update_page', MEMBER));
        expect(packed.length).toBeLessThan(8 * KB);
        for (const who of [COOKIE(), { ...COOKIE(), ...naming('warehouse:import_catalog') }, {}]) {
            const r = await post('/api/services', { 'content-type': 'application/json', 'content-encoding': 'gzip', ...who }, packed);
            expect([r.status, r.body.message]).toEqual([415, 'The request body is in an encoding this server does not read.']);
        }
        expect(h.dispatched).toEqual([]);
    });

    it('the session earns it at the dispatcher alone', async () => {
        const at = (path: string) => post(path, { 'content-type': 'application/json', ...COOKIE() }, json('a:b', 100 * KB));
        for (const path of ['/api/portal', '/api/query', '/api/live', '/anything']) expect((await at(path)).status, path).toBe(413);
        for (const path of ['/API/Services', '/api/services/', '/api/services?x=1']) expect((await at(path)).status, path).toBe(200);
    });

    it('a named import from a member who holds its permission: up to 10 MB', async () => {
        expect((await rpc({ ...COOKIE(), ...naming('warehouse:import_catalog') }, json('warehouse:import_catalog', 5000 * KB))).status).toBe(200);
        // The same live token in the header earns nothing: the member size.
        expect((await rpc({ ...BEARER(), ...naming('warehouse:import_catalog') }, json('warehouse:import_catalog', 5000 * KB))).status).toBe(413);
        const over = await rpc({ ...COOKIE(), ...naming('warehouse:import_catalog') }, json('warehouse:import_catalog', 10 * KB * KB + 1));
        expect([over.status, over.body.message]).toEqual([413, 'Request body too large. This request may carry at most 10 MB.']);
        expect(h.dispatched).toEqual(['warehouse:import_catalog']);
    });

    it('a named import from anyone else is read at the member size, and the dispatcher answers it', async () => {
        const big = json('wiki:import_pages', MEMBER + 1);
        const small = json('wiki:import_pages', 500 * KB);
        const sessionOf = (userId: number) => ({ cookie: `${SESSION_COOKIE_HOST}=${signToken({ userId, memberCreatedAt: '2026-01-01T00:00:00+00:00' })}` });
        const send = (body: string, userId = 5) => rpc({ ...sessionOf(userId), ...naming('wiki:import_pages') }, body);
        const holder = ['wiki:add_page'];
        const ahead = () => new Date(Date.now() + 60_000).toISOString();
        // The member's own sign-out is its own member (6): once this process has heard of it, the session earns the anyone's 64 kB
        // and no more, so a small save is 413 too, and the mark stays with that member alone.
        const cases: [string, () => void, number?][] = [
            ['no permission', () => { h.user = member(['warehouse:admin']); }],
            ['another org', () => { h.user = member(holder, { organizationId: 'org-2' }); }],
            ['no account', () => { h.user = null; }],
            ['a host with no org', () => { h.user = member(holder); h.ctx = { type: 'LANDING' }; }],
            ['a member with no org on a host with none', () => { h.user = member(holder, { organizationId: undefined }); h.ctx = { type: 'TENANT' }; }],
            ['signed out everywhere', () => { h.user = member(holder, { id: 6, tokensValidFrom: ahead() }); }, 6],
            ['the platform ended every session', () => { h.user = member(holder); h.watermark = ahead(); }],
        ];
        for (const [name, set, userId] of cases) {
            h.watermark = null;
            h.ctx = TENANT;
            h.dispatched.length = 0;
            set();
            expect((await send(big, userId)).status, name).toBe(413);
            expect(h.dispatched, name).toEqual([]);
            if (userId === 6) {
                expect((await send(small, userId)).status, name).toBe(413);
                expect(h.dispatched, name).toEqual([]);
                continue;
            }
            expect((await send(small, userId)).status, name).toBe(200);
            expect(h.dispatched, name).toEqual(['wiki:import_pages']);
        }
        // The same member with the permission: the control for every row above.
        h.watermark = null;
        h.ctx = TENANT;
        h.user = member(holder);
        expect((await send(big)).status).toBe(200);
    }, timeBudget(20_000));

    it('a body that carries another action than the one named is refused, large or small', async () => {
        for (const size of [1, 3000 * KB]) {
            const r = await rpc({ ...COOKIE(), ...naming('warehouse:import_catalog') }, json('support:file_report', size));
            expect([r.status, r.body.message]).toEqual([400, 'This request names one action and carries another.']);
        }
        // A name that is not an import's buys nothing, though this member holds that action's permission too.
        const other = Object.keys(fullPermissionMap).find((a) => fullPermissionMap[a] === 'warehouse:admin' && !(IMPORT_ACTIONS as readonly string[]).includes(a));
        expect(other).toBeTruthy();
        for (const action of ['support:file_report', other as string]) {
            expect((await rpc({ ...COOKIE(), ...naming(action) }, json(action, MEMBER + 1))).status, action).toBe(413);
        }
        expect(h.dispatched).toEqual([]);
    });

    it('an access read that fails is a fault to retry, and the maintenance window holds an import before its body', async () => {
        h.readFails = true;
        const failed = await rpc({ ...COOKIE(), ...naming('warehouse:import_catalog') }, json('warehouse:import_catalog', 3000 * KB));
        expect([failed.status, failed.body.message]).toEqual([503, 'Your access could not be checked. Try again.']);
        h.readFails = false;
        h.held = true;
        h.userReads = 0;
        const held = await post('/api/services', { 'content-type': 'application/json', 'content-length': '900000', ...COOKIE(), ...naming('warehouse:import_catalog') }, null);
        expect([held.status, held.body.code]).toEqual([503, 'PLATFORM_CLOSED']);
        expect(h.userReads).toBe(0);
        expect(h.dispatched).toEqual([]);
    });

    // An org lookup that failed is a fault to retry, never "no org" and a 413 at the member size.
    it('an import whose org lookup failed is refused as a fault to retry, before its body is read', async () => {
        h.ctx = { type: 'UNKNOWN', slug: 'org', unreadable: true };
        const failed = await rpc({ ...COOKIE(), ...naming('warehouse:import_catalog') }, json('warehouse:import_catalog', MEMBER + 1));
        expect([failed.status, failed.body.message]).toEqual([503, 'Your access could not be checked. Try again.']);
        expect(h.dispatched).toEqual([]);
    });

    it('every import is gated by a permission of its own, so no session alone is ever read that far', () => {
        for (const action of IMPORT_ACTIONS) {
            expect(PROTECTED_PREFIXES.some((p) => action.startsWith(p)), action).toBe(true);
            expect(fullPermissionMap[action], action).toMatch(/^[a-z]+:[a-z_:]+$/);
            expect(fullPermissionMap[action], action).not.toBe('user:manage:self');
        }
    });
});

describe('an upload is read by its handler, once the caller is known', () => {
    const png = { 'content-type': 'image/png' };
    const origin = { origin: 'https://org.myrsi.org' };
    it('a caller with no session is answered while the body is still unsent', async () => {
        const org = await post('/api/org/upload?for=wiki', { ...png, ...origin, 'content-length': '500000' }, null);
        expect(org.status).toBe(401);
        expect(h.stored).toEqual([]);
    });

    it('so is a member without the permission; a picture over the size is refused in words, one under it is stored', async () => {
        const head = { ...png, ...origin, ...COOKIE() };
        h.user = member([]);
        expect((await post('/api/org/upload?for=wiki', { ...head, 'content-length': '500000' }, null)).status).toBe(403);
        h.user = member(['wiki:add_page', 'wiki:edit_page']);
        const over = await post('/api/org/upload?for=wiki', head, Buffer.alloc(5 * 1024 * KB + 1, 1));
        expect([over.status, over.body.message]).toEqual([413, 'That image is over 5 MB. Shrink it and try again.']);
        expect((await post('/api/org/upload?for=wiki', head, Buffer.alloc(700 * KB, 1))).status).toBe(200);
        const text = await post('/api/org/upload?for=wiki', { ...head, 'content-type': 'text/plain' }, 'hello');
        expect([text.status, text.body.message]).toEqual([400, 'Empty or invalid image body']);
        expect(h.stored).toEqual([700 * KB]);
    });
});
