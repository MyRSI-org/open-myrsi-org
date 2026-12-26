import { createECDH } from 'node:crypto';
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A member's push endpoints are bounded
// =============================================================================
// savePushSubscription is reachable on user:subscribe_push — a member-tier action
// — and the endpoint is host-checked (isAllowedPushEndpoint) but its PATH is
// arbitrary, so a member on a valid session could register unlimited distinct
// rows.
//
// The cost is not the rows. sendPushToUsers / sendPushToRoles select every
// subscription for the recipient set and fan out ONE outbound HTTPS request per
// row, so a member holding ten thousand endpoints turns every org-wide
// notification into ten thousand requests from the shared worker — an amplifier
// aimed at the org's own notification volume, and at the push service, built from
// a member-tier write.
//
// The fan-out query is deliberately NOT capped (truncating it would silently drop
// real recipients), so the bound belongs on the write, where the cost is created.
// Eviction rather than refusal: the caller is a browser registering the device in
// front of the user, and refusing the newest would break push on the device they
// are holding while a stale endpoint from a wiped phone kept its slot.

let nextId = 1;

const h = vi.hoisted(() => ({
    rows: [] as Array<{ id: string; user_id: number; endpoint: string; created_at: number }>,
    deletes: [] as Array<{ ids: string[]; filters: Array<[string, unknown]> }>,
    /** Every write the save issued, in order, with the conflict target it declared. */
    writes: [] as Array<{ verb: string; endpoint: string; onConflict?: string }>,
    audits: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/audit.js', () => ({
    securityAudit: (rec: Record<string, unknown>) => { h.audits.push(rec); },
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, unknown]> = [];
        let inIds: string[] | null = null;
        let limit: number | undefined;
        let verb: 'select' | 'insert' | 'upsert' | 'delete' = 'select';
        const orders: Array<[string, boolean]> = [];

        const matches = (r: Record<string, unknown>) =>
            filters.every(([c, v]) => r[c] === v) && (inIds === null || inIds.includes(r.id as string));

        const ordered = () => h.rows.filter(matches).slice().sort((a, b) => {
            for (const [col, asc] of orders) {
                const av = a[col as 'created_at'] as number, bv = b[col as 'created_at'] as number;
                const an = typeof av === 'number' ? av : Number(String(av).replace(/\D/g, ''));
                const bn = typeof bv === 'number' ? bv : Number(String(bv).replace(/\D/g, ''));
                if (an !== bn) return asc ? an - bn : bn - an;
            }
            return 0;
        });

        const builder: Record<string, unknown> = {
            select: () => builder,
            eq: (c: string, v: unknown) => { filters.push([c, v]); return builder; },
            in: (_c: string, v: string[]) => { inIds = v; return builder; },
            is: () => builder,
            order: (c: string, opts?: { ascending?: boolean }) => { orders.push([c, opts?.ascending !== false]); return builder; },
            limit: (n: number) => { limit = n; return builder; },
            // The prior-owner read. It has to see the real rows: the ownership-change
            // audit is the only record that a device's notification stream changed hands.
            // A COPY, not the live row. PostgREST hands back a snapshot, and the
            // difference is load-bearing: savePushSubscription holds `priorOwner`
            // across the upsert that reassigns the endpoint, so a fake returning the
            // live object would let the write mutate the caller's already-read row and
            // the ownership-change audit could never fire.
            maybeSingle: () => {
                const hit = table === 'push_subscriptions' ? h.rows.filter(matches)[0] : undefined;
                return Promise.resolve({ data: hit ? { ...hit } : null, error: null });
            },
            single: () => Promise.resolve({ data: null, error: null }),
            insert: (row: Record<string, unknown>) => {
                verb = 'insert';
                h.writes.push({ verb: 'insert', endpoint: row.endpoint as string });
                h.rows.push({
                    id: `sub-${nextId}`,
                    user_id: row.user_id as number,
                    endpoint: row.endpoint as string,
                    created_at: nextId,
                });
                nextId++;
                return Promise.resolve({ data: null, error: null });
            },
            // The real write is a single UPSERT on the unique `endpoint`. Modelled
            // faithfully rather than as an insert, because the point of the change is
            // that one statement both moves an existing row and creates a new one —
            // there is no moment in between where the member has no registration.
            upsert: (row: Record<string, unknown>, opts?: { onConflict?: string }) => {
                verb = 'upsert';
                const endpoint = row.endpoint as string;
                h.writes.push({ verb: 'upsert', endpoint, onConflict: opts?.onConflict });
                const existing = h.rows.find(r => r.endpoint === endpoint);
                if (existing) {
                    existing.user_id = row.user_id as number;
                } else {
                    h.rows.push({
                        id: `sub-${nextId}`,
                        user_id: row.user_id as number,
                        endpoint,
                        created_at: nextId,
                    });
                    nextId++;
                }
                return Promise.resolve({ data: null, error: null });
            },
            delete: () => { verb = 'delete'; return builder; },
            then: (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => {
                if (table !== 'push_subscriptions') return Promise.resolve({ data: [], error: null }).then(onF, onR);
                if (verb === 'delete') {
                    const doomed = h.rows.filter(matches).map(r => r.id);
                    h.deletes.push({ ids: doomed, filters: [...filters] });
                    h.rows = h.rows.filter(r => !doomed.includes(r.id));
                    return Promise.resolve({ data: null, error: null }).then(onF, onR);
                }
                if (verb === 'insert') return Promise.resolve({ data: null, error: null }).then(onF, onR);
                return Promise.resolve({ data: ordered().slice(0, limit), error: null }).then(onF, onR);
            },
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw new Error('db'); },
        broadcastToOrg: () => {},
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        getSystemRoles: async () => ({}),
        isClientCaller: () => false,
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const { savePushSubscription } = await import('../lib/db/users');

const USER = 7;
const OTHER = 8;
const LIMIT = 20;

// Real-shaped Web Push keys (a 65-byte P-256 point, a 16-byte secret): the registration checks both (lib/pushEndpoint.ts).
const REAL_KEYS = { p256dh: (() => { const e = createECDH('prime256v1'); e.generateKeys(); return e.getPublicKey().toString('base64url'); })(), auth: Buffer.alloc(16, 7).toString('base64url') };
const sub = (n: number) => ({
    endpoint: `https://fcm.googleapis.com/fcm/send/token-${n}`,
    keys: REAL_KEYS,
});
const mine = () => h.rows.filter(r => r.user_id === USER);

/** Pre-seed `n` endpoints for USER, oldest first. */
function seed(userId: number, n: number) {
    for (let i = 0; i < n; i++) {
        h.rows.push({ id: `sub-${nextId}`, user_id: userId, endpoint: `https://fcm.googleapis.com/fcm/send/seed-${nextId}`, created_at: nextId });
        nextId++;
    }
}

beforeEach(() => {
    nextId = 1;
    h.rows = [];
    h.deletes = [];
    h.writes = [];
    h.audits = [];
});

describe('the per-member push-endpoint ceiling', () => {
    it('registers an ordinary device with no eviction', async () => {
        seed(USER, 3);
        await savePushSubscription(USER, sub(99));
        expect(mine()).toHaveLength(4);
        // The only DELETE is the same-endpoint dedupe the function already did.
        expect(h.deletes.every(d => d.ids.length === 0)).toBe(true);
    });

    it('holds the ceiling once a member is at it', async () => {
        seed(USER, LIMIT);
        await savePushSubscription(USER, sub(99));
        expect(mine()).toHaveLength(LIMIT);
    });

    it('evicts the OLDEST, keeping the device the user just registered', async () => {
        seed(USER, LIMIT);
        const oldest = mine()[0].id;
        await savePushSubscription(USER, sub(99));

        expect(mine().some(r => r.id === oldest)).toBe(false);
        expect(mine().some(r => r.endpoint.endsWith('token-99'))).toBe(true);
    });

    it('trims a member who is already far over the ceiling', async () => {
        // The eviction must converge in one call, not one row per call — otherwise
        // a member who got over the cap before this shipped stays over it.
        seed(USER, 100);
        await savePushSubscription(USER, sub(99));
        expect(mine()).toHaveLength(LIMIT);
    });

    it('never touches another member\'s endpoints', async () => {
        seed(OTHER, 30);
        seed(USER, LIMIT);
        await savePushSubscription(USER, sub(99));

        expect(h.rows.filter(r => r.user_id === OTHER)).toHaveLength(30);
        for (const d of h.deletes.filter(x => x.ids.length > 0)) {
            expect(d.filters).toContainEqual(['user_id', USER]);
        }
    });

    it('still refuses an endpoint that is not a real push service', async () => {
        // The SSRF guard is the other half and must not have been disturbed: the
        // stored endpoint later becomes the target of a server-side request.
        await expect(savePushSubscription(USER, {
            endpoint: 'http://169.254.169.254/latest/meta-data',
            keys: REAL_KEYS,
        })).rejects.toThrow(/invalid push subscription endpoint/i);
        expect(h.rows).toEqual([]);
    });

    it('replaces rather than duplicates when the same endpoint re-registers', async () => {
        await savePushSubscription(USER, sub(1));
        await savePushSubscription(USER, sub(1));
        expect(mine()).toHaveLength(1);
    });
});

// ---------------------------------------------------------------------------
// The registration write is ONE statement, and an ownership change is recorded
// ---------------------------------------------------------------------------
// savePushSubscription used to open with an UNSCOPED
// `delete().eq('endpoint', …)` and then insert — a hand-rolled upsert under the
// RLS-bypassing service-role client, with no org or user predicate anywhere on the
// delete. Two consequences:
//
//   * a WINDOW: if the insert failed after the delete committed, the member lost
//     push entirely and nothing retried;
//   * anyone who learned another member's endpoint could delete their registration.
//
// Scoping the write to user_id is NOT the fix and must not be "restored": a push
// endpoint identifies a BROWSER, not a person. A shared machine or a handed-over
// laptop legitimately moves one endpoint between members, and the row has to move
// with it — otherwise the previous owner keeps receiving notifications on a device
// that is no longer theirs, and the insert fails on the unique constraint anyway.
// What was missing is the RECORD of the handover.

describe('a device registration is a single upsert on the endpoint', () => {
    const SHARED = 'https://fcm.googleapis.com/fcm/send/shared-machine';
    const sharedSub = { endpoint: SHARED, keys: REAL_KEYS };

    it('issues no DELETE at all on the registration path', async () => {
        await savePushSubscription(USER, sub(1));
        expect(h.deletes, 'nothing is removed to make room for the row').toEqual([]);
        expect(h.writes.map(w => w.verb)).toEqual(['upsert']);
    });

    it('conflicts on the ENDPOINT, which is what makes the move atomic', async () => {
        await savePushSubscription(USER, sub(1));
        expect(h.writes[0].onConflict).toBe('endpoint');
    });

    it('moves a shared device to its new owner without a gap', async () => {
        await savePushSubscription(USER, sharedSub);
        await savePushSubscription(OTHER, sharedSub);

        const forEndpoint = h.rows.filter(r => r.endpoint === SHARED);
        expect(forEndpoint, 'one endpoint is one registration').toHaveLength(1);
        expect(forEndpoint[0].user_id, 'and it belongs to whoever registered last').toBe(OTHER);
        expect(h.deletes, 'the previous owner is never orphaned by a separate delete').toEqual([]);
    });

    it('AUDITS the handover — ids only', async () => {
        await savePushSubscription(USER, sharedSub);
        h.audits = [];
        await savePushSubscription(OTHER, sharedSub);

        const rec = h.audits.find(a => a.event === 'push.endpoint.reassigned');
        expect(rec, 'a device changing hands is the security-interesting event').toBeDefined();
        expect(rec).toMatchObject({ outcome: 'allowed', actorUserId: OTHER, previousUserId: USER });
        // The endpoint is a bearer URL for the push service — auditing it would put a
        // credential in the trail.
        expect(JSON.stringify(rec)).not.toContain('fcm.googleapis.com');
    });

    it('does NOT audit a member re-registering their own device', async () => {
        await savePushSubscription(USER, sharedSub);
        h.audits = [];
        await savePushSubscription(USER, sharedSub);
        expect(h.audits.filter(a => a.event === 'push.endpoint.reassigned')).toEqual([]);
    });

    it('does NOT audit a brand-new endpoint', async () => {
        await savePushSubscription(USER, sub(1));
        expect(h.audits.filter(a => a.event === 'push.endpoint.reassigned')).toEqual([]);
    });
});

