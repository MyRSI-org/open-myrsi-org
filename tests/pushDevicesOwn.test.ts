import { createECDH } from 'node:crypto';
import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Signing out drops this device's row (user:logout carries its endpoint), a member lists their own devices (opaque
// ids, never an endpoint or keys) and removes one, and a registration keeps the device's name only in its closed
// shape. Every read and delete is scoped to the caller's id; another member's row is never reached, and a failed read
// is a failure, never an empty list.
// =============================================================================

type Row = { id: string; user_id: number; endpoint: string; user_agent: string | null; created_at: string; p256dh?: string; auth?: string };

const h = vi.hoisted(() => ({
    rows: [] as Row[],
    failSelect: false,
    failDelete: false,
    upserts: [] as Array<Record<string, unknown>>,
}));

vi.mock('../lib/audit.js', () => ({ securityAudit: () => undefined }));
vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, unknown]> = [];
        let verb: 'select' | 'delete' = 'select';
        let limit: number | undefined;
        const matches = (r: Record<string, unknown>) => filters.every(([c, v]) => r[c] === v);
        const settle = () => {
            if (table !== 'push_subscriptions') return { data: [], error: null };
            if (verb === 'delete') {
                if (h.failDelete) return { data: null, error: { code: 'XX000', message: 'down' } };
                const gone = h.rows.filter(matches);
                h.rows = h.rows.filter((r) => !gone.includes(r));
                return { data: gone.map((r) => ({ id: r.id })), error: null };
            }
            if (h.failSelect) return { data: null, error: { code: 'XX000', message: 'down' } };
            const hit = h.rows.filter(matches).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit);
            return { data: hit.map((r) => ({ ...r })), error: null };
        };
        const builder: Record<string, unknown> = {
            select: () => builder,
            delete: () => { verb = 'delete'; return builder; },
            eq: (c: string, v: unknown) => { filters.push([c, v]); return builder; },
            in: () => builder, is: () => builder, order: () => builder,
            limit: (n: number) => { limit = n; return builder; },
            maybeSingle: () => { const { data, error } = settle(); return Promise.resolve({ data: (data as unknown[] | null)?.[0] ?? null, error }); },
            upsert: (row: Record<string, unknown>) => {
                h.upserts.push(row);
                return Promise.resolve({ data: null, error: null });
            },
            then: (onF: (v: unknown) => unknown, onR: (e: unknown) => unknown) => Promise.resolve(settle()).then(onF, onR),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message?: string }) => { if (error) throw new Error(message ?? 'db'); },
        broadcastToOrg: () => {},
        safeFetch: async (_q: unknown, fb: unknown) => fb,
        getSystemRoles: async () => ({}),
        isClientCaller: () => false,
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});

const { listOwnPushDevices, removeOwnPushDevice, dropPushEndpointOnSignOut, savePushSubscription, PUSH_DEVICE_WORDS } = await import('../lib/db/users');

const ME = 7;
const OTHER = 8;
const id = (n: number) => `0b6f5a1e-0000-4000-8000-00000000000${n}`;
const ep = (n: number) => `https://fcm.googleapis.com/fcm/send/device-${n}`;
const KEYS = { p256dh: (() => { const e = createECDH('prime256v1'); e.generateKeys(); return e.getPublicKey().toString('base64url'); })(), auth: Buffer.alloc(16, 7).toString('base64url') };

beforeEach(() => {
    h.failSelect = false;
    h.failDelete = false;
    h.upserts = [];
    h.rows = [
        { id: id(1), user_id: ME, endpoint: ep(1), user_agent: 'Chrome on Windows', created_at: '2026-11-20T10:00:00.000Z', p256dh: 'k', auth: 'a' },
        { id: id(2), user_id: ME, endpoint: ep(2), user_agent: 'Mozilla/5.0 (raw agent)', created_at: '2026-03-12T10:00:00.000Z' },
        { id: id(3), user_id: OTHER, endpoint: ep(3), user_agent: 'Safari on iOS', created_at: '2026-11-21T10:00:00.000Z' },
    ];
});

describe('signing out drops this device\'s row', () => {
    it('the caller\'s row for the endpoint goes; nothing else does', async () => {
        await dropPushEndpointOnSignOut(ME, ep(1));
        expect(h.rows.map((r) => r.id)).toEqual([id(2), id(3)]);
    });

    it('an endpoint that is another member\'s is untouched', async () => {
        await dropPushEndpointOnSignOut(ME, ep(3));
        expect(h.rows.map((r) => r.id)).toEqual([id(1), id(2), id(3)]);
    });

    it('never throws, whatever the store does: the sign-out stands', async () => {
        h.failDelete = true;
        await expect(dropPushEndpointOnSignOut(ME, ep(1))).resolves.toBeUndefined();
        await expect(dropPushEndpointOnSignOut(ME, 'not a url')).resolves.toBeUndefined();
        expect(h.rows).toHaveLength(3);
    });
});

describe('my devices', () => {
    it('lists only the caller\'s, newest first, marks this browser, and names a device only in the closed shape', async () => {
        const { devices } = await listOwnPushDevices(ME, ep(2));
        expect(devices).toEqual([
            { id: id(1), label: 'Chrome on Windows', addedAt: '2026-11-20T10:00:00.000Z', current: false },
            { id: id(2), label: null, addedAt: '2026-03-12T10:00:00.000Z', current: true },
        ]);
        const wire = JSON.stringify(devices);
        expect(wire).not.toContain('fcm.googleapis.com');
        expect(wire).not.toMatch(/p256dh|auth/);
    });

    it('a read that fails throws in words, never an empty list', async () => {
        h.failSelect = true;
        await expect(listOwnPushDevices(ME)).rejects.toThrow(PUSH_DEVICE_WORDS.unread);
    });

    it('removes the caller\'s own device', async () => {
        await expect(removeOwnPushDevice(ME, id(2))).resolves.toEqual({ removed: true });
        expect(h.rows.map((r) => r.id)).toEqual([id(1), id(3)]);
    });

    it('another member\'s id, a malformed one and a removed one all answer alike and touch nothing', async () => {
        await expect(removeOwnPushDevice(ME, id(3))).rejects.toThrow(PUSH_DEVICE_WORDS.gone);
        await expect(removeOwnPushDevice(ME, 'sub-1 or 1=1')).rejects.toThrow(PUSH_DEVICE_WORDS.gone);
        await expect(removeOwnPushDevice(ME, 42)).rejects.toThrow(PUSH_DEVICE_WORDS.gone);
        await removeOwnPushDevice(ME, id(2));
        await expect(removeOwnPushDevice(ME, id(2))).rejects.toThrow(PUSH_DEVICE_WORDS.gone);
        expect(h.rows.map((r) => r.id)).toEqual([id(1), id(3)]);
    });
});

describe('a registration names the device only in its closed shape', () => {
    it.each([
        ['Firefox on Android', 'Firefox on Android'],
        ['Mozilla/5.0 (Windows NT 10.0; Win64; x64)', null],
        ['Firefox on Android<script>', null],
        [undefined, null],
    ])('%j is stored as %j', async (label, stored) => {
        await savePushSubscription(ME, { endpoint: ep(9), keys: KEYS }, label);
        expect(h.upserts.at(-1)?.user_agent).toBe(stored);
    });
});
