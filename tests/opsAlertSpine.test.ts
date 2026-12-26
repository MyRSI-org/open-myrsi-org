import { describe, it, expect, beforeEach, vi } from 'vitest';
import { routeRealtimeSignals } from './helpers/realtimeCapture';

// =============================================================================
// The operation-alert push is filed per RECIPIENT ORG, with a spine notice
// =============================================================================
//
// lib/push.ts's sendPushToUsers is now a wrapper over notify(): it writes a
// durable row per recipient, and a row belongs to exactly ONE org — the one the
// recipient's client reads and subscribes under. A JOINT operation's participants
// span the host org and its allies, so a single host-org fan-out would file (and
// then drop, at the wrapper's audience check) every ally participant's alert.
//
// broadcastOperationAlert therefore groups the participants by their own org (capped
// `users` reads, alertRecipientsByOrg) and calls the wrapper once per org. The
// audience is the alert's READ audience: live members of the op's HOST org (read off
// the op row) and its ACCEPTED allies. An id the read cannot place, or a deleted
// account, is DROPPED — never filed under the host (the full rule is pinned in
// tests/opParticipantColumns.test.ts). Each payload carries
// `notice: { category: 'ops_duty', source: 'operation', sourceId: <alert id>, link }`.
//
// The egress gate this site already has (generic body when RESTRICTED) is pinned
// by tests/opsMarkerServerFilter.test.ts and is untouched: the notice never
// carries the message.

const h = vi.hoisted(() => {
    const state = {
        participants: [] as Array<{ operation_id: string; user_id: number }>,
        // A users row with no role_id stands for role 1, which grants operations:view (the
        // audience's third leg); role 9 is a Client role that does not.
        users: [] as Array<{ id: number; organization_id: string | null; deleted_at?: string | null; role_id?: number | null }>,
        rolePermissions: [{ role_id: 1, permission_id: 1 }, { role_id: 9, permission_id: 2 }],
        allies: [] as Array<{ operation_id: string; organization_id: string; accepted: boolean }>,
        alertInsertFails: false,
    };
    const makeBuilder = (table: string) => {
        const preds: Array<[string, unknown]> = [];
        let headCount = false;
        const rows = (): Array<Record<string, unknown>> => {
            // The op row (OP, hosted by HOST below): the alert's audience is read off it, never
            // off the caller's org.
            if (table === 'operations') return [{ id: 'op-1', organization_id: 'org-host', clearance_level: 0 }].filter(o => preds.every(([c, v]) => c !== 'id' || o.id === v));
            if (table === 'operation_participants') return state.participants.filter(p => preds.every(([c, v]) => c !== 'operation_id' || p.operation_id === v));
            if (table === 'users') {
                const inPred = preds.find(([c]) => c === '__in_id__');
                const set = inPred ? (inPred[1] as Set<string>) : null;
                return state.users
                    .filter(u => (!set || set.has(String(u.id))) && !u.deleted_at)
                    .map(u => ({ ...u, role_id: u.role_id === undefined ? 1 : u.role_id }));
            }
            if (table === 'permissions') return [{ id: 1 }];
            if (table === 'role_permissions') return state.rolePermissions.filter(g => g.permission_id === 1);
            // Each org's system roles (placedClientRoleId): role 9 is the placed Client.
            if (table === 'roles') return [{ id: 9, name: 'Client', is_system: true }];
            // operationAllowedOrgIds reads `.eq('operation_id', …).eq('accepted', true)`: honour both.
            if (table === 'operation_allied_orgs') return state.allies.filter(a => preds.every(([c, v]) => (a as Record<string, unknown>)[c] === v));
            return [];
        };
        const b: any = {
            select: (_c?: unknown, opts?: { head?: boolean }) => { if (opts?.head) headCount = true; return b; },
            insert: () => b,
            eq: (c: string, v: unknown) => { preds.push([c, v]); return b; },
            is: (c: string, v: unknown) => { preds.push([c, v]); return b; },
            in: (c: string, vals: unknown[]) => { if (c === 'id') preds.push(['__in_id__', new Set(vals.map(String))]); return b; },
            order: () => b,
            limit: () => b,
            single: async () => table === 'operation_alerts'
                ? (state.alertInsertFails ? { data: null, error: { code: '42P01', message: 'missing' } } : { data: { id: 'alert-1' }, error: null })
                : { data: rows()[0] ?? null, error: null },
            maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
            then: (resolve: (v: unknown) => unknown) => resolve(headCount ? { data: null, error: null, count: 0 } : { data: rows(), error: null }),
        };
        return b;
    };
    const emits: Array<{ orgId: string; event: string; payload: unknown }> = [];
    const supabaseStub = {
        from: (t: string) => makeBuilder(t),
        channel: (name: string) => ({
            httpSend: async (event: string, payload: unknown) => { emits.push({ orgId: name, event, payload }); return { success: true }; },
            send: async () => 'ok',
            subscribe: (cb?: (s: string) => void) => { cb?.('SUBSCRIBED'); return undefined; },
        }),
        removeChannel: () => undefined,
    };
    const push = vi.fn(async (_ids: number[], _p: unknown, _org?: string) => undefined);
    return { state, supabaseStub, push, emits };
});

vi.mock('../lib/supabaseServer.js', () => ({ supabase: h.supabaseStub, handleSupabaseError: () => undefined }));
vi.mock('../lib/push.js', () => ({ sendPushToUsers: h.push }));

// The notice audience also judges each member by the operation's own read, with the roster drop's strict judge
// (tests/opNoticeVisibility.test.ts drives the real one). Here the operation is open (no clearance, no markers, not a draft or
// PIN) and each member reads as themselves, so this file pins the audience's other legs as before.
vi.mock('../lib/db/opRosterDrop.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/opRosterDrop')>()),
    MEMBER_JUDGE_SELECT: 'id, organization_id, role_id',
    readOperationVerdictSource: async (hostOrgId: string, operationId: string) => ({
        source: { id: operationId, status: 'Concluded', type: 'Other', organizationId: hostOrgId, clearanceLevel: null, limitingMarkers: [] },
        code: null,
    }),
    strictOperationReader: async (raw: Record<string, unknown>) => ({ id: raw.id, organizationId: raw.organization_id, permissions: [] }),
}));

import { broadcastOperationAlert } from '../lib/db/ops';

const HOST = 'org-host';
const ALLY = 'org-ally';
const OP = 'op-1';

type PushCall = [number[], { title: string; body: string; notice?: Record<string, unknown>; tag?: string }, string | undefined];
const calls = () => h.push.mock.calls as unknown as PushCall[];
const byOrg = () => Object.fromEntries(calls().map(([ids, , org]) => [org, [...ids].sort((a, b) => a - b)]));

// An org signal reaches the shared sink (tests/helpers/realtimeCapture.ts), not a channel; it is recorded here as before.
routeRealtimeSignals((s) => { h.emits.push({ orgId: s.channel, event: s.event, payload: s.payload }); });

beforeEach(() => {
    h.push.mockClear();
    h.push.mockImplementation(async () => undefined);
    h.emits.length = 0;
    h.state.alertInsertFails = false;
    h.state.allies = [{ operation_id: OP, organization_id: ALLY, accepted: true }];
    h.state.participants = [1, 2, 3].map(user_id => ({ operation_id: OP, user_id }));
    h.state.users = [
        { id: 1, organization_id: HOST },
        { id: 2, organization_id: HOST },
        { id: 3, organization_id: ALLY },
    ];
});

describe('broadcastOperationAlert — one wrapper call per recipient org', () => {
    it('a joint op fans out once to the host org and once to the ally, each with its own members only', async () => {
        await broadcastOperationAlert(OP, 'Strike the depot at 2100', HOST, 'Commander');
        expect(h.push).toHaveBeenCalledTimes(2);
        expect(byOrg()).toEqual({ [HOST]: [1, 2], [ALLY]: [3] });
    });

    it('every call carries the same payload and an ops_duty notice keyed to the alert row', async () => {
        await broadcastOperationAlert(OP, 'Strike the depot at 2100', HOST, 'Commander');
        expect(calls().length).toBeGreaterThan(0);
        for (const [, payload] of calls()) {
            expect(payload.notice).toEqual({ category: 'ops_duty', source: 'operation', sourceId: 'alert-1', link: 'operations' });
            expect(payload.tag).toBe('high-priority');
        }
    });

    it('when the alert row could not be written, the subject falls back to the operation', async () => {
        h.state.alertInsertFails = true;
        await broadcastOperationAlert(OP, 'Strike the depot at 2100', HOST, 'Commander');
        expect(h.push).toHaveBeenCalled();
        for (const [, payload] of calls()) expect(payload.notice?.sourceId).toBe(OP);
    });

    it('a participant the users read cannot place is dropped — never filed under the host', async () => {
        h.state.users = [{ id: 1, organization_id: HOST }]; // 2 and 3 unresolved
        await broadcastOperationAlert(OP, 'msg', HOST, 'Commander');
        expect(byOrg()).toEqual({ [HOST]: [1] });
        for (const [, , org] of calls()) expect(org).toBeTruthy();
    });

    it('a soft-deleted participant is dropped, not filed under the host', async () => {
        h.state.users = [{ id: 1, organization_id: HOST }, { id: 2, organization_id: HOST, deleted_at: '2026-01-01' }, { id: 3, organization_id: ALLY }];
        await broadcastOperationAlert(OP, 'msg', HOST, 'Commander');
        expect(byOrg()).toEqual({ [HOST]: [1], [ALLY]: [3] });
    });

    it('a participant whose role does not hold operations:view is dropped (a member demoted to Client), and so is one with no role', async () => {
        h.state.users = [{ id: 1, organization_id: HOST }, { id: 2, organization_id: HOST, role_id: 9 }, { id: 3, organization_id: ALLY, role_id: null }];
        await broadcastOperationAlert(OP, 'msg', HOST, 'Commander');
        expect(byOrg()).toEqual({ [HOST]: [1] });
    });

    it('no participants ⇒ no push at all, and the id-only realtime emits still go out', async () => {
        h.state.participants = [];
        await broadcastOperationAlert(OP, 'msg', HOST, 'Commander');
        expect(h.push).not.toHaveBeenCalled();
        expect(h.emits.map(e => e.event)).toEqual(['operation_alert', 'operation_alert']);
        // The alert's id alone, never the operation's.
        for (const e of h.emits) expect(e.payload).toEqual({ alertId: 'alert-1' });
    });

    it('a wrapper failure for one org never fails the alert or the other org\'s fan-out', async () => {
        h.push.mockImplementation(async (_ids: number[], _p: unknown, org?: string) => { if (org === ALLY) throw new Error('spine down'); });
        await expect(broadcastOperationAlert(OP, 'msg', HOST, 'Commander')).resolves.toBeUndefined();
        expect(h.push).toHaveBeenCalledTimes(2);
    });
});
