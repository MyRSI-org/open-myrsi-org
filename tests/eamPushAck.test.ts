// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { EamFakeDb } from './fixtures/eamDb';
import type { Harness } from './fixtures/eamHarness';

// =============================================================================
// Acknowledge on the notification. Android and desktop draw the button; iPhone draws none.
//   - the push carries the revision it rang at (a send: 1; a stand-down: the stand-down's) beside its thread;
//   - the service worker (api/sw.ts), on Acknowledge, posts broadcast:eam_ack with that thread and revision to
//     /api/services, same-origin with the session cookie, then tells every open window to re-read;
//   - a post that does not land (refused, a server error, offline) opens the app on the message instead;
//   - a click on the notification itself, or a push with no revision, acknowledges nothing.
// The spine's half (the Acknowledge action on the org voice alone) is in tests/eamPushGate.test.ts, end to end.
// =============================================================================

const h = vi.hoisted(() => ({ db: null as unknown as EamFakeDb, x: null as unknown as Harness }));

vi.mock('../lib/supabaseServer.js', async () => {
    const { makeEamDb } = await import('./fixtures/eamDb');
    h.db = makeEamDb();
    return { supabase: h.db.client, handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); } };
});
vi.mock('../lib/db/notifications.js', async () => {
    const { fakeNotify } = await import('./fixtures/eamHarness');
    return { notify: (input: never) => fakeNotify(h.x, input) };
});
vi.mock('../lib/discord.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/discord.js')>()),
    sendDiscordChannelMessage: async (channelId: string, payload: Record<string, unknown>) => h.x.discordSend(channelId, payload),
    editDiscordChannelMessage: async () => h.x.discordEdit(),
    listGuildChannels: async () => h.x.guildChannels,
}));
vi.mock('../lib/secrets.js', async () => (await import('./helpers/secretsMock')).withOrgSecrets({ getOrgSecret: async (_o: string, key: string) => h.x.secrets[key] ?? null }));
// The service worker's own settings read and context.
vi.mock('@supabase/supabase-js', () => ({
    createClient: () => ({
        from: () => {
            const rows = [{ key: 'brandingConfig', value: { name: 'Acme' } }];
            const b = { select: () => b, in: () => b, limit: () => b, eq: () => b, is: () => b, then: (resolve: (v: unknown) => unknown) => resolve({ data: rows }) };
            return b;
        },
    }),
}));
vi.mock('../lib/context.js', () => ({ resolveContext: async () => ({ organizationId: 'org-acme' }) }));

const { sendEam, standDownEam } = await import('../lib/db/eam');
const { freshHarness, seedOrg, rid } = await import('./fixtures/eamHarness');
const { ORG } = await import('./fixtures/eamDb');
const { EAM_ACTIONS, EAM_PUSH_ACK_ACTION, EAM_SW_MESSAGE } = await import('../lib/eam');
const { cache } = await import('../lib/cache');
const { default: swHandler } = await import('../api/sw');

const T0 = Date.parse('2026-10-02T20:14:00.000Z');
const KAEL = { id: 1, name: 'Kael' };
const ADA = { id: 14, name: 'Ada' };
const THREAD = '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
const ORIGIN = 'https://acme.myrsi.org';

type PushOpts = { data: Record<string, unknown> };
const pushesOf = () => h.x.notified.map((c) => c.input.push as PushOpts);

describe('the push carries the revision it rang at', () => {
    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(T0);
        h.db.reset();
        h.x = freshHarness(h.db);
        cache.clear();
        seedOrg(h.db, T0);
    });
    afterEach(() => { vi.useRealTimers(); });

    it('a send at revision 1; its stand-down at the stand-down\'s revision', async () => {
        const out = await sendEam(ORG, KAEL, { body: 'Break off and RTB.', pingTarget: 'here', requestId: rid(1) });
        const id = String(out.eamId);
        expect(pushesOf().length).toBeGreaterThan(0);
        for (const p of pushesOf()) expect(p.data).toEqual({ type: 'eam', eamId: id, rev: 1 });
        h.x.notified.length = 0;
        vi.setSystemTime(T0 + 60_000);
        const stood = await standDownEam(ORG, ADA, { eamId: id, requestId: rid(2) });
        expect(stood.rev).toBe(2);
        expect(pushesOf().length).toBeGreaterThan(0);
        for (const p of pushesOf()) expect(p.data).toEqual({ type: 'eam', eamId: id, rev: 2 });
    });
});

// ── The service worker ──────────────────────────────────────────────────────────────────────────

type Win = { url: string; focused: boolean; visibilityState: string; focus: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn> };
const windowAt = (url: string): Win => {
    const w: Win = { url, focused: false, visibilityState: 'hidden', focus: vi.fn(async () => w), postMessage: vi.fn() };
    return w;
};

async function loadWorker(windows: Win[], fetchImpl: (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>) {
    const res: { body: string; setHeader: () => unknown; status: () => unknown; send: (b: string) => unknown } = {
        body: '', setHeader: () => res, status: () => res, send: (b: string) => { res.body = b; return res; },
    };
    await swHandler({ headers: {} } as never, res as never);
    const handlers: Record<string, (event: unknown) => void> = {};
    const showNotification = vi.fn(async () => undefined);
    const clients = { claim: async () => undefined, matchAll: vi.fn(async () => windows), openWindow: vi.fn(async () => undefined) };
    const self = {
        addEventListener: (type: string, fn: (event: unknown) => void) => { handlers[type] = fn; },
        skipWaiting: () => undefined,
        clients,
        registration: { showNotification },
        location: { hostname: 'acme.myrsi.org', origin: ORIGIN },
    };
    const fetch = vi.fn(fetchImpl);
    new Function('self', 'caches', 'clients', 'Response', 'URL', 'fetch', res.body)(self, {}, clients, class {}, URL, fetch);
    const fire = async (type: string, event: Record<string, unknown>) => {
        const waits: Array<Promise<unknown>> = [];
        handlers[type]({ ...event, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
        await Promise.all(waits);
    };
    const push = (payload: unknown) => fire('push', { data: { json: () => payload, text: () => JSON.stringify(payload) } });
    const click = (data: unknown, action = '') => fire('notificationclick', { action, notification: { data, close: vi.fn() } });
    return { push, click, showNotification, clients, fetch };
}

const DATA = { type: 'eam', eamId: THREAD, rev: 3, url: `/?eam=${THREAD}` };

describe('Acknowledge on the notification posts the member\'s own acknowledgement', () => {
    it('the button is drawn as the push carried it', async () => {
        const sw = await loadWorker([], async () => ({ ok: true, status: 200 }));
        await sw.push({ title: 'Acme · Emergency', body: 'Kael: Break off.', tag: `eam-${THREAD}`, data: DATA, actions: [{ action: EAM_PUSH_ACK_ACTION, title: 'Acknowledge' }] });
        expect(sw.showNotification).toHaveBeenCalledWith('Acme · Emergency', expect.objectContaining({
            actions: [{ action: EAM_PUSH_ACK_ACTION, title: 'Acknowledge' }], data: DATA,
        }));
    });

    it('posts broadcast:eam_ack with the thread and the push\'s revision, same-origin with the cookie; every window re-reads; no window opens', async () => {
        const w = windowAt(`${ORIGIN}/`);
        const sw = await loadWorker([w], async () => ({ ok: true, status: 200 }));
        await sw.click(DATA, EAM_PUSH_ACK_ACTION);
        expect(sw.fetch).toHaveBeenCalledTimes(1);
        const [url, init] = sw.fetch.mock.calls[0];
        expect(url).toBe('/api/services');
        expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin' });
        expect(JSON.parse(String(init.body))).toEqual({ action: EAM_ACTIONS.ack, payload: { eamId: THREAD, rev: 3 } });
        expect(EAM_ACTIONS.ack).toBe('broadcast:eam_ack');
        expect(w.postMessage).toHaveBeenCalledWith({ type: EAM_SW_MESSAGE, eamId: THREAD });
        expect(sw.clients.openWindow).not.toHaveBeenCalled();
    });

    it.each([
        ['refused', async () => ({ ok: false, status: 401 })],
        ['a server error', async () => ({ ok: false, status: 500 })],
        ['offline', async () => { throw new TypeError('Failed to fetch'); }],
    ] as const)('a post that does not land (%s) opens the app on the message', async (_name, impl) => {
        const sw = await loadWorker([], impl);
        await sw.click(DATA, EAM_PUSH_ACK_ACTION);
        expect(sw.clients.openWindow).toHaveBeenCalledWith(`${ORIGIN}/?eam=${THREAD}`);
    });

    it('a click on the notification itself, or a push without a revision, acknowledges nothing', async () => {
        const sw = await loadWorker([], async () => ({ ok: true, status: 200 }));
        await sw.click(DATA);
        await sw.click({ type: 'eam', eamId: THREAD, url: `/?eam=${THREAD}` }, EAM_PUSH_ACK_ACTION);
        await sw.click({ ...DATA, rev: 0 }, EAM_PUSH_ACK_ACTION);
        await sw.click({ ...DATA, eamId: 'x"><script>' }, EAM_PUSH_ACK_ACTION);
        expect(sw.fetch).not.toHaveBeenCalled();
        expect(sw.clients.openWindow).toHaveBeenCalledTimes(4);
    });
});
