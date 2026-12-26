import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// =============================================================================
// createServiceRequest / createAdHocServiceRequest now take the ONE duty reading at
// filing and store WHY a row is queued (`queued_reason`), which door it came through
// (`door`), a client-visible filing row, and an ACTION notice to staff (triage is owed
// work) that excludes the actor. QUEUED is a facet of FILED: the status stays
// Submitted — every surface derives the word from the row (lib/requestStates.ts).
//
// The reading is mocked (this stub knows neither `settings` nor `duty_shifts`); what is
// proved is the mapping from reading → stored reason, and that every other field of the
// filing is unchanged by the queued branch.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        inserted: [] as Array<{ table: string; payload: Record<string, unknown> }>,
        reading: { mode: 'availability', onDutyCount: 1 } as { mode: 'off' | 'availability'; onDutyCount: number },
        readingCalls: [] as string[],
    };
    type Pred = { op: 'eq' | 'in'; col: string; val: unknown };
    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let verb: 'select' | 'insert' = 'select';
        let payload: Record<string, unknown> = {};
        let countMode = false;
        const matched = () => (state.rows[table] || []).filter(r => preds.every(p =>
            p.op === 'eq'
                ? String(r[p.col]).toLowerCase() === String(p.val).toLowerCase()
                : (p.val as unknown[]).map(String).includes(String(r[p.col]))));
        const settle = () => {
            if (verb === 'insert') { state.inserted.push({ table, payload }); return [{ id: 'SR-NEW', ...payload }]; }
            return matched();
        };
        const builder: Record<string, unknown> = {
            select: (_c?: unknown, opts?: { head?: boolean }) => { if (opts?.head) countMode = true; return builder; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return builder; },
            ilike: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val: String(val) }); return builder; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return builder; },
            is: () => builder,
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
        staffPush: vi.fn(async () => undefined),
    };
});

// The short hold (a client's one filing, a score's one mover) is this suite's: tests/oneOpenRequest.test.ts drives the rule.
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: vi.fn(),
    // The floor asks the Client ROLE ID (CLIENT below is on it).
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
}));
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: h.staffPush }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined), memberByRsiHandle: async (...a: unknown[]) => (await vi.importActual<typeof import('../lib/db/users')>('../lib/db/users.js')).memberByRsiHandle(...(a as [string, string, string])) }));
// THE reading (lib/db/duty.ts getDutyReading) — recorded so the call itself is proved.
vi.mock('../lib/db/duty.js', () => ({
    getDutyReading: vi.fn(async (organizationId: string) => { h.state.readingCalls.push(organizationId); return h.state.reading; }),
}));

import { ServiceRequestStatus as S } from '../types';
import type { PushPayload } from '../lib/push';

const { createServiceRequest, createAdHocServiceRequest } = await import('../lib/db/requests');

const ORG = 'org-1';
const CLIENT = 42;
const MEMBER = 9;
const req = { serviceType: 'Medical', location: 'Port Olisar', description: 'help', urgency: 'Medium' } as never;

beforeEach(() => {
    h.state.inserted = [];
    h.state.readingCalls = [];
    h.state.reading = { mode: 'availability', onDutyCount: 1 };
    h.staffPush.mockClear();
    h.state.rows = {
        service_types: [{ id: 901, organization_id: ORG, name: 'Medical', is_active: true }, { id: 902, organization_id: ORG, name: 'Rescue', is_active: true }],
        users: [
            { id: CLIENT, organization_id: ORG, role_id: 1, reputation: 60, rsi_handle: 'the_client' },
            { id: MEMBER, organization_id: ORG, role_id: 2, reputation: 80, rsi_handle: 'the_member' },
        ],
        service_requests: [],
    };
});

const requestRow = () => h.state.inserted.find(i => i.table === 'service_requests')?.payload;
const historyRow = () => h.state.inserted.find(i => i.table === 'status_history')?.payload;

describe('the queued reason follows the ONE duty reading', () => {
    it.each([
        ['duty off', { mode: 'off', onDutyCount: 0 }, 'duty_off'],
        ['nobody on duty', { mode: 'availability', onDutyCount: 0 }, 'no_units'],
        ['one crew on duty', { mode: 'availability', onDutyCount: 1 }, null],
        ['seven crews on duty', { mode: 'availability', onDutyCount: 7 }, null],
    ] as Array<[string, typeof h.state.reading, string | null]>)('%s ⇒ queued_reason %s, status stays Submitted', async (_label, reading, expected) => {
        h.state.reading = reading;
        await createServiceRequest(req, CLIENT, ORG, 'client_home');
        expect(requestRow()?.queued_reason).toBe(expected);
        expect(requestRow()?.status).toBe(S.Submitted);
    });

    // A reading that FAILED is not a reading of nobody: the reason is stored on the row as
    // the org's fault ("no units were on duty when this arrived"), so it is written only
    // from something the app observed. getDutyReading marks a failed read `unknown`.
    it('a failed reading (unknown) queues nothing — the row is FILED with no reason, never an invented fact', async () => {
        h.state.reading = { mode: 'availability', onDutyCount: 0, unknown: true } as typeof h.state.reading;
        await createServiceRequest(req, CLIENT, ORG, 'client_home');
        expect(requestRow()?.queued_reason).toBeNull();
        expect(requestRow()?.status).toBe(S.Submitted);
        h.state.reading = { mode: 'off', onDutyCount: 0, unknown: true } as typeof h.state.reading;
        await createServiceRequest(req, CLIENT, ORG, 'client_home');
        expect(requestRow()?.queued_reason).toBeNull();
    });

    // An org with duty off always counts zero; the reason names the org's choice, not a
    // missing crew — the two warnings read differently.
    it('duty off beats the count: off with a nonsense count is still duty_off', async () => {
        h.state.reading = { mode: 'off', onDutyCount: 3 };
        await createServiceRequest(req, CLIENT, ORG, 'client_home');
        expect(requestRow()?.queued_reason).toBe('duty_off');
    });

    it('reads THIS org, once, before the row is written', async () => {
        await createServiceRequest(req, CLIENT, ORG, 'client_home');
        expect(h.state.readingCalls).toEqual([ORG]);
    });

    it('the ad-hoc door is queued by the same reading', async () => {
        h.state.reading = { mode: 'availability', onDutyCount: 0 };
        await createAdHocServiceRequest({ ...(req as object), unregisteredClientRsiHandle: 'walk_in' } as never, MEMBER, ORG);
        expect(requestRow()?.queued_reason).toBe('no_units');
        expect(h.state.readingCalls).toEqual([ORG]);
    });
});

describe('the door is stored on the record', () => {
    it.each(['client_home', 'public_page', 'directory', 'logged_by_member'] as const)('records %s', async (door) => {
        await createServiceRequest(req, CLIENT, ORG, door);
        expect(requestRow()?.door).toBe(door);
    });

    it('the ad-hoc path defaults to logged_by_member', async () => {
        await createAdHocServiceRequest({ ...(req as object), unregisteredClientRsiHandle: 'walk_in' } as never, MEMBER, ORG);
        expect(requestRow()?.door).toBe('logged_by_member');
    });
});

describe('the filing row and the staff action', () => {
    it('writes one client-visible filing row with no note — the word is derived, never stored', async () => {
        h.state.reading = { mode: 'availability', onDutyCount: 0 };
        await createServiceRequest(req, CLIENT, ORG, 'client_home');
        expect(historyRow()).toEqual({ request_id: expect.any(String), status: S.Submitted, updated_by: CLIENT, note: null, client_visible: true });
    });

    it('the staff notice is an ACTION keyed to the request, excluding the client who filed it', async () => {
        const created = await createServiceRequest(req, CLIENT, ORG, 'client_home');
        expect(h.staffPush).toHaveBeenCalledTimes(1);
        const [payload, org] = h.staffPush.mock.calls[0] as unknown as [PushPayload, string];
        expect(org).toBe(ORG);
        expect(payload.notice).toEqual({
            kind: 'action', category: 'work', source: 'request', sourceId: created.id,
            link: `?view=request-detail&request=${created.id}`, excludeUserIds: [CLIENT],
        });
    });

    it('a queued filing still owes triage — the same action, the same generic body', async () => {
        h.state.reading = { mode: 'off', onDutyCount: 0 };
        await createServiceRequest(req, CLIENT, ORG, 'client_home');
        const [payload] = h.staffPush.mock.calls[0] as unknown as [PushPayload];
        expect(payload.notice?.kind).toBe('action');
        expect(payload.body).toBe('A new Medical request has come in.');
        expect(JSON.stringify(payload)).not.toContain('duty_off');
        expect(JSON.stringify(payload)).not.toContain('Port Olisar');
    });

    it('the ad-hoc action excludes the member who logged it', async () => {
        const created = await createAdHocServiceRequest({ ...(req as object), unregisteredClientRsiHandle: 'walk_in' } as never, MEMBER, ORG);
        const [payload] = h.staffPush.mock.calls[0] as unknown as [PushPayload];
        expect(payload.notice).toEqual({
            kind: 'action', category: 'work', source: 'request', sourceId: created.id,
            link: `?view=request-detail&request=${created.id}`, excludeUserIds: [MEMBER],
        });
    });

    // A queued row is an ACTIVE row: the one-active-request gate reads the shared set,
    // so a client cannot file a second request while their first waits for a crew.
    it('a queued request still counts as the client\'s one active request', async () => {
        h.state.rows.service_requests = [{ id: 'SR-WAIT', organization_id: ORG, client_id: CLIENT, status: S.Submitted, queued_reason: 'no_units' }];
        await expect(createServiceRequest(req, CLIENT, ORG, 'client_home')).rejects.toThrow(/already have an active service request/);
        expect(requestRow()).toBeUndefined();
    });

    // The reading starts beside the floor and is judged after it: tests/requestFilingTogether.test.ts.
    it('a client the floor refuses is refused whatever the reading says, and nothing is written', async () => {
        h.state.rows.users[0].reputation = 5;
        h.state.reading = { mode: 'off', onDutyCount: 0 };
        await expect(createServiceRequest(req, CLIENT, ORG, 'client_home')).rejects.toThrow(/too low/);
        expect(h.state.inserted).toEqual([]);
    });
});
