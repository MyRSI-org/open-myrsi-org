import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// =============================================================================
// Reputation is a CLIENT object, decided by the system Client ROLE ID. completeRequest
// nudged a MEMBER who filed a request, and the filing floor refused a member at <= 10. A
// member driven there was locked out of requests with nothing in the app able to lift
// them. Now.
//   - completeRequest moves the score only when the request's client is on the Client
//     role; a member keeps theirs, and an unknown Client role writes nothing;
//   - the floor refuses only a Client-role subject; a member is never refused on a
//     score, and while the Client role cannot be told anyone at or under it is refused
//     in words (an unknown never re-opens the gate).
//
// A behaviour-true row store (the requestTransitions family): .eq()/.is() predicates act as
// a WHERE, UPDATEs apply, INSERTs are kept.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        inserted: [] as Array<{ table: string; payload: Record<string, unknown> }>,
        /** What getSystemRoles answers for the Client slot: an id, or undefined = cannot be told. */
        clientRoleId: 1 as number | undefined,
        /** Runs as a status write reaches service_requests: another writer's move landing in between. */
        onStatusWrite: null as (() => void) | null,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | 'insert' | 'delete' | null = null;
        let payload: Record<string, unknown> = {};
        let countMode = false;

        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]).toLowerCase() === String(val).toLowerCase())));

        const settle = () => {
            if (verb === 'insert') {
                state.inserted.push({ table, payload });
                (state.rows[table] ||= []).push({ ...payload });
                return [{ ...payload }];
            }
            if (verb === 'update' && table === 'service_requests' && 'status' in payload && state.onStatusWrite) {
                const other = state.onStatusWrite;
                state.onStatusWrite = null;
                other();
            }
            const rows = matched();
            if (verb === 'update') for (const r of rows) Object.assign(r, payload);
            return rows;
        };

        const builder: Record<string, unknown> = {
            select: (_cols?: unknown, opts?: { head?: boolean }) => { verb = verb ?? 'select'; if (opts?.head) countMode = true; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            upsert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            ilike: (col: string, val: unknown) => { preds.push([col, String(val)]); return builder; },
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (res: (v: unknown) => unknown) => {
                const data = settle();
                return Promise.resolve(countMode ? { data: null, error: null, count: data.length } : { data, error: null, count: data.length }).then(res);
            },
        };
        return builder;
    }

    return {
        state,
        supabase: { from: (t: string) => makeBuilder(t) },
        adjust: vi.fn().mockResolvedValue(undefined),
    };
});

// The short hold (a client's one filing, a score's one mover) is this suite's: tests/oneOpenRequest.test.ts drives the rule.
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: vi.fn(),
    getSystemRoles: async () => (h.state.clientRoleId === undefined ? {} : { client: { id: h.state.clientRoleId, name: 'Client' } }),
}));
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: h.adjust, memberByRsiHandle: async (...a: unknown[]) => (await vi.importActual<typeof import('../lib/db/users')>('../lib/db/users.js')).memberByRsiHandle(...(a as [string, string, string])) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

import { ServiceRequestStatus as S } from '../types';

const { completeRequest, createServiceRequest, createAdHocServiceRequest, updateRequestStatus, REQUEST_CLOSED_FIRST_WORDS, RequestMoveStood, REPUTATION_NOT_CHANGED_WORDS } = await import('../lib/db/requests');
const { SecurityDenial } = await import('../lib/errors');

const ORG = 'org-1';
const CLIENT_ROLE = 1;
const MEMBER_ROLE = 2;
const REQ = 'SR-REP';
const ACTOR = 9;
const CLIENT = 42;
const MEMBER = 43;

const filing = { serviceType: 'Medical', location: 'Port Olisar', description: 'help', urgency: 'Medium' } as never;
const wroteRequest = () => h.state.inserted.some(i => i.table === 'service_requests');

function seed(opts: { clientId: number; clientRep?: number; memberRep?: number }) {
    h.state.rows = {
        service_types: [{ id: 901, organization_id: ORG, name: 'Medical', is_active: true }, { id: 902, organization_id: ORG, name: 'Rescue', is_active: true }],
        service_requests: [{ id: REQ, organization_id: ORG, client_id: opts.clientId, service_type: 'Rescue', status: S.InProgress, queued_reason: null }],
        users: [
            { id: ACTOR, organization_id: ORG, role_id: 3, reputation: 80, rsi_handle: 'theactor' },
            { id: CLIENT, organization_id: ORG, role_id: CLIENT_ROLE, reputation: opts.clientRep ?? 50, rsi_handle: 'theclient' },
            { id: MEMBER, organization_id: ORG, role_id: MEMBER_ROLE, reputation: opts.memberRep ?? 50, rsi_handle: 'themember' },
        ],
        request_responders: [],
        status_history: [],
    };
    h.state.inserted = [];
    h.adjust.mockClear();
}

beforeEach(() => { h.state.clientRoleId = CLIENT_ROLE; h.state.onStatusWrite = null; });

describe('completeRequest moves a CLIENT\'s reputation, never a member\'s', () => {
    it('a Client-role client: the clamped delta is written, as before', async () => {
        seed({ clientId: CLIENT, clientRep: 50 });
        await completeRequest(REQ, { clientReputationChange: -99 }, ACTOR, ORG, true);
        expect(h.adjust).toHaveBeenCalledTimes(1);
        expect(h.adjust).toHaveBeenCalledWith(CLIENT, 45, ACTOR, `Mission ${REQ} outcome`, ORG);
    });

    // The Operations sweep: two responders closing it together. The one whose status write meets the other's same outcome
    // did nothing (the other wrote the row, the notice and the reputation), so it moves the score no second time.
    it('another responder’s same outcome landed first: the score moves once, by theirs', async () => {
        seed({ clientId: CLIENT, clientRep: 50 });
        h.state.onStatusWrite = () => { h.state.rows.service_requests[0].status = S.Success; };
        // The loser is told its report went nowhere, never a success over a dropped report.
        await expect(completeRequest(REQ, { clientReputationChange: -5 }, ACTOR, ORG, true)).rejects.toThrow(REQUEST_CLOSED_FIRST_WORDS);
        expect(h.state.rows.service_requests[0].status).toBe(S.Success);
        expect(h.adjust).not.toHaveBeenCalled();
    });

    // Owner covers the QUIET loser; a completion that loses is told its report was not saved, so its notes are not
    // quietly kept either (the member still holds them).
    it('a losing completion keeps no note of its own (it is told nothing was saved)', async () => {
        seed({ clientId: CLIENT, clientRep: 50 });
        h.state.onStatusWrite = () => { h.state.rows.service_requests[0].status = S.Success; };
        await expect(completeRequest(REQ, { clientReputationChange: -5, notes: 'my after-action' } as never, ACTOR, ORG, true)).rejects.toThrow(REQUEST_CLOSED_FIRST_WORDS);
        expect(h.state.inserted.filter(i => i.table === 'status_history')).toEqual([]);
    });

    // A failure after the outcome landed carries the `requestMoved` mark, so request:complete still resolves its work.
    it('a reputation write that fails after the move: the request closed, the member told so, the mark set', async () => {
        seed({ clientId: CLIENT, clientRep: 50 });
        const original = new Error('Failed to adjust reputation');
        h.adjust.mockRejectedValueOnce(original);
        const err = await completeRequest(REQ, { clientReputationChange: 2 }, ACTOR, ORG, true).then(() => null, (e: unknown) => e);
        expect(h.state.rows.service_requests[0].status).toBe(S.Success);
        expect(err).toBeInstanceOf(RequestMoveStood);
        expect([(err as Error).message, (err as { requestMoved?: unknown }).requestMoved, (err as Error).cause]).toEqual([REPUTATION_NOT_CHANGED_WORDS, true, original]);
    });

    it('a denial after the move keeps its class and words, with the mark set', async () => {
        seed({ clientId: CLIENT, clientRep: 50 });
        const denial = new SecurityDenial('That client is not in this organisation.', { auditEvent: 'authz.cross_org.denied', fields: {} });
        h.adjust.mockRejectedValueOnce(denial);
        const err = await completeRequest(REQ, { clientReputationChange: 2 }, ACTOR, ORG, true).then(() => null, (e: unknown) => e);
        expect(err).toBe(denial);
        expect((err as { requestMoved?: unknown }).requestMoved).toBe(true);
    });

    it('a MEMBER who filed the request: the request closes, the score is not touched', async () => {
        seed({ clientId: MEMBER, memberRep: 12 });
        await completeRequest(REQ, { clientReputationChange: -1 }, ACTOR, ORG, true);
        expect(h.state.rows.service_requests[0].status).toBe(S.Success);
        expect(h.adjust).not.toHaveBeenCalled();
    });

    it('the Client role cannot be told: nothing is written, for anyone (a score is never written on a guess)', async () => {
        h.state.clientRoleId = undefined;
        seed({ clientId: CLIENT, clientRep: 50 });
        await completeRequest(REQ, { clientReputationChange: 1 }, ACTOR, ORG, true);
        expect(h.state.rows.service_requests[0].status).toBe(S.Success);
        expect(h.adjust).not.toHaveBeenCalled();
        // A client row with no role at all is not "on" an unknown role either.
        seed({ clientId: CLIENT, clientRep: 50 });
        h.state.rows.users = h.state.rows.users.map(u => (u.id === CLIENT ? { ...u, role_id: null } : u));
        await completeRequest(REQ, { clientReputationChange: 1 }, ACTOR, ORG, true);
        expect(h.adjust).not.toHaveBeenCalled();
    });
});

describe('the filing floor refuses a CLIENT at <= 10, never a member', () => {
    it('a member at the floor files their own request', async () => {
        seed({ clientId: CLIENT, memberRep: 5 });
        h.state.rows.service_requests = []; // the member has no active request of their own
        await createServiceRequest(filing, MEMBER, ORG, 'client_home');
        expect(wroteRequest()).toBe(true);
    });

    it('a Client at the floor is still refused, and nothing is written', async () => {
        seed({ clientId: CLIENT, clientRep: 10 });
        await expect(createServiceRequest(filing, CLIENT, ORG, 'client_home')).rejects.toThrow(/reputation with this org is too low/i);
        expect(wroteRequest()).toBe(false);
    });

    it('ad hoc: a registered member at the floor can be logged for; a registered Client at the floor cannot', async () => {
        seed({ clientId: CLIENT, memberRep: 0, clientRep: 0 });
        await createAdHocServiceRequest({ ...(filing as object), unregisteredClientRsiHandle: 'themember' } as never, ACTOR, ORG);
        // Resolved to the member's row (so the floor was asked about them), and written.
        expect(h.state.inserted.find(i => i.table === 'service_requests')?.payload.client_id).toBe(MEMBER);
        h.state.inserted = [];
        await expect(createAdHocServiceRequest({ ...(filing as object), unregisteredClientRsiHandle: 'theclient' } as never, ACTOR, ORG))
            .rejects.toThrow(/reputation with this org is too low/i);
        expect(wroteRequest()).toBe(false);
    });

    // An unknown Client role never skips the floor. A subject at or under it is refused in plain words (member,
    // Client or no role alike, since none can be told apart), and nothing is written; one over the floor files as
    // before, so the unknown strands nobody in good standing.
    it("the Client role cannot be told: at or under the floor is refused in words, over it files", async () => {
        const { REQUEST_FLOOR_UNCHECKED_WORDS } = await import('../lib/db/requests');
        expect(REQUEST_FLOOR_UNCHECKED_WORDS).toBe("Couldn't check just now.");
        h.state.clientRoleId = undefined;
        seed({ clientId: CLIENT, memberRep: 5, clientRep: 10 });
        h.state.rows.service_requests = [];
        await expect(createServiceRequest(filing, MEMBER, ORG, 'client_home')).rejects.toThrow(REQUEST_FLOOR_UNCHECKED_WORDS);
        await expect(createServiceRequest(filing, CLIENT, ORG, 'client_home')).rejects.toThrow(REQUEST_FLOOR_UNCHECKED_WORDS);
        // Nor a subject with no role at all.
        h.state.rows.users = h.state.rows.users.map(u => (u.id === MEMBER ? { ...u, role_id: null } : u));
        await expect(createServiceRequest(filing, MEMBER, ORG, 'client_home')).rejects.toThrow(REQUEST_FLOOR_UNCHECKED_WORDS);
        // The ad hoc door asks the same floor of the resolved subject.
        await expect(createAdHocServiceRequest({ ...(filing as object), unregisteredClientRsiHandle: 'theclient' } as never, ACTOR, ORG))
            .rejects.toThrow(REQUEST_FLOOR_UNCHECKED_WORDS);
        expect(wroteRequest()).toBe(false);
        // One over the floor files, whoever they are.
        seed({ clientId: CLIENT, memberRep: 11 });
        h.state.rows.service_requests = [];
        await createServiceRequest(filing, MEMBER, ORG, 'client_home');
        expect(wroteRequest()).toBe(true);
    });

    it('a subject outside the org is still the cross-org denial, whatever their role', async () => {
        seed({ clientId: CLIENT });
        h.state.rows.users = h.state.rows.users.map(u => (u.id === MEMBER ? { ...u, organization_id: 'other-org' } : u));
        await expect(createServiceRequest(filing, MEMBER, ORG, 'client_home')).rejects.toThrow(/not found in this organization/i);
        expect(wroteRequest()).toBe(false);
    });
});

// Of two staff making the same move together, the one whose write meets the other's landed move did nothing, and said so
// quietly (`false`). The words it carried are kept as a HIDDEN note on the request, under its own author and at the status
// that landed; never a client-visible row, and never the same words twice.
describe('the quiet loser keeps its words as a hidden note', () => {
    const histories = () => h.state.inserted.filter(i => i.table === 'status_history').map(i => i.payload);

    it('a triage note whose triage landed first by another hand', async () => {
        seed({ clientId: CLIENT });
        h.state.rows.service_requests[0].status = S.Submitted;
        h.state.onStatusWrite = () => { h.state.rows.service_requests[0].status = S.Triaged; };
        await expect(updateRequestStatus(REQ, S.Triaged, ACTOR, 'Client sounds hurt, send medics', undefined, undefined, ORG)).resolves.toBe(false);
        expect(histories()).toEqual([
            { request_id: REQ, status: S.Triaged, updated_by: ACTOR, note: 'Client sounds hurt, send medics', client_visible: false },
        ]);
        // The same press again: those words are on the record already.
        h.state.inserted = [];
        h.state.rows.service_requests[0].status = S.Submitted;
        h.state.onStatusWrite = () => { h.state.rows.service_requests[0].status = S.Triaged; };
        await expect(updateRequestStatus(REQ, S.Triaged, ACTOR, 'Client sounds hurt, send medics', undefined, undefined, ORG)).resolves.toBe(false);
        expect(histories()).toEqual([]);
    });

    it('a stand-down reason whose stand-down landed first with other words; the same words are not kept twice', async () => {
        seed({ clientId: CLIENT });
        h.state.onStatusWrite = () => { Object.assign(h.state.rows.service_requests[0], { status: S.Aborted, stood_down_reason: 'Area too hot' }); };
        await expect(updateRequestStatus(REQ, S.Aborted, ACTOR, undefined, undefined, undefined, ORG, 'Ship lost a thruster')).resolves.toBe(false);
        expect(histories()).toEqual([
            { request_id: REQ, status: S.Aborted, updated_by: ACTOR, note: 'Ship lost a thruster', client_visible: false },
        ]);
        expect(h.state.rows.service_requests[0].stood_down_reason).toBe('Area too hot');
        seed({ clientId: CLIENT });
        h.state.onStatusWrite = () => { Object.assign(h.state.rows.service_requests[0], { status: S.Aborted, stood_down_reason: 'Area too hot' }); };
        await expect(updateRequestStatus(REQ, S.Aborted, ACTOR, undefined, undefined, undefined, ORG, 'Area too hot')).resolves.toBe(false);
        expect(histories()).toEqual([]);
    });

    it('a loser that carried no words writes nothing', async () => {
        seed({ clientId: CLIENT });
        h.state.rows.service_requests[0].status = S.Submitted;
        h.state.onStatusWrite = () => { h.state.rows.service_requests[0].status = S.Triaged; };
        await expect(updateRequestStatus(REQ, S.Triaged, ACTOR, '   ', undefined, undefined, ORG)).resolves.toBe(false);
        expect(histories()).toEqual([]);
    });
});
