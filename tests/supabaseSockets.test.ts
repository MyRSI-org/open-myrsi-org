import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Agent } from 'undici';

// =============================================================================
// The one Supabase client keeps its sockets. undici closes the socket after every HEAD, so each exact count (`{ count:
// 'exact', head: true }`, 532 sites) dialled Supabase afresh: eight dials a signed-in boot. Held here on real sockets:
// twenty HEAD counts on one when the server says it keeps the connection; every one still answered, each on a socket of its
// own as before, when it does not say so; and an idle time longer than the cron's minute.
// =============================================================================

const agentOptions = vi.hoisted(() => [] as Array<{ keepAliveTimeout?: number; keepAliveMaxTimeout?: number }>);
vi.mock('undici', async (importOriginal) => {
    const actual = await importOriginal<typeof import('undici')>();
    class RecordedAgent extends actual.Agent {
        constructor(options?: Agent.Options) {
            super(options);
            agentOptions.push({ keepAliveTimeout: Number(options?.keepAliveTimeout), keepAliveMaxTimeout: Number(options?.keepAliveMaxTimeout) });
        }
    }
    return { ...actual, Agent: RecordedAgent };
});

const CRLF = String.fromCharCode(13, 10);
type Mode = 'keep-alive' | 'says nothing' | 'close' | 'stray body';
let mode: Mode = 'keep-alive';
let dialled = 0;
const open = new Set<Socket>();
const methods: string[] = [];
let server: http.Server;
let supabase: typeof import('../lib/supabaseServer').supabase;
const priorUrl = process.env.SUPABASE_URL;

beforeAll(async () => {
    server = http.createServer((req, res) => {
        methods.push(req.method ?? '');
        const headers: Record<string, string> = { 'content-type': 'application/json', 'content-range': '*/7' };
        if (mode === 'says nothing') { res.removeHeader('connection'); res.removeHeader('transfer-encoding'); } else if (mode !== 'stray body') headers.connection = mode;
        if (req.method !== 'HEAD') headers['content-length'] = '2';
        if (mode === 'stray body') {
            const stray = 'HTTP/1.1 200 OK' + CRLF + 'content-type: application/json' + CRLF + 'content-range: */99' + CRLF + 'content-length: 10' + CRLF + CRLF + '[{"id":99}]';
            req.socket.write(['HTTP/1.1 200 OK', 'connection: keep-alive', 'content-range: */7', '', ''].join(CRLF) + stray);
            return;
        }
        res.writeHead(200, headers);
        res.end(req.method === 'HEAD' ? undefined : '[]');
    });
    server.keepAliveTimeout = 60_000;
    server.on('connection', (s) => { dialled++; open.add(s); s.on('close', () => open.delete(s)); });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    process.env.SUPABASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    vi.resetModules();
    ({ supabase } = await import('../lib/supabaseServer'));
});

afterAll(async () => {
    process.env.SUPABASE_URL = priorUrl;
    for (const s of open) s.destroy();
    await new Promise<void>((resolve) => { server.close(() => resolve()); });
});

beforeEach(async () => {
    for (const s of open) s.destroy();
    open.clear();
    // The pool sees the cut before the next case asks of it (undici dials afresh while one is still landing).
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    dialled = 0;
    methods.length = 0;
});

/** One turn of the loop: undici checks an idle socket for stray bytes on it before it is used again. */
const turn = () => new Promise((resolve) => { setImmediate(resolve); });

async function counts(n: number): Promise<number[]> {
    const out: number[] = [];
    for (let i = 0; i < n; i++) {
        const { count, error } = await supabase.from('users').select('id', { count: 'exact', head: true });
        expect(error).toBeNull();
        out.push(count ?? -1);
        await turn();
    }
    return out;
}

describe('the Supabase pool', () => {
    it('twenty exact counts use one socket when the answer says keep-alive', async () => {
        mode = 'keep-alive';
        expect(await counts(20)).toEqual(Array(20).fill(7));
        expect(methods).toEqual(Array(20).fill('HEAD'));
        expect(dialled).toBe(1);
    });

    it('a read and a count share that socket', async () => {
        mode = 'keep-alive';
        for (let i = 0; i < 5; i++) {
            const { data } = await supabase.from('users').select('id').limit(1);
            expect(data).toEqual([]);
            await turn();
            await counts(1);
        }
        expect(dialled).toBe(1);
    });

    it.each<Mode>(['says nothing', 'close'])('an answer that %s is still answered, on a socket of its own as before', async (m) => {
        mode = m;
        expect(await counts(20)).toEqual(Array(20).fill(7));
        expect(dialled).toBe(20);
    });

    it('a server that sends a body with a HEAD never answers another read with it', async () => {
        mode = 'stray body';
        expect(await counts(5)).toEqual(Array(5).fill(7));
        mode = 'keep-alive';
        const { data } = await supabase.from('users').select('id').limit(1);
        expect(data).toEqual([]);
    });

    it('holds an idle socket past the cron tick that comes once a minute', () => {
        expect(agentOptions).toHaveLength(1);
        expect(agentOptions[0].keepAliveTimeout).toBeGreaterThan(60_000);
        expect(agentOptions[0].keepAliveMaxTimeout).toBeGreaterThanOrEqual(agentOptions[0].keepAliveTimeout ?? Infinity);
    });
});
