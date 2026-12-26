import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The durable security record (lib/db/platform.ts persistSecurityEvent): the same event by the same person from the same
// address in a minute is one row that says how many more it stood for, and a reach into another organisation has a budget
// no flood of sign-in noise can spend.
const h = vi.hoisted(() => ({ rows: [] as Array<Record<string, any>>, insertFails: false, updateFails: false }));
vi.mock('../lib/supabaseServer.js', () => {
    const from = () => {
        let verb = '', body: any = null, id: unknown = null;
        const b: any = {
            insert: (r: any) => { verb = 'insert'; body = r; return b; },
            update: (p: any) => { verb = 'update'; body = p; return b; },
            select: () => b,
            eq: (_c: string, v: unknown) => { id = v; return b; },
            maybeSingle: async () => {
                if (h.insertFails) return { data: null, error: { code: '57014' } };
                const row = { ...body, id: h.rows.length + 1 };
                h.rows.push(row);
                return { data: { id: row.id }, error: null };
            },
            then: (ok: (v: unknown) => unknown) => {
                if (verb === 'update') {
                    if (h.updateFails) return ok({ error: { code: '57014' } });
                    Object.assign(h.rows.find((r) => r.id === id)!, body);
                }
                return ok({ error: null });
            },
        };
        return b;
    };
    return { supabase: { from }, handleSupabaseError: () => undefined };
});

const { persistSecurityEvent, _resetSecurityEventDedup } = await import('../lib/db/platform');

const CROSS = 'authz.cross_org.denied';
const walk = (targetUserId: number, over: Record<string, unknown> = {}) => persistSecurityEvent({ event: CROSS, outcome: 'denied', actorUserId: 5, actorIp: '203.0.113.9', organizationId: 'org-1', targetUserId, ...over });

beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-11-25T12:00:00.000Z') });
    Object.assign(h, { rows: [], insertFails: false, updateFails: false });
    _resetSecurityEventDedup();
});
afterEach(() => { vi.useRealTimers(); });

describe('one row a minute, and how many it stood for', () => {
    it('a walk through a hundred ids is one row and the number', async () => {
        for (let i = 0; i < 100; i++) await walk(i);
        expect(h.rows).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.rows).toHaveLength(1);
        expect(h.rows[0]).toMatchObject({ event: CROSS, actor_user_id: '5', details: { targetUserId: 0, repeated: 99 } });
    });

    it('one denial alone is one row with no count, and the next minute is a row of its own', async () => {
        await walk(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.rows[0].details).toEqual({ targetUserId: 1 });
        await walk(2);
        await walk(3);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.rows.map((r) => r.details)).toEqual([{ targetUserId: 1 }, { targetUserId: 2, repeated: 1 }]);
    });

    it('another event, person or address is another row', async () => {
        await walk(1);
        await walk(1, { actorUserId: 6 });
        await walk(1, { actorIp: '203.0.113.10' });
        await walk(1, { event: 'authz.ownership.denied' });
        expect(h.rows).toHaveLength(4);
    });

    it('a row that was not written carries nothing, and a count that could not be written breaks nothing', async () => {
        h.insertFails = true;
        await walk(1);
        await walk(2);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.rows).toEqual([]);
        h.insertFails = false;
        h.updateFails = true;
        await walk(3);
        await walk(4);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(h.rows).toHaveLength(1);
        await walk(5);
        expect(h.rows).toHaveLength(2);
    });
});

describe('a reach into another organisation has its own budget', () => {
    it('no flood of other events spends it, and it is bounded itself', async () => {
        for (let i = 0; i < 400; i++) await persistSecurityEvent({ event: 'portal.auth.failed', outcome: 'denied', actorIp: `198.51.100.${i}` });
        const low = h.rows.length;
        expect(low).toBe(200);
        for (let i = 0; i < 400; i++) await walk(i, { actorUserId: 10_000 + i });
        expect(h.rows.length - low).toBe(300);
        await vi.advanceTimersByTimeAsync(60_001);
        await walk(1, { actorUserId: 77 });
        expect(h.rows.length - low).toBe(301);
    });

    it('nor does it spend theirs', async () => {
        for (let i = 0; i < 400; i++) await walk(i, { actorUserId: 10_000 + i });
        await persistSecurityEvent({ event: 'authz.ownership.denied', outcome: 'denied', actorUserId: 1 });
        await persistSecurityEvent({ event: 'authz.role_escalation.denied', outcome: 'denied', actorUserId: 1 });
        expect(h.rows.slice(-2).map((r) => r.event)).toEqual(['authz.ownership.denied', 'authz.role_escalation.denied']);
    });
});
