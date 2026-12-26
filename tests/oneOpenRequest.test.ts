import { describe, it, expect, vi, beforeEach } from 'vitest';

// One open request a client, and one mover of a client's reputation at a time: a count that failed is never "none", two
// filings at once are one request, two outcomes at once both count, and a lifted lock never writes over an outcome's points.
// Nothing is filed or moved under a hold that could not be had (lib/db/shortLease.ts over try_acquire_cron_lock).
const h = vi.hoisted(() => {
    const s = {
        rows: {} as Record<string, Array<Record<string, any>>>,
        locks: new Map<string, string>(),
        rpcError: null as null | { code: string },
        countError: null as null | { code: string },
        countNull: false,
        counts: 0,
        history: [] as Array<{ from: number; to: number; reason: string }>,
        /** Every answer is a turn of the event loop later, so two callers really interleave. */
        turn: () => new Promise<void>((r) => { setImmediate(r); }),
    };
    const from = (table: string) => {
        const preds: Array<(r: any) => boolean> = [];
        let verb = 'select', body: any = null, head = false;
        const run = async () => {
            await s.turn();
            const rows = (s.rows[table] ??= []);
            if (verb === 'insert') { rows.push({ ...body }); return { data: [{ ...body }], error: null }; }
            const hit = rows.filter((r) => preds.every((p) => p(r)));
            if (verb === 'delete') {
                if (table === 'cron_locks') { for (const [k, v] of [...s.locks]) if (preds.every((p) => p({ job_name: k, worker_id: v }))) s.locks.delete(k); }
                return { data: null, error: null };
            }
            if (verb === 'update') { for (const r of hit) Object.assign(r, body); return { data: hit.map((r) => ({ ...r })), error: null }; }
            if (head) {
                s.counts++;
                return s.countError ? { data: null, count: null, error: s.countError } : { data: null, count: s.countNull ? null : hit.length, error: null };
            }
            return { data: hit.map((r) => ({ ...r })), error: null };
        };
        const b: any = {
            select: (_c: unknown, o?: { head?: boolean }) => { if (o?.head) head = true; return b; },
            insert: (p: any) => { verb = 'insert'; body = p; return b; },
            update: (p: any) => { verb = 'update'; body = p; return b; },
            delete: () => { verb = 'delete'; return b; },
            eq: (c: string, v: unknown) => { preds.push((r) => r[c] === v); return b; },
            in: (c: string, v: unknown[]) => { preds.push((r) => v.includes(r[c])); return b; },
            is: (c: string, v: unknown) => { preds.push((r) => (r[c] ?? null) === v); return b; },
            neq: () => b, not: () => b, or: () => b, order: () => b, limit: () => b, ilike: () => b,
            single: async () => { const r = await run() as any; return { data: r.data?.[0] ?? null, error: r.error }; },
            maybeSingle: async () => { const r = await run() as any; return { data: r.data?.[0] ?? null, error: r.error }; },
            then: (ok: any, bad: any) => run().then(ok, bad),
        };
        return b;
    };
    const rpc = async (fn: string, a: any) => {
        await s.turn();
        if (fn !== 'try_acquire_cron_lock') return { data: null, error: { code: '42883' } };
        if (s.rpcError) return { data: null, error: s.rpcError };
        if (s.locks.has(a.p_job_name)) return { data: null, error: null };
        s.locks.set(a.p_job_name, a.p_worker_id);
        return { data: true, error: null };
    };
    return { s, supabase: { from, rpc } };
});
vi.mock('../lib/db/common.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    broadcastToOrg: vi.fn(),
    getSystemRoles: async () => ({ client: { id: 1, name: 'Client' } }),
}));
vi.mock('../lib/db/notifications.js', () => ({ createNotification: vi.fn(), notify: vi.fn(async () => ({ recipientIds: [], notificationIds: [] })), resolveNotifications: vi.fn(async () => 0) }));
vi.mock('../lib/push.js', () => ({ sendPushToStaff: vi.fn(async () => undefined) }));
vi.mock('../lib/audit', () => ({ securityAudit: () => undefined }));
vi.mock('../lib/db/duty.js', () => ({ getDutyReading: async () => ({ mode: 'availability', onDutyCount: 1 }), readDutySettings: vi.fn() }));
vi.mock('../lib/db/alliances/priority.js', () => ({ partnerStampAtFiling: async () => null }));
vi.mock('../lib/db/users.js', () => ({
    // admin_adjust_reputation: the whole number, and its history line.
    adminAdjustUserReputation: async (userId: number, to: number, _by: number, reason: string) => {
        await h.s.turn();
        const u = h.s.rows.users.find((r) => r.id === userId)!;
        h.s.history.push({ from: u.reputation, to, reason });
        u.reputation = to;
    },
}));

const { createServiceRequest, FILING_BUSY_WORDS, FILING_UNCHECKED_WORDS } = await import('../lib/db/requests');
const { REQUEST_PARTY_INFO_MAX, REQUEST_PARTY_HANDLES_MAX, REQUEST_PARTY_WORDS } = await import('../lib/requestParty');
const { moveClientReputation, REPUTATION_BUSY_WORDS } = await import('../lib/db/reputationMoves');
const { liftClientRequestLock } = await import('../lib/db/clientRequestLock');

const ORG = 'org-1';
const CLIENT = 42;
const req = { serviceType: 'Medical', location: 'Port Olisar', description: 'help', urgency: 'Medium' } as never;
const file = (userId = CLIENT) => createServiceRequest(req, userId, ORG, 'client_home');
const filed = () => (h.s.rows.service_requests ?? []).filter((r) => r.client_id === CLIENT);
const score = () => h.s.rows.users.find((r) => r.id === CLIENT)!.reputation;
const move = (delta: number) => moveClientReputation(ORG, CLIENT, delta, 1, 7, `by ${delta}`);

beforeEach(() => {
    h.s.rows = { users: [{ id: CLIENT, organization_id: ORG, reputation: 60, role_id: 1 }, { id: 43, organization_id: ORG, reputation: 60, role_id: 1 }, { id: 7, organization_id: ORG, reputation: 60, role_id: 2 }], service_requests: [],
        service_types: [{ id: 901, organization_id: ORG, name: 'Medical', is_active: true }] };
    h.s.locks.clear();
    Object.assign(h.s, { rpcError: null, countError: null, countNull: false, counts: 0, history: [] });
});

describe('one open request a client', () => {
    it('is filed, and the hold is let go', async () => {
        await expect(file()).resolves.toMatchObject({ status: 'Submitted' });
        expect(filed()).toHaveLength(1);
        expect(h.s.locks.size).toBe(0);
        await expect(file()).rejects.toThrow('already have an active service request');
    });

    it('two sent at once are one request, and the other is told so', async () => {
        const answers = await Promise.allSettled([file(), file(), file()]);
        expect(answers.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
        expect(filed()).toHaveLength(1);
        const words = answers.flatMap((a) => (a.status === 'rejected' ? [(a.reason as Error).message] : []));
        for (const w of words) expect([FILING_BUSY_WORDS, 'Action Blocked: You already have an active service request in progress.']).toContain(w);
    });

    it('one that landed between the first count and the hold refuses the second', async () => {
        const first = file();
        // Filed by another door once the first counts are out and before the hold is taken.
        const counted = async () => { while (h.s.counts === 0) await h.s.turn(); h.s.rows.service_requests.push({ id: 'SR-X', organization_id: ORG, client_id: CLIENT, status: 'Submitted' }); };
        await Promise.all([counted(), expect(first).rejects.toThrow('already have an active service request')]);
        expect(filed().map((r) => r.id)).toEqual(['SR-X']);
    });

    it.each([
        ['a count that failed', () => { h.s.countError = { code: '57014' }; }],
        ['a count that did not come', () => { h.s.countNull = true; }],
        ['a hold that could not be asked for', () => { h.s.rpcError = { code: '57014' }; }],
    ])('%s files nothing and says it could not be checked', async (_what, act) => {
        act();
        await expect(file()).rejects.toThrow(FILING_UNCHECKED_WORDS);
        expect(filed()).toEqual([]);
        expect(h.s.locks.size).toBe(0);
    });

    it('another client\'s filing is not held up', async () => {
        await Promise.all([file(), file(43)]);
        expect(h.s.rows.service_requests).toHaveLength(2);
    });

    it('a filing whose write threw lets the hold go', async () => {
        h.s.rows.service_requests = new Proxy([] as any[], { get: (t, p) => { if (p === 'push') throw new Error('write lost'); return (t as any)[p]; } });
        await expect(file()).rejects.toThrow('write lost');
        expect(h.s.locks.size).toBe(0);
    });
});

describe('one mover of a client\'s reputation at a time', () => {
    it('every move at once counts, each from where the last left it', async () => {
        await Promise.all([move(5), move(-3), move(4)]);
        expect(score()).toBe(66);
        expect(h.s.history.map((x) => x.from)).toHaveLength(3);
        for (let i = 1; i < h.s.history.length; i++) expect(h.s.history[i].from).toBe(h.s.history[i - 1].to);
    });

    it('stays within 0 and 100', async () => {
        await move(-500);
        expect(score()).toBe(0);
        await move(500);
        expect(score()).toBe(100);
    });

    it('a lifted lock and an outcome at once keep both, in some order', async () => {
        h.s.rows.users[0].reputation = 8;
        const [lift] = await Promise.allSettled([
            liftClientRequestLock({ organizationId: ORG, actorId: 7, targetUserId: CLIENT, reason: 'Settled.' }),
            move(5),
        ]);
        // The lift first: 11 then 16. The outcome first: 13, over the floor, and the lift says they are not locked.
        expect(lift.status === 'fulfilled' ? score() === 16 : score() === 13).toBe(true);
    });

    it('somebody no longer on the Client role is not moved', async () => {
        h.s.rows.users[0].role_id = 2;
        expect(await move(5)).toBe(false);
        expect(score()).toBe(60);
    });

    it('nothing is moved under a hold that could not be had', async () => {
        h.s.rpcError = { code: '57014' };
        await expect(move(5)).rejects.toThrow(REPUTATION_BUSY_WORDS);
        expect(score()).toBe(60);
        expect(h.s.history).toEqual([]);
    });
});

// The party a filing names is bounded before anything is read or written (every board read carries it).
describe('the party a filing names', () => {
    const fileWith = (extra: Record<string, unknown>) => createServiceRequest({ ...(req as object), ...extra } as never, CLIENT, ORG, 'client_home');
    const refusal = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { message: string; httpStatus?: number; clientCode?: string });

    it.each([
        ['a party status past the bound', { partyInfo: 'A'.repeat(REQUEST_PARTY_INFO_MAX + 1) }, REQUEST_PARTY_WORDS.infoLong],
        ['a party status that is not text', { partyInfo: { a: 1 } }, REQUEST_PARTY_WORDS.infoText],
        ['handles that are no list', { secondaryClientHandles: 'Kestrel' }, REQUEST_PARTY_WORDS.handlesList],
        ['a handle not shaped like one', { secondaryClientHandles: ['Kestrel', 'two words'] }, REQUEST_PARTY_WORDS.handleShape],
        ['a handle that is no string', { secondaryClientHandles: [{ x: 1 }] }, REQUEST_PARTY_WORDS.handleShape],
        ['more handles than a party holds', { secondaryClientHandles: Array.from({ length: REQUEST_PARTY_HANDLES_MAX + 1 }, (_, i) => `h${i}`) }, REQUEST_PARTY_WORDS.handlesMany],
        ['a thousand handles', { secondaryClientHandles: Array.from({ length: 1000 }, (_, i) => `h${i}`) }, REQUEST_PARTY_WORDS.handlesMany],
    ])('%s is refused in words, 400, and nothing is read or filed', async (_what, extra, words) => {
        const e = await refusal(fileWith(extra));
        expect(e).toMatchObject({ message: words, httpStatus: 400, clientCode: 'REQUEST_PARTY' });
        expect(h.s.counts).toBe(0);
        expect(filed()).toEqual([]);
    });

    it('a party within the bounds is filed cleaned: the status stripped of markup, the handles trimmed and once each', async () => {
        await fileWith({ partyInfo: ' <b>All injured</b>, 1 ship ', secondaryClientHandles: [' Kestrel ', 'kestrel', 'Sparrow_2'] });
        expect(filed()[0]).toMatchObject({ party_info: 'All injured, 1 ship', secondary_client_handles: ['Kestrel', 'Sparrow_2'] });
    });

    it('none named is none: no status and an empty party', async () => {
        await fileWith({});
        expect(filed()[0]).toMatchObject({ party_info: null, secondary_client_handles: [] });
    });
});
