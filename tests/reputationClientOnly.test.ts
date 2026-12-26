import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Reputation is a CLIENT object on the server too
// =============================================================================
// admin:get_rep_history returned a member's whole history; the newest row's new_reputation IS the number the
// strip withholds; and admin:adjust_rep still wrote a member's score that no screen shows
// (tests/retiredClientActions.test.ts). Now, by the system Client ROLE ID.
//   - admin:get_rep_history returns nothing for a non-Client subject, and refuses when the Client role
//     cannot be told;
//   - a Client subject works exactly as before (the client register's modals only ever open for one).
// The request-outcome adjustment (lib/db/requests.ts → adminAdjustUserReputation) is not this path.

const h = vi.hoisted(() => ({
    users: [] as Array<{ id: number; organization_id: string; role_id: number }>,
    history: [] as Array<Record<string, unknown>>,
    rpc: [] as Array<[string, unknown]>,
    reads: [] as string[],
    roles: { client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } } as Record<string, { id: number; name: string } | undefined>,
}));

vi.mock('../lib/db/common', () => {
    const builder = (table: string) => {
        const eqs: Array<[string, unknown]> = [];
        const b: Record<string, unknown> = {
            select: () => b,
            eq: (c: string, v: unknown) => { eqs.push([c, v]); return b; },
            order: () => b,
            limit: () => b,
            maybeSingle: async () => {
                h.reads.push(table);
                const row = h.users.find((u) => eqs.every(([c, v]) => (u as Record<string, unknown>)[c] === v));
                return { data: row ?? null, error: null };
            },
            then: (onF: (v: unknown) => unknown) => {
                h.reads.push(table);
                const rows = table === 'reputation_history' ? h.history.filter((r) => eqs.every(([c, v]) => r[c] === v)) : [];
                return Promise.resolve({ data: rows, error: null }).then(onF);
            },
        };
        return b;
    };
    return {
        supabase: {
            from: (t: string) => builder(t),
            rpc: async (name: string, args: unknown) => { h.rpc.push([name, args]); return { error: null }; },
        },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        getSystemRoles: async () => h.roles,
        broadcastToOrg: async () => undefined,
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));

const { getReputationHistoryForUser, REPUTATION_HISTORY_UNREADABLE_MESSAGE } = await import('../lib/db/users');

const ORG = 'org-1';
const CLIENT = 50;
const MEMBER = 20;
const ADMIN = 9;

beforeEach(() => {
    h.users = [
        { id: CLIENT, organization_id: ORG, role_id: 1 },
        { id: MEMBER, organization_id: ORG, role_id: 2 },
        { id: 70, organization_id: 'org-2', role_id: 1 },
    ];
    h.history = [
        { id: 1, user_id: CLIENT, admin_user_id: ADMIN, change_date: '2026-09-01T00:00:00Z', old_reputation: 50, new_reputation: 60, reason: 'ok' },
        { id: 2, user_id: MEMBER, admin_user_id: ADMIN, change_date: '2026-09-02T00:00:00Z', old_reputation: 50, new_reputation: 88, reason: 'member' },
    ];
    h.rpc = [];
    h.reads = [];
    h.roles = { client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } };
});

describe('admin:get_rep_history — nothing for a member subject', () => {
    it('a Client subject: their history, as before', async () => {
        const rows = await getReputationHistoryForUser(CLIENT, ORG);
        expect(rows.map((r) => r.id)).toEqual([1]);
    });

    it('a MEMBER subject: nothing — the history\'s newest row IS the number the strip withholds', async () => {
        expect(await getReputationHistoryForUser(MEMBER, ORG)).toEqual([]);
        expect(h.reads).not.toContain('reputation_history');
    });

    it('the Client role cannot be told: refused, never an empty history that reads as "none"', async () => {
        h.roles = {};
        await expect(getReputationHistoryForUser(CLIENT, ORG)).rejects.toThrow(REPUTATION_HISTORY_UNREADABLE_MESSAGE);
        expect(h.reads).not.toContain('reputation_history');
    });

    it('another org\'s id: nothing (the in-org guard, unchanged)', async () => {
        expect(await getReputationHistoryForUser(70, ORG)).toEqual([]);
    });
});
