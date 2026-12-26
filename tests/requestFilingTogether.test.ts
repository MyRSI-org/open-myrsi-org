import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// =============================================================================
// Filing a request asks its four reads together
// =============================================================================
// createServiceRequest read the reputation floor, the request already open, the duty reading and the partner mark one after
// another. They start together now and are judged in the same order: the floor, then the open request, then the reading's own
// failure (the stamp never fails). Nothing is written until all four have answered, and a read whose answer nobody waits for
// any more (the refusal left first) never rejects unheard.

const h = vi.hoisted(() => {
    const held = <T,>() => {
        let settle!: (v: T) => void;
        let fail!: (e: Error) => void;
        const promise = new Promise<T>((res, rej) => { settle = res; fail = rej; });
        return { promise, settle, fail };
    };
    const state = {
        held,
        started: [] as string[],
        inserted: [] as string[],
        insertedRow: null as Record<string, unknown> | null,
        floor: held<{ data: unknown; error: unknown }>(),
        active: held<{ count: number | null; error: unknown }>(),
        reading: held<{ mode: string; onDutyCount: number }>(),
        stamp: held<{ partner_org_id: string; partner_stamped_at: string } | null>(),
    };
    const from = (table: string) => {
        let verb: 'select' | 'insert' = 'select';
        let payload: Record<string, unknown> = {};
        const answer = async () => {
            if (verb === 'insert') {
                state.inserted.push(table);
                if (table === 'service_requests') state.insertedRow = payload;
                return { data: { id: 'SR-NEW', status: 'Submitted', ...payload }, error: null };
            }
            state.started.push(table);
            if (table === 'users') return state.floor.promise;
            if (table === 'service_requests') return state.active.promise;
            // The service type is one of ours and offered (the fifth read, judged after the open request).
            if (table === 'service_types') return { data: [{ is_active: true }], error: null };
            return { data: [], error: null };
        };
        const builder: Record<string, unknown> = {
            select: () => builder, eq: () => builder, in: () => builder, is: () => builder, order: () => builder, limit: () => builder,
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            single: () => answer(),
            maybeSingle: () => answer(),
            then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => answer().then(res, rej),
        };
        return builder;
    };
    return { state, supabase: { from } };
});

// The short hold (a client's one filing, a score's one mover) is this suite's: tests/oneOpenRequest.test.ts drives the rule.
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    broadcastToOrg: vi.fn(),
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
}));
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn(async () => undefined),
    notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })),
    resolveNotifications: vi.fn(async () => 0),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn(async () => undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn(async () => undefined) }));
vi.mock('../lib/db/duty.js', () => ({
    getDutyReading: vi.fn(() => { h.state.started.push('duty'); return h.state.reading.promise; }),
    readDutySettings: vi.fn(),
}));
vi.mock('../lib/db/alliances/priority.js', () => ({
    partnerStampAtFiling: vi.fn(() => { h.state.started.push('stamp'); return h.state.stamp.promise; }),
}));

const { createServiceRequest } = await import('../lib/db/requests');

const ORG = 'org-1';
const CLIENT = 42;
const req = { serviceType: 'Medical', location: 'Port Olisar', description: 'help', urgency: 'Medium' } as never;
const file = () => createServiceRequest(req, CLIENT, ORG, 'client_home');
const turns = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => { setImmediate(r); }); };

const goodFloor = { data: { reputation: 60, role_id: 1 }, error: null };
const lowFloor = { data: { reputation: 5, role_id: 1 }, error: null };
const unhandled: unknown[] = [];
const onUnhandled = (e: unknown) => { unhandled.push(e); };

beforeEach(() => {
    h.state.started = [];
    h.state.inserted = [];
    h.state.insertedRow = null;
    h.state.floor = h.state.held();
    h.state.active = h.state.held();
    h.state.reading = h.state.held();
    h.state.stamp = h.state.held();
    unhandled.length = 0;
    process.on('unhandledRejection', onUnhandled);
});
afterEach(() => { process.off('unhandledRejection', onUnhandled); });

describe('the four reads', () => {
    it('are all asked before any has answered', async () => {
        const filing = file();
        await turns();
        expect([...h.state.started].sort()).toEqual(['duty', 'service_requests', 'service_types', 'stamp', 'users']);
        h.state.floor.settle(goodFloor);
        h.state.active.settle({ count: 0, error: null });
        h.state.reading.settle({ mode: 'availability', onDutyCount: 1 });
        h.state.stamp.settle(null);
        await expect(filing).resolves.toMatchObject({ status: 'Submitted' });
    });

    it('have all answered before anything is written, and what they said is what is written', async () => {
        const filing = file();
        const steps: Array<() => void> = [
            () => h.state.floor.settle(goodFloor),
            () => h.state.active.settle({ count: 0, error: null }),
            () => h.state.reading.settle({ mode: 'off', onDutyCount: 0 }),
        ];
        for (const step of steps) { step(); await turns(); expect(h.state.inserted).toEqual([]); }
        h.state.stamp.settle({ partner_org_id: 'org-2', partner_stamped_at: 'then' });
        await filing;
        expect(h.state.inserted).toEqual(['service_requests', 'status_history']);
        expect(h.state.insertedRow).toMatchObject({ queued_reason: 'duty_off', partner_org_id: 'org-2', client_id: CLIENT, organization_id: ORG });
    });
});

describe('the refusals keep their order', () => {
    it('the floor speaks first, whatever answered before it, and leaves at once', async () => {
        const refused = expect(file()).rejects.toThrow(/too low/);
        h.state.active.settle({ count: 1, error: null });
        h.state.reading.fail(new Error('the duty reading failed'));
        await turns();
        h.state.floor.settle(lowFloor);
        await refused; // the stamp has still not answered
        expect(h.state.inserted).toEqual([]);
    });

    it('a floor that cannot be read is its own failure, not the next one', async () => {
        const refused = expect(file()).rejects.toThrow('Failed to verify client reputation');
        h.state.active.settle({ count: 1, error: null });
        h.state.floor.settle({ data: null, error: { code: 'XX000' } });
        await refused;
    });

    it('then the request already open, before a reading that failed', async () => {
        const refused = expect(file()).rejects.toThrow(/already have an active service request/);
        h.state.reading.fail(new Error('the duty reading failed'));
        h.state.floor.settle(goodFloor);
        await turns();
        h.state.active.settle({ count: 1, error: null });
        await refused;
        expect(h.state.inserted).toEqual([]);
    });

    it("then the reading's own failure", async () => {
        const refused = expect(file()).rejects.toThrow('the duty reading failed');
        h.state.floor.settle(goodFloor);
        h.state.active.settle({ count: 0, error: null });
        h.state.stamp.settle(null);
        h.state.reading.fail(new Error('the duty reading failed'));
        await refused;
        expect(h.state.inserted).toEqual([]);
    });

    it('a read that fails after the refusal has left is heard by nobody and crashes nothing', async () => {
        const refused = expect(file()).rejects.toThrow(/too low/);
        h.state.floor.settle(lowFloor);
        await refused;
        h.state.active.fail(new Error('late'));
        h.state.reading.fail(new Error('late'));
        h.state.stamp.fail(new Error('late'));
        await turns();
        expect(unhandled).toEqual([]);
    });
});
