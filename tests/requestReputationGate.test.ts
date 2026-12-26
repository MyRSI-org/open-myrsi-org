import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Reputation floor on request creation — now an actual server boundary
// =============================================================================
// The `reputation <= 10` restriction lived ONLY in CreateRequestModal.tsx and
// DashboardView.tsx, so it was never a boundary: anyone reaching the RPC walked
// straight past it, and the "drop their rep to zero" workflow orgs were using as
// an informal ban did nothing to a determined caller.
//
// The subtle half is WHO gets gated. On the normal path the caller is the client.
// On the ad-hoc path a member raises the request FOR someone else, so gating the
// actor would check the wrong person entirely — and would let a low-standing
// client get a request filed just by asking a member to do it.

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        inserted: [] as Array<{ table: string; payload: Record<string, unknown> }>,
    };
    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'insert' = 'select';
        let payload: Record<string, unknown> = {};
        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([c, v]) => (v === null ? r[c] == null : String(r[c]).toLowerCase() === String(v).toLowerCase())));
        const settle = () => {
            if (verb === 'insert') { state.inserted.push({ table, payload }); return [{ id: 'SR-1', ...payload }]; }
            return matched();
        };
        const builder: Record<string, unknown> = {
            select: () => builder,
            insert: (p: Record<string, unknown>) => { verb = 'insert'; payload = p; return builder; },
            update: () => builder,
            delete: () => builder,
            eq: (c: string, v: unknown) => { preds.push([c, v]); return builder; },
            ilike: (c: string, v: unknown) => { preds.push([c, String(v)]); return builder; },
            in: () => builder,
            is: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (res: (v: unknown) => unknown) =>
                Promise.resolve({ data: settle(), error: null, count: matched().length }).then(res),
        };
        return builder;
    }
    return { state, supabase: { from: (t: string) => makeBuilder(t) } };
});

// The short hold (a client's one filing, a score's one mover) is this suite's: tests/oneOpenRequest.test.ts drives the rule.
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: vi.fn(),
    // The floor is a CLIENT rule, keyed on the Client ROLE ID (1 here).
    // tests/reputationRequestBothEnds.test.ts owns the member and unknown-role cases.
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
}));
// requests.ts imports `notify` (the dispatchMembers fan-out) alongside
// createNotification — a factory that lists only one throws on the other.
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined), memberByRsiHandle: async (...a: unknown[]) => (await vi.importActual<typeof import('../lib/db/users')>('../lib/db/users.js')).memberByRsiHandle(...(a as [string, string, string])) }));
// Both create paths take the ONE duty reading at filing. This stub knows neither
// `settings` nor `duty_shifts`, so the real reading would fail open to "nobody on
// duty"; a mocked reading keeps this file about the reputation floor only
// (tests/requestQueued.test.ts owns the queued branch).
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 2 }) }));

const ORG = 'org-1';
const { createServiceRequest, createAdHocServiceRequest } = await import('../lib/db/requests');

/** Did a service_requests row actually get written? */
const wroteRequest = () => h.state.inserted.some(i => i.table === 'service_requests');

beforeEach(() => {
    h.state.inserted = [];
    h.state.rows = {
        service_types: [{ id: 901, organization_id: ORG, name: 'Medical', is_active: true }, { id: 902, organization_id: ORG, name: 'Rescue', is_active: true }],
        users: [
            { id: 1, organization_id: ORG, role_id: 1, reputation: 50, rsi_handle: 'goodstanding' },
            { id: 2, organization_id: ORG, role_id: 1, reputation: 10, rsi_handle: 'atfloor' },
            { id: 3, organization_id: ORG, role_id: 1, reputation: 0, rsi_handle: 'zeroed' },
            { id: 9, organization_id: ORG, role_id: 3, reputation: 80, rsi_handle: 'dispatcher' },
        ],
        service_requests: [],
    };
});

const req = { serviceType: 'Medical', location: 'Port Olisar', description: 'help', urgency: 'Medium' };

describe('createServiceRequest — the caller IS the client', () => {
    it('allows a client in good standing', async () => {
        await createServiceRequest(req as never, 1, ORG, 'client_home');
        expect(wroteRequest()).toBe(true);
    });

    it('refuses a client at the floor, and writes nothing', async () => {
        await expect(createServiceRequest(req as never, 2, ORG, 'client_home')).rejects.toThrow(/reputation with this org is too low/i);
        expect(wroteRequest()).toBe(false);
    });

    // The same rule and the same sentence as the request form (lib/reputation.ts), and one audited denial. One over the
    // floor is the form's first allowed score, and the server's.
    it('the refusal is the sentence the form shows, as one audited denial; one over the floor is allowed', async () => {
        const { SecurityDenial } = await import('../lib/errors');
        const { REQUEST_LOCK_WORDS, REQUEST_LOCK_FLOOR } = await import('../lib/reputation');
        let refusal: unknown = null;
        try { await createServiceRequest(req as never, 2, ORG, 'client_home'); } catch (e) { refusal = e; }
        expect(refusal).toBeInstanceOf(SecurityDenial);
        expect((refusal as InstanceType<typeof SecurityDenial>).message).toBe(REQUEST_LOCK_WORDS);
        expect((refusal as InstanceType<typeof SecurityDenial>).auditEvent).toBe('authz.reputation_floor.denied');
        expect((refusal as InstanceType<typeof SecurityDenial>).auditFields).toEqual({ organizationId: ORG, clientId: 2 });
        expect(wroteRequest()).toBe(false);
        h.state.rows.users.find((u) => u.id === 2)!.reputation = REQUEST_LOCK_FLOOR + 1;
        await createServiceRequest(req as never, 2, ORG, 'client_home');
        expect(wroteRequest()).toBe(true);
    });

    // The exact workflow orgs were using as an informal ban. It now actually holds.
    it('refuses a client whose reputation was zeroed', async () => {
        await expect(createServiceRequest(req as never, 3, ORG, 'client_home')).rejects.toThrow(/reputation with this org is too low/i);
        expect(wroteRequest()).toBe(false);
    });

    // Fail closed: an unresolvable client is not one we can clear.
    it('refuses when the client row cannot be resolved in this org', async () => {
        await expect(createServiceRequest(req as never, 404, ORG, 'client_home')).rejects.toThrow(/not found in this organization/i);
        expect(wroteRequest()).toBe(false);
    });

    it('is org-scoped — a same-id user in another tenant does not clear the gate', async () => {
        h.state.rows.users = [{ id: 3, organization_id: 'other-org', reputation: 90, rsi_handle: 'zeroed' }];
        await expect(createServiceRequest(req as never, 3, ORG, 'client_home')).rejects.toThrow(/not found in this organization/i);
        expect(wroteRequest()).toBe(false);
    });
});

describe('createAdHocServiceRequest — the gate targets the CLIENT, not the actor', () => {
    const adhoc = (handle: string) => ({ ...req, unregisteredClientRsiHandle: handle }) as never;

    it('refuses when the resolved client is at the floor, even though the ACTOR is in good standing', async () => {
        // Actor 9 has reputation 80. Gating the actor would wave this through.
        await expect(createAdHocServiceRequest(adhoc('atfloor'), 9, ORG)).rejects.toThrow(/reputation with this org is too low/i);
        expect(wroteRequest()).toBe(false);
    });

    it('allows a resolved client in good standing', async () => {
        await createAdHocServiceRequest(adhoc('goodstanding'), 9, ORG);
        expect(wroteRequest()).toBe(true);
    });

    // The whole point of the ad-hoc path: a walk-in with no account. No user row
    // means no reputation to weigh, so it stays allowed exactly as before.
    it('still allows an UNREGISTERED handle that resolves to no user row', async () => {
        await createAdHocServiceRequest(adhoc('never-seen-before'), 9, ORG);
        expect(wroteRequest()).toBe(true);
    });

    // Inverted: a low-standing MEMBER must not be able to file for a good client
    // and have it blocked, nor the reverse. The subject is always the client.
    it('does not gate on the actor when the client is fine', async () => {
        // Actor 3 is zeroed; client 1 is in good standing.
        await createAdHocServiceRequest(adhoc('goodstanding'), 3, ORG);
        expect(wroteRequest()).toBe(true);
    });
});
