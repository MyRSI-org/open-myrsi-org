// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The client's request notice, end to end through the REAL notify() (lib/db/notifications.ts) and its audience
// (lib/db/notificationAudience.ts): the status writer (lib/db/requests.ts updateRequestStatus) over a behaviour-true
// row store that models .eq / .in / .is as a WHERE. Only the web-push transport, the member's stored switches (none:
// the defaults) and quiet hours (none) stand in.
//
//   - a member on the system Client ROLE ID is told: a row for them alone, the id-only signal naming only them, and
//     the push saying exactly what the row says (about_me pushes by default);
//   - a client who has left the org (soft-deleted) is told nothing: no row, no signal, no push;
//   - what reaches them is the generic words, their own request's address and its id, nothing else of the request.
// =============================================================================

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = { rows: {} as Record<string, Row[]>, nextId: 500 };

    function makeBuilder(table: string) {
        const preds: Array<{ op: 'eq' | 'in'; col: string; val: unknown }> = [];
        let verb: 'select' | 'update' | 'insert' = 'select';
        let payload: Row | Row[] = {};
        let returning = false;

        const matched = () => (state.rows[table] || []).filter(r => preds.every(p => (p.op === 'in'
            ? (p.val as unknown[]).map(String).includes(String(r[p.col]))
            : p.val === null ? r[p.col] == null : String(r[p.col]) === String(p.val))));

        const settle = (): Row[] | null => {
            if (verb === 'insert') {
                const created = (Array.isArray(payload) ? payload : [payload]).map(p => ({ id: state.nextId++, created_at: new Date().toISOString(), read_at: null, resolved_at: null, resolved_by: null, ...p }));
                (state.rows[table] ||= []).push(...created);
                return created;
            }
            const rows = matched();
            if (verb === 'update') {
                for (const r of rows) Object.assign(r, payload);
                return returning ? rows : null;
            }
            return rows;
        };

        const builder: Record<string, unknown> = {
            select: () => { if (verb !== 'select') returning = true; return builder; },
            update: (p: Row) => { verb = 'update'; payload = p; return builder; },
            insert: (p: Row | Row[]) => { verb = 'insert'; payload = p; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown[]) => { preds.push({ op: 'in', col, val }); return builder; },
            order: () => builder,
            limit: () => builder,
            maybeSingle: async () => ({ data: (settle() ?? [])[0] ?? null, error: null }),
            single: async () => ({ data: (settle() ?? [])[0] ?? null, error: null }),
            then: (res: (v: unknown) => unknown) => Promise.resolve({ data: settle(), error: null }).then(res),
        };
        return builder;
    }

    return {
        state,
        supabase: { from: (t: string) => makeBuilder(t) },
        broadcast: vi.fn().mockResolvedValue(undefined),
        deliverPush: vi.fn().mockResolvedValue(undefined),
    };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    safeFetch: async (q: PromiseLike<{ data: unknown; error: unknown }>, fallback: unknown) => { const r = await q; return r.error ? fallback : r.data; },
    broadcastToOrg: h.broadcast,
    getSystemRoles: async () => ({ client: { id: 1 }, member: { id: 2 }, dispatcher: { id: 3 }, admin: { id: 4 } }),
}));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: h.deliverPush, loadRecipientProfiles: vi.fn().mockResolvedValue(new Map()) }));
vi.mock('../lib/db/notificationPrefs.js', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readPrefsFor: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock('../lib/db/notificationHolds.js', () => ({ holdInsideQuietHours: async ({ memberIds }: { memberIds: number[] }) => memberIds }));
vi.mock('../lib/db/notificationDm.js', () => ({ messageMembersByDiscord: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/commsVoice.js', () => ({ closeNetRoom: vi.fn(() => new Promise<void>(() => undefined)) }));
vi.mock('../lib/db/requestIntel.js', () => ({ afterRequestMove: vi.fn().mockResolvedValue(undefined), afterRequestRated: vi.fn() }));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn(), readDutySettings: vi.fn() }));

import { ServiceRequestStatus as S } from '../types';

const { updateRequestStatus } = await import('../lib/db/requests');

const ORG = 'org-1';
const REQ = 'SR-REACH01';
const CLIENT = 42;
const CREW = 9;
const CLIENT_ROLE = 1;

function seed(clientDeletedAt: string | null) {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, client_id: CLIENT, service_type: 'Rescue', status: S.Submitted, accepted_at: null, triaged_at: null }],
        users: [
            { id: CREW, organization_id: ORG, role_id: 2, deleted_at: null },
            { id: CLIENT, organization_id: ORG, role_id: CLIENT_ROLE, deleted_at: clientDeletedAt },
        ],
        status_history: [],
        notifications: [],
    };
    h.broadcast.mockClear();
    h.deliverPush.mockClear();
}

/** A turn for the fire-and-forget push to be handed to the transport. */
const settled = () => new Promise<void>((r) => setTimeout(r, 0));
const signals = () => h.broadcast.mock.calls.filter(([, event]) => event === 'notification_update').map(([, , payload]) => payload);

describe('a Client is told through the real notify()', () => {
    beforeEach(() => seed(null));

    it('Accepted: one row for the Client alone, the signal names only them, the push says what the row says', async () => {
        await updateRequestStatus(REQ, S.Accepted, CREW, undefined, undefined, undefined, ORG);
        await settled();
        const rows = h.state.rows.notifications;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            organization_id: ORG, user_id: CLIENT, type: 'request', kind: 'fyi', category: 'about_me',
            source: 'request', source_id: REQ, link: `?view=request-detail&request=${REQ}`,
            title: 'Request accepted', body: 'Your request was accepted.', metadata: { requestId: REQ }, voice: null,
        });
        expect(signals()).toEqual([{ targetUserIds: [CLIENT] }]);
        expect(h.deliverPush).toHaveBeenCalledTimes(1);
        const [to, payload] = h.deliverPush.mock.calls[0];
        expect(to).toEqual([CLIENT]);
        expect(payload).toMatchObject({ title: 'Request accepted', body: 'Your request was accepted.', data: { url: `/?view=request-detail&request=${REQ}` } });
    });
});

describe('a client who has left is told nothing', () => {
    it('soft-deleted: the move lands, and no row, no signal and no push reach them', async () => {
        seed('2026-11-01T00:00:00Z');
        await updateRequestStatus(REQ, S.Accepted, CREW, undefined, undefined, undefined, ORG);
        await settled();
        expect(h.state.rows.service_requests[0].status).toBe(S.Accepted);
        expect(h.state.rows.notifications).toEqual([]);
        expect(signals()).toEqual([]);
        expect(h.deliverPush).not.toHaveBeenCalled();
    });
});
