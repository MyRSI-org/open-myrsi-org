import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The notification spine: notify() / resolveNotifications() and the read path
// =============================================================================
// Canon Notifications 29b–29g. A task is not a message: an action row carries a
// subject (source + source_id) and how many people were told, and ONE statement
// resolves every copy the moment anybody does the work. These pin the BEHAVIOUR and
// the RULES the brief fixes, against a behaviour-true Supabase stub (the idiom of
// tests/notificationSecurity.test.ts, extended to model `.or()`, `.lt()`, update
// patches, persisted inserts and injected errors). The REAL lib/db/common.ts runs:
// the shared sink records every org signal (routed below), and getSystemRoles reads the seeded
// `roles` rows. The web-push transport is mocked so its payload can be asserted.
//
// Rules pinned here (each names its test below); org scope on every audience branch; a
// foreign id is DROPPED, never written. One id-only emit per call ({ targetUserIds }
// and nothing else), chunked
//            at 200 because Supabase drops an oversized broadcast silently. The push
//            carries only the generic title/body + a deep link. An action without a
//            subject is refused before anything is written. An open action cannot be
//            deleted; a resolved one can. A failed push loses nothing (the row is written
//            first; push is last — proven at the transport's CALL time, not by counting
//            afterwards). getOpenActions is EVERY open action owed to (org, user), oldest
//            first, past the inbox page; so the oldest owed work never vanishes from
//            Action required. Fail closed — a permission lookup that errors tells nobody
//            (never a shrunken audience).

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        broadcasts: [] as Array<{ event: string; payload: Record<string, unknown>; channel: string }>,
        inserts: [] as Array<{ table: string; count: number }>,
        orFilters: [] as string[],
        nextId: 1000,
        /** table → error returned by the NEXT settle on that table (then cleared). */
        errors: {} as Record<string, { code: string; message: string } | undefined>,
        /** userId → timezone, for the mocked loadRecipientProfiles. */
        profiles: {} as Record<number, string>,
    };

    type Pred = { op: 'eq' | 'in' | 'is' | 'lt' | 'gt' | 'or' | 'notin'; col: string; val: unknown };
    /** PostgREST's max-rows: a row read is cut here with no error, whatever `.limit()` asked. */
    const MAX_ROWS = 1000;
    /** `.not(col, 'in', '(a,b)')` — the one negated shape the spine builds. */
    const notPred = (col: string, op: string, val: unknown): Pred => {
        if (op === 'in' && typeof val === 'string' && /^\(.*\)$/.test(val)) {
            return { op: 'notin', col, val: val.slice(1, -1).split(',').map(s => s.trim().replace(/^"|"$/g, '')) };
        }
        throw new Error(`stub: unmodelled not(${col}, ${op}, ${String(val)})`);
    };
    const orClause = (r: Row, clause: string): boolean => {
        const notIsNull = /^([a-z_]+)\.not\.is\.null$/.exec(clause);
        if (notIsNull) return r[notIsNull[1]] !== null && r[notIsNull[1]] !== undefined;
        const isNull = /^([a-z_]+)\.is\.null$/.exec(clause);
        if (isNull) return r[isNull[1]] === null || r[isNull[1]] === undefined;
        const eq = /^([a-z_]+)\.eq\.(.+)$/.exec(clause);
        if (eq) return String(r[eq[1]]) === eq[2];
        throw new Error(`stub: unmodelled or() clause ${clause}`);
    };
    const matches = (r: Row, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        if (p.op === 'lt') return String(r[p.col]) < String(p.val);
        // The keyset cursor (ids are numbers; compared as numbers, never as text).
        if (p.op === 'gt') return typeof r[p.col] === 'number' && typeof p.val === 'number' ? (r[p.col] as number) > p.val : String(r[p.col]) > String(p.val);
        if (p.op === 'or') return String(p.val).split(',').some(c => orClause(r, c));
        if (p.op === 'notin') return !(p.val as unknown[]).map(String).includes(String(r[p.col]));
        return p.val === null ? (r[p.col] === null || r[p.col] === undefined) : r[p.col] === p.val;
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let insertRows: Row[] = [];
        let patch: Row = {};
        let countMode = false;
        let limitN = Infinity;
        let orderBy: { col: string; ascending: boolean } | null = null;

        const settle = (): { data: Row[] | null; count?: number; error: { code: string; message: string } | null } => {
            const injected = state.errors[table];
            if (injected) { state.errors[table] = undefined; return { data: null, error: injected }; }
            if (verb === 'insert') {
                const created = insertRows.map((r) => ({
                    id: state.nextId++,
                    created_at: new Date().toISOString(),
                    read_at: null,
                    ...r,
                }));
                (state.rows[table] ||= []).push(...created);
                state.inserts.push({ table, count: created.length });
                return { data: created, error: null };
            }
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            if (verb === 'update') {
                for (const r of matched) Object.assign(r, patch);
                return { data: matched, error: null };
            }
            if (verb === 'delete') {
                const gone = new Set(matched);
                state.rows[table] = (state.rows[table] || []).filter(r => !gone.has(r));
                return { data: matched, error: null };
            }
            // `.order()` is honoured — the inbox page is newest-first and getOpenActions is
            // OLDEST-first, and the difference is the whole point of that read. Numbers
            // compare as numbers, everything else as strings (ISO timestamps sort as text).
            if (orderBy) {
                const { col, ascending } = orderBy;
                matched.sort((a, b) => {
                    const x = a[col];
                    const y = b[col];
                    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
                    return ascending ? c : -c;
                });
            }
            const page = matched.slice(0, Math.min(limitN, MAX_ROWS));
            return countMode ? { data: null, count: matched.length, error: null } : { data: page, error: null };
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: Row | Row[]) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: (p: Row) => { verb = 'update'; patch = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            not: (col: string, op: string, val: unknown) => { preds.push(notPred(col, op, val)); return builder; },
            lt: (col: string, val: unknown) => { preds.push({ op: 'lt', col, val }); return builder; },
            gt: (col: string, val: unknown) => { preds.push({ op: 'gt', col, val }); return builder; },
            or: (expr: string) => { state.orFilters.push(expr); preds.push({ op: 'or', col: '', val: expr }); return builder; },
            order: (col: string, opts?: { ascending?: boolean }) => { orderBy = { col, ascending: opts?.ascending ?? true }; return builder; },
            limit: (n: number) => { limitN = n; return builder; },
            range: () => builder,
            single: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            maybeSingle: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        channel: (name: string) => ({
            httpSend: async (event: string, payload: Record<string, unknown>) => { state.broadcasts.push({ event, payload, channel: name }); return { success: true }; },
        }),
        removeChannel: () => undefined,
    };

    const deliverPush = vi.fn(async () => undefined);
    const loadRecipientProfiles = vi.fn(async (ids: number[]) =>
        new Map(ids.map((id) => [id, { userId: id, timezone: state.profiles[id] ?? null, dateFormat: null }])));

    const warn = vi.fn();
    const info = vi.fn();
    const logger = { debug: vi.fn(), info, warn, error: vi.fn(), child: (): unknown => logger };

    return { state, supabaseStub, deliverPush, loadRecipientProfiles, warn, info, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: h.deliverPush, loadRecipientProfiles: h.loadRecipientProfiles }));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

import * as notif from '../lib/db/notifications';
import { resolveAudience, MAX_RECIPIENTS } from '../lib/db/notificationAudience';
import { OPEN_ACTION_DELETE_REFUSAL } from '../lib/notificationSpine';
import type { PushPayload, PushPayloadBuilder } from '../lib/pushTransport';

const ORG = 'org-a';
const FOREIGN = 'org-b';
// System roles, seeded in is_system id order (client, member, dispatcher, admin) — the
// order getSystemRoles relies on. Fixed ids so the per-org cache in common.ts is stable.
const R = { client: 1, member: 2, dispatcher: 3, admin: 4, treasurer: 5, foreignTreasurer: 6 };
const PERM_FINANCE_APPROVE = 10;

const seedOrg = () => {
    h.state.rows.roles = [
        { id: R.client, organization_id: ORG, name: 'Client', is_system: true },
        { id: R.member, organization_id: ORG, name: 'Member', is_system: true },
        { id: R.dispatcher, organization_id: ORG, name: 'Dispatcher', is_system: true },
        { id: R.admin, organization_id: ORG, name: 'Admin', is_system: true },
        { id: R.treasurer, organization_id: ORG, name: 'Treasurer', is_system: false },
        { id: R.foreignTreasurer, organization_id: FOREIGN, name: 'Treasurer', is_system: false },
    ];
    h.state.rows.permissions = [{ id: PERM_FINANCE_APPROVE, name: 'finance:approve' }];
    h.state.rows.role_permissions = [
        { role_id: R.treasurer, permission_id: PERM_FINANCE_APPROVE },
        // The Admin role holds it the way a seeded Admin does — by a grant. There is no
        // system-Admin top-up any more (the gate has none).
        { role_id: R.admin, permission_id: PERM_FINANCE_APPROVE },
        { role_id: R.foreignTreasurer, permission_id: PERM_FINANCE_APPROVE },
    ];
    h.state.rows.users = [
        { id: 1, organization_id: ORG, role_id: R.treasurer, name: 'Ada', display_name: 'Cdr Vale', deleted_at: null },
        { id: 2, organization_id: ORG, role_id: R.admin, name: 'Bo', display_name: null, deleted_at: null },
        { id: 3, organization_id: ORG, role_id: R.member, name: 'Cy', display_name: '  ', deleted_at: null },
        { id: 4, organization_id: ORG, role_id: R.dispatcher, name: 'Di', display_name: null, deleted_at: null },
        { id: 5, organization_id: ORG, role_id: R.client, name: 'Eve', display_name: null, deleted_at: null },
        { id: 6, organization_id: ORG, role_id: R.treasurer, name: 'Gone', display_name: null, deleted_at: '2026-01-01T00:00:00Z' },
        { id: 9, organization_id: FOREIGN, role_id: R.foreignTreasurer, name: 'Foreign', display_name: null, deleted_at: null },
    ];
};

const rowsOf = (table: string) => h.state.rows[table] || [];
const updates = () => h.state.broadcasts.filter(b => b.event === 'notification_update');
const lastPush = (): PushPayload | PushPayloadBuilder => {
    const call = h.deliverPush.mock.calls.at(-1) as unknown as [number[], PushPayload | PushPayloadBuilder] | undefined;
    if (!call) throw new Error('deliverPush was not called');
    return call[1];
};
const pushUserIds = (): number[] => (h.deliverPush.mock.calls.at(-1) as unknown as [number[]])[0];

const fyi = (over: Partial<Parameters<typeof notif.notify>[0]> = {}) => notif.notify({
    organizationId: ORG, to: { users: [1, 2, 3] }, kind: 'fyi', category: 'about_me',
    type: 'request', title: 'Something happened', ...over,
});
const action = (over: Partial<Parameters<typeof notif.notify>[0]> = {}) => notif.notify({
    organizationId: ORG, to: { users: [1, 2, 3] }, kind: 'action', category: 'work',
    source: 'finance', sourceId: '42', type: 'finance', title: 'A deposit is awaiting confirmation.', link: 'finances', ...over,
});

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.state.broadcasts.push(asSent(s)); });

beforeEach(() => {
    h.state.rows = {};
    h.state.broadcasts = [];
    h.state.inserts = [];
    h.state.orFilters = [];
    h.state.errors = {};
    h.state.profiles = {};
    h.state.nextId = 1000;
    h.deliverPush.mockClear();
    h.loadRecipientProfiles.mockClear();
    h.warn.mockClear();
    h.info.mockClear();
    seedOrg();
});

// ── notify(): rows ──────────────────────────────────────────────────────────────

describe('notify — one row per recipient, carrying the spine (29b / 29d)', () => {
    it('a group action writes N rows with kind/category/source/source_id and metadata.recipients', async () => {
        const res = await action({ metadata: { entryId: 42 } });
        expect(res.recipientIds).toEqual([1, 2, 3]);
        expect(res.notificationIds).toHaveLength(3);
        const rows = rowsOf('notifications');
        expect(rows).toHaveLength(3);
        expect(rows.map(r => r.user_id).sort()).toEqual([1, 2, 3]);
        for (const r of rows) {
            expect(r).toMatchObject({
                organization_id: ORG, kind: 'action', category: 'work', source: 'finance', source_id: '42',
                type: 'finance', title: 'A deposit is awaiting confirmation.', link: 'finances', voice: null,
            });
            // "9 managers can do this · nobody has" needs the count on every copy.
            expect(r.metadata).toEqual({ entryId: 42, recipients: 3 });
        }
    });

    it('an action to ONE person still records recipients: 1; an fyi never records it', async () => {
        await action({ to: { users: [1] } });
        expect(rowsOf('notifications')[0].metadata).toEqual({ recipients: 1 });
        h.state.rows.notifications = [];
        await fyi({ source: 'request', sourceId: 'r-1', metadata: { requestId: 'r-1' } });
        expect(rowsOf('notifications')[0].metadata).toEqual({ requestId: 'r-1' });
    });

    it('An action without a subject throws before anything is written, emitted or pushed', async () => {
        await expect(action({ source: undefined, sourceId: undefined })).rejects.toThrow(/needs a subject/);
        await expect(action({ sourceId: undefined })).rejects.toThrow(/needs a subject/);
        await expect(action({ source: 'Not A Source!' })).rejects.toThrow(/needs a subject/);
        expect(rowsOf('notifications')).toHaveLength(0);
        expect(h.state.broadcasts).toHaveLength(0);
        expect(h.deliverPush).not.toHaveBeenCalled();
    });

    it('refuses a word outside the vocabulary (kind / category / voice) and a missing org / title', async () => {
        await expect(fyi({ kind: 'todo' as never })).rejects.toThrow(/notify: kind/);
        await expect(fyi({ category: 'finance' as never })).rejects.toThrow(/notify: unknown category/);
        await expect(fyi({ voice: 'discord' as never })).rejects.toThrow(/notify: unknown voice/);
        await expect(fyi({ organizationId: '' })).rejects.toThrow(/organizationId is required/);
        await expect(fyi({ title: '' })).rejects.toThrow(/title is required/);
        await expect(fyi({ source: 'Bad Source' })).rejects.toThrow(/malformed source/);
        expect(rowsOf('notifications')).toHaveLength(0);
    });

    it('a bad link becomes null with a warning and the row STILL writes (a bad link must not fail the mutation)', async () => {
        const res = await fyi({ link: 'https://evil.example/phish', to: { users: [1] } });
        expect(res.notificationIds).toHaveLength(1);
        expect(rowsOf('notifications')[0].link).toBeNull();
        expect(h.warn).toHaveBeenCalledWith('notify: link dropped', { type: 'request' });
        // A view key and a 1c address are both kept verbatim.
        await fyi({ link: 'finances', to: { users: [2] } });
        await fyi({ link: '?view=request-detail&request=abc-123', to: { users: [3] } });
        expect(rowsOf('notifications').map(r => r.link)).toEqual([null, 'finances', '?view=request-detail&request=abc-123']);
    });

    it('voice writes onto the row', async () => {
        await fyi({ voice: 'org', category: 'emergency', source: 'eam', sourceId: '2026-09-19T00:00:00Z', to: { users: [1, 2, 3, 4] } });
        expect(rowsOf('notifications')).toHaveLength(4);
        expect(rowsOf('notifications').every(r => r.voice === 'org')).toBe(true);
    });

    it('excludeUserIds removes the actor after audience resolution', async () => {
        const res = await fyi({ to: { users: [1, 2, 3] }, excludeUserIds: [2] });
        expect(res.recipientIds).toEqual([1, 3]);
        expect(rowsOf('notifications').map(r => r.user_id)).toEqual([1, 3]);
        expect(pushUserIds()).toEqual([1, 3]);
    });

    it('nobody left → nothing written, nothing emitted, nothing pushed', async () => {
        const res = await fyi({ to: { users: [1] }, excludeUserIds: [1] });
        expect(res).toEqual({ recipientIds: [], notificationIds: [] });
        expect(rowsOf('notifications')).toHaveLength(0);
        expect(h.state.broadcasts).toHaveLength(0);
        expect(h.deliverPush).not.toHaveBeenCalled();
    });

    it('perRecipient yields per-user titles on the rows and a builder for the push', async () => {
        h.state.profiles[1] = 'Europe/London';
        h.state.profiles[2] = 'America/Chicago';
        await fyi({
            to: { users: [1, 2] },
            perRecipient: (p) => ({ title: `Briefing at 19:00 ${p.timezone ?? 'UTC'}`, body: `for #${p.userId}` }),
        });
        expect(h.loadRecipientProfiles).toHaveBeenCalledTimes(1);
        const byUser = Object.fromEntries(rowsOf('notifications').map(r => [r.user_id as number, r]));
        expect(byUser[1].title).toBe('Briefing at 19:00 Europe/London');
        expect(byUser[2].title).toBe('Briefing at 19:00 America/Chicago');
        expect(byUser[2].body).toBe('for #2');
        const payload = lastPush();
        expect(typeof payload).toBe('function');
        const rendered = (payload as PushPayloadBuilder)({ userId: 2, timezone: 'America/Chicago', dateFormat: null });
        expect(rendered.title).toBe('Briefing at 19:00 America/Chicago');
        expect(rendered.body).toBe('for #2');
        expect(rendered.data).toEqual({ url: '/' });
    });

    it('chunks a large insert at 500 rows (1,200 members on a role: read past the 1,000-row cut, every one told)', async () => {
        h.state.rows.users = Array.from({ length: 1200 }, (_, i) => ({ id: 100 + i, organization_id: ORG, role_id: R.member, deleted_at: null }));
        const res = await fyi({ to: { roles: [R.member] }, push: false });
        expect(res.notificationIds).toHaveLength(1200);
        expect(new Set(res.recipientIds).size).toBe(1200);
        expect(h.state.inserts.map(i => i.count)).toEqual([500, 500, 200]);
    });

    it('migration lag (42P01) on the insert returns empty — no emit, no push, no throw', async () => {
        h.state.errors.notifications = { code: '42P01', message: 'relation "notifications" does not exist' };
        const res = await action();
        expect(res).toEqual({ recipientIds: [], notificationIds: [] });
        expect(updates()).toHaveLength(0);
        expect(h.deliverPush).not.toHaveBeenCalled();
    });

    it('any other insert error surfaces through handleSupabaseError', async () => {
        h.state.errors.notifications = { code: '23514', message: 'check constraint' };
        await expect(action()).rejects.toThrow(/Failed to create notifications/);
    });
});

// ── notify(): realtime ─────────────────────────────────────────────────

describe('notify — ONE id-only notification_update on the base channel, chunked at 200', () => {
    it('emits exactly one broadcast carrying { targetUserIds } and nothing else', async () => {
        await action({ body: 'Sensitive detail that must never ride the channel' });
        const emits = updates();
        expect(emits).toHaveLength(1);
        expect(emits[0].channel).toBe(`db-changes-${ORG}`);
        expect(emits[0].payload).toEqual({ targetUserIds: [1, 2, 3] });
        expect(JSON.stringify(emits[0].payload)).not.toMatch(/Sensitive|deposit|notificationId/);
    });

    it('450 recipients → 3 emits of ≤200 ids, covering every recipient exactly once', async () => {
        h.state.rows.users = Array.from({ length: 450 }, (_, i) => ({ id: 100 + i, organization_id: ORG, role_id: R.member, deleted_at: null }));
        await fyi({ to: { roles: [R.member] } });
        const emits = updates();
        expect(emits).toHaveLength(3);
        const sizes = emits.map(e => (e.payload.targetUserIds as number[]).length);
        expect(sizes).toEqual([200, 200, 50]);
        const all = emits.flatMap(e => e.payload.targetUserIds as number[]);
        expect(new Set(all).size).toBe(450);
        expect(h.info).toHaveBeenCalledWith('notification_update emitted in chunks', expect.objectContaining({ recipients: 450, chunks: 3 }));
    });
});

// ── notify(): push ───────────────────────────────────────────

describe('notify — the push is a transport, sent last, generic, and never required', () => {
    it('push: false never calls deliverPush but the row and the emit still happen', async () => {
        const res = await action({ push: false });
        expect(res.notificationIds).toHaveLength(3);
        expect(updates()).toHaveLength(1);
        expect(h.deliverPush).not.toHaveBeenCalled();
    });

    it('data.url is /?view=finances for a view key and /?view=request-detail&request=… for an address; / with no link', async () => {
        await action({ to: { users: [1] } });
        expect((lastPush() as PushPayload).data).toEqual({ url: '/?view=finances' });
        await fyi({ to: { users: [1] }, link: '?view=request-detail&request=abc-123' });
        expect((lastPush() as PushPayload).data).toEqual({ url: '/?view=request-detail&request=abc-123' });
        await fyi({ to: { users: [1] } });
        expect((lastPush() as PushPayload).data).toEqual({ url: '/' });
    });

    it('the static payload is title + body (or the generic fallback) + the push options, with the notification id as the default tag', async () => {
        const res = await action({ to: { users: [1] }, push: { icon: '/i.png', requireInteraction: true, renotify: true, data: { type: 'finance' } } });
        const p = lastPush() as PushPayload;
        expect(p).toEqual({
            title: 'A deposit is awaiting confirmation.', body: 'Open the dashboard to view.',
            tag: `notification-${res.notificationIds[0]}`, icon: '/i.png', requireInteraction: true, renotify: true,
            data: { type: 'finance', url: '/?view=finances' },
        });
        expect(pushUserIds()).toEqual([1]);
        // A caller's tag wins; nothing under `notice` or `metadata` ever reaches the wire.
        await action({ to: { users: [1] }, push: { tag: 'finance-alert' }, metadata: { entryId: 42 } });
        const q = lastPush() as PushPayload;
        expect(q.tag).toBe('finance-alert');
        expect(JSON.stringify(q)).not.toMatch(/entryId|recipients|notice/);
    });

    it('A rejected push loses nothing — every row was written and the signal already out WHEN the transport was called', async () => {
        // Snapshot the world at the moment deliverPush runs: a notify() that pushed before
        // the insert or before the emit would leave the same counts AFTER the call, so the
        // order is only proven from inside the transport.
        let atCall: { rows: number; emits: number } | undefined;
        h.deliverPush.mockImplementationOnce(() => {
            atCall = { rows: rowsOf('notifications').length, emits: updates().length };
            return Promise.reject(new Error('push endpoint down'));
        });
        const res = await action();
        expect(h.deliverPush).toHaveBeenCalledTimes(1);
        expect(atCall, 'rows and the id-only signal were complete before the socket was touched').toEqual({ rows: 3, emits: 1 });
        expect(res.notificationIds).toHaveLength(3);
        expect(rowsOf('notifications')).toHaveLength(3);
        expect(updates()).toHaveLength(1);
        await Promise.resolve();
    });
});

// ── the audience ───────────────────────────────────────────────────────

describe('resolveAudience — org-scoped, live members only, capped', () => {
    it('{users}: a foreign id and a soft-deleted member are dropped with a warning, never written', async () => {
        const res = await fyi({ to: { users: [1, 9, 6, 2] } });
        expect(res.recipientIds).toEqual([1, 2]);
        expect(rowsOf('notifications').map(r => r.user_id).sort()).toEqual([1, 2]);
        expect(h.warn).toHaveBeenCalledWith('notify: recipients outside org dropped', { organizationId: ORG, count: 2 });
        expect(pushUserIds()).toEqual([1, 2]);
    });

    it('{users}: dedupes and ignores non-ids', async () => {
        expect(await resolveAudience(ORG, { users: [1, 1, 0, -3, 2.5 as number, 2] })).toEqual([1, 2]);
        expect(await resolveAudience(ORG, { users: [] })).toEqual([]);
    });

    it('{permission}: org roles FIRST — the holders in this org, never a foreign role holding the same permission', async () => {
        const ids = await resolveAudience(ORG, { permission: 'finance:approve' });
        expect(ids).toEqual([1, 2]);   // 1 = Treasurer, 2 = Admin (its role grants it); 6 is deleted; 9 is org-b
        expect(ids).not.toContain(9);
        expect(ids).not.toContain(6);
    });

    it('{permission}: no system-Admin top-up — an Admin whose role lacks the permission is not told', async () => {
        // The audience is the gate's answer now.
        h.state.rows.role_permissions = h.state.rows.role_permissions.filter(g => g.role_id !== R.admin);
        expect(await resolveAudience(ORG, { permission: 'finance:approve' })).toEqual([1]);
    });

    it('{permission}: an unknown permission reaches nobody — the literals are held to the catalogue instead', async () => {
        // The old top-up meant "a typo still reached the Admins". That net is now
        // tests/notifyPermissionLiterals.test.ts: every literal audience is a real permission.
        expect(await resolveAudience(ORG, { permission: 'nope:never' })).toEqual([]);
    });

    it('{permission}: the ladder — a role holding only intel:view:clearance is told about intel:view, as the gate lets it read', async () => {
        h.state.rows.permissions.push({ id: 11, name: 'intel:view' }, { id: 12, name: 'intel:view:clearance' });
        h.state.rows.roles.push({ id: 7, organization_id: ORG, name: 'Analyst', is_system: false });
        h.state.rows.role_permissions.push({ role_id: 7, permission_id: 12 }, { role_id: R.member, permission_id: 11 });
        h.state.rows.users.push({ id: 10, organization_id: ORG, role_id: 7, name: 'Fi', display_name: null, deleted_at: null });
        expect(await resolveAudience(ORG, { permission: 'intel:view' })).toEqual([3, 10]);
        // The ladder never climbs: plain intel:view does not reach a clearance audience.
        expect(await resolveAudience(ORG, { permission: 'intel:view:clearance' })).toEqual([10]);
    });

    it('{permission}: a Client whose role drifted onto the permission is never told (the system Client ROLE ID)', async () => {
        h.state.rows.role_permissions.push({ role_id: R.client, permission_id: PERM_FINANCE_APPROVE });
        const ids = await resolveAudience(ORG, { permission: 'finance:approve' });
        expect(ids).toEqual([1, 2]);
        expect(ids).not.toContain(5);
    });

    it('{roles}: org-scoped — a foreign role id matches nobody', async () => {
        expect(await resolveAudience(ORG, { roles: [R.treasurer, R.foreignTreasurer] })).toEqual([1]);
        expect(await resolveAudience(ORG, { roles: [] })).toEqual([]);
    });

    it('{staff} = member + dispatcher + admin; {command} = dispatcher + admin; `{ all }` is retired', async () => {
        expect(await resolveAudience(ORG, { staff: true })).toEqual([2, 3, 4]);
        expect(await resolveAudience(ORG, { command: true })).toEqual([2, 4]);
        // Every member, Clients included, was sendPushToAll's audience; nothing may ask for it now.
        await expect(resolveAudience(ORG, { all: true } as unknown as Parameters<typeof resolveAudience>[1])).rejects.toThrow(/unknown audience shape/);
    });

    it('fails closed without an org', async () => {
        await expect(resolveAudience('', { staff: true })).rejects.toThrow(/organizationId is required/);
        expect(MAX_RECIPIENTS).toBe(2000);
    });

    it('{roles} / {staff} / {command} page past the 1,000-row response cut: 1,500 members on a role are all told, in id order', async () => {
        h.state.rows.users.push(...Array.from({ length: 1500 }, (_, i) => ({ id: 1000 + i, organization_id: ORG, role_id: R.member, name: `M${i}`, display_name: null, deleted_at: null })));
        const ids = await resolveAudience(ORG, { roles: [R.member] });
        expect(ids).toHaveLength(1501);
        expect(ids).toEqual([3, ...Array.from({ length: 1500 }, (_, i) => 1000 + i)]);
        expect(await resolveAudience(ORG, { staff: true })).toHaveLength(1503);
        expect(h.warn).not.toHaveBeenCalledWith('resolveAudience: recipient cap hit', expect.anything());
    });

    it('{roles}: past MAX_RECIPIENTS the audience stops at the cap and says so (a signal, never a silent cut)', async () => {
        h.state.rows.users.push(...Array.from({ length: 2500 }, (_, i) => ({ id: 1000 + i, organization_id: ORG, role_id: R.member, name: `M${i}`, display_name: null, deleted_at: null })));
        const ids = await resolveAudience(ORG, { roles: [R.member] });
        expect(ids).toHaveLength(MAX_RECIPIENTS);
        expect(ids[0]).toBe(3);
        expect(h.warn).toHaveBeenCalledWith('resolveAudience: recipient cap hit', { organizationId: ORG, cap: MAX_RECIPIENTS });
    });

    it('{roles}: a members read that fails tells NOBODY and says which step (fail closed)', async () => {
        h.state.errors.users = { code: '57014', message: 'canceling statement due to statement timeout' };
        expect(await resolveAudience(ORG, { roles: [R.member, R.admin] })).toEqual([]);
        expect(h.warn).toHaveBeenCalledWith('resolveAudience: users read failed', { organizationId: ORG, step: 'users', code: '57014' });
        h.state.errors.users = { code: '57014', message: 'canceling statement due to statement timeout' };
        const res = await fyi({ to: { roles: [R.member, R.admin] } });
        expect(res).toEqual({ recipientIds: [], notificationIds: [] });
        expect(rowsOf('notifications')).toHaveLength(0);
    });

    it('{permission}: a failing lookup step tells NOBODY and warns — never the Admin-only audience the fallthrough used to produce', async () => {
        // The `roles` read errors. Before: permIds resolved, orgRoleIds came back empty,
        // the Admin role was still added, and an ACTION fan-out went to [2] alone with
        // metadata.recipients = 1 — "1 person can do this" — and no log. Now: [] + a warn.
        h.state.errors.roles = { code: '42501', message: 'permission denied' };
        expect(await resolveAudience(ORG, { permission: 'finance:approve' })).toEqual([]);
        expect(h.warn).toHaveBeenCalledWith('resolveAudience: permission lookup failed', { organizationId: ORG, table: 'roles', code: '42501' });
        // Through notify(): nothing is written, emitted or pushed on that failure.
        h.state.errors.roles = { code: '42501', message: 'permission denied' };
        const res = await action({ to: { permission: 'finance:approve' } });
        expect(res).toEqual({ recipientIds: [], notificationIds: [] });
        expect(rowsOf('notifications')).toHaveLength(0);
        expect(h.state.broadcasts).toHaveLength(0);
        expect(h.deliverPush).not.toHaveBeenCalled();
        // The other two steps fail the same way and name their own table.
        h.state.errors.permissions = { code: '57014', message: 'canceled' };
        expect(await resolveAudience(ORG, { permission: 'finance:approve' })).toEqual([]);
        expect(h.warn).toHaveBeenCalledWith('resolveAudience: permission lookup failed', expect.objectContaining({ table: 'permissions', code: '57014' }));
        h.state.errors.role_permissions = { code: '08006', message: 'connection failure' };
        expect(await resolveAudience(ORG, { permission: 'finance:approve' })).toEqual([]);
        expect(h.warn).toHaveBeenCalledWith('resolveAudience: permission lookup failed', expect.objectContaining({ table: 'role_permissions', code: '08006' }));
        // And with every read healthy the audience is whole again (no sticky state).
        expect(await resolveAudience(ORG, { permission: 'finance:approve' })).toEqual([1, 2]);
    });
});

// ── resolveNotifications() ──────────────────────────────────────────────────────

const seedInbox = () => {
    h.state.rows.notifications = [
        { id: 1, organization_id: ORG, user_id: 1, kind: 'action', source: 'finance', source_id: '42', resolved_at: null, resolved_by: null, read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 't', body: null, link: null, metadata: {} },
        { id: 2, organization_id: ORG, user_id: 2, kind: 'action', source: 'finance', source_id: '42', resolved_at: null, resolved_by: null, read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 't', body: null, link: null, metadata: {} },
        { id: 3, organization_id: ORG, user_id: 1, kind: 'action', source: 'finance', source_id: '43', resolved_at: null, resolved_by: null, read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 'other subject', body: null, link: null, metadata: {} },
        { id: 4, organization_id: ORG, user_id: 1, kind: 'action', source: 'finance', source_id: '42', resolved_at: '2026-08-01T00:00:00Z', resolved_by: 'user:2', read_at: null, created_at: '2026-07-01T00:00:00Z', type: 'finance', title: 'already resolved', body: null, link: null, metadata: {} },
        { id: 5, organization_id: ORG, user_id: 1, kind: 'fyi', source: 'finance', source_id: '42', resolved_at: null, resolved_by: null, read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 'fyi about it', body: null, link: null, metadata: {} },
        { id: 6, organization_id: FOREIGN, user_id: 9, kind: 'action', source: 'finance', source_id: '42', resolved_at: null, resolved_by: null, read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 'foreign org', body: null, link: null, metadata: {} },
    ];
};

describe('resolveNotifications — one statement across every inbox', () => {
    beforeEach(seedInbox);

    it('group: resolves every OPEN action of the subject in the org and nothing else; emits their targetUserIds', async () => {
        const n = await notif.resolveNotifications({ organizationId: ORG, source: 'finance', sourceId: '42', resolvedBy: { by: 'user', userId: 2 }, scope: 'group' });
        expect(n).toBe(2);
        const byId = Object.fromEntries(rowsOf('notifications').map(r => [r.id as number, r]));
        expect(byId[1].resolved_by).toBe('user:2');
        expect(byId[2].resolved_by).toBe('user:2');
        expect(typeof byId[1].resolved_at).toBe('string');
        expect(byId[3].resolved_at).toBeNull();                       // another subject
        expect(byId[4].resolved_by).toBe('user:2');                   // already resolved — untouched (same stamp as seeded)
        expect(byId[4].resolved_at).toBe('2026-08-01T00:00:00Z');
        expect(byId[5].resolved_at).toBeNull();                       // an fyi is never "resolved"
        expect(byId[6].resolved_at).toBeNull();                       // foreign org
        const emits = updates();
        expect(emits).toHaveLength(1);
        expect(emits[0].payload).toEqual({ targetUserIds: [1, 2] });
    });

    it('self: touches only that recipient\'s copy', async () => {
        const n = await notif.resolveNotifications({ organizationId: ORG, source: 'finance', sourceId: '42', resolvedBy: { by: 'user', userId: 1 }, scope: 'self', userId: 1 });
        expect(n).toBe(1);
        const byId = Object.fromEntries(rowsOf('notifications').map(r => [r.id as number, r]));
        expect(byId[1].resolved_by).toBe('user:1');
        expect(byId[2].resolved_at).toBeNull();
        expect(updates()[0].payload).toEqual({ targetUserIds: [1] });
    });

    it('resolved_by is written as user:<id> / system:<reason>', async () => {
        await notif.resolveNotifications({ organizationId: ORG, source: 'finance', sourceId: '43', resolvedBy: { by: 'system', reason: 'withdrawn' }, scope: 'group' });
        const row = rowsOf('notifications').find(r => r.id === 3);
        expect(row?.resolved_by).toBe('system:withdrawn');
    });

    it('omitted sourceId (a module reset) refuses a user resolver and self scope, accepts group + system', async () => {
        await expect(notif.resolveNotifications({ organizationId: ORG, source: 'finance', resolvedBy: { by: 'user', userId: 2 }, scope: 'group' }))
            .rejects.toThrow(/system resolver/);
        await expect(notif.resolveNotifications({ organizationId: ORG, source: 'finance', resolvedBy: { by: 'system', reason: 'reset' }, scope: 'self', userId: 1 }))
            .rejects.toThrow(/system resolver/);
        expect(rowsOf('notifications').filter(r => r.resolved_at === null && r.kind === 'action')).toHaveLength(4);
        const n = await notif.resolveNotifications({ organizationId: ORG, source: 'finance', resolvedBy: { by: 'system', reason: 'reset' }, scope: 'group' });
        expect(n).toBe(3);   // ids 1, 2, 3 — every open finance action in THIS org; 6 (foreign) untouched
        expect(rowsOf('notifications').find(r => r.id === 6)?.resolved_at).toBeNull();
    });

    it('validates its input: org, source shape, sourceId shape, self needs a userId, a malformed resolver', async () => {
        const base = { organizationId: ORG, source: 'finance', sourceId: '42', resolvedBy: { by: 'user' as const, userId: 2 }, scope: 'group' as const };
        await expect(notif.resolveNotifications({ ...base, organizationId: '' })).rejects.toThrow(/organizationId is required/);
        await expect(notif.resolveNotifications({ ...base, source: 'Fin ance' })).rejects.toThrow(/malformed source/);
        await expect(notif.resolveNotifications({ ...base, sourceId: 'has space' })).rejects.toThrow(/malformed sourceId/);
        await expect(notif.resolveNotifications({ ...base, scope: 'self' })).rejects.toThrow(/needs the recipient userId/);
        await expect(notif.resolveNotifications({ ...base, resolvedBy: { by: 'user', userId: 0 } })).rejects.toThrow(/positive user id/);
        await expect(notif.resolveNotifications({ ...base, resolvedBy: { by: 'system', reason: 'Not Ok' } })).rejects.toThrow(/short lower-case word/);
        expect(rowsOf('notifications').filter(r => r.resolved_by !== null && r.id !== 4)).toHaveLength(0);
    });

    it('42P01 → 0, never a throw', async () => {
        h.state.errors.notifications = { code: '42P01', message: 'relation does not exist' };
        const n = await notif.resolveNotifications({ organizationId: ORG, source: 'finance', sourceId: '42', resolvedBy: { by: 'user', userId: 2 }, scope: 'group' });
        expect(n).toBe(0);
        expect(updates()).toHaveLength(0);
    });
});

// One subject can carry MORE than one kind of owed work (a request's filed triage beside
// the crew asks written against it). `types` narrows the statement, `excludeTypes` leaves
// those rows standing, neither is the whole subject as before. Executed against the row
// store: the real UPDATE's predicates decide which rows are stamped.

const seedTypedSubject = () => {
    const base = { organization_id: ORG, kind: 'action', source: 'request', source_id: 'SR-1', resolved_at: null, resolved_by: null, read_at: null, created_at: '2026-09-01T00:00:00Z', title: 't', body: null, link: null, metadata: {} };
    h.state.rows.notifications = [
        { ...base, id: 1, user_id: 1, type: 'new-request' },      // the staff's filed-triage copies
        { ...base, id: 2, user_id: 2, type: 'new-request' },
        { ...base, id: 3, user_id: 2, type: 'crew_ask' },         // an ask to user 2
        { ...base, id: 4, user_id: 3, type: 'crew_ask' },         // an ask to user 3
        { ...base, id: 5, user_id: 3, type: 'responder' },        // some other action on the subject
        { ...base, id: 6, user_id: 2, type: 'crew_ask', kind: 'fyi' },                          // an fyi is never resolved
        { ...base, id: 7, user_id: 2, type: 'crew_ask', resolved_at: '2026-08-01T00:00:00Z', resolved_by: 'user:2' },   // already resolved
        { ...base, id: 8, user_id: 2, type: 'crew_ask', source_id: 'SR-2' },                    // another subject
        { ...base, id: 9, user_id: 2, type: 'crew_ask', organization_id: FOREIGN },             // another org
    ];
};
const byId = () => Object.fromEntries(rowsOf('notifications').map(r => [r.id as number, r]));
const openIds = () => rowsOf('notifications').filter(r => r.resolved_at === null && r.kind === 'action').map(r => r.id as number).sort((a, b) => a - b);

describe('resolveNotifications — types / excludeTypes (a subject with more than one kind of owed work)', () => {
    beforeEach(seedTypedSubject);

    it('neither: every open action of the subject, as before', async () => {
        const n = await notif.resolveNotifications({ organizationId: ORG, source: 'request', sourceId: 'SR-1', resolvedBy: { by: 'user', userId: 1 }, scope: 'group' });
        expect(n).toBe(5);
        expect(openIds()).toEqual([8, 9]);
        expect(updates()[0].payload).toEqual({ targetUserIds: [1, 2, 3] });
    });

    it('excludeTypes: the named types stand; everything else on the subject resolves', async () => {
        const n = await notif.resolveNotifications({ organizationId: ORG, source: 'request', sourceId: 'SR-1', resolvedBy: { by: 'user', userId: 1 }, scope: 'group', excludeTypes: ['crew_ask'] });
        expect(n).toBe(3);
        expect(openIds()).toEqual([3, 4, 8, 9]);
        const rows = byId();
        expect(rows[1].resolved_by).toBe('user:1');
        expect(rows[2].resolved_by).toBe('user:1');
        expect(rows[5].resolved_by).toBe('user:1');
        expect(rows[3].resolved_at).toBeNull();
        expect(rows[4].resolved_at).toBeNull();
        expect(updates()[0].payload).toEqual({ targetUserIds: [1, 2, 3] });
    });

    it('types: only the named types resolve — org, subject, kind and resolved_at still bound it', async () => {
        const n = await notif.resolveNotifications({ organizationId: ORG, source: 'request', sourceId: 'SR-1', resolvedBy: { by: 'system', reason: 'request_closed' }, scope: 'group', types: ['crew_ask'] });
        expect(n).toBe(2);
        expect(openIds()).toEqual([1, 2, 5, 8, 9]);
        const rows = byId();
        expect(rows[3].resolved_by).toBe('system:request_closed');
        expect(rows[4].resolved_by).toBe('system:request_closed');
        expect(rows[6].resolved_at).toBeNull();                       // fyi
        expect(rows[7].resolved_by).toBe('user:2');                   // already resolved — untouched
        expect(rows[8].resolved_at).toBeNull();                       // another subject
        expect(rows[9].resolved_at).toBeNull();                       // another org
        expect(updates()[0].payload).toEqual({ targetUserIds: [2, 3] });
    });

    it('types + scope self: the one recipient\'s row of that type, and not their other action on the subject', async () => {
        const n = await notif.resolveNotifications({ organizationId: ORG, source: 'request', sourceId: 'SR-1', resolvedBy: { by: 'user', userId: 2 }, scope: 'self', userId: 2, types: ['crew_ask'] });
        expect(n).toBe(1);
        const rows = byId();
        expect(rows[3].resolved_by).toBe('user:2');
        expect(rows[2].resolved_at).toBeNull();                       // their filed-triage copy stands
        expect(rows[4].resolved_at).toBeNull();                       // another member's ask stands
        expect(updates()[0].payload).toEqual({ targetUserIds: [2] });
    });

    it('several types, de-duplicated; a hyphenated legacy word is a valid type', async () => {
        const n = await notif.resolveNotifications({ organizationId: ORG, source: 'request', sourceId: 'SR-1', resolvedBy: { by: 'user', userId: 1 }, scope: 'group', types: ['new-request', 'responder', 'new-request'] });
        expect(n).toBe(3);
        expect(openIds()).toEqual([3, 4, 8, 9]);
    });

    it('refuses both filters at once, an empty list, and a malformed word — before any write', async () => {
        const base = { organizationId: ORG, source: 'request', sourceId: 'SR-1', resolvedBy: { by: 'user' as const, userId: 1 }, scope: 'group' as const };
        await expect(notif.resolveNotifications({ ...base, types: ['crew_ask'], excludeTypes: ['responder'] })).rejects.toThrow(/mutually exclusive/);
        await expect(notif.resolveNotifications({ ...base, types: [] })).rejects.toThrow(/types must name at least one type/);
        await expect(notif.resolveNotifications({ ...base, excludeTypes: [] })).rejects.toThrow(/excludeTypes must name at least one type/);
        await expect(notif.resolveNotifications({ ...base, types: ['crew ask'] })).rejects.toThrow(/malformed types/);
        await expect(notif.resolveNotifications({ ...base, excludeTypes: ['Crew_Ask'] })).rejects.toThrow(/malformed excludeTypes/);
        await expect(notif.resolveNotifications({ ...base, excludeTypes: ['a)b'] })).rejects.toThrow(/malformed excludeTypes/);
        await expect(notif.resolveNotifications({ ...base, types: 'crew_ask' as unknown as string[] })).rejects.toThrow(/types must name at least one type/);
        expect(openIds()).toEqual([1, 2, 3, 4, 5, 8, 9]);
        expect(updates()).toHaveLength(0);
    });
});

// ── the read path ───────────────────────────────────────────────────────────────

describe('getOpenActionCount — the badge counts owed work only', () => {
    beforeEach(seedInbox);
    it('counts open actions for (org, user) — not resolved ones, not fyi, not another user, not another org', async () => {
        expect(await notif.getOpenActionCount(ORG, 1)).toBe(2);   // ids 1 and 3
        expect(await notif.getOpenActionCount(ORG, 2)).toBe(1);
        expect(await notif.getOpenActionCount(ORG, 9)).toBe(0);
        expect(await notif.getOpenActionCount(FOREIGN, 1)).toBe(0);
    });
    it('42P01 → 0; fails closed on a missing org / user', async () => {
        h.state.errors.notifications = { code: '42P01', message: 'relation does not exist' };
        expect(await notif.getOpenActionCount(ORG, 1)).toBe(0);
        await expect(notif.getOpenActionCount('', 1)).rejects.toThrow(/organizationId is required/);
        await expect(notif.getOpenActionCount(ORG, 0)).rejects.toThrow(/userId is required/);
    });
});

// ── getOpenActions ───────────────────────────────────────────────

const day = (d: number) => `2026-09-${String(d).padStart(2, '0')}T00:00:00Z`;
const openRow = (id: number, user: number, org: string, created: string, over: Record<string, unknown> = {}) => ({
    id, organization_id: org, user_id: user, kind: 'action', category: 'work', source: 'finance', source_id: String(id),
    resolved_at: null, resolved_by: null, read_at: null, created_at: created, type: 'finance', title: `action ${id}`,
    body: null, link: 'finances', metadata: { recipients: 3 }, voice: null, ...over,
});

describe('getOpenActions — every open action owed to (org, user), OLDEST first, past the inbox page', () => {
    const seedOwedWork = () => {
        h.state.rows.notifications = [
            openRow(1, 1, ORG, day(10)),                                                                   // newest open action
            openRow(2, 1, ORG, day(1), { source: 'warehouse', source_id: '7', metadata: { recipients: 4 } }), // the OLDEST owed work
            openRow(3, 1, ORG, day(3), { resolved_at: day(4), resolved_by: 'user:2' }),                    // resolved — not owed
            openRow(4, 1, ORG, day(12), { kind: 'fyi', category: 'about_me', source: null, source_id: null, metadata: {} }), // fyi — never owed
            openRow(5, 2, ORG, day(1)),                                                                    // another member's
            openRow(6, 1, FOREIGN, day(1)),                                                                // another org's
            openRow(7, 1, ORG, day(5)),                                                                    // the middle one
        ];
    };

    it('returns ONLY the caller\'s open actions, oldest first, mapped like the page (resolvedBy null, no org/user surfaced)', async () => {
        seedOwedWork();
        const rows = await notif.getOpenActions(ORG, 1);
        expect(rows.map(r => r.id)).toEqual([2, 7, 1]);
        expect(rows.every(r => r.kind === 'action' && r.resolvedAt === null && r.resolvedBy === null)).toBe(true);
        expect(rows[0]).toMatchObject({ source: 'warehouse', sourceId: '7', recipients: 4, link: 'finances', category: 'work' });
        expect(rows[0]).not.toHaveProperty('userId');
        expect(rows[0]).not.toHaveProperty('organizationId');
        expect(await notif.getOpenActions(ORG, 2)).toHaveLength(1);
        expect(await notif.getOpenActions(FOREIGN, 2)).toEqual([]);
    });

    it('an open action older than the newest-50 page is ABSENT from the page and PRESENT here — the gap the merge closes', async () => {
        seedOwedWork();
        // Sixty newer fyi rows for the same member — a request, an alert, a reminder each —
        // push every action past the page. The badge counted 3 and Action required showed none.
        for (let i = 0; i < 60; i++) {
            h.state.rows.notifications.push(openRow(100 + i, 1, ORG, day(20 + (i % 9)), { kind: 'fyi', category: 'work', source: 'request', source_id: `r-${i}`, metadata: {} }));
        }
        const page = await notif.getUserNotifications(ORG, 1, { limit: 50 });
        expect(page).toHaveLength(50);
        expect(page.some(r => r.kind === 'action'), 'the page has no action on it at all').toBe(false);
        expect(await notif.getOpenActionCount(ORG, 1)).toBe(3);
        const open = await notif.getOpenActions(ORG, 1);
        expect(open.map(r => r.id)).toEqual([2, 7, 1]);
        // What api/query.ts hands the client: the open actions AHEAD of the page, deduped.
        const openIds = new Set(open.map(r => r.id));
        const merged = [...open, ...page.filter(r => !openIds.has(r.id))];
        expect(merged.slice(0, 3).map(r => r.id)).toEqual([2, 7, 1]);
        expect(merged).toHaveLength(53);
        expect(new Set(merged.map(r => r.id)).size).toBe(53);
    });

    it('an open row has no resolver, so no name lookup fires (no per-row reads); capped at MAX_LIST', async () => {
        seedOwedWork();
        const fromUsers = vi.spyOn(h.supabaseStub, 'from');
        await notif.getOpenActions(ORG, 1);
        expect(fromUsers.mock.calls.map(c => c[0])).toEqual(['notifications']);
        fromUsers.mockRestore();
        h.state.rows.notifications = Array.from({ length: 130 }, (_, i) => openRow(500 + i, 1, ORG, day(1 + (i % 28))));
        expect(await notif.getOpenActions(ORG, 1)).toHaveLength(100);
    });

    it('fails closed on a missing org / user', async () => {
        await expect(notif.getOpenActions('', 1)).rejects.toThrow(/organizationId is required/);
        await expect(notif.getOpenActions(ORG, 0)).rejects.toThrow(/userId is required/);
    });
});

// ── migration lag ───────────────────────────────────────────────────────────────

describe('migration lag — COLUMNS, so a missing column (42703 / PGRST204) is lag exactly like a missing table', () => {
    const lag = (code: string) => { h.state.errors.notifications = { code, message: `lag ${code}` }; };
    const resolve42 = () => notif.resolveNotifications({ organizationId: ORG, source: 'finance', sourceId: '42', resolvedBy: { by: 'user', userId: 2 }, scope: 'group' });

    it('the read path: getOpenActionCount → 0, getOpenActions → [], getUserNotifications → [] — quietly (a warn, never an error log)', async () => {
        seedInbox();
        h.logger.error.mockClear();
        for (const code of ['42703', 'PGRST204', '42P01']) {
            lag(code); expect(await notif.getOpenActionCount(ORG, 1), code).toBe(0);
            lag(code); expect(await notif.getOpenActions(ORG, 1), code).toEqual([]);
            lag(code); expect(await notif.getUserNotifications(ORG, 1), code).toEqual([]);
        }
        expect(h.warn).toHaveBeenCalledWith('getOpenActions: spine columns not migrated yet', { code: '42703' });
        expect(h.warn).toHaveBeenCalledWith('getUserNotifications: spine columns not migrated yet', { code: '42703' });
        expect(h.logger.error).not.toHaveBeenCalled();
        // The spine is back: the same reads see the rows again.
        expect(await notif.getOpenActionCount(ORG, 1)).toBe(2);
        expect((await notif.getOpenActions(ORG, 1)).map(r => r.id)).toEqual([1, 3]);
    });

    it('the write path: notify() returns empty with no emit and no push; resolveNotifications() returns 0', async () => {
        lag('PGRST204');
        expect(await action()).toEqual({ recipientIds: [], notificationIds: [] });
        lag('42703');
        expect(await action()).toEqual({ recipientIds: [], notificationIds: [] });
        expect(updates()).toHaveLength(0);
        expect(h.deliverPush).not.toHaveBeenCalled();
        seedInbox();
        lag('42703'); expect(await resolve42()).toBe(0);
        lag('PGRST204'); expect(await resolve42()).toBe(0);
        expect(updates()).toHaveLength(0);
        expect(rowsOf('notifications').find(r => r.id === 1)?.resolved_at).toBeNull();
    });

    it('any other code is NOT lag — the allowlist is three codes, not a blanket swallow', async () => {
        seedInbox();
        lag('42501'); await expect(notif.getOpenActionCount(ORG, 1)).rejects.toThrow(/Failed to count open actions/);
        lag('42501'); await expect(resolve42()).rejects.toThrow(/Failed to resolve notifications/);
        lag('42501'); await expect(action()).rejects.toThrow(/Failed to create notifications/);
        // The two list reads are strict: a real failure throws our words with its code, never an empty inbox.
        lag('42501'); await expect(notif.getOpenActions(ORG, 1)).rejects.toThrow('The notifications could not be read.');
        lag('42501'); await expect(notif.getUserNotifications(ORG, 1)).rejects.toThrow('The notifications could not be read.');
        expect(h.warn).not.toHaveBeenCalledWith('getOpenActions: spine columns not migrated yet', expect.anything());
    });
});

describe('An unresolved action cannot be deleted', () => {
    beforeEach(seedInbox);
    it('throws OPEN_ACTION_DELETE_REFUSAL verbatim on an open action and leaves the row', async () => {
        await expect(notif.deleteNotification(ORG, 1, 1)).rejects.toThrow(OPEN_ACTION_DELETE_REFUSAL);
        expect(rowsOf('notifications').find(r => r.id === 1)).toBeTruthy();
    });
    it('deletes a resolved action and an fyi', async () => {
        await notif.deleteNotification(ORG, 1, 4);
        await notif.deleteNotification(ORG, 1, 5);
        expect(rowsOf('notifications').map(r => r.id)).toEqual([1, 2, 3, 6]);
    });
    it('a foreign-user or foreign-org id no-ops silently — and is not told whether it was an open action', async () => {
        await notif.deleteNotification(ORG, 1, 2);        // user 2's open action
        await notif.deleteNotification(ORG, 1, 6);        // org-b's open action
        expect(rowsOf('notifications')).toHaveLength(6);
    });
});

describe('getUserNotifications — resolvedBy is named org-scoped, once per page', () => {
    it('decorates with display_name, falls back to name, says "A former member" for a missing or departed id, parses a system reason', async () => {
        h.state.rows.notifications = [
            { id: 1, organization_id: ORG, user_id: 3, kind: 'action', category: 'work', source: 'finance', source_id: '1', resolved_at: '2026-09-02T00:00:00Z', resolved_by: 'user:1', read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 'a', body: null, link: 'finances', metadata: { recipients: 9 }, voice: null },
            { id: 2, organization_id: ORG, user_id: 3, kind: 'action', category: 'work', source: 'finance', source_id: '2', resolved_at: '2026-09-02T00:00:00Z', resolved_by: 'user:2', read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 'b', body: null, link: null, metadata: {}, voice: null },
            { id: 3, organization_id: ORG, user_id: 3, kind: 'action', category: 'work', source: 'finance', source_id: '3', resolved_at: '2026-09-02T00:00:00Z', resolved_by: 'user:777', read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 'c', body: null, link: null, metadata: {}, voice: null },
            { id: 4, organization_id: ORG, user_id: 3, kind: 'action', category: 'work', source: 'finance', source_id: '4', resolved_at: '2026-09-02T00:00:00Z', resolved_by: 'user:6', read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 'd', body: null, link: null, metadata: {}, voice: null },
            { id: 5, organization_id: ORG, user_id: 3, kind: 'action', category: 'work', source: 'academy', source_id: 'e-1', resolved_at: '2026-09-02T00:00:00Z', resolved_by: 'system:withdrawn', read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'academy', title: 'e', body: null, link: null, metadata: {}, voice: null },
            { id: 6, organization_id: ORG, user_id: 3, kind: 'fyi', category: 'emergency', source: 'eam', source_id: 'x', resolved_at: null, resolved_by: null, read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'eam', title: 'f', body: null, link: null, metadata: {}, voice: 'org' },
            { id: 7, organization_id: ORG, user_id: 3, kind: 'action', category: 'work', source: 'finance', source_id: '7', resolved_at: '2026-09-02T00:00:00Z', resolved_by: 'garbage', read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'finance', title: 'g', body: null, link: null, metadata: {}, voice: null },
        ];
        const rows = await notif.getUserNotifications(ORG, 3, { limit: 50 });
        const byId = Object.fromEntries(rows.map(r => [r.id, r]));
        expect(byId[1].resolvedBy).toEqual({ by: 'user', userId: 1, name: 'Cdr Vale' });        // display_name
        expect(byId[2].resolvedBy).toEqual({ by: 'user', userId: 2, name: 'Bo' });              // no display_name → name
        expect(byId[3].resolvedBy).toEqual({ by: 'user', userId: 777, name: 'A former member' }); // not in the org
        expect(byId[4].resolvedBy).toEqual({ by: 'user', userId: 6, name: 'A former member' });   // soft-deleted
        expect(byId[5].resolvedBy).toEqual({ by: 'system', reason: 'withdrawn' });
        expect(byId[6].resolvedBy).toBeNull();
        expect(byId[7].resolvedBy).toBeNull();                                                   // unparseable → null, never a guess
        // The spine fields map through; recipients comes from metadata.
        expect(byId[1]).toMatchObject({ kind: 'action', category: 'work', source: 'finance', sourceId: '1', resolvedAt: '2026-09-02T00:00:00Z', recipients: 9, voice: null, link: 'finances' });
        expect(byId[6]).toMatchObject({ kind: 'fyi', category: 'emergency', voice: 'org', recipients: null, resolvedAt: null });
        expect(byId[1]).not.toHaveProperty('userId');
        expect(byId[1]).not.toHaveProperty('organizationId');
    });

    it('does not look up a name unless a resolved user row is on the page (no per-row reads)', async () => {
        h.state.rows.notifications = [
            { id: 1, organization_id: ORG, user_id: 3, kind: 'fyi', category: 'about_me', source: null, source_id: null, resolved_at: null, resolved_by: null, read_at: null, created_at: '2026-09-01T00:00:00Z', type: 'x', title: 'a', body: null, link: null, metadata: {}, voice: null },
        ];
        const fromUsers = vi.spyOn(h.supabaseStub, 'from');
        await notif.getUserNotifications(ORG, 3);
        expect(fromUsers.mock.calls.map(c => c[0])).toEqual(['notifications']);
        fromUsers.mockRestore();
    });
});

describe('createNotification — the kept single-recipient wrapper', () => {
    it('writes through notify() and returns the first row mapped', async () => {
        const n = await notif.createNotification(ORG, 1, { type: 'request', title: 'Hello', body: 'b', link: 'requests', metadata: { requestId: 'r1' } });
        expect(n).toMatchObject({ id: 1000, type: 'request', title: 'Hello', body: 'b', link: 'requests', kind: 'fyi', category: 'about_me', source: null, sourceId: null, resolvedAt: null, resolvedBy: null, voice: null, recipients: null, readAt: null });
        expect(n?.metadata).toEqual({ requestId: 'r1' });
        expect(updates()[0].payload).toEqual({ targetUserIds: [1] });
        expect(pushUserIds()).toEqual([1]);
    });
    it('carries the spine fields when given them, and can write an action', async () => {
        const n = await notif.createNotification(ORG, 1, { type: 'qm', title: 'Kit requested', kind: 'action', category: 'work', source: 'qm', sourceId: '9', voice: undefined });
        expect(n).toMatchObject({ kind: 'action', category: 'work', source: 'qm', sourceId: '9', recipients: 1 });
        await expect(notif.createNotification(ORG, 1, { type: 'qm', title: 'x', kind: 'action' })).rejects.toThrow(/needs a subject/);
    });
    it('returns null (and writes nothing) for a recipient outside the org', async () => {
        const n = await notif.createNotification(ORG, 9, { type: 'request', title: 'Hello' });
        expect(n).toBeNull();
        expect(rowsOf('notifications')).toHaveLength(0);
        expect(h.state.broadcasts).toHaveLength(0);
    });
});
