import { createECDH } from 'node:crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// =============================================================================
// api/services.ts sets `payload.user = fullUser` on EVERY authenticated request and
// forces `payload.organizationId`. The action forwarded that whole mutated payload as
// the `subscription` argument, and the data layer wrote it verbatim into
// push_subscriptions.subscription (jsonb). So every device registration persisted the
// complete toUser() object — adminNotes, personnelNotes, conductRecord, permissions,
// discordId, rsiVerificationCode, limitingMarkers, clearanceLevel — into a table whose
// purpose is an endpoint and two keys. Once per device, per member, and it never
// expired.
//
// Not reachable by any read path (nothing selects `subscription` back out, and the
// table is service-role only under RLS), so this is data-at-rest that should not exist
// rather than a live exposure.

const h = vi.hoisted(() => ({ inserted: [] as Array<Record<string, any>>, evicted: [] as number[] }));

// Chainable stub: evictExcessPushSubscriptions runs after every save and chains
// several .order() calls, so the builder has to return itself rather than a
// hand-shaped object per level.
vi.mock('../lib/supabaseServer.js', () => {
    const builder: any = {
        select: () => builder, eq: () => builder, order: () => builder,
        range: async () => ({ data: [], error: null }),
        limit: () => builder, in: () => builder, is: () => builder, not: () => builder,
        delete: () => builder,
        insert: async (row: Record<string, any>) => { h.inserted.push(row); return { error: null }; },
        // The write is an UPSERT on the unique `endpoint` now, not a delete-then-insert
        // (see savePushSubscription). Same recorded row either way, so every assertion
        // below still reads h.inserted.
        upsert: async (row: Record<string, any>) => { h.inserted.push(row); return { error: null }; },
        maybeSingle: async () => ({ data: null, error: null }),
        single: async () => ({ data: null, error: null }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null }),
    };
    return {
        supabase: { from: () => builder },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
    };
});

const { savePushSubscription } = await import('../lib/db/users');

const VALID_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc123';
// Real-shaped Web Push keys: a 65-byte P-256 point and a 16-byte secret, base64url as the browser gives them.
const DEVICE = (() => { const e = createECDH('prime256v1'); e.generateKeys(); return e.getPublicKey(); })();
const KEYS = { p256dh: DEVICE.toString('base64url'), auth: Buffer.alloc(16, 7).toString('base64url') };

beforeEach(() => { h.inserted = []; h.evicted = []; });

describe('savePushSubscription rebuilds the blob rather than storing its argument', () => {
    it('stores exactly endpoint and keys', async () => {
        await savePushSubscription(7, { endpoint: VALID_ENDPOINT, keys: KEYS });
        expect(h.inserted).toHaveLength(1);
        expect(h.inserted[0].subscription).toEqual({ endpoint: VALID_ENDPOINT, keys: KEYS });
    });

    it('drops a personnel record handed to it — belt and braces behind the action layer', async () => {
        // The action now destructures at the boundary, so a wide object should never
        // arrive. This proves it could not be STORED even if one did, which is the
        // property that survives a future refactor of the action.
        const wide: any = {
            endpoint: VALID_ENDPOINT,
            keys: KEYS,
            organizationId: 'org-1',
            userId: 7,
            user: {
                id: 7, name: 'Someone',
                adminNotes: 'ADMIN-NOTES-SECRET',
                personnelNotes: 'PERSONNEL-NOTES-SECRET',
                conductRecord: [{ type: 'Warning', reason: 'CONDUCT-SECRET' }],
                permissions: ['admin:access'],
                discordId: '1234567890',
                rsiVerificationCode: 'RSI-CODE-SECRET',
            },
        };
        await savePushSubscription(7, wide);

        const stored = JSON.stringify(h.inserted[0].subscription);
        for (const leak of ['ADMIN-NOTES-SECRET', 'PERSONNEL-NOTES-SECRET', 'CONDUCT-SECRET', 'RSI-CODE-SECRET', '1234567890', 'admin:access']) {
            expect(stored, `${leak} was persisted into push_subscriptions.subscription`).not.toContain(leak);
        }
        expect(h.inserted[0].subscription).toEqual({ endpoint: VALID_ENDPOINT, keys: KEYS });
    });

    it('carries expirationTime when the browser supplied one, and omits it otherwise', async () => {
        await savePushSubscription(7, { endpoint: VALID_ENDPOINT, keys: KEYS, expirationTime: 1_800_000 });
        expect(h.inserted[0].subscription).toEqual({ endpoint: VALID_ENDPOINT, keys: KEYS, expirationTime: 1_800_000 });

        h.inserted = [];
        await savePushSubscription(7, { endpoint: VALID_ENDPOINT, keys: KEYS, expirationTime: null });
        expect(h.inserted[0].subscription).not.toHaveProperty('expirationTime');
    });

    it('still writes the flat columns every send path actually reads', async () => {
        await savePushSubscription(7, { endpoint: VALID_ENDPOINT, keys: KEYS });
        expect(h.inserted[0]).toMatchObject({
            user_id: 7, endpoint: VALID_ENDPOINT, p256dh: KEYS.p256dh, auth: KEYS.auth,
        });
    });

    it('still refuses a non-public push endpoint (the SSRF guard is unchanged)', async () => {
        await expect(savePushSubscription(7, { endpoint: 'http://127.0.0.1/push', keys: KEYS }))
            .rejects.toThrow(/Invalid push subscription endpoint/);
        expect(h.inserted).toEqual([]);
    });
});

// The blob is rebuilt from the endpoint, the two keys and the expiry, and before this each of the last two went in as
// sent: an object in `expirationTime` (or in place of a key) carried a personnel record straight into the jsonb, and a key
// of any size was stored. Each is now checked by shape and size, and refused before any write.
describe('savePushSubscription checks the keys and the expiry by shape and size', () => {
    const INJECTED = { adminNotes: 'ADMIN-NOTES-SECRET', personnelNotes: 'PERSONNEL-NOTES-SECRET', discordId: '1234567890' };

    it('an injected object in expirationTime is refused, and nothing lands', async () => {
        await expect(savePushSubscription(7, { endpoint: VALID_ENDPOINT, keys: KEYS, expirationTime: INJECTED as never }))
            .rejects.toThrow('Invalid push subscription expiry');
        expect(h.inserted).toEqual([]);
    });

    it('an object, a megabyte string or a wrong-sized value where a key goes is refused, and nothing lands', async () => {
        const bad = [
            { ...KEYS, p256dh: INJECTED },
            { ...KEYS, auth: INJECTED },
            { ...KEYS, p256dh: 'B'.repeat(1_000_000) },
            { ...KEYS, p256dh: 'p256dh-value' },
            // 65 bytes of the right shape that are no point on P-256: every send would fail, so it never registers.
            { ...KEYS, p256dh: Buffer.alloc(65, 4).toString('base64url') },
            { ...KEYS, p256dh: Buffer.concat([DEVICE.subarray(0, 64), Buffer.from([DEVICE[64] ^ 1])]).toString('base64url') },
            // A point in compressed form (33 bytes) is not what PushSubscription gives.
            { ...KEYS, p256dh: (() => { const e = createECDH('prime256v1'); e.generateKeys(); return e.getPublicKey(null, 'compressed').toString('base64url'); })() },
            { ...KEYS, auth: Buffer.alloc(8, 7).toString('base64url') },
            { ...KEYS, auth: 'not base64!' },
            null,
            'keys',
        ];
        for (const keys of bad) {
            await expect(savePushSubscription(7, { endpoint: VALID_ENDPOINT, keys: keys as never }), JSON.stringify(keys).slice(0, 60))
                .rejects.toThrow('Invalid push subscription keys');
        }
        expect(h.inserted).toEqual([]);
    });

    it('a field injected beside the keys is dropped: the stored keys are exactly the two', async () => {
        await savePushSubscription(7, { endpoint: VALID_ENDPOINT, keys: { ...KEYS, ...INJECTED } as never });
        expect(h.inserted[0].subscription).toEqual({ endpoint: VALID_ENDPOINT, keys: KEYS });
        expect(JSON.stringify(h.inserted[0])).not.toContain('SECRET');
    });

    it('takes padded base64 as well as the browser base64url', async () => {
        const padded = { p256dh: DEVICE.toString('base64'), auth: Buffer.alloc(16, 250).toString('base64') };
        await savePushSubscription(7, { endpoint: VALID_ENDPOINT, keys: padded });
        expect(h.inserted[0]).toMatchObject({ p256dh: padded.p256dh, auth: padded.auth });
    });
});
