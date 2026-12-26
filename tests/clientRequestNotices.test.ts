import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The client's request notices. Through the REAL request writers (lib/db/requests.ts) over a behaviour-true row store:
// the .eq()/.is() predicates act as a WHERE, an UPDATE applies only to the rows they match and `.update().select()`
// answers those rows, as PostgREST does. The notice is read off createNotification, the one-member notify() wrapper
// the status writer calls (the real notify() runs in clientRequestNoticeReach.test.ts).
//
//   - one notice per step the client's My requests shows: seen, accepted, on the way, and each close (completed, could
//     not complete, stood down), by whichever staff path made it;
//   - none for a re-triage (Triaged to Triaged moves nothing the client sees), none per responder joining, none when
//     the client made the move;
//   - one per move when two writers race: the writer whose compare-and-set missed tells nobody;
//   - the body names nobody: no responder, reason, note, location or request id; the id rides metadata only.
// =============================================================================

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        inserted: [] as Array<{ table: string; payload: Record<string, unknown> }>,
        /** Runs once, just before the next status UPDATE on service_requests settles: another writer landing first. */
        raceBeforeStatusWrite: null as null | (() => void),
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown, 'eq' | 'in']> = [];
        let verb: 'select' | 'update' | 'insert' | 'delete' | null = null;
        let payload: Record<string, unknown> | Array<Record<string, unknown>> = {};
        let returning = false;

        const matched = () => (state.rows[table] || []).filter(r => preds.every(([col, val, op]) => {
            if (op === 'in') return (val as unknown[]).map(String).includes(String(r[col]));
            return val === null ? r[col] == null : String(r[col]) === String(val);
        }));

        const settle = () => {
            if (verb === 'insert') {
                const list = Array.isArray(payload) ? payload : [payload];
                for (const p of list) {
                    state.inserted.push({ table, payload: p });
                    (state.rows[table] ||= []).push({ id: `ins-${state.inserted.length}`, ...p });
                }
                return list;
            }
            if (verb === 'update' && table === 'service_requests' && 'status' in (payload as Record<string, unknown>) && state.raceBeforeStatusWrite) {
                const race = state.raceBeforeStatusWrite;
                state.raceBeforeStatusWrite = null;
                race();
            }
            const rows = matched();
            if (verb === 'update') {
                for (const r of rows) Object.assign(r, payload);
                return returning ? rows : null;
            }
            if (verb === 'delete') {
                const gone = new Set(rows);
                state.rows[table] = (state.rows[table] || []).filter(r => !gone.has(r));
                return null;
            }
            return rows;
        };

        const builder: Record<string, unknown> = {
            select: () => { if (verb === 'update') returning = true; verb = verb ?? 'select'; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            upsert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push([col, val, 'eq']); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val, 'eq']); return builder; },
            in: (col: string, vals: unknown[]) => { preds.push([col, vals, 'in']); return builder; },
            neq: () => builder,
            not: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: (settle() ?? [])[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: (settle() ?? [])[0] ?? null, error: null }),
            then: (res: (v: unknown) => unknown) => {
                const data = settle();
                return Promise.resolve({ data, error: null, count: Array.isArray(data) ? data.length : 0 }).then(res);
            },
        };
        return builder;
    }

    return {
        state,
        supabase: { from: (t: string) => makeBuilder(t) },
        createNotification: vi.fn().mockResolvedValue(null),
        notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
        broadcast: vi.fn(),
    };
});

vi.mock('../lib/db/commsVoice.js', () => ({ closeNetRoom: vi.fn(() => new Promise<void>(() => undefined)) }));
vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: h.broadcast,
    getSystemRoles: async () => ({ client: { id: 1 }, member: { id: 2 }, dispatcher: { id: 3 }, admin: { id: 4 } }),
}));
vi.mock('../lib/db/notifications.js', () => ({ createNotification: h.createNotification, notify: h.notify, resolveNotifications: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }), readDutySettings: vi.fn() }));
vi.mock('../lib/db/requestIntel.js', () => ({ afterRequestMove: vi.fn().mockResolvedValue(undefined), afterRequestRated: vi.fn() }));

import { ServiceRequestStatus as S } from '../types';
import { isClientMovementNotice } from '../lib/requestStates';

const {
    updateRequestStatus, acceptRequest, completeRequest, cancelServiceRequest, dispatchMembers, addResponderToRequest,
} = await import('../lib/db/requests');

const ORG = 'org-1';
const REQ = 'SR-CLIENTNOTE';
const CLIENT = 42;
const CREW = 9;
const DISPATCH = 11;
const SECOND = 12;
const REASON = 'Weather closed the pad at Grim HEX';
const ADDRESS = `?view=request-detail&request=${REQ}`;

function seed(status: S, extra: Record<string, unknown> = {}) {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, client_id: CLIENT, service_type: 'Rescue', status, queued_reason: null, accepted_at: null, triaged_at: null, lead_responder_id: null, ...extra }],
        users: [CREW, DISPATCH, SECOND, CLIENT].map(id => ({ id, organization_id: ORG, role_id: id === CLIENT ? 1 : 2, deleted_at: null })),
        request_responders: [],
        status_history: [],
    };
    h.state.inserted = [];
    h.state.raceBeforeStatusWrite = null;
    h.createNotification.mockClear();
    h.notify.mockClear();
    h.broadcast.mockClear();
}

interface ToldClient { org: unknown; title?: unknown; body?: unknown; metadata?: unknown; [key: string]: unknown }
/** The notices written for the client: the org and the input createNotification was handed. */
const toClient = (): ToldClient[] => h.createNotification.mock.calls
    .filter(([, uid]) => uid === CLIENT)
    .map(([org, , input]) => ({ org, ...(input as Record<string, unknown>) }));
const row = () => h.state.rows.service_requests[0];

beforeEach(() => seed(S.Submitted));

describe('the client is told at each step My requests shows them', () => {
    it('Accepted (a crew member presses Accept): one notice, generic, about_me, fyi, opening their own request', async () => {
        await acceptRequest(REQ, CREW, CREW, ORG);
        expect(row().status).toBe(S.Accepted);
        const told = toClient();
        expect(told).toHaveLength(1);
        expect(told[0]).toMatchObject({
            org: ORG, type: 'request', kind: 'fyi', category: 'about_me', source: 'request', sourceId: REQ, link: ADDRESS,
            title: 'Request accepted', body: 'Your request was accepted.', metadata: { requestId: REQ },
        });
        // The marks the open app toasts on (NotificationListener, clientRequestToasts.test.tsx).
        const { type, kind, category, source } = told[0];
        expect(isClientMovementNotice({ type, kind, category, source })).toBe(true);
    });

    it('a progress step: seen at the first triage, then on the way at the launch, each once', async () => {
        await updateRequestStatus(REQ, S.Triaged, DISPATCH, 'two down at the pad', undefined, { urgency: 'High' }, ORG);
        seed(S.Accepted);
        await updateRequestStatus(REQ, S.InProgress, CREW, undefined, undefined, undefined, ORG);
        // Two separate seeds: each step its own notice.
        expect(toClient().map(n => n.title)).toEqual(['Crew on the way']);
        seed(S.Submitted);
        await updateRequestStatus(REQ, S.Triaged, DISPATCH, undefined, undefined, undefined, ORG);
        expect(toClient().map(n => [n.title, n.body])).toEqual([['Request seen', 'Your request has been seen.']]);
    });

    it('a re-triage (a new urgency on a Triaged row) tells the client nothing: it moves nothing they see', async () => {
        seed(S.Triaged);
        await updateRequestStatus(REQ, S.Triaged, DISPATCH, undefined, undefined, { urgency: 'Critical' }, ORG);
        expect(row().urgency).toBe('Critical');
        expect(toClient()).toEqual([]);
    });

    it.each([
        ['completed', S.Success, undefined, 'Request completed', 'Your request was completed.'],
        ['could not complete (Failed)', S.Failed, undefined, 'Request not completed', 'The crew could not complete your request.'],
        ['could not complete (game error)', S.GameError, undefined, 'Request not completed', 'The crew could not complete your request.'],
        ['turned around (Aborted, with a reason)', S.Aborted, REASON, 'Request stood down', 'Your request was stood down.'],
    ] as Array<[string, S, string | undefined, string, string]>)('the close by the crew, %s: one notice in the client\'s words', async (_what, outcome, reason, title, body) => {
        seed(S.InProgress, { lead_responder_id: CREW });
        await completeRequest(REQ, { outcome, notes: 'Two down, both stable', reason, uecEarned: 25000 } as never, CREW, ORG);
        expect(row().status).toBe(outcome);
        expect(toClient().map(n => [n.title, n.body])).toEqual([[title, body]]);
    });

    it('the close by dispatch: a stand-down (Cancelled) and a refusal, each one notice', async () => {
        await cancelServiceRequest(REQ, DISPATCH, ORG, true, REASON);
        expect(row().status).toBe(S.Cancelled);
        seed(S.Triaged);
        await updateRequestStatus(REQ, S.Refused, DISPATCH, undefined, undefined, undefined, ORG, REASON);
        expect(row().status).toBe(S.Refused);
        expect(toClient().map(n => n.title)).toEqual(['Request stood down']);
    });
});

describe('never noise', () => {
    it('the client standing their own request down is told nothing', async () => {
        seed(S.Accepted);
        await cancelServiceRequest(REQ, CLIENT, ORG, false);
        expect(row().status).toBe(S.Cancelled);
        expect(toClient()).toEqual([]);
    });

    it('a crew dispatched onto a filed row is ONE acceptance notice, and a responder joining later is none', async () => {
        await dispatchMembers(REQ, [CREW, SECOND], DISPATCH, ORG);
        expect(row().status).toBe(S.Accepted);
        expect(toClient()).toHaveLength(1);
        await addResponderToRequest(REQ, DISPATCH, DISPATCH, ORG);
        expect(toClient()).toHaveLength(1);
    });

    it('the body names nobody: no responder, reason, note, place, amount or request id', async () => {
        seed(S.InProgress, { lead_responder_id: CREW });
        await completeRequest(REQ, { outcome: S.Aborted, notes: 'Okafor turned back at Grim HEX', reason: REASON, uecEarned: 25000 } as never, CREW, ORG);
        const [n] = toClient();
        const words = `${String(n.title)} ${String(n.body)}`;
        for (const leak of [REQ, 'Okafor', 'Grim HEX', REASON, '25000', 'Rescue']) expect(words).not.toContain(leak);
        expect(n.metadata).toEqual({ requestId: REQ });
    });
});

describe('one notice per move when two writers race (the compare-and-set)', () => {
    it('another writer lands the same Accept first: this writer writes no second movement row and tells nobody', async () => {
        h.state.raceBeforeStatusWrite = () => { row().status = S.Accepted; };
        await updateRequestStatus(REQ, S.Accepted, CREW, undefined, undefined, undefined, ORG);
        expect(toClient()).toEqual([]);
        expect(h.state.inserted.filter(i => i.table === 'status_history')).toEqual([]);
        expect(h.broadcast).not.toHaveBeenCalled();
    });

    it('another writer stands it down first: this Launch is refused in the ladder\'s words, the client told nothing by it', async () => {
        seed(S.Accepted);
        h.state.raceBeforeStatusWrite = () => { row().status = S.Cancelled; };
        await expect(updateRequestStatus(REQ, S.InProgress, CREW, undefined, undefined, undefined, ORG))
            .rejects.toThrow('Cannot move a request from Cancelled to In-Progress');
        expect(row().status).toBe(S.Cancelled);
        expect(toClient()).toEqual([]);
    });

    it('two Accepts pressed at once land one move and one notice', async () => {
        // The Operations sweep: the one whose write meets the other's is refused in words and writes no responder row.
        const said = await Promise.allSettled([acceptRequest(REQ, CREW, CREW, ORG), acceptRequest(REQ, SECOND, SECOND, ORG)]);
        expect(said.map((s) => s.status).sort()).toEqual(['fulfilled', 'rejected']);
        expect(said.find((s): s is PromiseRejectedResult => s.status === 'rejected')?.reason).toMatchObject({ message: 'Someone has already taken this request.' });
        expect(h.state.rows.request_responders).toHaveLength(1);
        expect(row().status).toBe(S.Accepted);
        expect(toClient()).toHaveLength(1);
        expect(h.state.inserted.filter(i => i.table === 'status_history' && i.payload.client_visible === true)).toHaveLength(1);
    });
});
