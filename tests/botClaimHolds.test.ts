import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ServiceRequestStatus } from '../types';

// =============================================================================
// A second press of Claim: memberHoldsOpenRequest, the look lib/commsBot/commands.ts takes when an accept refuses, on rows in memory that its filters decide, and against the real
// acceptRequest, whose refusals are what it answers for. tests/botCommands.test.ts holds what the member reads and the audit record.
//
// Mutation-proved: the org filter, the request filter and the member filter dropped; the closed check dropped; either read's failure swallowed.
// =============================================================================

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        failRead: null as string | null,
        // The unique index on (request_id, user_id), which a second insert meets in the database.
        uniqueResponders: false,
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | null = null;
        let payload: Record<string, unknown> = {};
        let insertError: unknown = null;
        const matched = () => (state.rows[table] || []).filter((r) => preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]) === String(val))));
        const settle = () => {
            const rows = matched();
            if (verb === 'update') for (const r of rows) Object.assign(r, payload);
            return verb === 'select' || verb === 'update' ? rows : null;
        };
        const one = async () => (state.failRead === table ? { data: null, error: { code: 'XX000' } } : { data: settle()?.[0] ?? null, error: null });
        const builder: Record<string, unknown> = {
            select: () => { verb = verb ?? 'select'; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            insert: (row: Record<string, unknown>) => {
                verb = 'select';
                const list = (state.rows[table] = state.rows[table] || []);
                if (state.uniqueResponders && table === 'request_responders' && list.some((r) => r.request_id === row.request_id && r.user_id === row.user_id)) insertError = { code: '23505' };
                else list.push(row);
                return builder;
            },
            // acceptRequest's responder write: ignoreDuplicates on the same key, so a row already there is a no-op.
            upsert: (row: Record<string, unknown>) => {
                verb = 'select';
                const list = (state.rows[table] = state.rows[table] || []);
                if (!(table === 'request_responders' && list.some((r) => r.request_id === row.request_id && r.user_id === row.user_id))) list.push(row);
                return builder;
            },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            single: one,
            maybeSingle: one,
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve({ data: settle(), error: insertError, count: matched().length }).then(res, rej),
        };
        return builder;
    }
    return { state, supabase: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    // Real behaviour: the rethrown Error carries only the caller's message.
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    broadcastToOrg: vi.fn(),
}));
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

const { acceptRequest, memberHoldsOpenRequest } = await import('../lib/db/requests');
const { TERMINAL_REQUEST_STATUSES } = await import('../lib/requestStates');

const ORG = 'org-1';
const REQ = 'req-1';

function seed(status: string = 'Submitted', organizationId: string = ORG, responders: Array<Record<string, unknown>> = []) {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: organizationId, status, lead_responder_id: null }],
        users: [{ id: 7, organization_id: ORG }, { id: 8, organization_id: ORG }],
        request_responders: responders,
    };
    h.state.failRead = null;
    h.state.uniqueResponders = false;
}

beforeEach(() => seed());

describe('against the real acceptRequest', () => {
    it('the same member, the first landed: the ladder refuses the second, and the look says they hold it', async () => {
        await acceptRequest(REQ, 7, 7, ORG);
        await expect(acceptRequest(REQ, 7, 7, ORG)).rejects.toThrow('Someone has already taken this request.');
        await expect(memberHoldsOpenRequest(ORG, REQ, 7)).resolves.toBe(true);
    });

    it('the same member, both past the status read: the status write lands one, and the look says they hold it', async () => {
        h.state.uniqueResponders = true;
        const said = await Promise.all([acceptRequest(REQ, 7, 7, ORG).then(() => 'ok', (e: Error) => e.message), acceptRequest(REQ, 7, 7, ORG).then(() => 'ok', (e: Error) => e.message)]);
        // The compare-and-set comes before the responder row, so the second press is refused there and writes nothing.
        expect([...said].sort()).toEqual(['Someone has already taken this request.', 'ok']);
        expect(h.state.rows.request_responders).toHaveLength(1);
        await expect(memberHoldsOpenRequest(ORG, REQ, 7)).resolves.toBe(true);
    });

    it('someone else holds it: the accept refuses, and the look says they do not', async () => {
        await acceptRequest(REQ, 7, 7, ORG);
        await expect(acceptRequest(REQ, 8, 8, ORG)).rejects.toThrow('Someone has already taken this request.');
        await expect(memberHoldsOpenRequest(ORG, REQ, 8)).resolves.toBe(false);
    });
});

describe('the look', () => {
    const ON_THE_ROW = [{ request_id: REQ, user_id: 7 }];

    for (const status of [ServiceRequestStatus.Accepted, ServiceRequestStatus.InProgress]) {
        it(`on the row, ${status}: holds it`, async () => {
            seed(status, ORG, ON_THE_ROW);
            await expect(memberHoldsOpenRequest(ORG, REQ, 7)).resolves.toBe(true);
        });
    }

    for (const status of TERMINAL_REQUEST_STATUSES) {
        it(`on the row, closed as ${status}: an old button is not a claim`, async () => {
            seed(status, ORG, ON_THE_ROW);
            await expect(memberHoldsOpenRequest(ORG, REQ, 7)).resolves.toBe(false);
        });
    }

    it('another org\'s request, with the caller on its row: no', async () => {
        seed('Accepted', 'org-2', ON_THE_ROW);
        await expect(memberHoldsOpenRequest(ORG, REQ, 7)).resolves.toBe(false);
    });

    it('no such request, with a stray row: no', async () => {
        seed('Accepted', ORG, [{ request_id: 'req-gone', user_id: 7 }]);
        await expect(memberHoldsOpenRequest(ORG, 'req-gone', 7)).resolves.toBe(false);
    });

    it('the caller on another request, someone else on this one: no', async () => {
        seed('Accepted', ORG, [{ request_id: 'req-2', user_id: 7 }, { request_id: REQ, user_id: 8 }]);
        await expect(memberHoldsOpenRequest(ORG, REQ, 7)).resolves.toBe(false);
    });

    for (const table of ['service_requests', 'request_responders']) {
        it(`a failed read of ${table} throws, and never answers yes or no`, async () => {
            seed('Accepted', ORG, ON_THE_ROW);
            h.state.failRead = table;
            await expect(memberHoldsOpenRequest(ORG, REQ, 7)).rejects.toThrow();
        });
    }

    it('no org fails closed', async () => {
        await expect(memberHoldsOpenRequest('', REQ, 7)).rejects.toThrow('organizationId is required');
    });
});
