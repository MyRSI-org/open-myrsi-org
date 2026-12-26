import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Persistent-notification TRIGGERS — responder-assignment guardrails
// =============================================================================
// The responder-assignment sites in lib/db/requests.ts fold a durable notification
// into each assign path (replacing a transient push). These pin the invariants that
// make that safe:
//   • self-notify guard: a member who assigns/dispatches THEMSELVES is never
//     notified (the actor userId is dispatcher-forced, so the guard is reliable).
//   • data-minimisation: the persisted body carries NO request identity/detail
//     — it is a generic summary.
//   • dispatchMembers notifies ONLY newly-added members — never an actor and
//     never a responder retained across a re-dispatch (mirrors the assigned-
//     broadcast diff) — through ONE spine call, not one write per member.
//   • `category` (ops_duty for a responder, about_me for the client),
//     `source.
// Behaviour-true Supabase stub mirrors tests/notificationSecurity.test.ts.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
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
            if (verb === 'insert') return insertRows.map((r, i) => ({ id: 1000 + i, ...r }));
            const matched = (state.rows[table] || []).filter(r => matches(r, preds));
            return matched;
        };

        const builder: any = {
            select: (_cols?: unknown, opts?: { head?: boolean; count?: string }) => { if (opts && (opts.head || opts.count)) countMode = true; return builder; },
            insert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            upsert: (rows: any) => { verb = 'insert'; insertRows = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: () => { verb = 'update'; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return builder; },
            // createAdHocServiceRequest resolves the walk-in's handle with ilike; the
            // stub does not model it (every org user matches), which is enough here.
            ilike: () => builder,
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
        channel: () => ({ httpSend: async () => ({ success: true }) }),
        removeChannel: () => undefined,
    };
    return { state, supabaseStub };
});

// The short hold (a client's one filing, a score's one mover) is this suite's: tests/oneOpenRequest.test.ts drives the rule.
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabaseStub,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
// The push helpers are async wrappers over notify() and the create sites chain
// `.catch` on them, so the stubs return promises; sendPushToStaff is a spy so the two
// staff fan-outs can be pinned (org arg, notice, generic body).
vi.mock('../lib/push.js', () => ({
    sendPushToStaff: vi.fn(async () => undefined),
    sendPushToUsers: vi.fn(async () => undefined),
    sendPushToPermission: vi.fn(async () => undefined),
}));
// Spy on BOTH durable-notification writers so we can assert exactly who is notified:
// createNotification (one recipient) and notify (the dispatch fan-out). The factory
// lists every export requests.ts imports — a missing one throws at first use.
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn(() => Promise.resolve({ id: 1 })),
    notify: vi.fn(() => Promise.resolve({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(() => Promise.resolve(0)),
    getUserNotifications: vi.fn(),
    getUnreadCount: vi.fn(),
    markNotificationsRead: vi.fn(),
    markAllNotificationsRead: vi.fn(),
    deleteNotification: vi.fn(),
    pruneOldNotifications: vi.fn(),
}));
// The create paths take the ONE duty reading at filing. Somebody is on shift here, so the
// rows file as plain FILED — the queued branch is tests/requestQueued.test.ts's, and it
// must not change the staff push copy pinned below.
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn(async () => ({ mode: 'availability', onDutyCount: 2 })) }));

import {
    addResponderToRequest, setLeadResponder, dispatchMembers, updateRequestStatus, acceptRequest,
    createServiceRequest, createAdHocServiceRequest,
} from '../lib/db/requests';
import { createNotification, notify as spineNotify } from '../lib/db/notifications';
import { sendPushToStaff } from '../lib/push';
import type { PushPayload } from '../lib/push';
import { ServiceRequestStatus } from '../types';

const notify = vi.mocked(createNotification);
const fanOut = vi.mocked(spineNotify);
const staffPush = vi.mocked(sendPushToStaff);

const ORG = 'org-1';
const REQ = 'req-1';
const ACTOR = 7;   // the acting user (dispatcher-forced userId)
const OTHER = 99;  // a different member
const THIRD = 42;  // a member already on the responder list
const CLIENT = 5;  // the request's client
/** The row opens the record — the 1c address, not the module front page. */
const ADDRESS = `?view=request-detail&request=${REQ}`;

beforeEach(() => {
    notify.mockClear();
    fanOut.mockClear();
    staffPush.mockClear();
    staffPush.mockImplementation(async () => undefined);
    h.state.rows = {
        service_types: [{ id: 901, organization_id: ORG, name: 'Medical', is_active: true }, { id: 902, organization_id: ORG, name: 'Rescue', is_active: true }],
        service_requests: [{ id: REQ, organization_id: ORG, lead_responder_id: 1, client_id: CLIENT, service_type: 'Medical', status: ServiceRequestStatus.Submitted }],
        users: [
            { id: ACTOR, organization_id: ORG, reputation: 100 },
            { id: OTHER, organization_id: ORG, reputation: 100 },
            { id: THIRD, organization_id: ORG, reputation: 100 },
            { id: CLIENT, organization_id: ORG, reputation: 100 },
        ],
        // The system Client role, placed (Add responder and Dispatch refuse a member on it); nobody seeded holds it.
        roles: [{ id: 1, organization_id: ORG, name: 'Client', is_system: true }],
        request_responders: [],
        status_history: [],
    };
});

describe('the staff fan-out on a new request — generic body, org, subject, deep link', () => {
    const LOCATION = 'Grim HEX, pad 7';
    const DESCRIPTION = 'Two crew down, one critical, pirates still on the pad';

    // This stub models `.in()`, so the one-active-request gate sees the seeded Submitted
    // row for CLIENT and would refuse the filing; a client filing starts from an empty board.
    beforeEach(() => { h.state.rows.service_requests = []; });

    // Triage IS owed work, so the notice is an ACTION row keyed to the request, resolved
    // by the completing handlers in api/actions/requests.ts. The actor is excluded after
    // audience resolution: the client filing it on this door.
    it('createServiceRequest tells staff WHAT kind of request came in and nothing the client wrote', async () => {
        const created = await createServiceRequest({ serviceType: 'Medical', location: LOCATION, description: DESCRIPTION, urgency: 'High' } as never, CLIENT, ORG, 'client_home');
        expect(staffPush).toHaveBeenCalledTimes(1);
        const [payload, org] = staffPush.mock.calls[0] as [PushPayload, string];
        expect(org).toBe(ORG);
        expect(payload.body).toBe('A new Medical request has come in.');
        expect(payload.body).not.toContain(LOCATION);
        expect(payload.body).not.toContain('Two crew');
        expect(payload.title).not.toContain(LOCATION);
        expect(payload.notice).toEqual({ kind: 'action', category: 'work', source: 'request', sourceId: created.id, link: `?view=request-detail&request=${created.id}`, excludeUserIds: [CLIENT] });
    });

    // Same action on the ad-hoc door; the member who logged it is the excluded actor.
    it('createAdHocServiceRequest never fans the walk-in\'s handle or location to staff', async () => {
        const created = await createAdHocServiceRequest({ serviceType: 'Rescue', location: LOCATION, description: 'stranded', urgency: 'Low', unregisteredClientRsiHandle: 'WalkIn_Handle' } as never, ACTOR, ORG);
        expect(staffPush).toHaveBeenCalledTimes(1);
        const [payload, org] = staffPush.mock.calls[0] as [PushPayload, string];
        expect(org).toBe(ORG);
        expect(payload.body).toBe('A new ad-hoc request has been logged.');
        expect(payload.body).not.toContain('WalkIn_Handle');
        expect(payload.body).not.toContain(LOCATION);
        expect(payload.notice).toEqual({ kind: 'action', category: 'work', source: 'request', sourceId: created.id, link: `?view=request-detail&request=${created.id}`, excludeUserIds: [ACTOR] });
    });

    it('a wrapper failure never fails the request (best-effort)', async () => {
        staffPush.mockRejectedValueOnce(new Error('spine down'));
        await expect(createServiceRequest({ serviceType: 'Medical', location: LOCATION, description: DESCRIPTION, urgency: 'High' } as never, CLIENT, ORG, 'client_home')).resolves.toBeDefined();
    });
});

describe('responder notify — self-notify guard + data-minimisation', () => {
    it('addResponderToRequest notifies a DIFFERENT member with a generic, id-free body', async () => {
        // An add onto a FILED row is the acceptance and tells the client too — this case is
        // about the responder's own notice, so seed a row a crew already holds (nothing moves).
        h.state.rows.service_requests[0].status = ServiceRequestStatus.Accepted;
        await addResponderToRequest(REQ, OTHER, ACTOR, ORG);
        // The after-add half (shared with tasking an element) sends it through one notify() call.
        expect(fanOut).toHaveBeenCalledTimes(1);
        const input = fanOut.mock.calls[0][0];
        expect(input.organizationId).toBe(ORG);
        expect(input.to).toEqual({ users: [OTHER] });
        expect(input.excludeUserIds).toEqual([ACTOR]);
        expect(input.type).toBe('responder');
        expect(input.link).toBe(ADDRESS);
        // Body must not leak the request id / any detail; ids live in metadata only.
        expect(input.body).not.toContain(REQ);
        expect((input.metadata as { requestId?: string }).requestId).toBe(REQ);
    });

    it('ops_duty, source request, sourceId = the request', async () => {
        await addResponderToRequest(REQ, OTHER, ACTOR, ORG);
        const input = fanOut.mock.calls[0][0];
        expect(input.kind ?? 'fyi').toBe('fyi');
        expect(input.category).toBe('ops_duty');
        expect(input.source).toBe('request');
        expect(input.sourceId).toBe(REQ);
    });

    it('the lead-assignment sites (setLeadResponder, acceptRequest lead) carry the same subject + address', async () => {
        await setLeadResponder(REQ, OTHER, ACTOR, ORG);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0][2]).toMatchObject({ category: 'ops_duty', source: 'request', sourceId: REQ, link: ADDRESS });

        notify.mockClear();
        // acceptRequest for someone else (memberId !== userId) → the assignment row.
        await acceptRequest(REQ, OTHER, ACTOR, ORG);
        const assignment = notify.mock.calls.find(c => c[1] === OTHER);
        expect(assignment).toBeDefined();
        expect(assignment?.[2]).toMatchObject({ type: 'responder', category: 'ops_duty', source: 'request', sourceId: REQ, link: ADDRESS });
    });

    it('the CLIENT status row is about_me, keyed to the request, and opens it', async () => {
        await updateRequestStatus(REQ, ServiceRequestStatus.Accepted, ACTOR, 'note', undefined, undefined, ORG);
        const client = notify.mock.calls.find(c => c[1] === CLIENT);
        expect(client).toBeDefined();
        expect(client?.[2]).toMatchObject({ type: 'request', category: 'about_me', source: 'request', sourceId: REQ, link: ADDRESS });
        // Generic body: no location, no description, no id.
        expect(client?.[2].body).not.toContain(REQ);
    });

    it('addResponderToRequest does NOT notify on a self-add (actor === assignee)', async () => {
        h.state.rows.service_requests[0].status = ServiceRequestStatus.Accepted;
        await addResponderToRequest(REQ, ACTOR, ACTOR, ORG);
        expect(notify).not.toHaveBeenCalled();
        expect(fanOut).not.toHaveBeenCalled();
    });

    it('setLeadResponder notifies a different lead, but never on self-assign or clear', async () => {
        await setLeadResponder(REQ, OTHER, ACTOR, ORG);
        expect(notify).toHaveBeenCalledTimes(1);
        expect(notify.mock.calls[0][1]).toBe(OTHER);

        notify.mockClear();
        await setLeadResponder(REQ, ACTOR, ACTOR, ORG); // self
        expect(notify).not.toHaveBeenCalled();

        await setLeadResponder(REQ, undefined, ACTOR, ORG); // clear
        expect(notify).not.toHaveBeenCalled();
    });
});

describe('dispatchMembers — ONE spine call for the newly-added, non-actor members', () => {
    // A row a crew already holds: a re-dispatch moves nothing, so the only notice in play is
    // the responders' fan-out. (A dispatch onto a FILED row is the acceptance — see below.)
    beforeEach(() => { h.state.rows.service_requests[0].status = ServiceRequestStatus.Accepted; });

    it('folds the newcomers into one notify, excludes the actor, and never names a retained responder', async () => {
        // THIRD is already a responder (retained); OTHER is new; ACTOR is self.
        h.state.rows.request_responders = [{ request_id: REQ, user_id: THIRD }];
        await dispatchMembers(REQ, [OTHER, ACTOR, THIRD], ACTOR, ORG);
        // No per-member createNotification any more — the fan-out is one call.
        expect(notify).not.toHaveBeenCalled();
        expect(fanOut).toHaveBeenCalledTimes(1);
        const input = fanOut.mock.calls[0][0];
        expect(input.organizationId).toBe(ORG);
        // The audience is the NEWLY-added set (order-free); the retained responder is absent.
        expect([...(input.to as { users: number[] }).users].sort((a, b) => a - b)).toEqual([ACTOR, OTHER].sort((a, b) => a - b));
        expect((input.to as { users: number[] }).users).not.toContain(THIRD);
        // The dispatcher is removed AFTER audience resolution, by the spine (self-notify guard).
        expect(input.excludeUserIds).toEqual([ACTOR]);
        expect(input).toMatchObject({ kind: 'fyi', category: 'ops_duty', source: 'request', sourceId: REQ, type: 'responder', link: ADDRESS });
        expect(input.body).not.toContain(REQ);
        expect(input.metadata).toEqual({ requestId: REQ });
    });

    it('writes nothing when every dispatched member was already on the list', async () => {
        h.state.rows.request_responders = [{ request_id: REQ, user_id: THIRD }, { request_id: REQ, user_id: OTHER }];
        await dispatchMembers(REQ, [OTHER, THIRD], ACTOR, ORG);
        expect(fanOut).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();
    });

    it('a spine failure never fails the dispatch (best-effort)', async () => {
        fanOut.mockRejectedValueOnce(new Error('spine down'));
        await expect(dispatchMembers(REQ, [OTHER], ACTOR, ORG)).resolves.toBeUndefined();
        expect(fanOut).toHaveBeenCalledTimes(1);
    });
});

describe('dispatchMembers onto a row nobody had taken IS the acceptance', () => {
    // (This stub records no UPDATEs, so the move itself is pinned in leadResponderWrite.test.ts;
    // here: who is told.)
    it.each([ServiceRequestStatus.Submitted, ServiceRequestStatus.Triaged])('from %s: the client is told ONCE and generically that it was accepted, and the crew fan-out still goes', async (from) => {
        h.state.rows.service_requests[0].status = from;
        await dispatchMembers(REQ, [OTHER], ACTOR, ORG);
        expect(fanOut).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledTimes(1);
        const [org, uid, input] = notify.mock.calls[0];
        expect(org).toBe(ORG);
        expect(uid).toBe(CLIENT);
        expect(input).toMatchObject({ category: 'about_me', source: 'request', sourceId: REQ, link: ADDRESS });
        expect(`${input.title} ${input.body}`).not.toContain(REQ);
    });

    it.each([ServiceRequestStatus.Accepted, ServiceRequestStatus.InProgress])('from %s: a re-dispatch tells the client nothing', async (from) => {
        h.state.rows.service_requests[0].status = from;
        await dispatchMembers(REQ, [OTHER], ACTOR, ORG);
        expect(notify).not.toHaveBeenCalled();
    });

    it('a pure clear (an empty set) tells nobody anything', async () => {
        h.state.rows.service_requests[0].status = ServiceRequestStatus.Triaged;
        h.state.rows.request_responders = [{ request_id: REQ, user_id: THIRD }];
        await dispatchMembers(REQ, [], ACTOR, ORG);
        expect(notify).not.toHaveBeenCalled();
        expect(fanOut).not.toHaveBeenCalled();
    });
});
