// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRowStore, type Call, type RowStore } from './fixtures/upliftRowStore';

// =============================================================================
// The console's Health check (`admin:db:check` → lib/db/system.ts runDatabaseHealthCheck) never passes a check it
// could not run. Every count reads its error: a failed read is a line with status UNKNOWN and no count — before,
// it came back "OK" with nothing behind it, and a failed role check read "User Role Integrity" with 0 missing.
// Against the row-store fake, with errors injected per table.
// =============================================================================

const h = vi.hoisted(() => ({ store: null as unknown as { client: { from: (t: string) => unknown } } }));

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: { from: (t: string) => h.store.client.from(t) },
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));

const { runDatabaseHealthCheck } = await import('../lib/db/system');

const ORG = 'org-health-1';
const OTHER = 'org-health-2';
let store: RowStore;

beforeEach(() => {
    store = makeRowStore({
        service_requests: [{ id: 1, organization_id: ORG }, { id: 2, organization_id: ORG }, { id: 3, organization_id: OTHER }],
        intel_reports: [{ id: 1, organization_id: ORG }],
        users: [
            { id: 1, organization_id: ORG, role_id: 4, deleted_at: null },
            { id: 2, organization_id: OTHER, role_id: null, deleted_at: null },
        ],
        operations: [{ id: 'o1', organization_id: ORG }],
        hr_applications: [],
    });
    h.store = store as unknown as typeof h.store;
});

const failOn = (table: string, how: 'error' | 'throw' = 'error') => {
    store.fail = (c: Call) => {
        if (c.table !== table) return null;
        if (how === 'throw') throw new Error('socket hang up');
        return { code: '57014', message: 'canceling statement due to statement timeout' };
    };
};

describe('runDatabaseHealthCheck — a check it could not run is never a pass', () => {
    it('every read answered: each total its count, the role check OK with none missing — all of it this org only', async () => {
        const rows = await runDatabaseHealthCheck(ORG);
        expect(rows).toEqual([
            { check: 'Total Service Requests', status: 'OK', count: 2 },
            { check: 'Total Intel Reports', status: 'OK', count: 1 },
            { check: 'User Role Integrity', status: 'OK', count: 0 },
            { check: 'Total Operations Logged', status: 'OK', count: 1 },
            { check: 'HR Case Files', status: 'OK', count: 0 },
        ]);
        // Every read is a head count scoped to the org.
        expect(store.calls).toHaveLength(5);
        for (const c of store.calls) {
            expect(c.head).toBe(true);
            expect(c.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        }
    });

    it('a total whose read failed is UNKNOWN with no count — never OK, never a number', async () => {
        failOn('intel_reports');
        const rows = await runDatabaseHealthCheck(ORG);
        expect(rows[1]).toEqual({ check: 'Total Intel Reports', status: 'UNKNOWN', count: null });
        // The others still answer.
        expect(rows[0]).toEqual({ check: 'Total Service Requests', status: 'OK', count: 2 });
        expect(rows.filter((r) => r.status === 'UNKNOWN')).toHaveLength(1);
    });

    it('a role check that could not run is never "User Role Integrity" with 0 missing', async () => {
        failOn('users');
        const rows = await runDatabaseHealthCheck(ORG);
        const role = rows[2];
        expect(role).toEqual({ check: 'User Role Integrity', status: 'UNKNOWN', count: null });
        expect(rows.some((r) => r.check === 'User Role Integrity' && r.status === 'OK')).toBe(false);
    });

    it('a read that throws is the same: UNKNOWN, and the check still answers for the rest', async () => {
        failOn('operations', 'throw');
        const rows = await runDatabaseHealthCheck(ORG);
        expect(rows[3]).toEqual({ check: 'Total Operations Logged', status: 'UNKNOWN', count: null });
        expect(rows[4]).toEqual({ check: 'HR Case Files', status: 'OK', count: 0 });
    });

    it('the error is what is read, not only the count: an answer that carries an error with a number is still a check that did not run', async () => {
        // A head count that came back with a count AND an error (a proxy or a partial answer): the number is not trusted.
        const answer = (table: string) => (table === 'intel_reports'
            ? { data: null, count: 0, error: { code: '503', message: 'upstream' } }
            : { data: null, count: 4, error: null });
        const builder = (table: string) => {
            const b = {
                select: () => b, eq: () => b, is: () => b,
                then: (resolve: (v: unknown) => unknown) => Promise.resolve(answer(table)).then(resolve),
            };
            return b;
        };
        h.store = { client: { from: builder } };
        const rows = await runDatabaseHealthCheck(ORG);
        expect(rows[1]).toEqual({ check: 'Total Intel Reports', status: 'UNKNOWN', count: null });
        expect(rows[0]).toEqual({ check: 'Total Service Requests', status: 'OK', count: 4 });
    });

    it('members with no permission set are a repairable warning with their count', async () => {
        store.tables.users.push({ id: 9, organization_id: ORG, role_id: null, deleted_at: null }, { id: 10, organization_id: ORG, role_id: null, deleted_at: '2026-01-01' });
        const rows = await runDatabaseHealthCheck(ORG);
        expect(rows[2]).toEqual({ check: 'Users Missing Role', status: 'WARNING', count: 1, action: 'Repairable' });
    });

    it('refuses to run without an org (tenant isolation)', async () => {
        await expect(runDatabaseHealthCheck(undefined)).rejects.toThrow('Organization ID is required');
        expect(store.calls).toHaveLength(0);
    });
});
