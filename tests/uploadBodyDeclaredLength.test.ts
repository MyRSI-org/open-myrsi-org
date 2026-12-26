// @vitest-environment node
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import net from 'node:net';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// Security stage 3 (edges lens LOW 3): an upload whose declared length is over the route's limit is refused before a byte is read.
// The body parser alone reads such a body to its end before it answers, so a sender that declared 5 MB and sent 10 B got no answer
// at all. The real readUploadBody, behind a real HTTP server, over a raw socket.
// =============================================================================

import { readUploadBody, uploadLimitBytes } from '../lib/uploadBody';

let server: Server;
let port = 0;

beforeAll(async () => {
    const app = express();
    app.post('/up', async (req, res) => {
        const sent = await readUploadBody(req, res, '750kb');
        if (sent.kind === 'too_large') { res.status(413).json({ message: 'Image too large (max 750KB).' }); return; }
        if (sent.kind !== 'bytes') { res.status(400).json({ message: 'Empty or invalid image body' }); return; }
        res.status(200).json({ bytes: sent.bytes.length });
    });
    await new Promise<void>((done) => { server = app.listen(0, '127.0.0.1', () => done()); });
    port = (server.address() as AddressInfo).port;
});
afterAll(async () => { await new Promise<void>((done) => server.close(() => done())); });

/** Send raw request bytes; resolve with what came back by the deadline (null for nothing), and whether the server ended the connection. */
function exchange(head: string, body: Buffer, deadlineMs: number): Promise<{ text: string; closed: boolean } | null> {
    return new Promise((resolve) => {
        const socket = net.connect(port, '127.0.0.1');
        let text = '';
        let settled = false;
        const finish = (v: { text: string; closed: boolean } | null) => { if (settled) return; settled = true; clearTimeout(timer); socket.destroy(); resolve(v); };
        const timer = setTimeout(() => finish(text ? { text, closed: false } : null), deadlineMs);
        socket.on('data', (d) => { text += d.toString('latin1'); });
        socket.on('end', () => finish({ text, closed: true }));
        socket.on('error', () => finish(text ? { text, closed: true } : null));
        socket.write(head);
        socket.write(body);
    });
}
const statusOf = (text: string) => Number(/^HTTP\/1\.1 (\d{3})/.exec(text)?.[1] ?? 0);

describe('readUploadBody refuses a declared length over its limit unread', () => {
    it('declared 5 MB, 10 B sent: 413 in its words at once, with the rest never sent', async () => {
        const head = 'POST /up HTTP/1.1\r\nHost: t\r\nContent-Type: image/png\r\nContent-Length: 5242880\r\n\r\n';
        const got = await exchange(head, Buffer.alloc(10), timeBudget(3000));
        expect(got, 'no answer before the deadline').not.toBeNull();
        expect(statusOf(got?.text ?? '')).toBe(413);
        expect(got?.text).toContain('Image too large (max 750KB).');
    });

    it('a body within the limit is still read; one just over the limit declared is refused', async () => {
        const small = Buffer.alloc(2000, 1);
        const ok = await exchange(`POST /up HTTP/1.1\r\nHost: t\r\nContent-Type: image/png\r\nContent-Length: ${small.length}\r\nConnection: close\r\n\r\n`, small, timeBudget(3000));
        expect(statusOf(ok?.text ?? '')).toBe(200);
        expect(ok?.text).toContain('"bytes":2000');
        const over = uploadLimitBytes('750kb') + 1;
        const refused = await exchange(`POST /up HTTP/1.1\r\nHost: t\r\nContent-Type: image/png\r\nContent-Length: ${over}\r\n\r\n`, Buffer.alloc(0), timeBudget(3000));
        expect(statusOf(refused?.text ?? '')).toBe(413);
    });

    it('the limit reads as the parser reads it', () => {
        expect(uploadLimitBytes('750kb')).toBe(750 * 1024);
        expect(uploadLimitBytes('5mb')).toBe(5 * 1024 * 1024);
        expect(() => uploadLimitBytes('lots')).toThrow();
    });
});
