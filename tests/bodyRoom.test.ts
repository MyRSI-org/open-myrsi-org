// @vitest-environment node
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import http from 'node:http';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import compression from 'compression';
import express from 'express';
import { BODY_PACE_BYTES_PER_SECOND, BODY_PACE_GRACE_MS, BODY_ROOMS, BODY_ROOM_WORDS, bodyRoom, LEFT_BODY_HOLD_MS, type BodyRoomName } from '../api/bodyRoom';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The room bodies take while they are held, over real sockets: what one sender and the process may hold at once, and that every
// way a request can end gives its room back exactly once. A place never given back would refuse every large save until a restart,
// so each case ends by filling the sender's share again. What the real server.ts mounts it with, what each request takes, and a
// real burst, are in tests/bodyCaps.test.ts.
// =============================================================================

const MB = 1024 * 1024;
const { each: EACH, all: ALL } = BODY_ROOMS.large;
/** Four senders holding this fill the large room. */
const QUARTER = ALL / 4;
/** The answers the handler is keeping back, oldest first. */
const waiting: Array<() => void> = [];
let port = 0;
let server: http.Server;
let slowTimers: Array<() => void> = [];
/** Which of them were stopped once their handler had answered. */
let stopped: unknown[] = [];

beforeAll(async () => {
    const app = express();
    // A turn is taken before the room, as the counts' read ahead of it in server.ts takes one.
    app.use((_req, _res, next) => { setTimeout(next, 5); });
    app.use(bodyRoom((req) => {
        const bytes = Number(req.headers['x-brings'] ?? 0);
        return bytes ? { room: (req.headers['x-room'] ?? 'large') as BodyRoomName, who: String(req.headers.cookie), bytes } : null;
    }));
    app.post('/kept', (req, res) => { req.resume(); req.on('end', () => { waiting.push(() => { res.json({ ok: true }); }); }); });
    // As server.ts has it: the compression mounted after the room, its reader too slow for the whole of the answer.
    app.post('/large-answer', compression(), (req, res) => {
        req.resume();
        req.on('end', () => { res.type('text/plain'); res.write(randomBytes(64 * 1024).toString('hex')); (res as unknown as { flush: () => void }).flush(); });
    });
    app.post('/unread', () => undefined);
    app.post('/now', (req, res) => { req.resume(); req.on('end', () => { res.json({ ok: true }); }); });
    server = http.createServer(app);
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    port = (server.address() as net.AddressInfo).port;
});
afterAll(async () => { server.closeAllConnections(); await new Promise((r) => { server.close(r); }); });

const realSetTimeout = globalThis.setTimeout;
beforeEach(() => {
    slowTimers = [];
    stopped = [];
    // The hold after a sender left is run by hand; every other timer is real.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
        if (ms !== LEFT_BODY_HOLD_MS) return realSetTimeout(fn, ms, ...rest);
        slowTimers.push(fn);
        return { unref: () => undefined, wait: fn };
    }) as unknown as typeof setTimeout);
    const realClear = globalThis.clearTimeout;
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((timer?: { wait?: unknown }) => {
        if (timer?.wait) stopped.push(timer.wait);
        else realClear(timer as never);
    }) as typeof clearTimeout);
});
afterEach(() => { vi.restoreAllMocks(); });

let nextMember = 100;
const newMember = () => { nextMember += 1; return `member=${nextMember}`; };
const head = (path: string, cookie: string, brings: number, length: number, more = '') =>
    `POST ${path} HTTP/1.1\r\nHost: org.myrsi.org\r\nCookie: ${cookie}\r\nX-Brings: ${brings}\r\nContent-Length: ${length}\r\n${more}\r\n`;

/** One request on its own socket: the socket, and what it has been answered so far. */
async function open(text: string) {
    const socket = net.connect(port, '127.0.0.1');
    const seen = { text: '' };
    socket.on('data', (d) => { seen.text += String(d); });
    socket.on('error', () => undefined);
    await new Promise<void>((resolve) => { socket.once('connect', () => resolve()); });
    socket.write(text);
    return { socket, seen };
}
const until = (what: () => boolean) => vi.waitFor(() => { if (!what()) throw new Error('not yet'); }, { timeout: timeBudget(3000), interval: 5 });
const statusOf = (text: string) => Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0);
async function ask(cookie: string, brings: number, more = 'Connection: close\r\n'): Promise<{ status: number; text: string }> {
    const { socket, seen } = await open(head('/now', cookie, brings, 0, more));
    await until(() => statusOf(seen.text) > 0);
    socket.destroy();
    return { status: statusOf(seen.text), text: seen.text };
}
/** Whether the whole of the member's room is free: one request that fills it is answered. */
const roomIsWhole = async (cookie: string) => (await ask(cookie, EACH)).status === 200;

async function keep(cookie: string, brings: number) {
    const before = waiting.length;
    const one = await open(head('/kept', cookie, brings, 0));
    await until(() => waiting.length === before + 1);
    return one;
}
async function answerAll(): Promise<void> {
    for (const answer of waiting.splice(0)) answer();
}

describe('the room bodies take', () => {
    it('one member holds three of the largest saves; a fourth is refused in words, and a small save still passes', async () => {
        const me = newMember();
        const kept = [await keep(me, 4 * MB), await keep(me, 4 * MB), await keep(me, 4 * MB)];
        const fourth = await ask(me, 65 * 1024, '');
        expect(fourth.status).toBe(429);
        expect(fourth.text).toContain(JSON.stringify({ success: false, message: BODY_ROOM_WORDS }));
        expect(fourth.text).toMatch(/\r\nRetry-After: 2\r\n/i);
        // Closed on a body half sent, a proxy in front would answer a bare 502 in place of the words.
        expect(fourth.text).not.toMatch(/\r\nConnection: close\r\n/i);
        expect(fourth.text).toMatch(/\r\nCache-Control: private, no-store\r\n/i);
        expect((await ask(me, 0)).status).toBe(200);
        // Another member has their own.
        expect((await ask(newMember(), 4 * MB)).status).toBe(200);
        await answerAll();
        await until(() => kept.every((k) => statusOf(k.seen.text) === 200));
        expect(await roomIsWhole(me)).toBe(true);
        for (const k of kept) k.socket.destroy();
    });

    it('it counts what a request brings, so many middling saves pass where few of the largest do', async () => {
        const me = newMember();
        const kept = await Promise.all(Array.from({ length: 20 }, () => open(head('/kept', me, 100 * 1024, 0))));
        await until(() => waiting.length === 20);
        expect((await ask(me, 4 * MB)).status).toBe(200);
        await answerAll();
        for (const k of kept) k.socket.destroy();
        await until(() => kept.every((k) => k.socket.destroyed));
        expect(await roomIsWhole(me)).toBe(true);
    });

    it('the process holds 32 MB of them over every member, and no more', async () => {
        const members = Array.from({ length: 4 }, newMember);
        const kept: Array<Awaited<ReturnType<typeof open>>> = [];
        for (const m of members) kept.push(await keep(m, QUARTER));
        const late = newMember();
        expect((await ask(late, 65 * 1024)).status).toBe(429);
        expect((await ask(late, 0)).status).toBe(200);
        await answerAll();
        await until(() => kept.every((k) => statusOf(k.seen.text) === 200));
        expect((await ask(late, 65 * 1024)).status).toBe(200);
        for (const m of members) expect(await roomIsWhole(m)).toBe(true);
        for (const k of kept) k.socket.destroy();
    });

    it('a sender who leaves half-way gives the room back at once', async () => {
        const me = newMember();
        const half = await open(`${head('/kept', me, EACH, 1000)}only this`);
        await until(() => half.socket.bytesWritten > 0);
        await vi.waitFor(async () => { expect((await ask(me, 65 * 1024)).status).toBe(429); }, { timeout: timeBudget(3000) });
        half.socket.destroy();
        await vi.waitFor(async () => { expect(await roomIsWhole(me)).toBe(true); }, { timeout: timeBudget(3000) });
        expect(slowTimers).toHaveLength(0);
    });

    it('a sender who leaves once the whole body arrived keeps it counted while its handler may hold it, then gives it back once', async () => {
        const me = newMember();
        const one = await keep(me, EACH);
        // A reset: a plain close leaves Node to finish the answer first, and the room goes with it as usual.
        one.socket.resetAndDestroy();
        await until(() => slowTimers.length === 1);
        expect((await ask(me, 65 * 1024)).status).toBe(429);
        // The longest wait gives it back; the handler answering nobody later gives nothing back twice.
        slowTimers[0]();
        await answerAll();
        const again = await keep(me, EACH);
        expect((await ask(me, 65 * 1024)).status).toBe(429);
        await answerAll();
        await until(() => statusOf(again.seen.text) === 200);
        again.socket.destroy();
        expect(await roomIsWhole(me)).toBe(true);
    });

    it('a sender who left is counted until their handler answers, however long it takes, and no longer', async () => {
        const me = newMember();
        const one = await keep(me, EACH);
        one.socket.resetAndDestroy();
        await until(() => slowTimers.length === 1);
        expect((await ask(me, 65 * 1024)).status).toBe(429);
        await answerAll();
        expect(await roomIsWhole(me)).toBe(true);
        // Its wait is stopped too: left running, it would keep the whole body in memory while the room counts nothing.
        expect(stopped).toEqual([slowTimers[0]]);
        // The wait running out afterwards gives nothing back twice.
        const again = await keep(me, EACH);
        slowTimers[0]();
        expect((await ask(me, 65 * 1024)).status).toBe(429);
        await answerAll();
        await until(() => statusOf(again.seen.text) === 200);
        again.socket.destroy();
    });

    it('a compressed answer cut short by its reader gives the room back at once', async () => {
        const me = newMember();
        const one = await open(head('/large-answer', me, EACH, 0, 'Accept-Encoding: gzip\r\n'));
        await until(() => statusOf(one.seen.text) === 200);
        expect(one.seen.text).toMatch(/\r\nContent-Encoding: gzip\r\n/i);
        expect((await ask(me, 65 * 1024)).status).toBe(429);
        one.socket.resetAndDestroy();
        await vi.waitFor(async () => { expect(await roomIsWhole(me)).toBe(true); }, { timeout: timeBudget(3000) });
        expect(slowTimers).toHaveLength(0);
    });

    it('many requests sent together down one connection add one listener to it', async () => {
        const me = newMember();
        const conns: net.Socket[] = [];
        const onConn = (s: net.Socket) => { conns.push(s); };
        server.on('connection', onConn);
        const before = waiting.length;
        const one = await open(head('/kept', me, 1024, 0));
        await until(() => waiting.length === before + 1);
        const alone = conns[0].listenerCount('close');
        one.socket.write(head('/kept', me, 1024, 0).repeat(30));
        await until(() => waiting.length === before + 31);
        expect(conns[0].listenerCount('close')).toBe(alone);
        server.off('connection', onConn);
        one.socket.resetAndDestroy();
        await until(() => slowTimers.length === 31);
        await answerAll();
        expect(await roomIsWhole(me)).toBe(true);
    });

    it('a refused sender still sending reads the words, and its connection carries the next request', async () => {
        const me = newMember();
        const held = await keep(me, EACH);
        const size = 4 * MB;
        const one = await open(head('/now', me, size, size));
        await until(() => statusOf(one.seen.text) === 429);
        one.seen.text = '';
        one.socket.write(Buffer.alloc(size, 32));
        one.socket.write(head('/now', me, 0, 0));
        await until(() => statusOf(one.seen.text) === 200);
        one.socket.destroy();
        await answerAll();
        await until(() => statusOf(held.seen.text) === 200);
        held.socket.destroy();
    });

    describe('room said but not used', () => {
        /** The process filled by senders who sent `sent` bytes of what they said; `later` moves the clock on. */
        async function filled(sent: number) {
            const members = Array.from({ length: 4 }, newMember);
            const idle = await Promise.all(members.map((m) => open(head('/kept', m, QUARTER, QUARTER))));
            for (const one of idle) one.socket.write(Buffer.alloc(sent, 32));
            const late = newMember();
            await vi.waitFor(async () => { expect((await ask(late, 65 * 1024)).status).toBe(429); }, { timeout: timeBudget(3000) });
            await new Promise((done) => { realSetTimeout(done, 50); });
            return { idle, late, members };
        }
        const later = (ms: number) => { const now = Date.now(); vi.spyOn(Date, 'now').mockImplementation(() => now + ms); };

        it('a body that has all but stopped gives its place to a save that needs it, and only as many as it needs', async () => {
            const { idle, late, members } = await filled(1);
            later(BODY_PACE_GRACE_MS + 1000);
            expect((await ask(late, 4 * MB)).status).toBe(200);
            await until(() => idle.filter((one) => one.socket.destroyed).length === 1);
            vi.mocked(Date.now).mockRestore();
            for (const one of idle) one.socket.destroy();
            await vi.waitFor(async () => { for (const m of members) expect(await roomIsWhole(m)).toBe(true); }, { timeout: timeBudget(3000) });
        });

        it('a body inside its first seconds, or keeping pace, keeps its place', async () => {
            const { idle, late } = await filled(BODY_PACE_BYTES_PER_SECOND * 7);
            later(BODY_PACE_GRACE_MS - 1000);
            expect((await ask(late, 4 * MB)).status).toBe(429);
            vi.mocked(Date.now).mockRestore();
            later(BODY_PACE_GRACE_MS + 1000);
            expect((await ask(late, 4 * MB)).status).toBe(429);
            expect(idle.some((one) => one.socket.destroyed)).toBe(false);
            vi.mocked(Date.now).mockRestore();
            for (const one of idle) one.socket.destroy();
            await vi.waitFor(async () => { expect(await roomIsWhole(late)).toBe(true); }, { timeout: timeBudget(3000) });
        });

        it('a body we have not begun to read waits on us, and is never cut', async () => {
            const members = Array.from({ length: 4 }, newMember);
            const unread = await Promise.all(members.map((m) => open(head('/unread', m, QUARTER, QUARTER))));
            for (const one of unread) one.socket.write(Buffer.alloc(1000, 32));
            const late = newMember();
            await vi.waitFor(async () => { expect((await ask(late, 65 * 1024)).status).toBe(429); }, { timeout: timeBudget(3000) });
            later(60_000);
            expect((await ask(late, 4 * MB)).status).toBe(429);
            expect(unread.some((one) => one.socket.destroyed)).toBe(false);
            vi.mocked(Date.now).mockRestore();
            for (const one of unread) one.socket.destroy();
            await vi.waitFor(async () => { expect(await roomIsWhole(late)).toBe(true); }, { timeout: timeBudget(3000) });
        });

        it("a member's own full room cuts nobody off, and a body that arrived whole is never cut", async () => {
            const members = Array.from({ length: 4 }, newMember);
            const kept: Array<Awaited<ReturnType<typeof open>>> = [];
            for (const m of members) kept.push(await keep(m, QUARTER));
            later(60_000);
            expect((await ask(newMember(), 4 * MB)).status).toBe(429);
            expect((await ask(members[0], 65 * 1024)).status).toBe(429);
            expect(kept.some((k) => k.socket.destroyed)).toBe(false);
            vi.mocked(Date.now).mockRestore();
            await answerAll();
            await until(() => kept.every((k) => statusOf(k.seen.text) === 200));
            for (const k of kept) k.socket.destroy();
        });
    });

    it('a sender gone before the room is asked for takes none', async () => {
        const me = newMember();
        for (let i = 0; i < 5; i += 1) {
            const { socket } = await open(head('/kept', me, EACH, 1000));
            socket.destroy();
        }
        await new Promise((r) => { realSetTimeout(r, 60); });
        expect(await roomIsWhole(me)).toBe(true);
    });

    // Two requests sent together on one connection: the second's answer waits its turn, and says nothing when the connection closes.
    it('an answer still waiting its turn on a connection that closes gives its room back', async () => {
        const me = newMember();
        const before = waiting.length;
        const both = await open(head('/kept', me, 6 * MB, 0) + head('/kept', me, 6 * MB, 0));
        await until(() => waiting.length === before + 2);
        expect((await ask(me, 65 * 1024)).status).toBe(429);
        both.socket.resetAndDestroy();
        await until(() => slowTimers.length === 2);
        waiting.length = 0;
        for (const fire of slowTimers) fire();
        expect(await roomIsWhole(me)).toBe(true);
    });

    it('a kept-open connection carries one large save after another, and is left with no listener of ours', async () => {
        const me = newMember();
        const conns: net.Socket[] = [];
        const onConn = (s: net.Socket) => { conns.push(s); };
        server.on('connection', onConn);
        const one = await open(head('/now', me, EACH, 0));
        await until(() => statusOf(one.seen.text) === 200);
        const idle = conns[0].listenerCount('close');
        for (let i = 0; i < 15; i += 1) {
            one.seen.text = '';
            one.socket.write(head('/now', me, EACH, 0));
            await until(() => statusOf(one.seen.text) > 0);
            expect(statusOf(one.seen.text)).toBe(200);
        }
        server.off('connection', onConn);
        await until(() => conns[0].listenerCount('close') === idle);
        one.socket.destroy();
    });

    it('four rooms: a full one refuses its own and nothing of the others, and together they are what the process can hold', async () => {
        expect(Object.values(BODY_ROOMS).reduce((n, r) => n + r.all, 0)).toBe(60 * MB);
        const inRoom = (room: BodyRoomName) => `X-Room: ${room}\r\nConnection: close\r\n`;
        for (const room of ['middling', 'small', 'anyone'] as const) {
            const { each, all } = BODY_ROOMS[room];
            const senders = Array.from({ length: all / each }, newMember);
            const kept: Array<Awaited<ReturnType<typeof open>>> = [];
            for (const who of senders) {
                const before = waiting.length;
                kept.push(await open(head('/kept', who, each, 0, `X-Room: ${room}\r\n`)));
                await until(() => waiting.length === before + 1);
            }
            expect((await ask(senders[0], 9 * 1024, inRoom(room))).status).toBe(429);
            expect((await ask(newMember(), 9 * 1024, inRoom(room))).status).toBe(429);
            for (const other of (Object.keys(BODY_ROOMS) as BodyRoomName[]).filter((r) => r !== room)) {
                expect((await ask(senders[0], BODY_ROOMS[other].each, inRoom(other))).status, `${room} full, ${other}`).toBe(200);
            }
            await answerAll();
            await until(() => kept.every((k) => statusOf(k.seen.text) === 200));
            for (const k of kept) k.socket.destroy();
            for (const who of senders) expect((await ask(who, each, inRoom(room))).status).toBe(200);
        }
    });
});
