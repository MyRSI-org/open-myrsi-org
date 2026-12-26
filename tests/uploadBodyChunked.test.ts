// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import net from 'node:net';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// An upload sent chunked (no declared length) is counted as it arrives and refused the moment it passes the limit, answered at
// once with the words; a body that stalls is answered unread after its bound. The body parser alone drains the rest of an
// over-limit body before it says, so 800 kB chunked and then a stall was never answered. The real readUploadBody, behind a real
// HTTP server, over a raw socket.
// =============================================================================

import { readUploadBody } from '../lib/uploadBody';

let server: Server;
let port = 0;
const LIMIT_WORDS = 'Image too large (max 750KB).';

beforeAll(async () => {
    const app = express();
    app.post('/up', async (req, res) => {
        const sent = await readUploadBody(req, res, '750kb', { idleMs: timeBudget(400), totalMs: timeBudget(3000) });
        if (sent.kind === 'too_large') { res.status(413).json({ message: LIMIT_WORDS }); return; }
        if (sent.kind !== 'bytes') { res.status(400).json({ message: 'Empty or invalid image body' }); return; }
        res.status(200).json({ bytes: sent.bytes.length });
    });
    await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
    port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
});

const HEAD = 'POST /up HTTP/1.1\r\nHost: t\r\nContent-Type: image/png\r\nTransfer-Encoding: chunked\r\n\r\n';
const chunk = (b: Buffer): Buffer => Buffer.concat([Buffer.from(`${b.length.toString(16)}\r\n`), b, Buffer.from('\r\n')]);
const LAST = Buffer.from('0\r\n\r\n');
const statusOf = (text: string) => Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0);

/** Send the head and these chunks, never ending unless `end`; what came back by the deadline (null for nothing), and when. */
function exchange(chunks: Buffer[], end: boolean, deadlineMs: number): Promise<{ text: string; ms: number } | null> {
    return new Promise((resolve) => {
        const socket = net.connect(port, '127.0.0.1');
        const t0 = Date.now();
        let text = '';
        let firstAt = -1;
        let settled = false;
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            resolve(text ? { text, ms: firstAt } : null);
        };
        const timer = setTimeout(finish, deadlineMs);
        socket.on('data', (d) => {
            if (firstAt < 0) firstAt = Date.now() - t0;
            text += d.toString('latin1');
            if (text.includes('\r\n\r\n') && /"}$|}$/.test(text.trimEnd())) finish();
        });
        socket.on('end', finish);
        socket.on('error', finish);
        socket.write(HEAD);
        for (const c of chunks) socket.write(chunk(c));
        if (end) socket.write(LAST);
    });
}

describe('A chunked upload is answered', () => {
    it('800 kB chunked, then a stall: 413 with its words within a second', async () => {
        const parts = Array.from({ length: 8 }, () => Buffer.alloc(100 * 1024, 7));
        const got = await exchange(parts, false, timeBudget(5000));
        expect(got, 'no answer before the deadline').not.toBeNull();
        expect(statusOf(got?.text ?? '')).toBe(413);
        expect(got?.text).toContain(LIMIT_WORDS);
        expect(got?.ms).toBeLessThan(timeBudget(1000));
    });

    it('a chunked body under the limit: read as today', async () => {
        const got = await exchange([Buffer.alloc(3000, 1), Buffer.alloc(2000, 2)], true, timeBudget(3000));
        expect(statusOf(got?.text ?? '')).toBe(200);
        expect(got?.text).toContain('"bytes":5000');
    });

    it('a chunked body under the limit that stalls: answered unread after its bound, never held open unanswered', async () => {
        const got = await exchange([Buffer.alloc(2000, 1)], false, timeBudget(5000));
        expect(got, 'no answer before the deadline').not.toBeNull();
        expect(statusOf(got?.text ?? '')).toBe(400);
        expect(got?.ms).toBeLessThan(timeBudget(2000));
    });

    it('a declared length over the limit: refused unread, as today', async () => {
        const got = await new Promise<string>((resolve) => {
            const socket = net.connect(port, '127.0.0.1');
            let text = '';
            const timer = setTimeout(() => { socket.destroy(); resolve(text); }, timeBudget(3000));
            socket.on('data', (d) => { text += d.toString('latin1'); if (text.includes(LIMIT_WORDS)) { clearTimeout(timer); socket.destroy(); resolve(text); } });
            socket.write('POST /up HTTP/1.1\r\nHost: t\r\nContent-Type: image/png\r\nContent-Length: 5242880\r\n\r\n');
            socket.write(Buffer.alloc(10));
        });
        expect(statusOf(got)).toBe(413);
    });
});
