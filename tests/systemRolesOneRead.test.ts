import { describe, it, expect, vi, beforeEach } from 'vitest';

// getSystemRoles shares one roles read in flight per organisation: callers that ask together on a cold cache (a boot's parallel
// reads, the dispatcher and the query gate) send it once. What is cached and when is unchanged; a read begun before an
// invalidate (Repair's flag write, a re-seed) is joined by nobody who asks after it, and never puts its answer in the cache
// (lib/cache.ts generations).
const ORG = '00000000-0000-4000-8000-0000000000a1';
const h = vi.hoisted(() => ({
    reads: 0,
    rows: [] as Array<Record<string, unknown>>,
    fail: null as null | 'error' | 'throw',
    /** Each read answers only when told (its rows as they were when it was sent). */
    hold: false,
    pending: [] as Array<() => void>,
}));
vi.mock('../lib/supabaseServer.js', () => {
    const from = (table: string) => {
        if (table !== 'roles') throw new Error(`unexpected table ${table}`);
        h.reads++;
        let systemOnly = false;
        const b: Record<string, unknown> = {};
        b.select = () => b;
        b.order = () => b;
        b.eq = (col: string) => { if (col === 'is_system') systemOnly = true; return b; };
        const snapshot = h.rows.map((r) => ({ ...r }));
        if (h.hold) {
            b.then = (ok: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => new Promise((resolve) => {
                h.pending.push(() => resolve({ data: snapshot.filter((r) => !systemOnly || r.is_system), error: null }));
            }).then(ok, rej);
            return b;
        }
        b.then = (ok: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => new Promise((resolve) => setTimeout(resolve, 5)).then(() => {
            if (h.fail === 'throw') throw new TypeError('fetch failed');
            if (h.fail === 'error') return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
            return { data: h.rows.filter((r) => !systemOnly || r.is_system), error: null };
        }).then(ok, rej);
        return b;
    };
    return { supabase: { from }, handleSupabaseError: () => undefined };
});

import { getSystemRoles } from '../lib/db/common';
import { cache } from '../lib/cache';

const SEEDED = [
    { id: 1, name: 'Client', is_system: true }, { id: 2, name: 'Member', is_system: true },
    { id: 3, name: 'Dispatcher', is_system: true }, { id: 4, name: 'Admin', is_system: true },
];
const five = () => Promise.allSettled(Array.from({ length: 5 }, () => getSystemRoles(ORG)));

beforeEach(() => {
    cache.clear();
    Object.assign(h, { reads: 0, rows: SEEDED.map((r) => ({ ...r })), fail: null, hold: false, pending: [] });
});

describe('getSystemRoles on a cold cache', () => {
    it('five calls at once send one roles read, and all five answer it; the next call is served from the cache', async () => {
        const answers = await five();
        expect(h.reads).toBe(1);
        for (const a of answers) expect(a).toMatchObject({ status: 'fulfilled', value: { client: { id: 1 }, admin: { id: 4 } } });
        await getSystemRoles(ORG);
        expect(h.reads).toBe(1);
    });

    it('a read that throws is shared: all five refused by it, and the next call reads again', async () => {
        h.fail = 'throw';
        const answers = await five();
        expect(h.reads).toBe(1);
        expect(answers.every((a) => a.status === 'rejected')).toBe(true);
        h.fail = null;
        await expect(getSystemRoles(ORG)).resolves.toMatchObject({ client: { id: 1 } });
        expect(h.reads).toBe(2);
    });

    it('a read that answers an error is shared (its fallback too), not cached, and the next call reads again', async () => {
        h.fail = 'error';
        const answers = await five();
        // The primary read and its fallback, once for all five.
        expect(h.reads).toBe(2);
        for (const a of answers) expect(a).toMatchObject({ status: 'fulfilled', value: { client: undefined } });
        h.fail = null;
        await expect(getSystemRoles(ORG)).resolves.toMatchObject({ client: { id: 1 } });
        expect(h.reads).toBe(3);
    });

    it("a Client that cannot be placed is shared once and not cached: the next call after the first settled reads again", async () => {
        // Two system roles named Client: which is the Client cannot be told.
        h.rows = [...SEEDED.map((r) => ({ ...r })), { id: 5, name: 'Client', is_system: true }];
        const answers = await five();
        expect(h.reads).toBe(1);
        for (const a of answers) expect(a).toMatchObject({ status: 'fulfilled' });
        expect((answers[0] as PromiseFulfilledResult<{ client?: unknown }>).value.client ?? null).toBeNull();
        await getSystemRoles(ORG);
        expect(h.reads).toBe(2);
    });
});

describe('a read begun before an invalidate', () => {
    const KEY = `system_roles:${ORG}`;
    const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
    const settleAll = async () => { while (h.pending.length) { h.pending.shift()!(); await flush(); } };
    beforeEach(() => { h.hold = true; });

    it('a caller after the invalidate sends its own read and is answered by it; the older read landing after caches nothing', async () => {
        const before = getSystemRoles(ORG);
        await flush();
        expect(h.reads).toBe(1);
        // A Client role recreated: the write lands and the key is invalidated while the first read is out.
        h.rows[0] = { id: 9, name: 'Client', is_system: true };
        cache.invalidate(KEY);
        const after = getSystemRoles(ORG);
        await flush();
        expect(h.reads).toBe(2);
        // The newer read answers first, the older one after it.
        h.pending.pop()!(); await flush();
        await expect(after).resolves.toMatchObject({ client: { id: 9 } });
        await settleAll();
        await expect(before).resolves.toMatchObject({ client: { id: 1 } });
        expect(cache.get<{ client?: { id: number } }>(KEY)?.client?.id).toBe(9);
        await expect(getSystemRoles(ORG)).resolves.toMatchObject({ client: { id: 9 } });
        expect(h.reads).toBe(2);
    });

    it('a prefix invalidated, or the cache cleared, cuts a read in flight the same way', async () => {
        for (const cut of [() => cache.invalidatePrefix('system_roles:'), () => cache.clear()]) {
            cache.clear();
            h.reads = 0;
            const before = getSystemRoles(ORG);
            await flush();
            cut();
            const after = getSystemRoles(ORG);
            await flush();
            expect(h.reads).toBe(2);
            await settleAll();
            await Promise.all([before, after]);
        }
    });

    it('callers asking together with no invalidate between still share one read', async () => {
        const two = [getSystemRoles(ORG), getSystemRoles(ORG)];
        await flush();
        expect(h.reads).toBe(1);
        await settleAll();
        for (const a of await Promise.all(two)) expect(a).toMatchObject({ client: { id: 1 } });
        expect(cache.get<{ client?: { id: number } }>(KEY)?.client?.id).toBe(1);
    });

    // The reviewer's probe: Repair's own read after its flag write places the Client.
    it("Repair's read after its flag write, while a member's read is in flight: a fresh read, the Client placed", async () => {
        // Before Repair: the Client carries no system flag, so it cannot be placed (never cached; every request reads).
        h.rows = [
            { id: 10, name: 'Client', is_system: false }, { id: 11, name: 'Member', is_system: true },
            { id: 12, name: 'Dispatcher', is_system: true }, { id: 13, name: 'Admin', is_system: true },
        ];
        const memberRequest = getSystemRoles(ORG);
        await flush();
        // Its first read (the system roles: three) answers; its fallback read of every role is now in flight.
        h.pending.shift()!(); await flush();
        expect(h.reads).toBe(2);
        // Repair writes the flag and drops the cached placement (lib/db/system.ts repairDatabase), then reads again.
        h.rows[0].is_system = true;
        cache.invalidate(KEY);
        const repairRead = getSystemRoles(ORG);
        await flush();
        expect(h.reads).toBe(3);
        await settleAll();
        const [m, r] = await Promise.all([memberRequest, repairRead]);
        expect(m.client?.id ?? null).toBeNull();
        expect(r.client?.id).toBe(10);
    });
});
