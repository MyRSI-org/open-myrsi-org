import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// The ack (`user:ack_release` → lib/db/releaseNotices.ts ackRelease)
// =============================================================================
// Dismissal is per member per release line, on `users.release_seen_version`. The ack writes the
// SERVER's line (RELEASE_KEY) and nothing else — a client value is compared, never stored; a tab
// from another line writes nothing. Self + org scoped, a zero-row update is not an ack, it is
// idempotent, it emits no realtime event and it never resolves owed work.
//
// The users table is a small in-memory store behind a filtering stub; the write is observed by
// its effect on the rows AND by the recorded update payload. The handler case runs the real
// `user:ack_release` entry of api/actions/user.ts against the real ackRelease (the barrel mock
// delegates to it), so the action → db wiring is executed, not asserted by reading source.

const h = vi.hoisted(() => ({
    users: [] as Array<Record<string, unknown>>,
    updates: [] as Array<{ payload: Record<string, unknown>; filters: Array<[string, unknown]> }>,
    failUpdate: null as null | { code: string; message: string },
    resolveCalls: 0,
    broadcastCalls: 0,
}));

function usersBuilder() {
    const q = { filters: [] as Array<[string, unknown]>, update: undefined as undefined | Record<string, unknown>, returning: '' };
    const settle = () => {
        if (!q.update) return { data: null, error: null };
        h.updates.push({ payload: { ...q.update }, filters: [...q.filters] });
        if (h.failUpdate) return { data: null, error: h.failUpdate };
        const hit = h.users.filter(r => q.filters.every(([c, v]) => r[c] === v));
        for (const r of hit) Object.assign(r, q.update);
        return { data: q.returning ? hit.map(r => ({ id: r.id })) : null, error: null };
    };
    const b: Record<string, unknown> = {
        update: (p: Record<string, unknown>) => { q.update = p; return b; },
        select: (cols: string) => { q.returning = cols; return b; },
        eq: (c: string, v: unknown) => { q.filters.push([c, v]); return b; },
        then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(settle()).then(onF, onR),
    };
    return b;
}

vi.mock('../lib/db/common', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/db/common')>();
    return {
        ...actual,
        supabase: { from: (t: string) => { if (t !== 'users') throw new Error(`unexpected table ${t}`); return usersBuilder(); } },
        broadcastToOrg: () => { h.broadcastCalls++; },
    };
});
// If the ack ever reached for the spine, this is what it would call.
vi.mock('../lib/db/notifications', () => ({
    resolveNotifications: async () => { h.resolveCalls++; return 0; },
    notify: async () => ({ written: 0 }),
}));
vi.mock('../lib/push', () => ({ sendPushToUsers: async () => undefined }));
// The action module talks to the lib/db barrel; route the one entry under test to the REAL reader
// module (which itself sits on the stubbed common above).
vi.mock('../lib/db', async () => {
    const real = await import('../lib/db/releaseNotices');
    return { ackRelease: real.ackRelease };
});

const { ackRelease } = await import('../lib/db/releaseNotices');
const { RELEASE_KEY } = await import('../lib/version');
const { userActions } = await import('../api/actions/user');

const ORG = 'org-1';
const OTHER_ORG = 'org-2';
const SELF = 8;

const row = (over: Record<string, unknown> = {}) => ({ id: SELF, organization_id: ORG, release_seen_version: null, name: 'Member Eight', ...over });
const selfRow = () => h.users.find(r => r.id === SELF && r.organization_id === ORG);

beforeEach(() => {
    h.users = [row(), row({ id: 9 })];
    h.updates = [];
    h.failUpdate = null;
    h.resolveCalls = 0;
    h.broadcastCalls = 0;
});

describe('the ack writes the server\'s release line', () => {
    it('with no client version: writes RELEASE_KEY on the viewer\'s own row and answers acked', async () => {
        const r = await ackRelease(SELF, ORG);
        expect(r).toEqual({ acked: true, version: RELEASE_KEY });
        expect(selfRow()?.release_seen_version).toBe(RELEASE_KEY);
        // Nobody else's row moved.
        expect(h.users.find(u => u.id === 9)?.release_seen_version).toBeNull();
    });

    it('the write is exactly { release_seen_version: RELEASE_KEY }, filtered by id AND org', async () => {
        await ackRelease(SELF, ORG, RELEASE_KEY);
        expect(h.updates).toEqual([{ payload: { release_seen_version: RELEASE_KEY }, filters: [['id', SELF], ['organization_id', ORG]] }]);
    });

    it('is idempotent', async () => {
        expect(await ackRelease(SELF, ORG, RELEASE_KEY)).toEqual({ acked: true, version: RELEASE_KEY });
        expect(await ackRelease(SELF, ORG, RELEASE_KEY)).toEqual({ acked: true, version: RELEASE_KEY });
        expect(selfRow()?.release_seen_version).toBe(RELEASE_KEY);
    });
});

describe('a client version from another line writes nothing', () => {
    it.each([['15.9'], ['16.1'], ['16.0.0-dev'], [null], [16], [{ v: '16.0' }]])('version %j → acked:false, the server line, no write', async (v) => {
        const r = await ackRelease(SELF, ORG, v);
        expect(r).toEqual({ acked: false, version: RELEASE_KEY });
        expect(h.updates).toEqual([]);
        expect(selfRow()?.release_seen_version).toBeNull();
    });
});

describe('scope and failure', () => {
    it('a same-id row in ANOTHER org is not the viewer\'s: zero rows move, not acked', async () => {
        h.users = [row({ organization_id: OTHER_ORG })];
        const r = await ackRelease(SELF, ORG);
        expect(r).toEqual({ acked: false, version: RELEASE_KEY });
        expect(h.users[0].release_seen_version).toBeNull();
    });

    it('a missing org throws before any write', async () => {
        await expect(ackRelease(SELF, undefined)).rejects.toThrow(/organizationId is required/);
        expect(h.updates).toEqual([]);
    });

    it('a DB error throws the generic message, never the raw Postgrest one', async () => {
        h.failUpdate = { code: '42703', message: 'column users.release_seen_version does not exist' };
        await expect(ackRelease(SELF, ORG)).rejects.toThrow('Failed to record the release as read');
    });
});

describe('the ack is not a notification event', () => {
    it('never resolves owed work and never broadcasts', async () => {
        await ackRelease(SELF, ORG);
        await ackRelease(SELF, ORG, '15.9');
        expect(h.resolveCalls).toBe(0);
        expect(h.broadcastCalls).toBe(0);
    });
});

describe('the action: user:ack_release', () => {
    it('is registered and runs the ack with the dispatcher-forced actor — extra payload keys are never written', async () => {
        const handler = userActions['user:ack_release'] as unknown as (p: Record<string, unknown>) => Promise<unknown>;
        expect(typeof handler).toBe('function');
        const r = await handler({ userId: SELF, organizationId: ORG, version: RELEASE_KEY, release_seen_version: '99.9', user: { id: SELF, permissions: [] } });
        expect(r).toEqual({ acked: true, version: RELEASE_KEY });
        expect(h.updates).toEqual([{ payload: { release_seen_version: RELEASE_KEY }, filters: [['id', SELF], ['organization_id', ORG]] }]);
    });

    it('passes the client version through to be compared', async () => {
        const handler = userActions['user:ack_release'] as unknown as (p: Record<string, unknown>) => Promise<unknown>;
        expect(await handler({ userId: SELF, organizationId: ORG, version: '15.9' })).toEqual({ acked: false, version: RELEASE_KEY });
        expect(h.updates).toEqual([]);
    });
});
