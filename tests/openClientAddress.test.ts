import { afterEach, describe, expect, it, vi } from 'vitest';
import express, { type Request } from 'express';
import { createServer, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getClientIp, isSharedAddress, visitorKey } from '../lib/clientIp';
import { trustProxyHops } from '../lib/installation';

// A header any visitor can write is not their address, unless the owner says a proxy of theirs writes it.
async function seen(headers: Record<string, string>, what: (req: Request) => unknown = getClientIp): Promise<string> {
    const app = express();
    app.set('trust proxy', trustProxyHops());
    app.get('/', (req, res) => { res.send(String(what(req))); });
    const server: Server = createServer(app);
    await new Promise<void>((ok) => { server.listen(0, '127.0.0.1', ok); });
    try {
        return await new Promise((ok, no) => {
            request({ port: (server.address() as AddressInfo).port, host: '127.0.0.1', headers }, (r) => {
                let body = '';
                r.on('data', (d) => { body += String(d); }).on('end', () => ok(body));
            }).on('error', no).end();
        });
    } finally { server.close(); }
}
const FORGED = { 'x-forwarded-for': '203.0.113.9', 'cf-connecting-ip': '203.0.113.9', 'x-real-ip': '203.0.113.9' };

describe('whose address a request has', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('by default a forged forwarded address is ignored: the connection\'s own is used', async () => {
        vi.stubEnv('TRUST_PROXY_HOPS', ''); vi.stubEnv('TRUST_CF_PROXY', '');
        expect(await seen(FORGED)).toBe('127.0.0.1');
    });

    it('so it is with the two settings not there at all, as on a server that never heard of them', async () => {
        vi.stubEnv('TRUST_PROXY_HOPS', undefined); vi.stubEnv('TRUST_CF_PROXY', undefined);
        expect(process.env).not.toHaveProperty('TRUST_PROXY_HOPS');
        expect(await seen(FORGED)).toBe('127.0.0.1');
        expect(trustProxyHops()).toBe(0);
    });

    it('with one trusted proxy the last address is read, so one a visitor put in front of it is still ignored', async () => {
        vi.stubEnv('TRUST_PROXY_HOPS', '1'); vi.stubEnv('TRUST_CF_PROXY', '');
        expect(await seen({ 'x-forwarded-for': '203.0.113.9, 198.51.100.4', 'cf-connecting-ip': '203.0.113.9' })).toBe('198.51.100.4');
    });

    it('the Cloudflare header counts only when it is switched on', async () => {
        vi.stubEnv('TRUST_PROXY_HOPS', '1'); vi.stubEnv('TRUST_CF_PROXY', '1');
        expect(await seen({ 'x-forwarded-for': '198.51.100.4', 'cf-connecting-ip': '203.0.113.9' })).toBe('203.0.113.9');
    });

    it('an address that stands for everybody is never shut out: this machine or the own network, and only when the connection comes from there', async () => {
        vi.stubEnv('TRUST_CF_PROXY', '');
        const shared = (ip: string, headers: Record<string, string> = {}, from = ip) => isSharedAddress({ ip, headers, socket: { remoteAddress: from } } as unknown as Request);
        vi.stubEnv('TRUST_PROXY_HOPS', '');
        expect(await seen({}, isSharedAddress)).toBe('true');
        for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '10.0.0.4', '172.17.0.1', '::ffff:172.31.0.2', '192.168.1.9', '169.254.10.1', '100.64.0.9', '100.127.255.1', 'fd12::1', 'fe80::1']) expect(shared(ip), ip).toBe(true);
        for (const ip of ['198.51.100.4', `172.${32}.0.1`, '2001:db8::1', `100.${63}.0.1`, `100.${128}.0.1`, `169.${253}.0.1`, 'fec0::1']) expect(shared(ip), ip).toBe(false);
        // A header is the visitor's own to write: it lets nobody off, whether it names a proxy or an address of the own network.
        expect(shared('198.51.100.4', { 'x-forwarded-for': '203.0.113.9' })).toBe(false);
        expect(isSharedAddress({ ip: '10.0.0.4', headers: {} } as unknown as Request)).toBe(false);
        vi.stubEnv('TRUST_PROXY_HOPS', '1');
        expect(shared('10.0.0.4', { 'x-forwarded-for': '10.0.0.4' }, '198.51.100.4')).toBe(false);
        expect(shared('10.0.0.4', { 'x-forwarded-for': '10.0.0.4' }, '172.17.0.1')).toBe(true);
        expect(await seen({ 'x-forwarded-for': '203.0.113.9' }, isSharedAddress)).toBe('false');
    });

    it('nor is Cloudflare, as long as nobody said that it stands in front, and only when the connection really comes from there', () => {
        const shared = (ip: string, from = ip) => isSharedAddress({ ip, headers: { 'x-forwarded-for': ip }, socket: { remoteAddress: from } } as unknown as Request);
        const edge = [`172.${64}.0.1`, `172.${71}.255.254`, `162.${159}.10.1`, `104.${16}.0.9`, `104.${27}.3.4`, `198.41.${128}.1`, `131.0.${75}.255`, '2606:4700::1', '2a06:98c7:ffff::1', `::ffff:172.${64}.0.1`];
        const others = [`172.${63}.0.1`, `172.${72}.0.1`, `162.${160}.0.1`, `104.${28}.0.1`, `198.41.${127}.1`, `131.0.${76}.0`, '2606:4701::1', '2a06:98c8::1', '198.51.100.4'];
        vi.stubEnv('TRUST_CF_PROXY', '');
        for (const hops of ['', '1']) {
            vi.stubEnv('TRUST_PROXY_HOPS', hops);
            for (const ip of edge) { expect(shared(ip), ip).toBe(true); expect(shared(ip, '172.17.0.1'), ip).toBe(true); expect(shared(ip, '198.51.100.4'), ip).toBe(false); }
            for (const ip of others) { expect(shared(ip), ip).toBe(false); expect(shared(ip, '172.17.0.1'), ip).toBe(false); }
        }
        // Once it is said, every visitor has an address of their own, and Cloudflare's is one like any other.
        vi.stubEnv('TRUST_CF_PROXY', '1');
        for (const ip of edge) expect(shared(ip, '172.17.0.1'), ip).toBe(false);
    });

    it('behind a proxy nobody named, the setup limits still tell two visitors apart, by what that proxy wrote and not by what one typed', async () => {
        vi.stubEnv('TRUST_PROXY_HOPS', ''); vi.stubEnv('TRUST_CF_PROXY', '');
        const of = (h: string) => seen({ 'x-forwarded-for': h }, visitorKey);
        expect(await of('203.0.113.9')).not.toBe(await of('198.51.100.4'));
        expect(await of('1.1.1.1, 203.0.113.9')).toBe(await of('8.8.8.8, 203.0.113.9'));
        expect(visitorKey({ ip: '203.0.113.9', headers: { 'x-forwarded-for': '198.51.100.4' } } as unknown as Request)).toBe(visitorKey({ ip: '203.0.113.9', headers: {} } as unknown as Request));
    });

    it('a nonsense number of proxies trusts none', async () => {
        vi.stubEnv('TRUST_PROXY_HOPS', 'yes'); vi.stubEnv('TRUST_CF_PROXY', '');
        expect(await seen(FORGED)).toBe('127.0.0.1');
    });
});
