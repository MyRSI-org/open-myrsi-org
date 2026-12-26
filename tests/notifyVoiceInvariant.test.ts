import { describe, it, expect, beforeEach, vi } from 'vitest';
import { asSent, routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The org voice is the emergency message's alone
// =============================================================================
// The emergency category is the one floor nobody can mute, and the org voice is the colour and
// the word that say "your command is speaking". The system broadcast wrote `voice; 'emergency'`
// on a free-text org-wide toast. notify() now refuses.
//   - `voice: 'org'` unless `category === 'emergency' && source === 'eam'` (and a thread id);
//   - `category: 'emergency'` without `voice: 'org'`.
// For that voice the spine itself sets the push transport (one tag per thread, high urgency, ten
// minutes to live, the data the service worker rings on) and drops Clients by the system Client
// ROLE ID, whatever list the caller built. Outside it, a push can neither say more than its row
// nor ring as the emergency message.
//
// The REAL notify(), resolveAudience() and getSystemRoles() run over a fake database that models
// the reads they make (unknown columns refused, injected errors). The web-push transport is the
// stub: its arguments are what reach the wire.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        broadcasts: [] as Array<{ channel: string; event: string; payload: Record<string, unknown> }>,
        /** table → how many of its next reads fail. */
        failNext: {} as Record<string, number>,
        nextId: 1000,
    };
    const COLUMNS: Record<string, Set<string>> = {
        users: new Set(['id', 'organization_id', 'role_id', 'name', 'display_name', 'deleted_at', 'timezone', 'date_format']),
        roles: new Set(['id', 'organization_id', 'name', 'is_system']),
        notifications: new Set(['id', 'user_id', 'organization_id', 'type', 'title', 'body', 'link', 'metadata', 'kind', 'category', 'source', 'source_id', 'voice', 'read_at', 'created_at', 'resolved_at', 'resolved_by']),
        permissions: new Set(['id', 'name']),
        role_permissions: new Set(['role_id', 'permission_id']),
        // notify()'s push step reads the recipients' choices (040); nobody here has stored any.
        notification_preferences: new Set(['organization_id', 'user_id', 'push_work', 'push_about_me', 'push_ops_duty', 'push_org_business', 'push_trade', 'discord_work', 'discord_about_me', 'discord_ops_duty', 'discord_org_business', 'discord_trade', 'quiet_start', 'quiet_end', 'discord_dm_channel_id', 'discord_failed_at']),
    };

    function makeBuilder(table: string) {
        const preds: Array<(r: Row) => boolean> = [];
        let verb: 'select' | 'insert' = 'select';
        let cols: string[] = [];
        let insertRows: Row[] = [];
        let order: { col: string; asc: boolean } | null = null;
        let limitN = Infinity;
        /** `.select('id', { count: 'exact', head: true })`: an exact head count, never cut at 1,000. */
        let countOnly = false;

        const settle = (): { data: Row[] | null; count?: number; error: { code: string; message: string } | null } => {
            const known = COLUMNS[table];
            if (!known) throw new Error(`fake: unmodelled table ${table}`);
            for (const c of cols) if (!known.has(c)) return { data: null, error: { code: '42703', message: `column ${table}.${c} does not exist` } };
            const failing = state.failNext[table] ?? 0;
            if (failing > 0) {
                state.failNext[table] = failing - 1;
                return { data: null, error: { code: '57014', message: 'canceled' } };
            }
            if (verb === 'insert') {
                const created = insertRows.map((r) => ({ id: state.nextId++, created_at: '2026-10-02T00:00:00Z', read_at: null, ...r }));
                (state.rows[table] ||= []).push(...created);
                return { data: created, error: null };
            }
            let rows = (state.rows[table] || []).filter((r) => preds.every((p) => p(r)));
            if (order) {
                const { col, asc } = order;
                rows = [...rows].sort((a, b) => (Number(a[col]) - Number(b[col])) * (asc ? 1 : -1));
            }
            if (countOnly) return { data: null, count: rows.length, error: null };
            return { data: rows.slice(0, Math.min(limitN, 1000)), error: null };
        };

        const builder = {
            select: (s?: string, opts?: { count?: string; head?: boolean }) => {
                if (typeof s === 'string') cols = s.split(',').map((c) => c.trim());
                if (opts?.head === true) countOnly = true;
                return builder;
            },
            gt: (col: string, val: unknown) => { preds.push((r) => Number(r[col]) > Number(val)); return builder; },
            insert: (rows: Row | Row[]) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            eq: (col: string, val: unknown) => { preds.push((r) => r[col] === val); return builder; },
            in: (col: string, vals: unknown[]) => { preds.push((r) => vals.includes(r[col])); return builder; },
            is: (col: string, val: unknown) => { preds.push((r) => (val === null ? r[col] === null || r[col] === undefined : r[col] === val)); return builder; },
            order: (col: string, opts?: { ascending?: boolean }) => { order = { col, asc: opts?.ascending ?? true }; return builder; },
            limit: (n: number) => { limitN = n; return builder; },
            maybeSingle: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            then: (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
                try { return Promise.resolve(resolve(settle())); } catch (e) { return reject ? reject(e) : Promise.reject(e); }
            },
        };
        return builder;
    }

    const supabase = {
        from: (table: string) => makeBuilder(table),
        channel: (name: string) => ({
            httpSend: async (event: string, payload: Record<string, unknown>) => { state.broadcasts.push({ channel: name, event, payload }); return { success: true }; },
        }),
        removeChannel: () => undefined,
    };

    const deliverPush = vi.fn(async (_ids: readonly number[], _payload: unknown, _opts?: unknown) => ({ byUser: new Map(), unreadUserIds: [] as number[] }));
    const loadRecipientProfiles = vi.fn(async (ids: number[]) => new Map(ids.map((id) => [id, { userId: id, timezone: null, dateFormat: null }])));
    const warn = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn(), child: (): unknown => logger };
    return { state, supabase, deliverPush, loadRecipientProfiles, warn, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: h.deliverPush, loadRecipientProfiles: h.loadRecipientProfiles }));
vi.mock('../lib/log.js', () => ({ log: h.logger }));

import { notify, createNotification } from '../lib/db/notifications';
import type { NotifyInput } from '../lib/db/notifications';
import { sendPushToUsers } from '../lib/push';
import { NOTIFICATION_CATEGORIES } from '../lib/notificationSpine';
import type { NotificationCategory, NotificationVoice } from '../lib/notificationSpine';
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-voice';
const THREAD = '7d1c4a52-3f0e-4b6a-9c1d-2e8f5a6b7c90';
// System roles in is_system id order (client, member, dispatcher, admin) — getSystemRoles' rule.
const R = { client: 1, member: 2, dispatcher: 3, admin: 4, namedClient: 7 };
const U = { member: 10, dispatcher: 11, admin: 12, client: 13, namedClient: 14, otherClient: 15 };

function seed(): void {
    h.state.rows = {
        roles: [
            { id: R.client, organization_id: ORG, name: 'Client', is_system: true },
            { id: R.member, organization_id: ORG, name: 'Member', is_system: true },
            { id: R.dispatcher, organization_id: ORG, name: 'Dispatcher', is_system: true },
            { id: R.admin, organization_id: ORG, name: 'Admin', is_system: true },
            // A custom role merely NAMED "Client": not the system Client role.
            { id: R.namedClient, organization_id: ORG, name: 'Client', is_system: false },
        ],
        users: [
            { id: U.member, organization_id: ORG, role_id: R.member, deleted_at: null },
            { id: U.dispatcher, organization_id: ORG, role_id: R.dispatcher, deleted_at: null },
            { id: U.admin, organization_id: ORG, role_id: R.admin, deleted_at: null },
            { id: U.client, organization_id: ORG, role_id: R.client, deleted_at: null },
            { id: U.namedClient, organization_id: ORG, role_id: R.namedClient, deleted_at: null },
            { id: U.otherClient, organization_id: ORG, role_id: R.client, deleted_at: null },
        ],
        notifications: [],
        permissions: [],
        role_permissions: [],
    };
}

const rows = () => h.state.rows.notifications || [];
const emits = () => h.state.broadcasts.filter((b) => b.event === 'notification_update');
const lastPush = () => {
    const call = h.deliverPush.mock.calls.at(-1);
    if (!call) throw new Error('deliverPush was not called');
    return { ids: [...call[0]], payload: call[1] as Record<string, unknown>, opts: call[2] as Record<string, unknown> };
};

/** The emergency message as lib/db/eam.ts sendEam sends it. */
const eam = (over: Partial<NotifyInput> = {}): NotifyInput => ({
    organizationId: ORG, to: { users: [U.member, U.dispatcher] }, kind: 'fyi', category: 'emergency', voice: 'org',
    source: 'eam', sourceId: THREAD, type: 'eam', title: 'Emergency message from Kael', body: 'Open it now.',
    link: `?eam=${THREAD}`, ...over,
});

async function refused(input: NotifyInput, pattern: RegExp): Promise<void> {
    const before = { rows: rows().length, emits: emits().length, pushes: h.deliverPush.mock.calls.length };
    const err = await notify(input).then(() => null, (e: unknown) => e);
    expect(err, 'notify() should have refused').toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(SecurityDenial);
    expect((err as Error).message).toMatch(pattern);
    expect({ rows: rows().length, emits: emits().length, pushes: h.deliverPush.mock.calls.length }).toEqual(before);
}

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.state.broadcasts.push(asSent(s)); });

beforeEach(() => {
    seed();
    h.state.broadcasts = [];
    h.state.failNext = {};
    h.state.nextId = 1000;
    h.deliverPush.mockClear();
    h.loadRecipientProfiles.mockClear();
    h.warn.mockClear();
});

describe('Every voice × category × source', () => {
    const VOICES: Array<NotificationVoice | undefined> = [undefined, 'org', 'platform', 'build'];
    const SOURCES: Array<string | undefined> = [undefined, 'eam', 'broadcast'];

    it('admitted exactly when the org voice and the emergency category go together, and the org voice is the EAM', async () => {
        let admitted = 0;
        let refusedCount = 0;
        for (const voice of VOICES) {
            for (const category of NOTIFICATION_CATEGORIES as readonly NotificationCategory[]) {
                for (const source of SOURCES) {
                    const input: NotifyInput = {
                        organizationId: ORG, to: { users: [U.member] }, kind: 'fyi', category, voice, source,
                        sourceId: source ? THREAD : undefined, type: 'probe', title: 'Probe',
                    };
                    const ok = (voice === 'org') === (category === 'emergency') && (voice !== 'org' || source === 'eam');
                    const label = JSON.stringify({ voice, category, source });
                    if (ok) {
                        const res = await notify(input);
                        expect(res.recipientIds, label).toEqual([U.member]);
                        admitted += 1;
                    } else {
                        await refused(input, /org voice|emergency/);
                        refusedCount += 1;
                    }
                }
            }
        }
        // 3 other voices × 5 other categories × 3 sources, plus the EAM itself.
        expect(admitted).toBe(46);
        expect(refusedCount).toBe(26);
    });

    it('the org voice names its thread: an emergency message without a sourceId is refused', async () => {
        await refused(eam({ sourceId: undefined }), /names its thread/);
    });

    it('The system broadcast\'s old notice (org voice, emergency, source broadcast) is refused', async () => {
        const old = { kind: 'fyi' as const, category: 'emergency' as const, voice: 'org' as const, source: 'broadcast', sourceId: '1727000000000' };
        await refused({ organizationId: ORG, to: { users: [U.member] }, type: 'broadcast', title: 'System Broadcast', ...old }, /org voice/);
        const moved = await notify({ organizationId: ORG, to: { users: [U.member] }, kind: 'fyi', category: 'org_business', source: 'broadcast', sourceId: '1727000000000', type: 'broadcast', title: 'System Broadcast' });
        expect(moved.recipientIds).toEqual([U.member]);
    });

    it('createNotification and every push wrapper inherit it — nothing reaches the spine around notify()', async () => {
        await expect(createNotification(ORG, U.member, { type: 'x', title: 'T', voice: 'org' })).rejects.toThrow(/org voice/);
        await expect(createNotification(ORG, U.member, { type: 'x', title: 'T', category: 'emergency' })).rejects.toThrow(/org voice/);
        await expect(sendPushToUsers([U.member], { title: 'T', body: 'B', notice: { category: 'work', voice: 'org' } }, ORG)).rejects.toThrow(/org voice/);
        await expect(sendPushToUsers([U.member], { title: 'T', body: 'B', notice: { category: 'emergency' } }, ORG)).rejects.toThrow(/org voice/);
        expect(rows()).toHaveLength(0);
        expect(h.deliverPush).not.toHaveBeenCalled();
    });
});

describe('outside the org voice, nothing rings as the emergency message or says more than its row', () => {
    const plain = (push: NotifyInput['push']): NotifyInput => ({
        organizationId: ORG, to: { users: [U.member] }, kind: 'fyi', category: 'ops_duty', type: 'op', title: 'Op starting', push,
    });

    it('push.content is refused', async () => {
        await refused(plain({ content: { title: 'Acme · Emergency', body: 'Kael: break off.' } }), /push\.content needs the org voice/);
        await refused(plain({ content: () => ({ title: 'a', body: 'b' }) }), /push\.content needs the org voice/);
    });

    it('data.type "eam" and an "eam" / "eam-…" tag are refused; a tag that merely contains the letters is not', async () => {
        await refused(plain({ data: { type: 'eam', eamId: THREAD } }), /rings as one/);
        await refused(plain({ tag: 'eam' }), /rings as one/);
        await refused(plain({ tag: `eam-${THREAD}` }), /rings as one/);
        for (const tag of ['team', 'steam-1', 'eamx', 'beam-2']) {
            const res = await notify(plain({ tag }));
            expect(res.recipientIds, tag).toEqual([U.member]);
            expect(lastPush().payload.tag).toBe(tag);
        }
    });

    it('the push options are checked before anything is written', async () => {
        for (const ttlSeconds of [-1, 1.5, 2_419_201, Number.NaN]) await refused(plain({ ttlSeconds }), /ttlSeconds/);
        await refused(plain({ urgency: 'urgent' as never }), /urgency/);
        await refused(plain({ onSettled: 'later' as never }), /onSettled/);
        await refused(eam({ push: { content: { title: ' ', body: 'b' } } }), /title and a body/);
        for (const ttlSeconds of [0, 600, 2_419_200]) {
            await notify(plain({ ttlSeconds, urgency: 'low' }));
            expect(lastPush().opts).toEqual({ ttlSeconds, urgency: 'low', lane: ORG });
        }
    });
});

describe('the org voice: the spine sets the transport', () => {
    it('one tag per thread, always rings and stays, high urgency, ten minutes — whatever the caller passed', async () => {
        await notify(eam({
            push: { tag: 'mine', urgency: 'low', ttlSeconds: 86_400, requireInteraction: false, renotify: false, data: { type: 'other', eamId: 'nope', keep: 1 } },
        }));
        const { payload, opts } = lastPush();
        expect(payload).toEqual({
            tag: `eam-${THREAD}`, requireInteraction: true, renotify: true,
            data: { type: 'eam', eamId: THREAD, keep: 1, url: `/?eam=${THREAD}` },
            title: 'Emergency message from Kael', body: 'Open it now.',
            // The Acknowledge button, set by the spine for the org voice alone.
            actions: [{ action: 'eam-ack', title: 'Acknowledge' }],
        });
        expect(opts).toEqual({ ttlSeconds: 600, urgency: 'high', lane: ORG });
    });

    it('its own words reach the device; the row keeps the generic ones', async () => {
        await notify(eam({ push: { content: { title: 'Acme · Emergency', body: 'Kael: Break off and RTB.' } } }));
        expect(lastPush().payload).toMatchObject({ title: 'Acme · Emergency', body: 'Kael: Break off and RTB.' });
        for (const r of rows()) expect([r.title, r.body]).toEqual(['Emergency message from Kael', 'Open it now.']);
    });
});

describe('the push report reaches onSettled, and never holds notify() up', () => {
    const report = (over: Partial<{ byUser: Map<number, unknown>; unreadUserIds: number[] }> = {}) => ({ byUser: new Map(), unreadUserIds: [] as number[], ...over });

    it('notify() returns while the transport is still out; onSettled gets its report when it lands', async () => {
        type Report = { byUser: Map<number, unknown>; unreadUserIds: number[] };
        let land: (v: Report) => void = () => undefined;
        h.deliverPush.mockImplementationOnce(() => new Promise<Report>((resolve) => { land = resolve; }));
        const seen: unknown[] = [];
        const res = await notify(eam({ push: { onSettled: (r) => { seen.push(r); } } }));
        expect(res.recipientIds).toEqual([U.member, U.dispatcher]);
        expect(seen).toEqual([]);
        const answer = report({ byUser: new Map([[U.member, { devices: 1, accepted: 1, gone: 0, failed: 0 }]]), unreadUserIds: [U.dispatcher] });
        land(answer);
        await vi.waitFor(() => expect(seen).toEqual([answer]));
    });

    it('a transport that rejects, throws, or answers nonsense is "could not tell" for every recipient — never "no device"', async () => {
        const behaviours: Array<() => unknown> = [
            () => Promise.reject(new Error('socket pool exhausted')),
            () => { throw new Error('thrown synchronously'); },
            () => Promise.resolve(undefined),
        ];
        for (const behave of behaviours) {
            h.deliverPush.mockImplementationOnce(behave as never);
            const seen: Array<{ byUser: ReadonlyMap<number, unknown>; unreadUserIds: readonly number[] }> = [];
            const res = await notify(eam({ push: { onSettled: (r) => { seen.push(r); } } }));
            expect(res.recipientIds).toEqual([U.member, U.dispatcher]);
            await vi.waitFor(() => expect(seen).toHaveLength(1));
            expect(seen[0].byUser.size).toBe(0);
            expect([...seen[0].unreadUserIds]).toEqual([U.member, U.dispatcher]);
        }
        expect(rows()).toHaveLength(6);
    });

    it('an onSettled that throws or rejects is logged, never unhandled', async () => {
        await notify(eam({ push: { onSettled: () => { throw new Error('boom'); } } }));
        await notify(eam({ push: { onSettled: async () => { throw new Error('async boom'); } } }));
        await vi.waitFor(() => expect(h.logger.error).toHaveBeenCalledTimes(2));
        expect(h.logger.error).toHaveBeenCalledWith('notify: push.onSettled threw', expect.objectContaining({ organizationId: ORG, type: 'eam' }));
        h.logger.error.mockClear();
    });

    it('push: false never calls the transport or onSettled; the rows still land (the bell is always a transport)', async () => {
        const res = await notify(eam({ push: false }));
        expect(res.notificationIds).toHaveLength(2);
        expect(h.deliverPush).not.toHaveBeenCalled();
    });
});

describe('Clients never hear the org voice, by the system Client ROLE ID', () => {
    it('a Client in the caller\'s list gets no row and no push; everyone else does', async () => {
        const res = await notify(eam({ to: { users: [U.member, U.client, U.dispatcher, U.otherClient] } }));
        expect(res.recipientIds).toEqual([U.member, U.dispatcher]);
        expect(rows().map((r) => r.user_id)).toEqual([U.member, U.dispatcher]);
        expect(lastPush().ids).toEqual([U.member, U.dispatcher]);
        expect(emits()[0].payload).toEqual({ targetUserIds: [U.member, U.dispatcher] });
    });

    it('by the seeder\'s marker, never by id order: a system Client that is not the lowest id is still dropped; a custom role named "Client" is not', async () => {
        // A fresh org, so getSystemRoles reads these rows (it caches per org).
        const ORDERED = 'org-client-not-first';
        h.state.rows.roles.push(
            { id: 41, organization_id: ORDERED, name: 'Member', is_system: true },
            { id: 42, organization_id: ORDERED, name: 'Client', is_system: true },
            { id: 43, organization_id: ORDERED, name: 'Dispatcher', is_system: true },
            { id: 44, organization_id: ORDERED, name: 'Admin', is_system: true },
            { id: 45, organization_id: ORDERED, name: 'Client', is_system: false },
        );
        h.state.rows.users.push(
            { id: 51, organization_id: ORDERED, role_id: 41, deleted_at: null },
            { id: 52, organization_id: ORDERED, role_id: 42, deleted_at: null },
            { id: 53, organization_id: ORDERED, role_id: 45, deleted_at: null },
        );
        expect((await notify(eam({ organizationId: ORDERED, to: { users: [51, 52, 53] } }))).recipientIds).toEqual([51, 53]);
    });

    it('a system Client role renamed is still placed (the role left beside Member, Dispatcher and Admin): the org voice drops it by id, a custom "Client" is told', async () => {
        const RENAMED = 'org-renamed-client';
        h.state.rows.roles.push(
            { id: 21, organization_id: RENAMED, name: 'Customers', is_system: true },
            { id: 22, organization_id: RENAMED, name: 'Member', is_system: true },
            { id: 23, organization_id: RENAMED, name: 'Dispatcher', is_system: true },
            { id: 24, organization_id: RENAMED, name: 'Admin', is_system: true },
            { id: 25, organization_id: RENAMED, name: 'Client', is_system: false },
        );
        h.state.rows.users.push(
            { id: 31, organization_id: RENAMED, role_id: 21, deleted_at: null },
            { id: 32, organization_id: RENAMED, role_id: 25, deleted_at: null },
            { id: 33, organization_id: RENAMED, role_id: 22, deleted_at: null },
        );
        expect((await notify(eam({ organizationId: RENAMED, to: { users: [31, 32, 33] } }))).recipientIds).toEqual([32, 33]);
    });

    it('a system Client renamed beside a renamed Member cannot be placed: the org voice is refused, never sent on a guess', async () => {
        const TWO = 'org-two-renamed';
        h.state.rows.roles.push(
            { id: 41, organization_id: TWO, name: 'Customers', is_system: true },
            { id: 42, organization_id: TWO, name: 'Crew', is_system: true },
            { id: 43, organization_id: TWO, name: 'Dispatcher', is_system: true },
            { id: 44, organization_id: TWO, name: 'Admin', is_system: true },
        );
        h.state.rows.users.push({ id: 51, organization_id: TWO, role_id: 42, deleted_at: null });
        await expect(notify(eam({ organizationId: TWO, to: { users: [51] } }))).rejects.toThrow(/Client role could not be placed/);
    });

    it('a { roles } audience loses the system Client role by id; a custom role merely named "Client" stays', async () => {
        expect((await notify(eam({ to: { roles: [R.client, R.member] } }))).recipientIds).toEqual([U.member]);
        expect((await notify(eam({ to: { roles: [R.client, R.dispatcher, R.admin, R.namedClient] } }))).recipientIds).toEqual([U.dispatcher, U.admin, U.namedClient]);
    });

    it('only the org voice drops them: a Client\'s own notice still reaches them', async () => {
        const res = await notify({ organizationId: ORG, to: { users: [U.client] }, kind: 'fyi', category: 'about_me', type: 'request', title: 'Your request was updated' });
        expect(res.recipientIds).toEqual([U.client]);
    });

    it('when the Client role cannot be placed, the org voice is REFUSED: no row, no push, no signal — never sent on a guess, and the miss is said', async () => {
        const ORPHAN = 'org-roles-unreadable';
        h.state.rows.users.push({ id: 40, organization_id: ORPHAN, role_id: 99, deleted_at: null });
        h.state.failNext.roles = 2;
        const rowsBefore = rows().length;
        const pushesBefore = h.deliverPush.mock.calls.length;
        const emitsBefore = emits().length;
        await expect(notify(eam({ organizationId: ORPHAN, to: { users: [40] } }))).rejects.toThrow(/Client role could not be placed/);
        expect(rows()).toHaveLength(rowsBefore);
        expect(h.deliverPush.mock.calls.length).toBe(pushesBefore);
        expect(emits()).toHaveLength(emitsBefore);
        expect(h.warn).toHaveBeenCalledWith('resolveAudience: the Client role could not be placed; nothing sent', { organizationId: ORPHAN });
    });

    it('a notice in any other voice does not need the Client role placed: it still reaches its people', async () => {
        const ORPHAN = 'org-roles-unreadable-2';
        h.state.rows.users.push({ id: 41, organization_id: ORPHAN, role_id: 99, deleted_at: null });
        h.state.failNext.roles = 2;
        const res = await notify({ organizationId: ORPHAN, to: { users: [41] }, kind: 'fyi', category: 'about_me', type: 'request', title: 'Your request was updated' });
        expect(res.recipientIds).toEqual([41]);
    });
});
