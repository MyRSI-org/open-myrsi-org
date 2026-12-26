import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The web-push transport reads every subscription, bounds its sends, and says what happened
// =============================================================================
// lib/pushTransport.ts deliverPush used to read push_subscriptions with ONE `.in('user_id', ids)`:
// no order, no paging, the error dropped. PostgREST cuts every response at its max-rows (1,000 by
// default) and says nothing, so an org whose recipients held more devices than that never rang the
// rest — and a failed read rang nobody, unlogged. It fired every send at once, sent no TTL (four
// weeks by default) and threw every result away.
//
// These tests drive the REAL transport. The database is a fake that models what the transport
// relies on: the max-rows cut (settable lower, as an operator can), `.gt` / `.order` / `.limit`,
// the `.in` list, unknown columns refused (42703), injected read errors, and deletes. web-push is
// stubbed at the socket (sendNotification): each endpoint's path says how the push service answers.

type Sub = { id: string; user_id: number; subscription: unknown; created_at: string };

const h = vi.hoisted(() => {
    const state = {
        subs: [] as Array<{ id: string; user_id: number; subscription: unknown; created_at: string }>,
        users: [] as Array<{ id: number; timezone: string | null; date_format: string | null }>,
        /** PostgREST's max-rows: every response is cut here, silently. */
        maxRows: 1000,
        /** Every push_subscriptions read: the user ids it asked about, its cursor, what came back. */
        reads: [] as Array<{ userIds: number[]; gt: string | null; returned: number }>,
        profileReads: [] as number[][],
        deletes: [] as string[],
        /** A subscription read whose user list includes one of these ids fails. */
        failReadFor: new Set<number>(),
        /** A server that ignores the cursor / the `.in` filter. */
        ignoreCursor: false,
        ignoreIn: false,
        deleteFails: false,
    };
    const COLUMNS: Record<string, Set<string>> = {
        push_subscriptions: new Set(['id', 'user_id', 'subscription', 'endpoint', 'p256dh', 'auth', 'created_at']),
        users: new Set(['id', 'timezone', 'date_format', 'organization_id', 'role_id', 'deleted_at']),
    };

    function makeBuilder(table: string) {
        let verb: 'select' | 'delete' = 'select';
        let cols: string[] = [];
        let inFilter: { col: string; vals: unknown[] } | null = null;
        let gt: { col: string; val: string } | null = null;
        const eqs: Array<[string, unknown]> = [];
        let ordered = false;
        let limitN = Infinity;

        const settle = (): { data: unknown; error: { code: string; message: string } | null } => {
            const known = COLUMNS[table];
            if (!known) throw new Error(`fake: unmodelled table ${table}`);
            for (const c of cols) if (!known.has(c)) return { data: null, error: { code: '42703', message: `column ${table}.${c} does not exist` } };
            if (table === 'push_subscriptions' && verb === 'delete') {
                const id = eqs.find(([c]) => c === 'id')?.[1];
                if (state.deleteFails) return { data: null, error: { code: '57014', message: 'canceled' } };
                state.subs = state.subs.filter((s) => s.id !== id);
                state.deletes.push(String(id));
                return { data: null, error: null };
            }
            if (table === 'push_subscriptions') {
                const asked = (inFilter?.vals ?? []) as number[];
                if (asked.some((id) => state.failReadFor.has(id))) {
                    state.reads.push({ userIds: asked, gt: gt?.val ?? null, returned: -1 });
                    return { data: null, error: { code: '57014', message: 'canceled' } };
                }
                let rows = state.subs.filter((s) =>
                    (state.ignoreIn || inFilter === null || asked.includes(s.user_id))
                    && (state.ignoreCursor || gt === null || s.id > gt.val));
                if (ordered) rows = [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
                rows = rows.slice(0, Math.min(limitN, state.maxRows));
                state.reads.push({ userIds: asked, gt: gt?.val ?? null, returned: rows.length });
                return { data: rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c as keyof typeof r]]))), error: null };
            }
            // users — the per-recipient profile read
            const asked = (inFilter?.vals ?? []) as number[];
            state.profileReads.push(asked);
            const rows = state.users.filter((u) => asked.includes(u.id)).slice(0, Math.min(limitN, state.maxRows));
            return { data: rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c as keyof typeof r]]))), error: null };
        };

        const builder = {
            select: (s: string) => { cols = s.split(',').map((c) => c.trim()); return builder; },
            delete: () => { verb = 'delete'; return builder; },
            in: (col: string, vals: unknown[]) => { inFilter = { col, vals: [...vals] }; return builder; },
            gt: (col: string, val: string) => { gt = { col, val }; return builder; },
            eq: (col: string, val: unknown) => { eqs.push([col, val]); return builder; },
            order: (col: string) => { if (col !== 'id') throw new Error(`fake: unmodelled order ${col}`); ordered = true; return builder; },
            limit: (n: number) => { limitN = n; return builder; },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
                try { return Promise.resolve(resolve(settle())); } catch (e) { return reject ? reject(e) : Promise.reject(e); }
            },
        };
        return builder;
    }

    const supabase = {
        from: (table: string) => makeBuilder(table),
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };

    // ── web-push at the socket ──
    type Deferred = { release: () => void; endpoint: string; urgency: unknown };
    const wp = {
        calls: [] as Array<{ endpoint: string; payload: string; options: Record<string, unknown> }>,
        inFlight: 0,
        maxInFlight: 0,
        /** When set, every send waits here until the test releases it. */
        hold: false,
        held: [] as Deferred[],
        started: [] as string[],
    };
    const sendNotification = async (sub: { endpoint: string }, payload: string, options: Record<string, unknown>) => {
        wp.calls.push({ endpoint: sub.endpoint, payload, options });
        wp.started.push(sub.endpoint);
        wp.inFlight += 1;
        wp.maxInFlight = Math.max(wp.maxInFlight, wp.inFlight);
        try {
            if (wp.hold) {
                await new Promise<void>((release) => { wp.held.push({ release, endpoint: sub.endpoint, urgency: options.urgency }); });
            } else {
                await new Promise((r) => setTimeout(r, 0));
            }
            const kind = /\/send\/([a-z0-9]+)\//.exec(sub.endpoint)?.[1];
            if (kind === 'gone410') throw Object.assign(new Error('Received unexpected response code'), { statusCode: 410 });
            if (kind === 'gone404') throw Object.assign(new Error('Received unexpected response code'), { statusCode: 404 });
            if (kind === 'fail500') throw Object.assign(new Error('Received unexpected response code'), { statusCode: 500 });
            if (kind === 'network') throw new Error('getaddrinfo ENOTFOUND');
            return { statusCode: 201 };
        } finally {
            wp.inFlight -= 1;
        }
    };

    const logger = { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined, child: (): unknown => logger };
    return { state, supabase, wp, sendNotification, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabase, handleSupabaseError: () => undefined }));
vi.mock('web-push', () => ({ sendNotification: h.sendNotification, setVapidDetails: () => undefined }));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

import { deliverPush, loadRecipientProfiles, SUBSCRIPTION_READ_CHUNK, SUBSCRIPTION_PAGE, MAX_SENDS_IN_FLIGHT } from '../lib/pushTransport';
import type { PushPayload } from '../lib/pushTransport';
import { eamPushStateOf } from '../lib/eam';

const payload: PushPayload = { title: 'A deposit is awaiting confirmation.', body: 'Open the dashboard to view.', tag: 't', data: { url: '/?view=finances' } };

let seq = 0;
/** A subscription id: a uuid that sorts in creation order (as the fake's `.gt` compares text). */
const subId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
const endpoint = (kind: string, user: number, n: number) => `https://fcm.googleapis.com/fcm/send/${kind}/${user}-${n}`;
const blob = (ep: string) => ({ endpoint: ep, keys: { p256dh: 'p256dh-key', auth: 'auth-key' } });

function give(user: number, count: number, kind = 'ok'): string[] {
    const eps: string[] = [];
    for (let n = 0; n < count; n++) {
        const ep = endpoint(kind, user, n);
        h.state.subs.push({ id: subId(), user_id: user, subscription: blob(ep), created_at: '2026-10-01T00:00:00Z' });
        eps.push(ep);
    }
    return eps;
}

/** Shuffle the table so the order the transport sees is the server's ORDER BY, not insertion. */
function shuffleTable(): void {
    const s = h.state.subs;
    for (let i = s.length - 1; i > 0; i--) { const j = (i * 7919) % (i + 1); [s[i], s[j]] = [s[j], s[i]]; }
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

beforeEach(() => {
    seq = 0;
    Object.assign(h.state, {
        subs: [] as Sub[], users: [], maxRows: 1000, reads: [], profileReads: [], deletes: [],
        failReadFor: new Set<number>(), ignoreCursor: false, ignoreIn: false, deleteFails: false,
    });
    Object.assign(h.wp, { calls: [], inFlight: 0, maxInFlight: 0, hold: false, held: [], started: [] });
});

describe('the subscription read — chunked, keyset-paged to an EMPTY page, past the 1,000-row cut', () => {
    it('2,760 subscriptions across 230 members: every one is sent exactly once', async () => {
        const members = range(1, 230);
        const all = members.flatMap((u) => give(u, 12));
        shuffleTable();
        const report = await deliverPush(members, payload);

        expect(all.length).toBe(2760);
        const sent = h.wp.calls.map((c) => c.endpoint);
        expect(sent.length).toBe(2760);
        expect(new Set(sent)).toEqual(new Set(all));
        for (const u of members) expect(report.byUser.get(u)).toEqual({ devices: 12, accepted: 12, gone: 0, failed: 0 });
        expect(report.unreadUserIds).toEqual([]);
    });

    it('ids go 100 at a time, each member asked about exactly once', async () => {
        const members = range(1, 230);
        members.forEach((u) => give(u, 12));
        await deliverPush(members, payload);

        expect(SUBSCRIPTION_READ_CHUNK).toBe(100);
        const firstPages = h.state.reads.filter((r) => r.gt === null);
        expect(firstPages.map((r) => r.userIds.length)).toEqual([100, 100, 30]);
        expect(firstPages.flatMap((r) => r.userIds).sort((a, b) => a - b)).toEqual(members);
        for (const r of h.state.reads) expect(r.userIds.length).toBeLessThanOrEqual(100);
    });

    it('each chunk ends on an EMPTY page; a full page is followed from its last id', async () => {
        const members = range(1, 100);
        members.forEach((u) => give(u, 12));   // 1,200 rows in one chunk: a full page, a short page, then empty
        await deliverPush(members, payload);

        expect(SUBSCRIPTION_PAGE).toBe(1000);
        expect(h.state.reads.map((r) => r.returned)).toEqual([1000, 200, 0]);
        const sorted = [...h.state.subs].sort((a, b) => (a.id < b.id ? -1 : 1));
        expect(h.state.reads[1].gt).toBe(sorted[999].id);
        expect(h.state.reads[2].gt).toBe(sorted[1199].id);
    });

    it('a server whose max-rows is set below 1,000 shortens every page, and nothing is lost', async () => {
        h.state.maxRows = 300;
        const members = range(1, 100);
        const all = members.flatMap((u) => give(u, 7));
        await deliverPush(members, payload);

        expect(h.state.reads.map((r) => r.returned)).toEqual([300, 300, 100, 0]);
        expect(new Set(h.wp.calls.map((c) => c.endpoint))).toEqual(new Set(all));
        expect(h.wp.calls.length).toBe(700);
    });

    it('a server that ignores the cursor is refused at the first page that does not move it on (never 50 pages, never a double send)', async () => {
        h.state.ignoreCursor = true;
        h.state.maxRows = 5;
        const members = [1, 2];
        members.forEach((u) => give(u, 6));
        const report = await deliverPush(members, payload);

        expect(h.state.reads.length).toBe(2);
        expect(h.wp.calls).toHaveLength(0);
        expect(report.unreadUserIds).toEqual([1, 2]);
        expect(report.byUser.size).toBe(0);
    });

    it('a row for a member who was not asked about is never sent to', async () => {
        h.state.ignoreIn = true;
        give(1, 2);
        const stranger = give(999, 3);
        const report = await deliverPush([1], payload);

        expect(h.wp.calls.map((c) => c.endpoint).some((e) => stranger.includes(e))).toBe(false);
        expect(h.wp.calls).toHaveLength(2);
        expect([...report.byUser.keys()]).toEqual([1]);
    });

    it('a server that ignores the user filter cannot make a later chunk ring an earlier chunk\'s members again', async () => {
        h.state.ignoreIn = true;
        const members = range(1, 150);
        members.forEach((u) => give(u, 1));
        const report = await deliverPush(members, payload);
        const sent = h.wp.calls.map((c) => c.endpoint);
        expect(sent).toHaveLength(150);
        expect(new Set(sent).size).toBe(150);
        for (const u of members) expect(report.byUser.get(u)).toEqual({ devices: 1, accepted: 1, gone: 0, failed: 0 });
    });

    it('the read names its columns: id, user_id, subscription (an unknown column would fail it)', async () => {
        give(1, 1);
        const report = await deliverPush([1], payload);
        expect(report.byUser.get(1)).toEqual({ devices: 1, accepted: 1, gone: 0, failed: 0 });
    });
});

describe('a failed read says "could not tell" for exactly those members', () => {
    it('the chunk whose read fails goes to unreadUserIds, is not sent to, and the other chunks are unharmed', async () => {
        const members = range(1, 250);
        members.forEach((u) => give(u, 1));
        h.state.failReadFor = new Set([150]);
        const report = await deliverPush(members, payload);

        expect(report.unreadUserIds).toEqual(range(101, 200));
        for (const u of range(101, 200)) expect(report.byUser.has(u)).toBe(false);
        for (const u of [...range(1, 100), ...range(201, 250)]) expect(report.byUser.get(u)).toEqual({ devices: 1, accepted: 1, gone: 0, failed: 0 });
        expect(h.wp.calls).toHaveLength(150);
        expect(eamPushStateOf(report.byUser.get(150), report.unreadUserIds.includes(150))).toBe('unknown');
    });

    it('a member with no subscription is in byUser with devices 0 (no device), never unread', async () => {
        give(1, 1);
        const report = await deliverPush([1, 2], payload);
        expect(report.byUser.get(2)).toEqual({ devices: 0, accepted: 0, gone: 0, failed: 0 });
        expect(report.unreadUserIds).toEqual([]);
        expect(eamPushStateOf(report.byUser.get(2), false)).toBe('no_device');
    });
});

describe('what each member learned', () => {
    it('accepted / gone (404 and 410, the row deleted) / failed / unusable, per member', async () => {
        give(1, 2, 'ok');
        give(2, 1, 'gone410');
        give(2, 1, 'gone404');
        give(3, 1, 'fail500');
        give(3, 1, 'ok');
        give(4, 1, 'network');
        // Unusable rows: unparseable JSON, a disallowed endpoint, no keys. None reaches the network.
        h.state.subs.push({ id: subId(), user_id: 5, subscription: '{not json', created_at: '' });
        h.state.subs.push({ id: subId(), user_id: 5, subscription: blob('http://169.254.169.254/latest'), created_at: '' });
        h.state.subs.push({ id: subId(), user_id: 5, subscription: { endpoint: endpoint('ok', 5, 9) }, created_at: '' });
        const goneIds = h.state.subs.filter((s) => s.user_id === 2).map((s) => s.id);

        const report = await deliverPush([1, 2, 3, 4, 5, 6], payload);

        expect(report.byUser.get(1)).toEqual({ devices: 2, accepted: 2, gone: 0, failed: 0 });
        expect(report.byUser.get(2)).toEqual({ devices: 2, accepted: 0, gone: 2, failed: 0 });
        expect(report.byUser.get(3)).toEqual({ devices: 2, accepted: 1, gone: 0, failed: 1 });
        expect(report.byUser.get(4)).toEqual({ devices: 1, accepted: 0, gone: 0, failed: 1 });
        expect(report.byUser.get(5)).toEqual({ devices: 3, accepted: 0, gone: 0, failed: 3 });
        expect(report.byUser.get(6)).toEqual({ devices: 0, accepted: 0, gone: 0, failed: 0 });
        // The send that found a dead subscription removed it.
        expect(h.state.deletes.sort()).toEqual([...goneIds].sort());
        expect(h.state.subs.some((s) => s.user_id === 2)).toBe(false);
        expect(h.wp.calls.map((c) => c.endpoint)).not.toContain('http://169.254.169.254/latest');
        expect(h.wp.calls.some((c) => c.endpoint.includes('/5-'))).toBe(false);
        // The EAM's delivery states read straight off this report (lib/eam.ts).
        expect(['accepted', 'gone', 'accepted', 'failed', 'failed', 'no_device'])
            .toEqual([1, 2, 3, 4, 5, 6].map((u) => eamPushStateOf(report.byUser.get(u), false)));
    });

    it('a dead subscription whose delete fails is still "gone" — what the push service said', async () => {
        h.state.deleteFails = true;
        give(1, 1, 'gone410');
        const report = await deliverPush([1], payload);
        expect(report.byUser.get(1)).toEqual({ devices: 1, accepted: 0, gone: 1, failed: 0 });
    });

    it('never rejects, and an empty or invalid id list is an empty report with no read', async () => {
        await expect(deliverPush([], payload)).resolves.toEqual({ byUser: new Map(), unreadUserIds: [] });
        await expect(deliverPush([0, -1, 2.5, Number.NaN], payload)).resolves.toEqual({ byUser: new Map(), unreadUserIds: [] });
        expect(h.state.reads).toHaveLength(0);
    });

    it('duplicate ids are asked about and counted once', async () => {
        give(7, 2);
        const report = await deliverPush([7, 7, 7], payload);
        expect(report.byUser.get(7)).toEqual({ devices: 2, accepted: 2, gone: 0, failed: 0 });
        expect(h.wp.calls).toHaveLength(2);
        expect(h.state.reads[0].userIds).toEqual([7]);
        h.state.failReadFor = new Set([7]);
        expect((await deliverPush([7, 7], payload)).unreadUserIds).toEqual([7]);
    });
});

describe('TTL and urgency reach the push service', () => {
    it('the EAM\'s 600 s and high are passed on every send, with the pinned agent and the socket timeout', async () => {
        give(1, 2);
        give(2, 1);
        await deliverPush([1, 2], payload, { ttlSeconds: 600, urgency: 'high' });
        expect(h.wp.calls).toHaveLength(3);
        for (const c of h.wp.calls) {
            expect(c.options.TTL).toBe(600);
            expect(c.options.urgency).toBe('high');
            expect(c.options.timeout).toBe(10_000);
            expect(c.options.agent).toBeDefined();
        }
    });

    it('unset, neither is sent (web-push\'s defaults apply, as before)', async () => {
        give(1, 1);
        await deliverPush([1], payload);
        expect(h.wp.calls[0].options).not.toHaveProperty('TTL');
        expect(h.wp.calls[0].options).not.toHaveProperty('urgency');
    });

    it('the payload is the JSON of what was asked, nothing added', async () => {
        give(1, 1);
        await deliverPush([1], payload);
        expect(JSON.parse(h.wp.calls[0].payload)).toEqual(payload);
    });
});

describe('at most 50 sends in flight, across the whole process; the urgent go first', () => {
    it('one delivery of 120 subscriptions never has more than 50 open', async () => {
        range(1, 120).forEach((u) => give(u, 1));
        await deliverPush(range(1, 120), payload);
        expect(MAX_SENDS_IN_FLIGHT).toBe(50);
        expect(h.wp.calls).toHaveLength(120);
        expect(h.wp.maxInFlight).toBe(50);
    });

    it('two deliveries side by side share the 50 (notify() fires and forgets, so deliveries overlap)', async () => {
        range(1, 80).forEach((u) => give(u, 1));
        range(101, 180).forEach((u) => give(u, 1));
        await Promise.all([deliverPush(range(1, 80), payload), deliverPush(range(101, 180), payload)]);
        expect(h.wp.calls).toHaveLength(160);
        expect(h.wp.maxInFlight).toBe(50);
    });

    it('a high-urgency send takes the next free slot ahead of every waiting one', async () => {
        h.wp.hold = true;
        range(1, 80).forEach((u) => give(u, 1, 'ok'));
        range(201, 203).forEach((u) => give(u, 1, 'urgent'));
        const slow = deliverPush(range(1, 80), payload);
        await vi.waitFor(() => expect(h.wp.held).toHaveLength(50));
        const urgent = deliverPush(range(201, 203), payload, { urgency: 'high' });
        await vi.waitFor(() => expect(h.state.reads.some((r) => r.userIds.includes(201) && r.returned === 0)).toBe(true));
        expect(h.wp.started).toHaveLength(50);

        // Free three slots: all three go to the urgent delivery, not to the 30 that were waiting first.
        for (let i = 0; i < 3; i++) h.wp.held.shift()?.release();
        await vi.waitFor(() => expect(h.wp.started).toHaveLength(53));
        expect(h.wp.started.slice(50).every((e) => e.includes('/urgent/'))).toBe(true);

        h.wp.hold = false;
        const releaseAll = () => { while (h.wp.held.length > 0) h.wp.held.shift()?.release(); };
        releaseAll();
        const timer = setInterval(releaseAll, 1);
        try {
            const [a, b] = await Promise.all([slow, urgent]);
            expect([...a.byUser.values()].every((o) => o.accepted === 1)).toBe(true);
            expect([...b.byUser.values()].every((o) => o.accepted === 1)).toBe(true);
        } finally {
            clearInterval(timer);
        }
        expect(h.wp.maxInFlight).toBe(50);
    });

    it('urgent sends take turns by org: one org ringing again and again never holds back another org\'s emergency', async () => {
        h.wp.hold = true;
        range(1, 50).forEach((u) => give(u, 1, 'ok'));
        range(301, 400).forEach((u) => give(u, 1, 'orga'));
        range(501, 503).forEach((u) => give(u, 1, 'orgb'));
        const filler = deliverPush(range(1, 50), payload);
        await vi.waitFor(() => expect(h.wp.held).toHaveLength(50));
        // Org A queues a hundred rings, THEN org B queues three: all wait for a slot.
        const a = deliverPush(range(301, 400), payload, { urgency: 'high', lane: 'org-a' });
        await vi.waitFor(() => expect(h.state.reads.some((r) => r.userIds.includes(400))).toBe(true));
        const b = deliverPush(range(501, 503), payload, { urgency: 'high', lane: 'org-b' });
        await vi.waitFor(() => expect(h.state.reads.some((r) => r.userIds.includes(503))).toBe(true));
        expect(h.wp.started).toHaveLength(50);

        // Six slots free: they alternate A, B, A, B, A, B — B is not sent after A's hundred.
        for (let i = 0; i < 6; i++) h.wp.held.shift()?.release();
        await vi.waitFor(() => expect(h.wp.started).toHaveLength(56));
        const next = h.wp.started.slice(50).map((e) => (e.includes('/orga/') ? 'A' : e.includes('/orgb/') ? 'B' : '?'));
        expect(next).toEqual(['A', 'B', 'A', 'B', 'A', 'B']);

        h.wp.hold = false;
        const releaseAll = () => { while (h.wp.held.length > 0) h.wp.held.shift()?.release(); };
        releaseAll();
        const timer = setInterval(releaseAll, 1);
        try {
            const [, ra, rb] = await Promise.all([filler, a, b]);
            expect([...ra.byUser.values()].every((o) => o.accepted === 1)).toBe(true);
            expect([...rb.byUser.values()].every((o) => o.accepted === 1)).toBe(true);
        } finally {
            clearInterval(timer);
        }
        expect(h.wp.maxInFlight).toBe(50);
    });
});

describe('per-recipient payloads', () => {
    it('a builder renders once per member with their timezone; profiles are read 200 at a time', async () => {
        range(1, 450).forEach((u) => { give(u, 2); h.state.users.push({ id: u, timezone: u % 2 ? 'Europe/London' : null, date_format: null }); });
        const seen = new Map<number, number>();
        const report = await deliverPush(range(1, 450), (p) => {
            seen.set(p.userId, (seen.get(p.userId) ?? 0) + 1);
            return { title: `Briefing (${p.timezone ?? 'UTC'})`, body: `for ${p.userId}` };
        });
        expect(report.byUser.get(3)?.accepted).toBe(2);
        expect([...seen.values()].every((n) => n === 1)).toBe(true);
        expect(seen.size).toBe(450);
        for (const r of h.state.profileReads) expect(r.length).toBeLessThanOrEqual(200);
        const forThree = h.wp.calls.filter((c) => c.endpoint.includes('/3-')).map((c) => JSON.parse(c.payload));
        expect(forThree).toEqual([{ title: 'Briefing (Europe/London)', body: 'for 3' }, { title: 'Briefing (Europe/London)', body: 'for 3' }]);
    });

    it('a builder that throws is a defect, not an outcome: nothing is claimed about anyone, and it never rejects', async () => {
        range(1, 3).forEach((u) => give(u, 1));
        const report = await deliverPush(range(1, 3), () => { throw new Error('template bug'); });
        expect(report.byUser.size).toBe(0);
        expect(report.unreadUserIds).toEqual([1, 2, 3]);
        expect(h.wp.calls).toHaveLength(0);
    });

    it('loadRecipientProfiles reads in chunks of at most 200 and maps every row', async () => {
        range(1, 401).forEach((u) => h.state.users.push({ id: u, timezone: 'UTC', date_format: 'dd/MM/yyyy' }));
        const map = await loadRecipientProfiles(range(1, 401));
        expect(map.size).toBe(401);
        expect(h.state.profileReads.map((r) => r.length)).toEqual([200, 200, 1]);
        expect(map.get(401)).toEqual({ userId: 401, timezone: 'UTC', dateFormat: 'dd/MM/yyyy' });
    });
});

describe('a send that never answers', () => {
    it('is failed after 10 s, and its slot is freed', async () => {
        vi.useFakeTimers();
        try {
            give(1, 1, 'ok');
            h.wp.hold = true;
            const pending = deliverPush([1], payload);
            await vi.waitFor(() => expect(h.wp.held).toHaveLength(1));
            await vi.advanceTimersByTimeAsync(10_000);
            const report = await pending;
            expect(report.byUser.get(1)).toEqual({ devices: 1, accepted: 0, gone: 0, failed: 1 });
            h.wp.held.shift()?.release();
        } finally {
            vi.useRealTimers();
        }
        // The slot came back: a full set of 50 can run again.
        h.wp.hold = false;
        h.wp.maxInFlight = 0;
        range(10, 70).forEach((u) => give(u, 1));
        await deliverPush(range(10, 70), payload);
        expect(h.wp.maxInFlight).toBe(50);
    });
});
