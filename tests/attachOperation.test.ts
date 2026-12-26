import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// attachOperation — a request ATTACHES to an operation, never becomes one
// =============================================================================
// `operation_id` is a client-supplied FK value the dispatcher does not force, so it
// is asserted in-org BEFORE it is persisted. The assert is a STRICT host-org read —
// deliberately not `verifyOperationAccess`, which admits accepted allies of a joint
// operation: an accepted ally seeded below still gets a SecurityDenial, because a
// request linked to an op whose host cannot read the request is a link across the
// tenant boundary. `null` detaches. Nothing here touches the clock.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        writes: [] as Array<{ table: string; payload: Record<string, unknown>; preds: Array<[string, unknown]> }>,
        reads: [] as string[],
    };
    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | null = null;
        let payload: Record<string, unknown> = {};
        let countMode = false;
        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]) === String(val))));
        const settle = () => {
            if (verb === 'select') state.reads.push(table);
            const rows = matched();
            if (verb === 'update') {
                if (rows.length) state.writes.push({ table, payload, preds: [...preds] });
                for (const r of rows) Object.assign(r, payload);
            }
            return rows;
        };
        const builder: Record<string, unknown> = {
            select: (_c?: unknown, opts?: { head?: boolean }) => { verb = verb ?? 'select'; if (opts?.head) countMode = true; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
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
    return { state, supabase: { from: (t: string) => makeBuilder(t) }, broadcast: vi.fn() };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: h.broadcast,
}));
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

import { SecurityDenial } from '../lib/errors';

const { attachOperation } = await import('../lib/db/requests');

const ORG = 'org-1';
const OTHER = 'org-2';
const REQ = 'SR-LINK01';
const OWN_OP = '11111111-1111-4111-8111-111111111111';
const FOREIGN_OP = '22222222-2222-4222-8222-222222222222';
const JOINT_OP = '33333333-3333-4333-8333-333333333333';
// The dispatcher's member, who may see OWN_OP (operations:view, no clearance or marker on it).
const ACTOR = { id: 7, organizationId: ORG, permissions: ['operations:view'], clearanceLevel: { level: 0 }, limitingMarkers: [] };

beforeEach(() => {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, operation_id: null, created_at: '2026-09-20T10:00:00.000Z', accepted_at: null }],
        operations: [
            { id: OWN_OP, organization_id: ORG, is_joint: false },
            { id: FOREIGN_OP, organization_id: OTHER, is_joint: false },
            // A joint op hosted by the OTHER org on which THIS org is an ACCEPTED ally —
            // exactly what verifyOperationAccess would wave through.
            { id: JOINT_OP, organization_id: OTHER, is_joint: true },
        ],
        operation_allied_orgs: [{ operation_id: JOINT_OP, allied_org_id: ORG, accepted: true }],
    };
    h.state.writes = [];
    h.state.reads = [];
    h.broadcast.mockClear();
});

const linkWrites = () => h.state.writes.filter(w => w.table === 'service_requests');
const linkOf = () => h.state.rows.service_requests[0].operation_id;

async function denialOf(p: Promise<unknown>): Promise<SecurityDenial> {
    const err = await p.then(() => null, (e: unknown) => e);
    expect(err, 'expected a rejection').toBeInstanceOf(SecurityDenial);
    return err as SecurityDenial;
}

describe('attachOperation — fail-closed opener', () => {
    it('throws on a missing organizationId before any read', async () => {
        await expect(attachOperation(REQ, OWN_OP)).rejects.toThrow(/attachOperation: organizationId is required/);
        expect(h.state.reads).toEqual([]);
        expect(h.state.writes).toEqual([]);
    });

    it.each([undefined, '', 42, {}])('refuses a non-id operationId (%j) — only an id or null', async (bad) => {
        await expect(attachOperation(REQ, bad as unknown as string, ORG)).rejects.toThrow(/must be an id or null/);
        expect(h.state.writes).toEqual([]);
    });
});

describe('the request must be in the caller\'s org', () => {
    it('denies a foreign request as cross-org before the operation is even looked at', async () => {
        h.state.rows.service_requests[0].organization_id = OTHER;
        const err = await denialOf(attachOperation(REQ, OWN_OP, ORG));
        expect(err.auditEvent).toBe('authz.cross_org.denied');
        expect(h.state.reads).not.toContain('operations');
        expect(h.state.writes).toEqual([]);
        expect(h.broadcast).not.toHaveBeenCalled();
    });
});

describe('BOLA on the client-supplied operation id', () => {
    it('an operation in another org is a SecurityDenial before any write', async () => {
        const err = await denialOf(attachOperation(REQ, FOREIGN_OP, ORG));
        expect(err.auditEvent).toBe('authz.cross_org.denied');
        expect(err.auditFields).toEqual({ organizationId: ORG, requestId: REQ, operationId: FOREIGN_OP });
        expect(h.state.writes).toEqual([]);
        expect(linkOf()).toBeNull();
        expect(h.broadcast).not.toHaveBeenCalled();
    });

    // The whole point of not using verifyOperationAccess.
    it('a joint operation this org is an ACCEPTED ally on is refused all the same', async () => {
        const err = await denialOf(attachOperation(REQ, JOINT_OP, ORG));
        expect(err.auditEvent).toBe('authz.cross_org.denied');
        expect(h.state.reads).not.toContain('operation_allied_orgs');
        expect(h.state.writes).toEqual([]);
        expect(linkOf()).toBeNull();
    });

    it('an unknown operation id is refused the same way', async () => {
        const err = await denialOf(attachOperation(REQ, '44444444-4444-4444-8444-444444444444', ORG));
        expect(err.auditEvent).toBe('authz.cross_org.denied');
        expect(h.state.writes).toEqual([]);
    });
});

describe('the link', () => {
    it('attaches an in-org operation with an org-scoped UPDATE and signals the change', async () => {
        await attachOperation(REQ, OWN_OP, ORG, ACTOR);
        expect(linkWrites()).toHaveLength(1);
        const write = linkWrites()[0];
        expect(write.payload).toEqual({ operation_id: OWN_OP });
        expect(write.preds).toContainEqual(['organization_id', ORG]);
        expect(write.preds).toContainEqual(['id', REQ]);
        expect(linkOf()).toBe(OWN_OP);
        expect(h.broadcast).toHaveBeenCalledWith(ORG, 'request_update', { requestId: REQ });
    });

    it('null detaches a link the actor may see, the write held to the link that was judged', async () => {
        h.state.rows.service_requests[0].operation_id = OWN_OP;
        await attachOperation(REQ, null, ORG, ACTOR);
        expect(linkWrites()[0].payload).toEqual({ operation_id: null });
        expect(linkWrites()[0].preds).toContainEqual(['operation_id', OWN_OP]);
        expect(linkOf()).toBeNull();
    });

    // The link already there is cleared or replaced only by an actor who may see its operation.
    it('no actor, or one without operations:view, clears or replaces no link', async () => {
        h.state.rows.service_requests[0].operation_id = OWN_OP;
        await expect(attachOperation(REQ, null, ORG)).rejects.toThrow('Request not found or access denied.');
        await expect(attachOperation(REQ, null, ORG, { ...ACTOR, permissions: [] })).rejects.toThrow('Request not found or access denied.');
        expect(linkWrites()).toEqual([]);
        expect(linkOf()).toBe(OWN_OP);
    });

    it('a link written by someone else after it was judged is never replaced: nothing changes, said in words', async () => {
        // A colleague links another operation while this attach reads the operation it names (after the link was judged).
        const ops = h.state.rows.operations;
        Object.defineProperty(h.state.rows, 'operations', {
            configurable: true,
            get: () => { h.state.rows.service_requests[0].operation_id = '55555555-5555-4555-8555-555555555555'; return ops; },
        });
        await expect(attachOperation(REQ, OWN_OP, ORG, ACTOR)).rejects.toThrow('The request changed while it was being linked');
        expect(linkWrites()).toEqual([]);
        expect(linkOf()).toBe('55555555-5555-4555-8555-555555555555');
    });

    // Attaching never restarts the pickup clock — the write carries the link only.
    it('writes the link and nothing else', async () => {
        await attachOperation(REQ, OWN_OP, ORG, ACTOR);
        expect(Object.keys(linkWrites()[0].payload)).toEqual(['operation_id']);
        expect(h.state.rows.service_requests[0].created_at).toBe('2026-09-20T10:00:00.000Z');
    });

    // An actor who cannot open operations links none (tests/requestOpLinkWithheld.test.ts holds the hidden kinds).
    it('no actor, or one without operations:view, links nothing', async () => {
        await expect(attachOperation(REQ, OWN_OP, ORG)).rejects.toThrow('Operation not found in this organization.');
        await expect(attachOperation(REQ, OWN_OP, ORG, { ...ACTOR, permissions: [] })).rejects.toThrow('Operation not found in this organization.');
        expect(linkWrites()).toEqual([]);
    });
});
