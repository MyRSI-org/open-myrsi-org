import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * Regression: the lead responder was never actually written on either accept path.
 *
 * `updateRequestStatus` takes an `updates` bag and allowlists exactly one field out
 * of it (`urgency`) as a mass-assignment guard. But `acceptRequest` and
 * `adminAcceptAndAssignRequest` both passed `{ lead_responder_id: … }` through that
 * same bag — so it was silently dropped on every accept, and the column stayed null.
 *
 * That is not cosmetic. api/services.ts grants request:add_responder /
 * request:remove_responder to whoever holds lead_responder_id, without the
 * permission ("isRequestLead"). A lead that is never persisted means that ownership
 * bypass was dead for every request accepted through those two paths.
 *
 * The fix routes the write through a dedicated org-scoped path rather than widening
 * the allowlist — lead_responder_id is privilege-bearing and the `updates` bag is
 * fed from client-supplied action payloads. These tests assert the WRITE ITSELF, so
 * they fail against the original code.
 *
 * Behaviour-true stub: it keeps rows in memory, applies the accumulated .eq()/.is()
 * predicates as a WHERE, and records every UPDATE payload that actually matched.
 */
const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        /** Every UPDATE that matched >= 1 row, in order, with its WHERE predicates. */
        writes: [] as Array<{ table: string; payload: Record<string, unknown>; preds: Array<[string, unknown]> }>,
        /** When set, an UPDATE whose payload satisfies it fails with a DB error instead of applying. */
        failUpdateWhen: null as null | ((table: string, payload: Record<string, unknown>) => boolean),
    };

    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        let verb: 'select' | 'update' | 'delete' | null = null;
        let payload: Record<string, unknown> = {};
        /** `.update().select()` answers the rows it wrote, as PostgREST does (the status writer's compare-and-set reads them). */
        let returning = false;

        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]) === String(val))));

        const settle = () => {
            const rows = matched();
            if (verb === 'update' && state.failUpdateWhen && state.failUpdateWhen(table, payload)) throw new Error('update failed');
            if (verb === 'update') {
                // Record the predicates too — the compare-and-swap on the lead
                // write is a correctness property, so a test has to see it.
                if (rows.length) state.writes.push({ table, payload, preds: [...preds] });
                for (const r of rows) Object.assign(r, payload);
            }
            return verb === 'select' || (verb === 'update' && returning) ? rows : null;
        };

        const builder: Record<string, unknown> = {
            select: () => { if (verb === 'update') returning = true; verb = verb ?? 'select'; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            delete: () => { verb = 'delete'; return builder; },
            insert: () => { verb = 'select'; return builder; },
            // An upsert writes its row (once per key): a self-accept reads its row back after claiming the lead.
            upsert: (row: Record<string, unknown>) => {
                verb = 'select';
                const rows = (state.rows[table] = state.rows[table] || []);
                if (!rows.some((r) => r.request_id === row.request_id && r.user_id === row.user_id)) rows.push({ ...row });
                return builder;
            },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()?.[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()?.[0] ?? null, error: null }),
            then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
                let out: { data: unknown; error: unknown; count: number };
                try { out = { data: settle(), error: null, count: matched().length }; }
                catch (e) { out = { data: null, error: e, count: 0 }; }
                return Promise.resolve(out).then(res, rej);
            },
        };
        return builder;
    }

    return { state, supabase: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: vi.fn(),
    // Dispatch refuses a member on the system Client role: placed here, held by nobody seeded.
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
}));
// requests.ts imports `notify` (the dispatchMembers fan-out) alongside
// createNotification — a factory that lists only one throws on the other.
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
// The create paths read the duty reading; nothing here creates, but the import
// graph pulls duty.ts in and this stub does not know duty_shifts.
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

const ORG = 'org-1';
const REQ = 'req-1';
const { acceptRequest, adminAcceptAndAssignRequest, updateRequestStatus, dispatchMembers, setLeadResponder } = await import('../lib/db/requests');

/**
 * Seed one in-org request with no lead, and the members as in-org users. The row is
 * Submitted; the old 'Pending' seed was not an enum word and would now be refused).
 */
function seed(leadResponderId: number | null = null, status: string = 'Submitted') {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, status, lead_responder_id: leadResponderId }],
        users: [{ id: 7, organization_id: ORG }, { id: 8, organization_id: ORG }, { id: 9, organization_id: ORG }],
        request_responders: [],
    };
    h.state.writes = [];
    h.state.failUpdateWhen = null;
}

/** The lead_responder_id value the service_requests table actually received. */
const leadWrites = () => h.state.writes
    .filter(w => w.table === 'service_requests' && 'lead_responder_id' in w.payload)
    .map(w => w.payload.lead_responder_id);

beforeEach(() => seed());

describe('acceptRequest — persists the lead responder', () => {
    it('actually writes lead_responder_id (the bug: it was dropped by the updates allowlist)', async () => {
        await acceptRequest(REQ, 7, 7, ORG);
        expect(leadWrites()).toEqual([7]);
        expect(h.state.rows.service_requests[0].lead_responder_id).toBe(7);
    });

    it('does not steal the lead from an existing lead responder', async () => {
        seed(8);
        await acceptRequest(REQ, 7, 7, ORG);
        expect(leadWrites()).toEqual([]);
        expect(h.state.rows.service_requests[0].lead_responder_id).toBe(8);
    });

    it('scopes the lead write to the org and to a still-null lead (no cross-org, no clobber)', async () => {
        await acceptRequest(REQ, 7, 7, ORG);
        // A foreign-org request with the same id must be untouched by any path.
        h.state.rows.service_requests.push({ id: REQ, organization_id: 'other-org', lead_responder_id: null });
        seed();
        h.state.rows.service_requests.push({ id: REQ, organization_id: 'other-org', status: 'Submitted', lead_responder_id: null });
        await acceptRequest(REQ, 7, 7, ORG);
        const foreign = h.state.rows.service_requests.find(r => r.organization_id === 'other-org');
        expect(foreign?.lead_responder_id).toBeNull();
    });
});

describe('adminAcceptAndAssignRequest — persists the named lead responder', () => {
    it('actually writes the lead the dispatcher named', async () => {
        await adminAcceptAndAssignRequest(REQ, 9, 7, 'assigned', undefined, ORG);
        expect(leadWrites()).toEqual([9]);
        expect(h.state.rows.service_requests[0].lead_responder_id).toBe(9);
    });

    // Unlike acceptRequest: an explicit designation overrides an existing lead.
    it('overrides an existing lead, because a dispatcher named this one', async () => {
        seed(8);
        await adminAcceptAndAssignRequest(REQ, 9, 7, 'reassigned', undefined, ORG);
        expect(h.state.rows.service_requests[0].lead_responder_id).toBe(9);
    });

    it('still applies urgency through the allowlisted updates bag', async () => {
        await adminAcceptAndAssignRequest(REQ, 9, 7, 'assigned', 'High' as never, ORG);
        const urgencyWrite = h.state.writes.find(w => w.table === 'service_requests' && 'urgency' in w.payload);
        expect(urgencyWrite?.payload.urgency).toBe('High');
    });

    it('refuses a cross-org lead responder', async () => {
        h.state.rows.users = [{ id: 7, organization_id: ORG }];
        await expect(adminAcceptAndAssignRequest(REQ, 99, 7, 'assigned', undefined, ORG)).rejects.toThrow();
        expect(leadWrites()).toEqual([]);
    });
});

/**
 * The lead is privilege-bearing: api/services.ts grants request:add_responder /
 * request:remove_responder to whoever holds it, WITHOUT the permission. These
 * pin the two design decisions that keep that from being handed out — both of
 * which the tests above would happily pass without.
 */
describe('lead_responder_id stays a privileged write', () => {
    // `memberId` is a target-identity field the dispatcher does NOT force to the
    // actor, and request:accept is Member-level while naming another user's lead
    // is Dispatcher-only (request:set_lead / request:dispatch). Without this
    // guard any Member could confer the bypass on anyone in the org.
    it('accepting on behalf of someone else does NOT make them lead', async () => {
        await acceptRequest(REQ, 8, 7, ORG);   // actor 7 names member 8
        expect(leadWrites()).toEqual([]);
        expect(h.state.rows.service_requests[0].lead_responder_id).toBeNull();
    });

    it('self-accept still claims the lead (the guard is not just "never write")', async () => {
        await acceptRequest(REQ, 7, 7, ORG);
        expect(h.state.rows.service_requests[0].lead_responder_id).toBe(7);
    });

    // The compare-and-swap. Two members accepting at once both read null; without
    // `.is('lead_responder_id', null)` on the UPDATE the second overwrites the first.
    it('the lead claim is a compare-and-swap, not a blind update', async () => {
        await acceptRequest(REQ, 7, 7, ORG);
        const write = h.state.writes.find(w => w.table === 'service_requests' && 'lead_responder_id' in w.payload);
        expect(write).toBeDefined();
        expect(write!.preds).toContainEqual(['lead_responder_id', null]);
        // ...and still org-scoped.
        expect(write!.preds).toContainEqual(['organization_id', ORG]);
    });

    it('a re-dispatch that DROPS the lead clears the lead', async () => {
        seed(8);                                   // 8 is lead
        await dispatchMembers(REQ, [9], 7, ORG);   // ...and is not re-dispatched
        // Cleared, then the vacancy is filled by the first newly-dispatched member.
        expect(leadWrites()).toEqual([null, 9]);
        expect(h.state.rows.service_requests[0].lead_responder_id).toBe(9);
    });

    it('a re-dispatch that RETAINS the lead leaves the lead alone', async () => {
        seed(8);
        await dispatchMembers(REQ, [8, 9], 7, ORG);
        expect(leadWrites()).toEqual([]);
        expect(h.state.rows.service_requests[0].lead_responder_id).toBe(8);
    });

    it('clearing the responder list entirely also clears the lead', async () => {
        seed(8);
        await dispatchMembers(REQ, [], 7, ORG);
        expect(h.state.rows.service_requests[0].lead_responder_id).toBeNull();
    });

    // A crew dispatched onto a row nobody had taken IS the acceptance: the row moves to
    // Accepted through the status writer — the queued reason clears, the pickup clock stops —
    // the same as the console's Assign lead. Before, the row kept reading Needs triage beside
    // a named crew, and the crew's own Accept then hit the responders key.
    describe('a dispatch onto a FILED / TRIAGED row is the acceptance', () => {
        it.each(['Submitted', 'Triaged'])('from %s: the row moves to Accepted, the queued reason clears, accepted_at is stamped', async (from) => {
            seed(null, from);
            h.state.rows.service_requests[0].queued_reason = 'no_units';
            h.state.rows.service_requests[0].accepted_at = null;
            await dispatchMembers(REQ, [8, 9], 7, ORG);
            const row = h.state.rows.service_requests[0];
            expect(row.status).toBe('Accepted');
            expect(row.queued_reason).toBeNull();
            expect(row.accepted_at).toEqual(expect.any(String));
            expect(row.lead_responder_id).toBe(8);
        });

        it.each(['Accepted', 'In-Progress'])('from %s: a re-dispatch moves nothing', async (from) => {
            seed(8, from);
            await dispatchMembers(REQ, [8, 9], 7, ORG);
            expect(h.state.rows.service_requests[0].status).toBe(from);
            expect(h.state.writes.some(w => w.table === 'service_requests' && 'status' in w.payload)).toBe(false);
        });

        it('a pure clear never moves the row, whatever it was', async () => {
            seed(8, 'Triaged');
            await dispatchMembers(REQ, [], 7, ORG);
            expect(h.state.rows.service_requests[0].status).toBe('Triaged');
            expect(h.state.writes.some(w => w.table === 'service_requests' && 'status' in w.payload)).toBe(false);
        });

        // The acceptance is decided on a FRESH read after the crew is persisted: a member's
        // Accept landing between the first read and the move must not turn a dispatch that
        // happened into "Dispatch Failed" — the row is Accepted either way, the crew stands.
        it('a row accepted under the dispatch (between the first read and the move) is not a failure', async () => {
            seed(null, 'Submitted');
            // Inserts are no-ops in this stub; the lead claim (which lands AFTER the responders
            // and BEFORE the move) is the hook: a setter flips the row to Accepted as a concurrent
            // Accept would, so the first read said Submitted and the fresh one says Accepted.
            const rows = h.state.rows;
            const target = rows.service_requests[0];
            let lead: unknown = target.lead_responder_id;
            let flipped = false;
            Object.defineProperty(target, 'lead_responder_id', {
                configurable: true, enumerable: true,
                get: () => lead,
                set(v: unknown) { lead = v; if (!flipped && v != null) { flipped = true; target.status = 'Accepted'; target.accepted_at = '2026-09-20T10:00:00.000Z'; } },
            });
            await expect(dispatchMembers(REQ, [8, 9], 7, ORG)).resolves.toBeUndefined();
            expect(rows.service_requests[0].status).toBe('Accepted');
            // No second acceptance write landed over the first (the stamp is the racer's).
            expect(rows.service_requests[0].accepted_at).toBe('2026-09-20T10:00:00.000Z');
        });

        // Only the ladder's own refusal is the tolerated race; a DB error on the move is still a failure.
        it('a DB error on the acceptance write still fails the dispatch — only a ladder refusal is tolerated', async () => {
            seed(null, 'Submitted');
            h.state.failUpdateWhen = (table, payload) => table === 'service_requests' && 'status' in payload;
            await expect(dispatchMembers(REQ, [8, 9], 7, ORG)).rejects.toThrow(/update failed/);
        });
    });

    // Same two guards as the claim: org-scoped, and a compare-and-swap on the
    // lead we read — so a dispatcher who named a NEW lead in between does not
    // get theirs nulled out from under them.
    it('the lead clear is org-scoped and a compare-and-swap', async () => {
        seed(8);
        h.state.rows.service_requests.push({ id: REQ, organization_id: 'other-org', status: 'Submitted', lead_responder_id: 8 });
        await dispatchMembers(REQ, [9], 7, ORG);
        const clear = h.state.writes.find(w => w.table === 'service_requests' && w.payload.lead_responder_id === null);
        expect(clear).toBeDefined();
        expect(clear!.preds).toContainEqual(['organization_id', ORG]);
        expect(clear!.preds).toContainEqual(['lead_responder_id', 8]);
        const foreign = h.state.rows.service_requests.find(r => r.organization_id === 'other-org');
        expect(foreign?.lead_responder_id).toBe(8);
    });

    // assertMembersInOrg is the ONLY thing standing between a client-supplied
    // memberIds array and request_responders / lead_responder_id — the dispatcher
    // does not force those (they are target-identity fields). PostgREST casts a
    // numeric string into an int4 column, so a string id skipped the org check and
    // still landed. User ids come from one global sequence, so they are trivially
    // enumerable.
    it('refuses a numeric-STRING member id instead of skipping the org check', async () => {
        await expect(dispatchMembers(REQ, ['8' as unknown as number], 7, ORG)).rejects.toThrow();
        expect(h.state.rows.service_requests[0].lead_responder_id).toBeNull();
    });

    it('refuses a string id even when a valid id is alongside it', async () => {
        await expect(dispatchMembers(REQ, [7, '8' as unknown as number], 7, ORG)).rejects.toThrow();
        expect(leadWrites()).toEqual([]);
    });

    it('refuses non-integer and out-of-range ids', async () => {
        for (const bad of [1.5, -1, 0, NaN, Infinity, {}, [], true]) {
            seed();
            await expect(dispatchMembers(REQ, [bad as unknown as number], 7, ORG)).rejects.toThrow();
        }
    });

    // null/undefined stay legal — they are the "no member" value the optional-id
    // callers pass (setLeadResponder clearing the lead, an absent named lead).
    it('still accepts a null/undefined member id as "no member"', async () => {
        await expect(setLeadResponder(REQ, undefined, 7, ORG)).resolves.toBeUndefined();
    });

    // The obvious wrong fix is to widen updateRequestStatus's allowlist. That
    // bag is fed from client-supplied action payloads, so doing it would let a
    // caller set the lead through any status transition. This fails if anyone does.
    it('updateRequestStatus refuses to carry lead_responder_id in its updates bag', async () => {
        seed(null, 'Accepted');   // Accepted → In-Progress is the legal move on the ladder
        await updateRequestStatus(REQ, 'In-Progress', 7, undefined, undefined,
            { lead_responder_id: 8, urgency: 'High' }, ORG);
        const write = h.state.writes.find(w => w.table === 'service_requests');
        expect(write?.payload).not.toHaveProperty('lead_responder_id');
        expect(write?.payload.urgency).toBe('High');   // the allowlisted field still passes
        expect(h.state.rows.service_requests[0].lead_responder_id).toBeNull();
    });
});
