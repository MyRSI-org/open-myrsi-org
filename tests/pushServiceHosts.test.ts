import { describe, it, expect, vi, beforeEach } from 'vitest';
import https from 'node:https';
import * as webpush from 'web-push';

// =============================================================================
// A push address is taken only from the four push services every mainstream browser uses (Google's FCM, Mozilla's autopush,
// Microsoft's WNS, Apple's web push), each its documented domain and nothing wider, so a member cannot register a server of
// their own and press Send a test to learn the origin's real address. The save refuses it before any write; Send a test refuses
// in words while a device of theirs is stored on another host (and the send never dials one: tests/pushEndpointPinned.test.ts).
// The real save, the real handler and the real device check run; only the rows are stood in.
// =============================================================================

const h = vi.hoisted(() => ({
    stored: [] as Array<{ endpoint: string }>,
    readFails: false,
    writes: [] as string[],
    notifies: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        const q: Record<string, unknown> = {};
        for (const m of ['select', 'eq', 'order', 'limit', 'in', 'is', 'gt']) q[m] = () => q;
        for (const m of ['insert', 'upsert', 'update', 'delete']) q[m] = () => { h.writes.push(`${table}:${m}`); return q; };
        q.maybeSingle = async () => ({ data: null, error: null });
        q.then = (ok: (v: unknown) => unknown) => ok(table === 'push_subscriptions' && h.readFails
            ? { data: null, error: { code: '57014', message: 'timeout' } }
            : { data: table === 'push_subscriptions' ? h.stored : [], error: null });
        return q;
    };
    return { supabase: { from }, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
// The real device check, reached lazily (lib/db/users imports lib/db's siblings, so the factory never awaits it).
vi.mock('../lib/db', () => ({
    notify: async (input: Record<string, unknown>) => { h.notifies.push(input); return { recipientIds: [], notificationIds: [] }; },
    SELF_TEST_TYPE: 'system_test',
    assertOwnPushDevicesOnService: async (userId: number) => (await import('../lib/db/users')).assertOwnPushDevicesOnService(userId),
}));

const { isAllowedPushEndpoint, isPushServiceHost } = await import('../lib/pushEndpoint');
const { savePushSubscription, PUSH_DEVICE_WORDS } = await import('../lib/db/users');
const { userActions } = await import('../api/actions/user');
const testPush = (userActions as unknown as Record<string, (p: Record<string, unknown>) => Promise<unknown>>)['user:test_push'];

const KEYS = { p256dh: 'BPfZ0j9wXoN9mH4c1mF0nCq8k8vZ1o7cQ3m0xQ2z7m8Yl9wJm6bP0q3jZr5q9lYb7Pq9cS1o7n2d9kq4m0jYk3c', auth: 'AAAAAAAAAAAAAAAAAAAAAA' };

beforeEach(() => {
    h.stored = [];
    h.readFails = false;
    h.writes = [];
    h.notifies = [];
});

describe('The push services, by host', () => {
    it.each([
        'https://fcm.googleapis.com/fcm/send/abc:def',
        'https://fcm.googleapis.com/wp/abc',
        'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
        'https://wns2-par02p.notify.windows.com/w/?token=BQ%3d',
        'https://web.push.apple.com/QGuQ',
    ])('taken: %s', (e) => expect(isAllowedPushEndpoint(e)).toBe(true));

    it.each([
        // A member's own server, any public host.
        'https://push.example.org/x', 'https://my-vps.example.net/fcm/send/abc',
        // Other names under Google's API domain (a bucket there logs who called it).
        'https://storage.googleapis.com/bucket/x', 'https://android.googleapis.com/gcm/send/x', 'https://googleapis.com/x',
        // The bare parent names: a subdomain only.
        'https://push.services.mozilla.com/x', 'https://notify.windows.com/x', 'https://push.apple.com/x',
        // Lookalikes: a suffix without its dot, or the service's name inside another domain.
        'https://evilnotify.windows.com/x', 'https://xpush.apple.com/x', 'https://fcm.googleapis.com.example.org/x',
        'https://updates.push.services.mozilla.com.example.org/x', 'https://web.push.apple.com.evil.net/x', 'https://fcm-googleapis.com/x',
        // The right host on the wrong port or scheme.
        'https://web.push.apple.com:8443/x', 'http://fcm.googleapis.com/x',
    ])('refused: %s', (e) => expect(isAllowedPushEndpoint(e)).toBe(false));

    it('names its host patterns: one exact name, three parents taken by subdomain only', () => {
        expect(isPushServiceHost('fcm.googleapis.com')).toBe(true);
        expect(isPushServiceHost('a.fcm.googleapis.com')).toBe(false);
        expect(isPushServiceHost('updates.push.services.mozilla.com')).toBe(true);
        expect(isPushServiceHost('wns2-bl2p.notify.windows.com')).toBe(true);
        expect(isPushServiceHost('web.push.apple.com')).toBe(true);
    });
});

// web-push 3 dialled an endpoint by the legacy url.parse, which cut a host at characters WHATWG URL keeps or decodes: each of these
// reads under push.apple.com to WHATWG and was dialled at attacker.example (review, access lens: the six separators, a percent
// escape of one, a full-width dot WHATWG maps to a dot). web-push 4 dials new URL(endpoint).hostname; each is still refused,
// its host not spelt as a push service spells one.
const SPLIT_HOSTS = [';', "'", '{', '}', '`', '"', '%3b', '%E3%80%82'].map((sep) => `https://attacker.example${sep}.web.push.apple.com/x`);

/** The host the real web-push dials for an endpoint: its own send, through an agent whose lookup records the name and refuses. */
const dialledHost = (endpoint: string): Promise<string> => new Promise((resolve) => {
    const lookup = (name: string, _opts: unknown, cb: (e: Error) => void) => { resolve(name); cb(new Error('not dialled')); };
    webpush.sendNotification({ endpoint, keys: { p256dh: '', auth: '' } }, null, { agent: new https.Agent({ lookup: lookup as never }), TTL: 60 })
        .catch((err: Error) => resolve(`no dial: ${err.message}`));
});

describe('The host is the one web-push dials', () => {
    it('web-push is an ES module of named exports with no default (lib/pushTransport.ts reads the namespace)', () => {
        expect('default' in webpush).toBe(false);
        expect(typeof webpush.sendNotification).toBe('function');
        expect(typeof webpush.setVapidDetails).toBe('function');
    });

    it.each(SPLIT_HOSTS)('refused: %s', async (e) => {
        expect(await dialledHost(e)).toBe(new URL(e).hostname);
        // Under push.apple.com by suffix alone: the spelling rule is what refuses it.
        expect(isPushServiceHost(new URL(e).hostname)).toBe(true);
        expect(isAllowedPushEndpoint(e)).toBe(false);
    });

    it.each([
        // Names WHATWG passes through as written: never a push service's spelling.
        'https://attacker.example!.web.push.apple.com/x', 'https://attacker.example_.web.push.apple.com/x', 'https://attacker.example$.web.push.apple.com/x',
        // A tab inside the host (WHATWG drops it), or after it.
        `https://attacker.example${String.fromCharCode(9)}.web.push.apple.com/x`, `https://web.push.apple.com${String.fromCharCode(9)}/x`,
        // An upper-case scheme.
        'HTTPS://web.push.apple.com/x',
    ])('refused, not spelt as a push service spells its host: %s', (e) => expect(isAllowedPushEndpoint(e)).toBe(false));

    it.each([
        'https://fcm.googleapis.com/fcm/send/abc:def', 'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
        'https://wns2-par02p.notify.windows.com/w/?token=BQ%3d', 'https://web.push.apple.com/QGuQ', 'https://web.push.apple.com:443/x',
        'https://WEB.push.apple.com/x', 'https://fcm.googleapis.com?x', 'https://fcm.googleapis.com#x',
    ])('taken, and web-push dials the host the check read: %s', async (e) => {
        expect(isAllowedPushEndpoint(e)).toBe(true);
        const host = await dialledHost(e);
        expect(host).toBe(new URL(e).hostname);
        expect(isPushServiceHost(host)).toBe(true);
    });
});

describe('The save refuses a server of the member\'s own before any write', () => {
    it('user:subscribe_push with a self-hosted endpoint is refused and writes nothing', async () => {
        await expect(savePushSubscription(7, { endpoint: 'https://push.example.org/x', keys: KEYS })).rejects.toThrow('Invalid push subscription endpoint');
        expect(h.writes).toEqual([]);
    });
});

describe('Send a test never reaches a stored device on another host', () => {
    it('a device stored on a host that is not a push service\'s: refused in words, nothing sent', async () => {
        h.stored = [{ endpoint: 'https://fcm.googleapis.com/fcm/send/ok' }, { endpoint: 'https://push.example.org/x' }];
        await expect(testPush({ userId: 7, organizationId: 'org-1' })).rejects.toThrow(PUSH_DEVICE_WORDS.offService);
        expect(h.notifies).toEqual([]);
    });

    it('every device on a push service: the test is sent', async () => {
        h.stored = [{ endpoint: 'https://fcm.googleapis.com/fcm/send/ok' }, { endpoint: 'https://web.push.apple.com/QGuQ' }];
        await expect(testPush({ userId: 7, organizationId: 'org-1' })).resolves.toEqual({ success: true });
        expect(h.notifies).toHaveLength(1);
    });

    it('the devices cannot be read: refused as unread, never sent on a guess', async () => {
        h.readFails = true;
        await expect(testPush({ userId: 7, organizationId: 'org-1' })).rejects.toThrow(PUSH_DEVICE_WORDS.unread);
        expect(h.notifies).toEqual([]);
    });
});
