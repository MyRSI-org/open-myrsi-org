// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The emergency message's push — sender and message, to receivers only
// =============================================================================
// Kestrel's call reverses that for the EAM only, now that Clients are out.
//   - the PUSH reads "{Org} · Emergency" / "{Sender}: {message}" (TTL 600 s, urgency high, tag
//     eam-<thread>); a stand-down "{Org} · Stood down" / "{Sender} stood down the {HH:MM} message.",
//     same tag, and it rings;
//   - the BELL ROW names the sender and keeps the text inside the app: "Emergency message from
//     {Sender}" / "Open it now." (a row lives 180 days, the EAM's text 90);
//   - Clients never receive it — no row, no device rung — whatever list the caller built;
//   - every OTHER push stays generic: it says exactly what its row says.
//
// End to end, with nothing between the spine and the socket mocked: the REAL notify(),
// resolveAudience(), getSystemRoles() and deliverPush() run over a fake database, web-push is
// stubbed at sendNotification, and the bytes a device received are fed to the REAL generated
// service worker (api/sw.ts), run in a sandbox.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        broadcasts: [] as Array<{ channel: string; event: string; payload: Record<string, unknown> }>,
        /** A push_subscriptions read whose user list includes one of these ids fails. */
        failSubscriptionReadFor: new Set<number>(),
        nextId: 1000,
    };
    const COLUMNS: Record<string, Set<string>> = {
        users: new Set(['id', 'organization_id', 'role_id', 'name', 'display_name', 'deleted_at', 'timezone', 'date_format']),
        roles: new Set(['id', 'organization_id', 'name', 'is_system']),
        notifications: new Set(['id', 'user_id', 'organization_id', 'type', 'title', 'body', 'link', 'metadata', 'kind', 'category', 'source', 'source_id', 'voice', 'read_at', 'created_at']),
        push_subscriptions: new Set(['id', 'user_id', 'subscription']),
        // notify()'s push step reads the recipients' choices (040); nobody here has stored any.
        notification_preferences: new Set(['organization_id', 'user_id', 'push_work', 'push_about_me', 'push_ops_duty', 'push_org_business', 'push_trade', 'discord_work', 'discord_about_me', 'discord_ops_duty', 'discord_org_business', 'discord_trade', 'quiet_start', 'quiet_end', 'discord_dm_channel_id', 'discord_failed_at']),
    };
    const cmp = (a: unknown, b: unknown): number =>
        typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;

    function makeBuilder(table: string) {
        const preds: Array<(r: Row) => boolean> = [];
        let verb: 'select' | 'insert' | 'delete' = 'select';
        let cols: string[] = [];
        let inUsers: unknown[] = [];
        let insertRows: Row[] = [];
        let order: { col: string; asc: boolean } | null = null;
        let limitN = Infinity;

        const settle = (): { data: Row[] | null; error: { code: string; message: string } | null } => {
            const known = COLUMNS[table];
            if (!known) throw new Error(`fake: unmodelled table ${table}`);
            for (const c of cols) if (!known.has(c)) return { data: null, error: { code: '42703', message: `column ${table}.${c} does not exist` } };
            if (verb === 'insert') {
                const created = insertRows.map((r) => ({ id: state.nextId++, created_at: '2026-10-02T19:14:02Z', read_at: null, ...r }));
                (state.rows[table] ||= []).push(...created);
                return { data: created, error: null };
            }
            const matched = (state.rows[table] || []).filter((r) => preds.every((p) => p(r)));
            if (verb === 'delete') {
                state.rows[table] = (state.rows[table] || []).filter((r) => !matched.includes(r));
                return { data: null, error: null };
            }
            if (table === 'push_subscriptions' && inUsers.some((id) => state.failSubscriptionReadFor.has(id as number))) {
                return { data: null, error: { code: '57014', message: 'canceled' } };
            }
            let rows = matched;
            if (order) {
                const { col, asc } = order;
                rows = [...rows].sort((a, b) => cmp(a[col], b[col]) * (asc ? 1 : -1));
            }
            const page = rows.slice(0, Math.min(limitN, 1000));
            return { data: cols.length ? page.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))) : page, error: null };
        };

        const builder = {
            select: (s?: string) => { if (typeof s === 'string') cols = s.split(',').map((c) => c.trim()); return builder; },
            insert: (rows: Row | Row[]) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push((r) => r[col] === val); return builder; },
            in: (col: string, vals: unknown[]) => { if (col === 'user_id') inUsers = vals; preds.push((r) => vals.includes(r[col])); return builder; },
            is: (col: string, val: unknown) => { preds.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val)); return builder; },
            gt: (col: string, val: unknown) => { preds.push((r) => cmp(r[col], val) > 0); return builder; },
            order: (col: string, opts?: { ascending?: boolean }) => { order = { col, asc: opts?.ascending ?? true }; return builder; },
            limit: (n: number) => { limitN = n; return builder; },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
                try { return Promise.resolve(resolve(settle())); } catch (e) { return reject ? reject(e) : Promise.reject(e); }
            },
        };
        return builder;
    }

    const supabase = {
        // The service worker's branding rows (api/sw.ts) beside the modelled tables.
        from: (table: string) => (table === 'settings' ? swSettings() : makeBuilder(table)),
        channel: (name: string) => ({
            httpSend: async (event: string, payload: Record<string, unknown>) => { state.broadcasts.push({ channel: name, event, payload }); return { success: true }; },
        }),
        removeChannel: () => undefined,
    };

    // web-push at the socket: the endpoint's path says how the push service answers.
    const wire = { calls: [] as Array<{ endpoint: string; payload: string; options: Record<string, unknown> }> };
    const sendNotification = async (sub: { endpoint: string }, payload: string, options: Record<string, unknown>) => {
        wire.calls.push({ endpoint: sub.endpoint, payload, options });
        await new Promise((r) => setTimeout(r, 0));
        if (sub.endpoint.includes('/gone/')) throw Object.assign(new Error('Received unexpected response code'), { statusCode: 410 });
        return { statusCode: 201 };
    };

    function swSettings() {
        const rows = [{ key: 'brandingConfig', value: { name: 'Acme', iconUrl: '/icon.png' } }];
        const b = { select: () => b, in: () => b, limit: () => b, eq: () => b, is: () => b, then: (resolve: (v: unknown) => unknown) => resolve({ data: rows }) };
        return b;
    }

    const error = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error, child: (): unknown => logger };
    return { state, supabase, wire, sendNotification, logger, error };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('web-push', () => ({ sendNotification: h.sendNotification, setVapidDetails: () => undefined }));
vi.mock('../lib/context.js', () => ({ resolveContext: async () => ({ organizationId: 'org-acme' }) }));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

import { notify } from '../lib/db/notifications';
import type { NotifyInput } from '../lib/db/notifications';
import type { PushDeliveryReport } from '../lib/pushOutcome';
import { eamPushStateOf, EAM_SW_MESSAGE } from '../lib/eam';
import swHandler from '../api/sw';

const ORG = 'org-acme';
const THREAD = '7d1c4a52-3f0e-4b6a-9c1d-2e8f5a6b7c90';
const R = { client: 1, member: 2, dispatcher: 3, admin: 4 };
const U = { kael: 10, member: 11, dispatcher: 12, client: 13, london: 14, chicago: 15, noDevice: 16, unread: 17, gone: 18 };
const LINE = 'Break off and RTB. Regroup at the Port Olisar beacon.';
const SENT_AT = '2026-10-02T19:14:02Z';

const ep = (user: number, n = 0, kind = 'ok') => `https://fcm.googleapis.com/fcm/send/${kind}/${user}-${n}`;
let subSeq = 0;
function device(user: number, kind = 'ok'): string {
    const endpoint = ep(user, subSeq, kind);
    const id = `00000000-0000-4000-8000-${String(++subSeq).padStart(12, '0')}`;
    (h.state.rows.push_subscriptions ||= []).push({ id, user_id: user, subscription: { endpoint, keys: { p256dh: 'p', auth: 'a' } } });
    return endpoint;
}

function seed(): void {
    subSeq = 0;
    h.state.rows = {
        roles: [
            { id: R.client, organization_id: ORG, name: 'Client', is_system: true },
            { id: R.member, organization_id: ORG, name: 'Member', is_system: true },
            { id: R.dispatcher, organization_id: ORG, name: 'Dispatcher', is_system: true },
            { id: R.admin, organization_id: ORG, name: 'Admin', is_system: true },
        ],
        users: [
            { id: U.kael, organization_id: ORG, role_id: R.dispatcher, deleted_at: null, timezone: null, date_format: null },
            { id: U.member, organization_id: ORG, role_id: R.member, deleted_at: null, timezone: null, date_format: null },
            { id: U.dispatcher, organization_id: ORG, role_id: R.dispatcher, deleted_at: null, timezone: null, date_format: null },
            { id: U.client, organization_id: ORG, role_id: R.client, deleted_at: null, timezone: null, date_format: null },
            { id: U.london, organization_id: ORG, role_id: R.member, deleted_at: null, timezone: 'Europe/London', date_format: null },
            { id: U.chicago, organization_id: ORG, role_id: R.member, deleted_at: null, timezone: 'America/Chicago', date_format: null },
            { id: U.noDevice, organization_id: ORG, role_id: R.member, deleted_at: null, timezone: null, date_format: null },
            { id: U.unread, organization_id: ORG, role_id: R.member, deleted_at: null, timezone: null, date_format: null },
            { id: U.gone, organization_id: ORG, role_id: R.member, deleted_at: null, timezone: null, date_format: null },
        ],
        notifications: [],
        push_subscriptions: [],
    };
}

/** The EAM as the send path (lib/db/eam.ts sendEam) hands it to the spine: the row's words and the device's. */
const eamNotice = (to: number[], over: Partial<NotifyInput> = {}): NotifyInput => ({
    organizationId: ORG, to: { users: to }, kind: 'fyi', category: 'emergency', voice: 'org',
    source: 'eam', sourceId: THREAD, type: 'eam',
    title: 'Emergency message from Kael', body: 'Open it now.', link: `?eam=${THREAD}`,
    push: {
        content: { title: 'Acme · Emergency', body: `Kael: ${LINE}` },
        tag: `eam-${THREAD}`, requireInteraction: true, renotify: true, ttlSeconds: 600, urgency: 'high',
        data: { type: 'eam', eamId: THREAD },
    },
    ...over,
});

const hhmm = (iso: string, timeZone: string | null): string =>
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timeZone ?? 'UTC' }).format(new Date(iso));

const rows = () => h.state.rows.notifications || [];
const wireTo = (user: number) => h.wire.calls.filter((c) => c.endpoint.includes(`/${user}-`));
const settled = async (count: number) => { await vi.waitFor(() => expect(h.wire.calls.length).toBe(count)); await new Promise((r) => setTimeout(r, 5)); };

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.state.broadcasts.push(asSent(s)); });

beforeEach(() => {
    seed();
    h.state.broadcasts = [];
    h.state.failSubscriptionReadFor = new Set();
    h.state.nextId = 1000;
    h.wire.calls = [];
    h.error.mockClear();
});

// ── the push and the row ────────────────────────────────────────────────────────────────────

describe('the EAM push names the sender and carries the line; its bell row keeps the line inside the app', () => {
    it('every device gets "{Org} · Emergency" / "{Sender}: {line}", its thread\'s own tag, ten minutes to live, high urgency', async () => {
        device(U.member);
        device(U.dispatcher);
        device(U.dispatcher);
        await notify(eamNotice([U.member, U.dispatcher]));
        await settled(3);
        for (const call of h.wire.calls) {
            expect(JSON.parse(call.payload)).toEqual({
                tag: `eam-${THREAD}`, requireInteraction: true, renotify: true,
                data: { type: 'eam', eamId: THREAD, url: `/?eam=${THREAD}` },
                title: 'Acme · Emergency', body: `Kael: ${LINE}`,
                // Acknowledged from the notification (api/sw.ts), the org voice alone.
                actions: [{ action: 'eam-ack', title: 'Acknowledge' }],
            });
            expect(call.options).toMatchObject({ TTL: 600, urgency: 'high' });
        }
    });

    it('the row says who, never what: "Emergency message from Kael" / "Open it now.", linked to the thread', async () => {
        device(U.member);
        await notify(eamNotice([U.member, U.dispatcher]));
        expect(rows()).toHaveLength(2);
        for (const r of rows()) {
            expect(r).toMatchObject({
                title: 'Emergency message from Kael', body: 'Open it now.', link: `?eam=${THREAD}`,
                kind: 'fyi', category: 'emergency', voice: 'org', source: 'eam', source_id: THREAD, type: 'eam',
            });
            expect(JSON.stringify(r)).not.toContain('Break off');
        }
        // The realtime signal is ids only.
        expect(h.state.broadcasts.filter((b) => b.event === 'notification_update').map((b) => b.payload)).toEqual([{ targetUserIds: [U.member, U.dispatcher] }]);
    });
});

describe('Clients never receive it', () => {
    it('a Client in the list gets no row and no device rings, even with devices registered', async () => {
        device(U.member);
        const clientDevices = [device(U.client), device(U.client)];
        const reports: PushDeliveryReport[] = [];
        const res = await notify(eamNotice([U.member, U.client], {
            push: { content: { title: 'Acme · Emergency', body: `Kael: ${LINE}` }, onSettled: (r) => { reports.push(r); } },
        }));
        await settled(1);
        await vi.waitFor(() => expect(reports).toHaveLength(1));

        expect(res.recipientIds).toEqual([U.member]);
        expect(rows().map((r) => r.user_id)).toEqual([U.member]);
        expect(h.wire.calls.map((c) => c.endpoint).some((e) => clientDevices.includes(e))).toBe(false);
        expect(reports[0].byUser.has(U.client)).toBe(false);
        expect(reports[0].unreadUserIds).not.toContain(U.client);
    });
});

describe('a stand-down rings again on the same tag, in each reader\'s own time', () => {
    it('"{Org} · Stood down" / "{Sender} stood down the {HH:MM} message." with HH:MM in the reader\'s timezone', async () => {
        device(U.london);
        device(U.chicago);
        device(U.member);
        await notify(eamNotice([U.london, U.chicago, U.member], {
            title: 'Emergency message stood down', body: 'Open it now.',
            push: { content: (p) => ({ title: 'Acme · Stood down', body: `Kael stood down the ${hhmm(SENT_AT, p.timezone)} message.` }) },
        }));
        await settled(3);
        const bodyOf = (u: number) => JSON.parse(wireTo(u)[0].payload) as Record<string, unknown>;
        expect(bodyOf(U.london)).toMatchObject({ title: 'Acme · Stood down', body: 'Kael stood down the 20:14 message.', tag: `eam-${THREAD}`, renotify: true });
        expect(bodyOf(U.chicago).body).toBe('Kael stood down the 14:14 message.');
        expect(bodyOf(U.member).body).toBe('Kael stood down the 19:14 message.');
        for (const r of rows()) expect(r.body).toBe('Open it now.');
    });

    it('a render that throws pushes the row\'s words, never nothing', async () => {
        device(U.member);
        await notify(eamNotice([U.member], { push: { content: () => { throw new Error('bad template'); } } }));
        await settled(1);
        expect(JSON.parse(h.wire.calls[0].payload)).toMatchObject({ title: 'Emergency message from Kael', body: 'Open it now.' });
    });
});

describe('what the transport learned reaches the send path — after notify() has returned', () => {
    it('accepted / gone / no device / could not tell, per member, through lib/eam.ts eamPushStateOf', async () => {
        device(U.member);
        device(U.gone, 'gone');
        h.state.failSubscriptionReadFor = new Set([U.unread]);
        const order: string[] = [];
        let report: PushDeliveryReport | null = null;
        // Members in two notify() calls, as the send path chunks them: the failed read is its own chunk.
        await notify(eamNotice([U.member, U.gone, U.noDevice], { push: { onSettled: (r) => { order.push('settled'); report = r; } } }));
        order.push('returned');
        await vi.waitFor(() => expect(report).not.toBeNull());
        expect(order).toEqual(['returned', 'settled']);
        const got = report as unknown as PushDeliveryReport;
        expect([U.member, U.gone, U.noDevice].map((u) => eamPushStateOf(got.byUser.get(u), got.unreadUserIds.includes(u))))
            .toEqual(['accepted', 'gone', 'no_device']);
        expect(h.state.rows.push_subscriptions.some((s) => s.user_id === U.gone)).toBe(false);

        let unreadReport: PushDeliveryReport | null = null;
        await notify(eamNotice([U.unread], { push: { onSettled: (r) => { unreadReport = r; } } }));
        await vi.waitFor(() => expect(unreadReport).not.toBeNull());
        const u = unreadReport as unknown as PushDeliveryReport;
        expect(eamPushStateOf(u.byUser.get(U.unread), u.unreadUserIds.includes(U.unread))).toBe('unknown');
    });

    it('an onSettled that throws is logged, and loses nothing', async () => {
        device(U.member);
        const res = await notify(eamNotice([U.member], { push: { onSettled: () => { throw new Error('recorder down'); } } }));
        expect(res.recipientIds).toEqual([U.member]);
        await vi.waitFor(() => expect(h.error).toHaveBeenCalledWith('notify: push.onSettled threw', expect.objectContaining({ organizationId: ORG, type: 'eam' })));
        expect(rows()).toHaveLength(1);
    });
});

describe('every other push stays generic: it says exactly what its row says', () => {
    it('a module notice: the row\'s title, and its body or the generic fallback — nothing more', async () => {
        device(U.member);
        await notify({ organizationId: ORG, to: { users: [U.member] }, kind: 'fyi', category: 'ops_duty', type: 'op', title: 'An operation is starting', link: 'operations' });
        await settled(1);
        const sent = JSON.parse(h.wire.calls[0].payload) as Record<string, unknown>;
        expect([sent.title, sent.body]).toEqual(['An operation is starting', 'Open the dashboard to view.']);
        expect([rows()[0].title, rows()[0].body]).toEqual(['An operation is starting', null]);
        expect(h.wire.calls[0].options).not.toHaveProperty('TTL');
        expect(sent.data).toEqual({ url: '/?view=operations' });
        expect(sent).not.toHaveProperty('actions');
    });

    it('a per-recipient notice: the device gets that recipient\'s row text', async () => {
        device(U.london);
        await notify({
            organizationId: ORG, to: { users: [U.london] }, kind: 'fyi', category: 'ops_duty', type: 'op', title: 'unused',
            perRecipient: (p) => ({ title: `Briefing at 19:00 ${p.timezone ?? 'UTC'}`, body: 'Open the op.' }),
        });
        await settled(1);
        const sent = JSON.parse(h.wire.calls[0].payload) as Record<string, unknown>;
        expect([sent.title, sent.body]).toEqual(['Briefing at 19:00 Europe/London', 'Open the op.']);
        expect([rows()[0].title, rows()[0].body]).toEqual(['Briefing at 19:00 Europe/London', 'Open the op.']);
    });

    it('a module notice that tries to carry its own device words is refused before anything is written', async () => {
        device(U.member);
        await expect(notify({
            organizationId: ORG, to: { users: [U.member] }, kind: 'fyi', category: 'ops_duty', type: 'op', title: 'Op',
            push: { content: { title: 'Op', body: 'The full orders, on the lock screen' } },
        })).rejects.toThrow(/push\.content needs the org voice/);
        expect(rows()).toHaveLength(0);
        expect(h.wire.calls).toHaveLength(0);
    });
});

// ── the service worker ──────────────────────────────────────────────────────────────────────

type WindowStub = { url: string; focused: boolean; visibilityState: string; focus: ReturnType<typeof vi.fn>; postMessage: ReturnType<typeof vi.fn> };

function windowAt(url: string, over: Partial<Pick<WindowStub, 'focused' | 'visibilityState'>> = {}): WindowStub {
    const w: WindowStub = {
        url, focused: over.focused ?? false, visibilityState: over.visibilityState ?? 'hidden',
        focus: vi.fn(async () => w), postMessage: vi.fn(),
    };
    return w;
}

async function loadWorker(windows: WindowStub[]) {
    const res: { body: string; setHeader: () => unknown; status: () => unknown; send: (b: string) => unknown } = {
        body: '', setHeader: () => res, status: () => res, send: (b: string) => { res.body = b; return res; },
    };
    await swHandler({ headers: {} } as never, res as never);
    const handlers: Record<string, (event: unknown) => void> = {};
    const showNotification = vi.fn(async () => undefined);
    const clients = {
        claim: async () => undefined,
        matchAll: vi.fn(async () => windows),
        openWindow: vi.fn(async () => undefined),
    };
    const self = {
        addEventListener: (type: string, fn: (event: unknown) => void) => { handlers[type] = fn; },
        skipWaiting: () => undefined,
        clients,
        registration: { showNotification },
        location: { hostname: 'acme.myrsi.org', origin: 'https://acme.myrsi.org' },
    };
    new Function('self', 'caches', 'clients', 'Response', 'URL', res.body)(self, {}, clients, class {}, URL);
    const fire = async (type: string, event: Record<string, unknown>) => {
        const waits: Array<Promise<unknown>> = [];
        handlers[type]({ ...event, waitUntil: (p: Promise<unknown>) => { waits.push(p); } });
        await Promise.all(waits);
    };
    const push = (payload: unknown) => fire('push', { data: { json: () => payload, text: () => JSON.stringify(payload) } });
    const click = (data: unknown) => fire('notificationclick', { notification: { data, close: vi.fn() } });
    return { push, click, showNotification, clients };
}

/** The bytes a device received for the EAM, from the real spine and transport. */
async function eamOnTheWire(): Promise<Record<string, unknown>> {
    device(U.member);
    await notify(eamNotice([U.member]));
    await settled(1);
    return JSON.parse(h.wire.calls[0].payload) as Record<string, unknown>;
}

const LONG = [300, 100, 300, 100, 300];

describe('the service worker rings on the EAM\'s data, not its tag, and tells every open window', () => {
    it('the EAM as delivered: its title and body, its own tag, it stays and rings; every window hears the thread id', async () => {
        const wire = await eamOnTheWire();
        const windows = [windowAt('https://acme.myrsi.org/?view=requests'), windowAt('https://acme.myrsi.org/', { focused: true })];
        const sw = await loadWorker(windows);
        await sw.push(wire);
        expect(sw.showNotification).toHaveBeenCalledTimes(1);
        expect(sw.showNotification).toHaveBeenCalledWith('Acme · Emergency', expect.objectContaining({
            body: `Kael: ${LINE}`, tag: `eam-${THREAD}`, requireInteraction: true, renotify: true, vibrate: LONG,
            data: { type: 'eam', eamId: THREAD, url: `/?eam=${THREAD}` },
        }));
        for (const w of windows) expect(w.postMessage).toHaveBeenCalledWith({ type: EAM_SW_MESSAGE, eamId: THREAD });
        expect(EAM_SW_MESSAGE).toBe('myrsi:eam');
    });

    it('the tag alone no longer rings: "eam" without the EAM\'s data is an ordinary notice, and no window is told', async () => {
        const w = windowAt('https://acme.myrsi.org/');
        const sw = await loadWorker([w]);
        await sw.push({ title: 'T', body: 'B', tag: 'eam', data: { url: '/' } });
        expect(sw.showNotification).toHaveBeenCalledWith('T', expect.objectContaining({ vibrate: [100, 50, 100], requireInteraction: false, renotify: false }));
        expect(w.postMessage).not.toHaveBeenCalled();
    });

    it('an EAM whose thread id is not a uuid still rings, but tells no window (the page is only ever handed a well-formed id)', async () => {
        const w = windowAt('https://acme.myrsi.org/');
        const sw = await loadWorker([w]);
        await sw.push({ title: 'T', body: 'B', tag: 'eam-x', data: { type: 'eam', eamId: 'x"><script>', url: '/' } });
        expect(sw.showNotification).toHaveBeenCalledWith('T', expect.objectContaining({ vibrate: LONG, requireInteraction: true }));
        expect(w.postMessage).not.toHaveBeenCalled();
    });

    it('a module push tells no window', async () => {
        const w = windowAt('https://acme.myrsi.org/');
        const sw = await loadWorker([w]);
        await sw.push({ title: 'Op', body: 'Open the dashboard to view.', tag: 'notification-1', data: { url: '/?view=operations' } });
        expect(w.postMessage).not.toHaveBeenCalled();
    });
});

describe('clicking the EAM brings the open app forward instead of a second window', () => {
    const data = { type: 'eam', eamId: THREAD, url: `/?eam=${THREAD}` };

    it('focuses a window of the origin on whatever page it is, and tells it; nothing new is opened', async () => {
        const w = windowAt('https://acme.myrsi.org/?view=requests&request=abc', { visibilityState: 'visible' });
        const sw = await loadWorker([w]);
        await sw.click(data);
        expect(w.focus).toHaveBeenCalledTimes(1);
        expect(w.postMessage).toHaveBeenCalledWith({ type: EAM_SW_MESSAGE, eamId: THREAD });
        expect(sw.clients.openWindow).not.toHaveBeenCalled();
    });

    it('prefers the focused window, then a visible one', async () => {
        const hidden = windowAt('https://acme.myrsi.org/a');
        const visible = windowAt('https://acme.myrsi.org/b', { visibilityState: 'visible' });
        const focused = windowAt('https://acme.myrsi.org/c', { focused: true, visibilityState: 'visible' });
        const sw = await loadWorker([hidden, visible, focused]);
        await sw.click(data);
        expect(focused.focus).toHaveBeenCalledTimes(1);
        expect(visible.focus).not.toHaveBeenCalled();
        const sw2 = await loadWorker([hidden, visible]);
        await sw2.click(data);
        expect(visible.focus).toHaveBeenCalledTimes(1);
        expect(hidden.focus).not.toHaveBeenCalled();
    });

    it('with no window open, opens the push\'s address (the 1c ?eam= link)', async () => {
        const sw = await loadWorker([]);
        await sw.click(data);
        expect(sw.clients.openWindow).toHaveBeenCalledWith(`https://acme.myrsi.org/?eam=${THREAD}`);
    });

    it('when the browser refuses the focus, a window is opened rather than nothing', async () => {
        const w = windowAt('https://acme.myrsi.org/');
        w.focus.mockImplementation(async () => { throw new Error('not allowed'); });
        const sw = await loadWorker([w]);
        await sw.click(data);
        expect(sw.clients.openWindow).toHaveBeenCalledWith(`https://acme.myrsi.org/?eam=${THREAD}`);
    });

    it('a module notification keeps its rule: a window on exactly its address is focused, else one is opened; no message', async () => {
        const exact = windowAt('https://acme.myrsi.org/?view=operations');
        const sw = await loadWorker([windowAt('https://acme.myrsi.org/'), exact]);
        await sw.click({ url: '/?view=operations' });
        expect(exact.focus).toHaveBeenCalledTimes(1);
        expect(exact.postMessage).not.toHaveBeenCalled();
        const other = windowAt('https://acme.myrsi.org/');
        const sw2 = await loadWorker([other]);
        await sw2.click({ url: '/?view=finances' });
        expect(other.focus).not.toHaveBeenCalled();
        expect(sw2.clients.openWindow).toHaveBeenCalledWith('https://acme.myrsi.org/?view=finances');
    });
});
