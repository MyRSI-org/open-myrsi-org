import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// Notification Center — Phase 1 security regressions
// =============================================================================
// The `notifications` table is service-role only (RLS deny_all + REVOKE), so app
// code is the ONLY boundary. These pin the invariants:
//   • fail-closed: every helper throws on a missing organizationId / userId
//     BEFORE any query (a caller that forgets to scope can't issue an unscoped,
//     cross-tenant read/write under the service-role key).
//   • self-scoped reads: getUserNotifications returns ONLY the caller's rows and
//     never surfaces organizationId/userId to the client.
//   • cross-user / cross-org BOLA: mark-read throws SecurityDenial (and writes
//     nothing) for an id owned by another user or another org; delete is scoped
//     so a foreign id no-ops without leaking.
// Behaviour-true Supabase stub mirrors tests/bolaAuditFkFixes.test.ts.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        touched: {} as Record<string, number>,
        broadcasts: [] as Array<{ event: string; payload: Record<string, unknown> }>,
    };

    type Pred = { op: 'eq' | 'in' | 'is'; col: string; val: unknown };
    const matches = (r: Record<string, unknown>, preds: Pred[]) => preds.every(p => {
        if (p.op === 'eq') return String(r[p.col]) === String(p.val);
        if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(r[p.col]));
        return p.val === null ? (r[p.col] === null || r[p.col] === undefined) : r[p.col] === p.val;
    });

    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' | 'update' | 'delete' = 'select';
        let insertRows: Array<Record<string, unknown>> = [];
        let countMode = false;

        const settle = (): Array<Record<string, unknown>> => {
            if (verb === 'insert') {
                state.touched[table] = (state.touched[table] || 0) + insertRows.length;
                // Persisted, because createNotification (now a wrapper over notify) reads
                // its own row back by id after the insert.
                const created = insertRows.map((r, i) => ({ id: 1000 + i, created_at: '2026-01-01T00:00:00Z', read_at: null, ...r }));
                (state.rows[table] ||= []).push(...created);
                return created;
            }
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            if (verb === 'update' || verb === 'delete') {
                state.touched[table] = (state.touched[table] || 0) + matched.length;
            }
            return matched;
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            // The inbox read leaves a cleared notice out; these rows hold none, so the filter passes every row.
            or: () => builder,
            order: () => builder,
            limit: () => builder,
            range: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (resolve: (v: { data: Array<Record<string, unknown>> | null; count?: number; error: null }) => unknown) => {
                const data = settle();
                return resolve(countMode ? { data: null, count: data.length, error: null } : { data, error: null });
            },
        };
        return builder;
    }

    const supabaseStub = {
        from: (table: string) => makeBuilder(table),
        channel: () => ({ httpSend: async (event: string, payload: Record<string, unknown>) => { state.broadcasts.push({ event, payload }); return { success: true }; } }),
        removeChannel: () => undefined,
    };
    return { state, supabaseStub };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// notify() sends a best-effort web-push through the raw transport (notifications.ts no
// longer imports lib/push.js — push.ts wraps THIS module). Stub the transport to a no-op.
vi.mock('../lib/pushTransport.js', () => ({
    deliverPush: () => Promise.resolve(),
    loadRecipientProfiles: async () => new Map(),
}));

import * as notif from '../lib/db/notifications';
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-caller';
const FOREIGN = 'org-victim';
const CALLER = 7;
const OTHER = 99;

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.state.broadcasts.push({ event: s.event, payload: s.payload }); });

beforeEach(() => {
    h.state.rows = {};
    h.state.touched = {};
    h.state.broadcasts = [];
});

describe('notifications — fail closed on missing org/user', () => {
    it('reads reject without organizationId', async () => {
        await expect(notif.getUserNotifications('' as unknown as string, CALLER)).rejects.toThrow(/organizationId is required/);
        await expect(notif.getUnreadCount('' as unknown as string, CALLER)).rejects.toThrow(/organizationId is required/);
    });
    it('reads reject without a valid userId', async () => {
        await expect(notif.getUserNotifications(ORG, 0)).rejects.toThrow(/userId is required/);
        await expect(notif.getUnreadCount(ORG, 0)).rejects.toThrow(/userId is required/);
    });
    it('the owed-work readers reject without org / user like their siblings', async () => {
        await expect(notif.getOpenActions('' as unknown as string, CALLER)).rejects.toThrow(/organizationId is required/);
        await expect(notif.getOpenActions(ORG, 0)).rejects.toThrow(/userId is required/);
        await expect(notif.getOpenActionCount('' as unknown as string, CALLER)).rejects.toThrow(/organizationId is required/);
        await expect(notif.getOpenActionCount(ORG, 0)).rejects.toThrow(/userId is required/);
    });
    it('createNotification rejects without org / user / type+title', async () => {
        await expect(notif.createNotification('' as unknown as string, CALLER, { type: 't', title: 'x' })).rejects.toThrow(/organizationId is required/);
        await expect(notif.createNotification(ORG, 0, { type: 't', title: 'x' })).rejects.toThrow(/userId is required/);
        await expect(notif.createNotification(ORG, CALLER, { type: '', title: '' })).rejects.toThrow(/type and title/);
    });
    it('mutations reject without org / user', async () => {
        await expect(notif.markNotificationsRead('' as unknown as string, CALLER, [1])).rejects.toThrow(/organizationId is required/);
        await expect(notif.markAllNotificationsRead('' as unknown as string, CALLER)).rejects.toThrow(/organizationId is required/);
        await expect(notif.deleteNotification('' as unknown as string, CALLER, 1)).rejects.toThrow(/organizationId is required/);
        await expect(notif.markNotificationsRead(ORG, 0, [1])).rejects.toThrow(/userId is required/);
        await expect(notif.deleteNotification(ORG, 0, 1)).rejects.toThrow(/userId is required/);
    });
});

describe('notifications — self-scoped reads', () => {
    it('returns ONLY the caller\'s rows', async () => {
        h.state.rows.notifications = [
            { id: 1, organization_id: ORG, user_id: CALLER, type: 'x', title: 'mine', body: null, link: null, metadata: {}, read_at: null, created_at: '2026-01-01' },
            { id: 2, organization_id: ORG, user_id: OTHER, type: 'x', title: 'theirs', body: null, link: null, metadata: {}, read_at: null, created_at: '2026-01-02' },
        ];
        const rows = await notif.getUserNotifications(ORG, CALLER);
        expect(rows.map(r => r.id)).toEqual([1]);
        expect(rows.map(r => r.title)).not.toContain('theirs');
    });
    it('does not surface organizationId/userId to the client', async () => {
        h.state.rows.notifications = [{ id: 1, organization_id: ORG, user_id: CALLER, type: 'x', title: 't', body: null, link: null, metadata: {}, read_at: null, created_at: '2026-01-01' }];
        const [row] = await notif.getUserNotifications(ORG, CALLER);
        expect(row).not.toHaveProperty('organizationId');
        expect(row).not.toHaveProperty('userId');
    });
    it('getOpenActions returns ONLY the caller\'s open actions — never another user\'s or another org\'s, never a resolved one', async () => {
        const open = (id: number, organization_id: string, user_id: number, resolved_at: string | null = null) => ({
            id, organization_id, user_id, kind: 'action', category: 'work', source: 'finance', source_id: String(id), resolved_at,
            resolved_by: resolved_at ? 'user:1' : null, type: 'x', title: `t${id}`, body: null, link: null, metadata: {}, read_at: null, created_at: '2026-01-01',
        });
        h.state.rows.notifications = [open(1, ORG, CALLER), open(2, ORG, OTHER), open(3, FOREIGN, CALLER), open(4, ORG, CALLER, '2026-01-02')];
        const rows = await notif.getOpenActions(ORG, CALLER);
        expect(rows.map(r => r.id)).toEqual([1]);
        expect(rows[0]).not.toHaveProperty('organizationId');
        expect(rows[0]).not.toHaveProperty('userId');
        expect(await notif.getOpenActionCount(ORG, CALLER)).toBe(1);
    });
});

describe('notifications — cross-user / cross-org BOLA', () => {
    it('mark-read throws SecurityDenial on another user\'s id and writes nothing', async () => {
        h.state.rows.notifications = [{ id: 5, organization_id: ORG, user_id: OTHER, read_at: null }];
        await expect(notif.markNotificationsRead(ORG, CALLER, [5])).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.state.touched.notifications || 0).toBe(0);
    });
    it('mark-read throws SecurityDenial on a foreign-org id and writes nothing', async () => {
        h.state.rows.notifications = [{ id: 6, organization_id: FOREIGN, user_id: CALLER, read_at: null }];
        await expect(notif.markNotificationsRead(ORG, CALLER, [6])).rejects.toBeInstanceOf(SecurityDenial);
        expect(h.state.touched.notifications || 0).toBe(0);
    });
    it('mark-read updates the caller\'s own unread rows', async () => {
        h.state.rows.notifications = [{ id: 7, organization_id: ORG, user_id: CALLER, read_at: null }];
        const n = await notif.markNotificationsRead(ORG, CALLER, [7]);
        expect(n).toBe(1);
        expect(h.state.touched.notifications).toBe(1);
    });
    it('delete is scoped to (org,user) — a foreign-user id no-ops without error', async () => {
        h.state.rows.notifications = [{ id: 8, organization_id: ORG, user_id: OTHER }];
        await notif.deleteNotification(ORG, CALLER, 8);
        expect(h.state.touched.notifications || 0).toBe(0);
    });
});

describe('notifications — realtime signal is id-only', () => {
    it('createNotification broadcasts notification_update with ONLY { targetUserIds } — no id, no content', async () => {
        // notify() resolves the recipient org-scoped: the caller must be a live member.
        h.state.rows.users = [{ id: CALLER, organization_id: ORG, deleted_at: null }];
        const n = await notif.createNotification(ORG, CALLER, { type: 'request', title: 'Sensitive Title', body: 'Sensitive Body', link: '/requests/1' });
        expect(n?.id).toBe(1000);
        const bc = h.state.broadcasts.find(b => b.event === 'notification_update');
        expect(bc).toBeTruthy();
        expect(bc!.payload).toEqual({ targetUserIds: [CALLER] });
        // No row content (title/body) ever rides the org channel.
        expect(JSON.stringify(bc!.payload)).not.toMatch(/Sensitive/);
    });
    it('createNotification writes NOTHING for a recipient outside the caller\'s org', async () => {
        h.state.rows.users = [{ id: OTHER, organization_id: FOREIGN, deleted_at: null }];
        const n = await notif.createNotification(ORG, OTHER, { type: 'request', title: 'x' });
        expect(n).toBeNull();
        expect(h.state.touched.notifications || 0).toBe(0);
        expect(h.state.broadcasts).toHaveLength(0);
    });
});
