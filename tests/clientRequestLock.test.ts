import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// The audited key to a client's request lock (lib/db/clientRequestLock.ts), on the writer
// =============================================================================
// A locked client of this org (on the system Client role id, at the floor or below) moves to one over the floor, through
// the reputation history with the reason, and one canonical audit record names actor and client without the reason. A
// missing or over-long reason is refused in words (400) before anything is read; a client of another org is a cross-org
// denial; an actor on the Client role is refused by the role id; a member, or a client who is not locked, is refused in
// words. Nothing is written on any refusal.

type Row = { id: number; organization_id: string; reputation: number | null; role_id: number | null };
const h = vi.hoisted(() => ({
    users: [] as Array<{ id: number; organization_id: string; reputation: number | null; role_id: number | null }>,
    clientRoleId: 1 as number | null,
    reads: 0,
    adjust: vi.fn(async (..._a: unknown[]) => undefined),
    audit: vi.fn(),
    broadcast: vi.fn(),
}));

// The short hold (a client's one filing, a score's one mover) is this suite's: tests/oneOpenRequest.test.ts drives the rule.
vi.mock('../lib/db/shortLease.js', () => ({ withShortLease: async (_key: string, work: () => Promise<unknown>) => ({ held: true, value: await work() }) }));
vi.mock('../lib/db/common', () => ({
    supabase: {
        from: (table: string) => {
            if (table !== 'users') throw new Error(`unexpected table ${table}`);
            const filters: Array<(r: Row) => boolean> = [];
            const b = {
                select: () => b,
                in: (col: keyof Row, vals: unknown[]) => { filters.push((r) => vals.includes(r[col])); return b; },
                eq: (col: keyof Row, val: unknown) => { filters.push((r) => r[col] === val); return b; },
                limit: () => b,
                maybeSingle: async () => ({ data: h.users.filter((r) => filters.every((f) => f(r)))[0] ?? null, error: null }),
                then: (resolve: (v: unknown) => unknown) => { h.reads++; return Promise.resolve({ data: h.users.filter((r) => filters.every((f) => f(r))), error: null }).then(resolve); },
            };
            return b;
        },
    },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    getSystemRoles: async () => (h.clientRoleId === null ? { client: null } : { client: { id: h.clientRoleId } }),
    broadcastToOrg: h.broadcast,
}));
vi.mock('../lib/db/users', () => ({ adminAdjustUserReputation: h.adjust }));
vi.mock('../lib/audit', () => ({ securityAudit: h.audit }));

const { liftClientRequestLock, LOCK_LIFT_WORDS } = await import('../lib/db/clientRequestLock');
const { LOCK_LIFT_REASON_MAX, LOCK_LIFT_SCORE, REQUEST_LOCK_FLOOR } = await import('../lib/reputation');
const { RenderableDenial, SecurityDenial } = await import('../lib/errors');

const ORG = 'org-1';
const OFFICER = 7;
const LOCKED = 21;
const lift = (over: Partial<{ targetUserId: unknown; reason: unknown; actorId: number; organizationId: string }> = {}) =>
    liftClientRequestLock({ organizationId: ORG, actorId: OFFICER, targetUserId: LOCKED, reason: 'Settled the dispute.', ...over });
const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as Error & { clientCode?: string; httpStatus?: number; auditEvent?: string });
const nothingWritten = () => {
    expect(h.adjust).not.toHaveBeenCalled();
    expect(h.audit).not.toHaveBeenCalled();
    expect(h.broadcast).not.toHaveBeenCalled();
};

beforeEach(() => {
    h.users = [
        { id: OFFICER, organization_id: ORG, reputation: 50, role_id: 2 },
        { id: LOCKED, organization_id: ORG, reputation: 4, role_id: 1 },
        { id: 22, organization_id: ORG, reputation: REQUEST_LOCK_FLOOR, role_id: 1 },
        { id: 23, organization_id: ORG, reputation: REQUEST_LOCK_FLOOR + 1, role_id: 1 },
        { id: 24, organization_id: ORG, reputation: 3, role_id: 2 },
        { id: 25, organization_id: ORG, reputation: null, role_id: 1 },
        { id: 30, organization_id: 'org-2', reputation: 2, role_id: 1 },
        { id: 31, organization_id: ORG, reputation: 50, role_id: 1 },
    ];
    h.clientRoleId = 1;
    h.reads = 0;
    h.adjust.mockClear();
    h.audit.mockClear();
    h.broadcast.mockClear();
});

describe('the lift', () => {
    it('moves a locked client to one over the floor, through the history with the reason, and audits it without the reason', async () => {
        expect(await lift({ reason: '  Settled the dispute.  ' })).toEqual({ lifted: true, reputation: LOCK_LIFT_SCORE });
        expect(LOCK_LIFT_SCORE).toBe(REQUEST_LOCK_FLOOR + 1);
        expect(h.adjust).toHaveBeenCalledWith(LOCKED, LOCK_LIFT_SCORE, OFFICER, 'Request lock lifted: Settled the dispute.', ORG);
        expect(h.audit).toHaveBeenCalledTimes(1);
        const record = h.audit.mock.calls[0][0] as Record<string, unknown>;
        expect(record).toMatchObject({ event: 'admin.client_lock.lifted', organizationId: ORG, actorUserId: OFFICER, targetUserId: LOCKED, action: 'admin:lift_request_lock' });
        expect(JSON.stringify(record)).not.toContain('Settled');
        expect(h.broadcast).toHaveBeenCalledWith(ORG, 'user_update', { userId: LOCKED });
    });

    it('lifts a client exactly at the floor, and one with no score (the lock reads it as 0)', async () => {
        await lift({ targetUserId: 22 });
        await lift({ targetUserId: 25 });
        expect(h.adjust.mock.calls.map((c) => c[0])).toEqual([22, 25]);
    });

    it('a reason of exactly the bound is kept', async () => {
        const reason = 'r'.repeat(LOCK_LIFT_REASON_MAX);
        await lift({ reason });
        expect(h.adjust).toHaveBeenCalledWith(LOCKED, LOCK_LIFT_SCORE, OFFICER, `Request lock lifted: ${reason}`, ORG);
    });
});

describe('refused, nothing written', () => {
    it('no reason, a blank one or one past the bound: 400 in words, before anything is read', async () => {
        for (const reason of [undefined, '', '   ', 'r'.repeat(LOCK_LIFT_REASON_MAX + 1)]) {
            const e = await refusal(lift({ reason }));
            expect(e).toBeInstanceOf(RenderableDenial);
            const long = typeof reason === 'string' && reason.length > LOCK_LIFT_REASON_MAX;
            expect(e).toMatchObject({ httpStatus: 400, clientCode: long ? 'REASON_TOO_LONG' : 'REASON_REQUIRED', message: long ? LOCK_LIFT_WORDS.reasonTooLong : LOCK_LIFT_WORDS.reason });
        }
        expect(h.reads).toBe(0);
        nothingWritten();
    });

    it('a client of another org is a cross-org denial', async () => {
        const e = await refusal(lift({ targetUserId: 30 }));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.cross_org.denied' });
        nothingWritten();
    });

    it('an actor on the Client role is refused by the role id, whatever they hold', async () => {
        const e = await refusal(lift({ actorId: 31 }));
        expect(e).toBeInstanceOf(SecurityDenial);
        expect(e).toMatchObject({ auditEvent: 'authz.client_role.denied', message: LOCK_LIFT_WORDS.actorIsClient });
        nothingWritten();
    });

    it('a member has no lock to lift, and a client over the floor is not locked', async () => {
        expect(await refusal(lift({ targetUserId: 24 }))).toMatchObject({ clientCode: 'NOT_A_CLIENT', message: LOCK_LIFT_WORDS.notClient });
        expect(await refusal(lift({ targetUserId: 23 }))).toMatchObject({ clientCode: 'NOT_LOCKED', message: LOCK_LIFT_WORDS.notLocked });
        nothingWritten();
    });

    it('an unplaceable Client role refuses (503), never a guess', async () => {
        h.clientRoleId = null;
        expect(await refusal(lift())).toMatchObject({ clientCode: 'CLIENT_ROLE_UNKNOWN', httpStatus: 503 });
        nothingWritten();
    });

    it('a target that is not an id is refused in words', async () => {
        for (const targetUserId of [undefined, '21', 0, -1, 1.5]) {
            expect(await refusal(lift({ targetUserId }))).toMatchObject({ clientCode: 'BAD_TARGET', httpStatus: 400 });
        }
        nothingWritten();
    });

    it('fails closed on a missing org', async () => {
        await expect(lift({ organizationId: undefined as unknown as string })).rejects.toThrow('organizationId is required');
    });
});
