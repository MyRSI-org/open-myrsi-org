// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import https from 'node:https';
import net from 'node:net';
import { isAllowedPushEndpoint } from '../lib/pushEndpoint';

// =============================================================================
// Where a push goes. A device's endpoint is a string its browser sent: the string is held to the rule every outbound address is, and
// the socket the send opens reaches a public address whatever the name resolves to at that moment.
// =============================================================================

const h = vi.hoisted(() => ({
    resolvesTo: [{ address: '127.0.0.1', family: 4 }] as Array<{ address: string; family: number }>,
    sends: [] as Array<{ endpoint: string; options: { agent?: unknown } }>,
}));
vi.mock('node:dns', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:dns')>();
    const lookup = (_name: string, _opts: unknown, cb: (e: null, a: unknown) => void) => cb(null, h.resolvesTo);
    return { ...actual, lookup, default: { ...actual, lookup } };
});
// web-push 4's shape: named exports, no default (lib/pushTransport.ts reads the namespace).
vi.mock('web-push', () => ({
    setVapidDetails: () => undefined,
    sendNotification: async (sub: { endpoint: string }, _body: string, options: { agent?: unknown }) => { h.sends.push({ endpoint: sub.endpoint, options }); return { statusCode: 201 }; },
}));
let rows: Array<Record<string, unknown>> = [];
vi.mock('../lib/db/common', () => ({
    supabase: {
        from: () => {
            let after: string | null = null;
            const q: Record<string, unknown> = {};
            for (const m of ['select', 'in', 'order', 'limit', 'eq']) q[m] = () => q;
            q.gt = (_c: string, v: string) => { after = v; return q; };
            q.then = (ok: (v: unknown) => unknown) => ok({ data: rows.filter((r) => after === null || String(r.id) > after), error: null });
            return q;
        },
    },
}));

const { deliverPush } = await import('../lib/pushTransport');

const sub = (endpoint: string, n = 1) => ({ id: `id-${n}`, user_id: 5, subscription: { endpoint, keys: { p256dh: 'k', auth: 'a' } } });
const report = () => deliverPush([5], { title: 't', body: 'b' });
beforeEach(() => { h.sends.length = 0; rows = []; });

const listener = net.createServer((s) => s.destroy()).listen(0, '127.0.0.1');
afterAll(() => { listener.close(); });

describe('the endpoint as a string', () => {
    it.each([
        'https://fcm.googleapis.com/fcm/send/abc:def', 'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
        'https://wns2-par02p.notify.windows.com/w/?token=BQ%3d', 'https://web.push.apple.com/QGuQ', 'https://web.push.apple.com:443/x',
    ])('taken: %s', (e) => expect(isAllowedPushEndpoint(e)).toBe(true));

    it.each([
        'http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://[::1]/x', 'https://0x7f000001/x', 'https://2130706433/x', 'https://localhost/x',
        'https://localhost./x', 'https://metadata/x', 'https://push.local/x', 'https://push.local./x', 'https://db.internal/x', 'https://metadata.google.internal/x',
        'https://wiki.intranet/x', 'https://nas.lan/x', 'https://router.home/x', 'https://nas.home.arpa/x', 'https://dc.corp/x', 'https://a.localdomain/x',
        'https://a.private/x', 'https://fcm.googleapis.com./x', 'https://fcm.googleapis.com:8443/x', 'https://user:pw@fcm.googleapis.com/x',
        ' https://fcm.googleapis.com/x', 'https://fcm.googleapis.com/x\n', '', 'not a url', `https://fcm.googleapis.com/${'x'.repeat(2048)}`,
    ])('refused: %s', (e) => expect(isAllowedPushEndpoint(e)).toBe(false));

    it('anything that is not a string is refused', () => {
        for (const e of [null, undefined, 7, {}, ['https://fcm.googleapis.com/x']]) expect(isAllowedPushEndpoint(e)).toBe(false);
    });
});

describe('the send', () => {
    it('a stored endpoint the rule refuses is never handed to the sender', async () => {
        // A public host that is not a push service's (a member's own server) is never dialled either.
        rows = [sub('https://nas.lan/x', 1), sub('https://fcm.googleapis.com./x', 2), sub('https://fcm.googleapis.com/ok', 3), sub('https://push.example.org/x', 4)];
        await report();
        expect(h.sends.map((s) => s.endpoint)).toEqual(['https://fcm.googleapis.com/ok']);
    });

    it('a stored endpoint whose host is not spelt as a push service spells one is never handed to the sender', async () => {
        // WHATWG reads these under push.apple.com; web-push 3's url.parse cut the host at the separator. web-push 4 dials
        // WHATWG's host, and the spelling rule still refuses each (tests/pushServiceHosts.test.ts).
        rows = [...[';', "'", '{', '}', '`', '"'].map((sep, n) => sub(`https://attacker.example${sep}.web.push.apple.com/x`, n + 1)), sub('https://web.push.apple.com/ok', 9)];
        await report();
        expect(h.sends.map((s) => s.endpoint)).toEqual(['https://web.push.apple.com/ok']);
    });

    it('the socket is pinned: a public name that resolves inside, or to one address inside among others, opens no connection', async () => {
        rows = [sub('https://wns2-par02p.notify.windows.com/x')];
        await report();
        const agent = h.sends[0].options.agent as https.Agent;
        const connect = () => new Promise<string>((resolve) => {
            const req = https.request({ hostname: 'wns2-par02p.notify.windows.com', port: (listener.address() as net.AddressInfo).port, agent }, () => resolve('answered'));
            req.on('error', (e) => resolve(e.message));
            req.end();
        });
        for (const inside of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '::1', 'fd00::5']) {
            h.resolvesTo = [{ address: '93.184.216.34', family: 4 }, { address: inside, family: inside.includes(':') ? 6 : 4 }];
            expect(await connect(), inside).toBe('SSRF: host resolves to a private/reserved address.');
        }
        h.resolvesTo = [];
        expect(await connect()).toBe('SSRF: host did not resolve.');
    });
});
