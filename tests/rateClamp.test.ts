import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// rateRequest — a rating is a whole star, one to five, decided on the SERVER
// =============================================================================
// The average of client ratings feeds the org's public standing, and `client_rating`
// used to be written verbatim from the payload: 0, 6, 4.7, 'x' and 9000 all landed.
// That is a standing-inflation primitive, not a rounding question, so the shared
// clampRating (lib/reputation.ts) refuses anything but an integer 1–5 before the row
// is even read. Ownership still holds; feedback is bounded. An open request is
// refused, and a second rating is a compare-and-swap that matches nothing; never an
// overwrite (a re-rate was the second inflation primitive).

const h = vi.hoisted(() => {
    const state = {
        rows: {} as Record<string, Array<Record<string, unknown>>>,
        writes: [] as Array<{ table: string; payload: Record<string, unknown>; preds: Array<[string, unknown]> }>,
        reads: [] as string[],
    };
    function makeBuilder(table: string) {
        const preds: Array<[string, unknown]> = [];
        // PostgREST `.or('a.is.null,b.eq.false')` — each group is a disjunction of col.op.val terms.
        const orGroups: Array<Array<[string, string, string]>> = [];
        let verb: 'select' | 'update' | null = null;
        let payload: Record<string, unknown> = {};
        const term = (r: Record<string, unknown>, [col, op, val]: [string, string, string]) =>
            op === 'is' ? (val === 'null' ? r[col] == null : String(r[col]) === val) : String(r[col]) === val;
        const matched = () => (state.rows[table] || []).filter(r =>
            preds.every(([col, val]) => (val === null ? r[col] == null : String(r[col]) === String(val)))
            && orGroups.every(g => g.some(t => term(r, t))));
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
            select: () => { verb = verb ?? 'select'; return builder; },
            update: (p: Record<string, unknown>) => { verb = 'update'; payload = p; return builder; },
            eq: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            is: (col: string, val: unknown) => { preds.push([col, val]); return builder; },
            or: (expr: string) => { orGroups.push(expr.split(',').map(t => t.split('.') as [string, string, string])); return builder; },
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => ({ data: settle()[0] ?? null, error: null }),
            maybeSingle: async () => ({ data: settle()[0] ?? null, error: null }),
            then: (res: (v: unknown) => unknown) => Promise.resolve({ data: settle(), error: null, count: matched().length }).then(res),
        };
        return builder;
    }
    return { state, supabase: { from: (t: string) => makeBuilder(t) } };
});

vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    broadcastToOrg: vi.fn(),
}));
vi.mock('../lib/db/notifications.js', () => ({
    createNotification: vi.fn().mockResolvedValue(undefined),
    notify: vi.fn().mockResolvedValue({ recipientIds: [], notificationIds: [] }),
}));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/users.js', () => ({ adminAdjustUserReputation: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: vi.fn().mockResolvedValue({ mode: 'availability', onDutyCount: 1 }) }));

import { SecurityDenial } from '../lib/errors';

const { rateRequest } = await import('../lib/db/requests');

const ORG = 'org-1';
const REQ = 'SR-DONE01';
const OWNER = 42;
const STRANGER = 7;

beforeEach(() => {
    h.state.rows = {
        service_requests: [{ id: REQ, organization_id: ORG, client_id: OWNER, status: 'Success', rated: false, client_rating: null, client_feedback: null }],
    };
    h.state.writes = [];
    h.state.reads = [];
});

const row = () => h.state.rows.service_requests[0];
const ratingWrites = () => h.state.writes.filter(w => w.table === 'service_requests');

describe('the clamp — refused, never rounded', () => {
    it.each([
        ['zero', 0], ['six', 6], ['a fraction', 4.7], ['a negative', -3], ['huge', 9000],
        ['a letter', 'x'], ['NaN', Number.NaN], ['Infinity', Number.POSITIVE_INFINITY],
        ['null', null], ['undefined', undefined], ['a boolean', true], ['an object', { valueOf: () => 5 }],
    ])('refuses %s and writes nothing — before the row is even read', async (_label, rating) => {
        await expect(rateRequest(REQ, rating as unknown as number, 'fine', OWNER, ORG)).rejects.toThrow(/one to five stars/);
        expect(ratingWrites()).toEqual([]);
        expect(h.state.reads).toEqual([]);
        expect(row().rated).toBe(false);
        expect(row().client_rating).toBeNull();
    });

    it.each([1, 2, 3, 4, 5])('writes %d as the integer it is', async (stars) => {
        await rateRequest(REQ, stars, 'fine', OWNER, ORG);
        expect(ratingWrites()[0].payload).toEqual({ rated: true, client_rating: stars, client_feedback: 'fine' });
        expect(row().client_rating).toBe(stars);
        expect(row().rated).toBe(true);
    });

    it('accepts a digit string the RPC layer may hand it, as its integer', async () => {
        await rateRequest(REQ, '4' as unknown as number, 'fine', OWNER, ORG);
        expect(ratingWrites()[0].payload.client_rating).toBe(4);
        expect(typeof ratingWrites()[0].payload.client_rating).toBe('number');
    });

    it('refuses a non-digit string ("4.0", "5 stars")', async () => {
        await expect(rateRequest(REQ, '4.0' as unknown as number, 'fine', OWNER, ORG)).rejects.toThrow(/one to five stars/);
        await expect(rateRequest(REQ, '5 stars' as unknown as number, 'fine', OWNER, ORG)).rejects.toThrow(/one to five stars/);
        expect(ratingWrites()).toEqual([]);
    });
});

describe('ownership still holds around the clamp', () => {
    it('a valid rating from a non-owner is an ownership denial, and writes nothing', async () => {
        const err = await rateRequest(REQ, 5, 'great', STRANGER, ORG).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(SecurityDenial);
        expect((err as SecurityDenial).auditEvent).toBe('authz.ownership.denied');
        expect(ratingWrites()).toEqual([]);
    });

    it('a foreign request is a cross-org denial', async () => {
        row().organization_id = 'other-org';
        const err = await rateRequest(REQ, 5, 'great', OWNER, ORG).then(() => null, (e: unknown) => e);
        expect((err as SecurityDenial).auditEvent).toBe('authz.cross_org.denied');
        expect(ratingWrites()).toEqual([]);
    });

    it('scopes the write to the org and the row', async () => {
        await rateRequest(REQ, 3, 'ok', OWNER, ORG);
        expect(ratingWrites()[0].preds).toContainEqual(['organization_id', ORG]);
        expect(ratingWrites()[0].preds).toContainEqual(['id', REQ]);
    });

    it('fails closed on a missing org', async () => {
        await expect(rateRequest(REQ, 3, 'ok', OWNER)).rejects.toThrow(/rateRequest: organizationId is required/);
    });
});

describe('one rating, of a completed job — the server\'s rule, not the card\'s', () => {
    it.each(['Submitted', 'Triaged', 'Accepted', 'In-Progress'])('refuses to rate an open request (%s) and writes nothing', async (status) => {
        row().status = status;
        await expect(rateRequest(REQ, 5, 'fine', OWNER, ORG)).rejects.toThrow(/Only a completed request can be rated/);
        expect(ratingWrites()).toEqual([]);
        expect(row().rated).toBe(false);
    });

    it.each(['Cancelled', 'Refused', 'Aborted'])('a stood-down request (%s) has no outcome to rate', async (status) => {
        row().status = status;
        await expect(rateRequest(REQ, 5, 'fine', OWNER, ORG)).rejects.toThrow(/Only a completed request can be rated/);
        expect(ratingWrites()).toEqual([]);
    });

    it.each(['Success', 'Failed', 'GameError'])('every completion outcome (%s) can be rated — a failed job is still a job done', async (status) => {
        row().status = status;
        await rateRequest(REQ, 2, 'meh', OWNER, ORG);
        expect(row().client_rating).toBe(2);
    });

    it('a second rating is refused and the first stands — the swap matches nothing, it is not an overwrite', async () => {
        await rateRequest(REQ, 5, 'great', OWNER, ORG);
        await expect(rateRequest(REQ, 1, 'changed my mind', OWNER, ORG)).rejects.toThrow(/already been rated/);
        expect(ratingWrites()).toHaveLength(1);
        expect(row().client_rating).toBe(5);
        expect(row().client_feedback).toBe('great');
    });

    it('the swap is on the row: `rated` false OR null (a pre-v16 row) is unrated; true is rated', async () => {
        row().rated = null;
        await rateRequest(REQ, 4, 'fine', OWNER, ORG);
        expect(ratingWrites()[0].preds).toContainEqual(['organization_id', ORG]);
        expect(row().rated).toBe(true);
        expect(row().client_rating).toBe(4);
        await expect(rateRequest(REQ, 3, 'again', OWNER, ORG)).rejects.toThrow(/already been rated/);
        expect(row().client_rating).toBe(4);
    });
});

describe('feedback is bounded and tag-stripped', () => {
    it('strips tags and caps at 2000', async () => {
        await rateRequest(REQ, 5, `<script>x</script>${'f'.repeat(2500)}`, OWNER, ORG);
        const stored = String(ratingWrites()[0].payload.client_feedback);
        expect(stored).not.toContain('<');
        expect(stored.length).toBe(2000);
    });

    it('a rating without feedback stores an empty string, not "undefined"', async () => {
        await rateRequest(REQ, 5, undefined as unknown as string, OWNER, ORG);
        expect(ratingWrites()[0].payload.client_feedback).toBe('');
    });
});
