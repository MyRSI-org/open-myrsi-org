import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type net from 'node:net';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// What the guard refuses to reach, range by range, and that a request it makes always ends. The real safeShardFetch over a real
// socket: only the dial is steered, from https to a server of this file's own.
// =============================================================================

const h = vi.hoisted(() => ({ port: 0, sockets: new Set<unknown>() }));
vi.mock('node:https', async (importOriginal) => {
    const { request } = await import('node:http');
    return {
        ...(await importOriginal<object>()),
        request: (url: string, opts: { method: string; headers: Record<string, string>; timeout: number }, cb: (res: http.IncomingMessage) => void) =>
            request({ host: '127.0.0.1', port: h.port, path: new URL(url).pathname, method: opts.method, headers: opts.headers, timeout: opts.timeout, agent: false }, cb),
    };
});

import { isBlockedIp, safeShardFetch } from '../lib/ssrfGuard';

describe('what is refused, range by range: the first address, the last, and the neighbours that are not in it', () => {
    const REFUSED: Array<[string, string, string]> = [
        ['0.0.0.0/8', '0.0.0.0', '0.255.255.255'],
        ['10.0.0.0/8', '10.0.0.0', '10.255.255.255'],
        ['100.64.0.0/10', '100.64.0.0', '100.127.255.255'],
        ['127.0.0.0/8', '127.0.0.0', '127.255.255.255'],
        ['169.254.0.0/16', '169.254.0.0', '169.254.255.255'],
        ['172.16.0.0/12', '172.16.0.0', '172.31.255.255'],
        ['192.0.0.0/24', '192.0.0.0', '192.0.0.255'],
        ['192.0.2.0/24', '192.0.2.0', '192.0.2.255'],
        ['192.88.99.0/24', '192.88.99.0', '192.88.99.255'],
        ['192.168.0.0/16', '192.168.0.0', '192.168.255.255'],
        ['198.18.0.0/15', '198.18.0.0', '198.19.255.255'],
        ['198.51.100.0/24', '198.51.100.0', '198.51.100.255'],
        ['203.0.113.0/24', '203.0.113.0', '203.0.113.255'],
        ['224.0.0.0/3', '224.0.0.0', '255.255.255.255'],
        ['::/128 and ::1', '::', '::1'],
        ['IPv4-mapped, private', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe'],
        ['IPv4-mapped, benchmarking', '::ffff:198.18.0.1', '::ffff:c613:ffff'],
        ['IPv4-compatible, private', '::10.0.0.1', '::7f00:1'],
        ['IPv4-translated', '::ffff:0:8.8.8.8', '::ffff:0:a00:1'],
        ['64:ff9b::/96, private inside', '64:ff9b::10.0.0.1', '64:ff9b::a9fe:a9fe'],
        ['64:ff9b:1::/48', '64:ff9b:1::', '64:ff9b:1:ffff:ffff:ffff:808:808'],
        ['100::/64', '100::', '100::ffff:ffff:ffff:ffff'],
        ['Teredo 2001::/32', '2001::', '2001:0:ffff:ffff:ffff:ffff:ffff:ffff'],
        ['2001::/23', '2001:2::1', '2001:1ff:ffff::1'],
        ['2001:db8::/32', '2001:db8::', '2001:db8:ffff::1'],
        ['6to4, private inside', '2002:a00:1::1', '2002:c0a8:ffff::1'],
        ['6to4, link-local inside', '2002:a9fe:a9fe::1', '2002:7f00:1::'],
        ['3fff::/20', '3fff::', '3fff:fff:ffff::1'],
        ['5f00::/16', '5f00::1', '5f00:ffff::1'],
        ['4000::/3', '4000::1', '5fff::1'],
        ['fc00::/7', 'fc00::', 'fdff:ffff::1'],
        ['fe80::/10', 'fe80::1', 'febf::1'],
        ['fec0::/10', 'fec0::1', 'feff::1'],
        ['ff00::/8', 'ff00::1', 'ffff::1'],
    ];
    it.each(REFUSED)('%s', (_range, first, last) => {
        expect(isBlockedIp(first), first).toBe(true);
        expect(isBlockedIp(last), last).toBe(true);
    });

    it('a public host beside one is reached as it was', () => {
        for (const ip of [
            '1.0.0.0', '9.255.255.255', '11.0.0.0', '100.63.255.255', '100.128.0.0', '126.255.255.255', '128.0.0.0', '169.253.255.255', '169.255.0.0', '172.15.255.255', '172.32.0.0',
            '192.0.1.0', '192.0.3.0', '192.88.98.255', '192.88.100.0', '192.167.255.255', '192.169.0.0', '198.17.255.255', '198.20.0.0', '198.51.99.255', '198.51.101.0',
            '203.0.112.255', '203.0.114.0', '223.255.255.255',
            '2000::1', '2001:200::1', '2001:db7:ffff::1', '2001:db9::1', '2606:4700:4700::1111', '2002:808:808::1', '3ffe::1', '3fff:1000::1', '::ffff:1.1.1.1', '64:ff9b::8.8.8.8',
        ]) expect(isBlockedIp(ip), ip).toBe(false);
    });
});

describe('a request always ends', () => {
    let server: http.Server;
    const sockets = new Set<net.Socket>();
    const timers = new Set<ReturnType<typeof setInterval>>();
    beforeAll(async () => {
        server = http.createServer((req, res) => {
            if (req.url === '/ok') { res.end('fine'); return; }
            if (req.url === '/never') return;
            if (req.url === '/cut') { res.writeHead(200, { 'content-length': '100' }); res.write('half'); setTimeout(() => res.socket?.destroy(), 20); return; }
            if (req.url === '/cut-chunked') { res.writeHead(200); res.write('half'); setTimeout(() => res.socket?.destroy(), 20); return; }
            if (req.url === '/big') { res.end('x'.repeat(5000)); return; }
            if (req.url === '/moved') { res.writeHead(302, { location: 'http://127.0.0.1/' }); res.end(); return; }
            // A byte every 20 ms, for ever: the line is never quiet.
            res.writeHead(200);
            const t = setInterval(() => res.write('.'), 20);
            timers.add(t);
            res.on('close', () => { clearInterval(t); timers.delete(t); });
        });
        server.on('connection', (s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
        h.port = (server.address() as net.AddressInfo).port;
    });
    afterAll(async () => {
        for (const t of timers) clearInterval(t);
        for (const s of sockets) s.destroy();
        await new Promise<void>((r) => server.close(() => r()));
    });

    const fetchOf = (path: string, opts: Parameters<typeof safeShardFetch>[1] = {}) => safeShardFetch(`https://shard.example.org${path}`, opts);
    const gone = async () => { for (let i = 0; i < 100 && sockets.size > 0; i += 1) await new Promise((r) => setTimeout(r, 10)); return sockets.size; };

    it('an answer is an answer', async () => {
        expect(await fetchOf('/ok')).toEqual({ status: 200, body: 'fine' });
    });

    it('one that drips is ended at the deadline, its line closed', async () => {
        const started = performance.now();
        await expect(fetchOf('/drip', { timeoutMs: 5_000, deadlineMs: 300 })).rejects.toThrow('Shard request timed out.');
        expect(performance.now() - started).toBeLessThan(timeBudget(3_000));
        expect(await gone()).toBe(0);
    }, timeBudget(10_000));

    it('with no deadline said it is twice the quiet time', async () => {
        const started = performance.now();
        await expect(fetchOf('/drip', { timeoutMs: 200 })).rejects.toThrow('Shard request timed out.');
        expect(performance.now() - started).toBeLessThan(timeBudget(3_000));
    }, timeBudget(10_000));

    it('one that says nothing is ended by the quiet time', async () => {
        await expect(fetchOf('/never', { timeoutMs: 150, deadlineMs: 60_000 })).rejects.toThrow('Shard request timed out.');
    }, timeBudget(10_000));

    it.each(['/cut', '/cut-chunked'])('one cut mid-body is an error, never a wait and never half an answer (%s)', async (path) => {
        await expect(fetchOf(path, { timeoutMs: 60_000, deadlineMs: 60_000 })).rejects.toThrow();
    }, timeBudget(5_000));

    it('one too big, and one that points elsewhere, end as they did', async () => {
        await expect(fetchOf('/big', { maxBytes: 1000 })).rejects.toThrow('Shard response exceeded size limit.');
        await expect(fetchOf('/moved')).rejects.toThrow('Shard returned a redirect');
    });
});
