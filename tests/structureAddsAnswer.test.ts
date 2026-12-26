import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// What a console add answers, and a refused one is refused.
// =============================================================================
// The console draws its new row at the act's answer, so each add answers the row's id (and nothing else of the row), through
// the action's own handler. The specialisation and the certificate never read their insert's error, so a refused insert was
// reported as saved (and the specialisation's update the same): now the words reach the caller and nothing is announced.
// =============================================================================

const h = vi.hoisted(() => ({
    inserts: [] as Array<{ table: string; row: Record<string, unknown>; select: string | null }>,
    rows: {} as Record<string, Record<string, unknown> | null>,
    fail: new Set<string>(),
}));
const { PG } = vi.hoisted(() => ({ PG: { code: '23514', message: 'new row violates check constraint "x"' } }));

vi.mock('../lib/supabaseServer.js', () => {
    const builder = (table: string) => {
        let verb = 'select';
        let insert: { table: string; row: Record<string, unknown>; select: string | null } | null = null;
        const error = () => (h.fail.has(`${table}:${verb}`) ? PG : null);
        const answer = () => ({ data: error() ? null : verb === 'insert' ? { id: 900, organization_id: 'never read' } : (h.rows[table] ?? null), error: error(), count: 0 });
        const b: Record<string, unknown> = new Proxy({}, {
            get(_t, p: string) {
                if (p === 'then') {
                    return (resolve: (v: unknown) => unknown) => Promise.resolve().then(() => {
                        const a = answer();
                        return { ...a, data: a.data === null ? [] : [a.data] };
                    }).then(resolve);
                }
                if (p === 'insert') return (row: Record<string, unknown>) => { verb = 'insert'; insert = { table, row, select: null }; h.inserts.push(insert); return b; };
                if (p === 'update' || p === 'delete' || p === 'upsert') return () => { verb = p; return b; };
                if (p === 'select') return (cols?: string) => { if (insert) insert.select = cols ?? null; return b; };
                if (p === 'single' || p === 'maybeSingle') return async () => answer();
                return () => b;
            },
        });
        return b;
    };
    return {
        supabase: { from: builder, rpc: async () => ({ data: null, error: null }) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
    };
});

const { adminActions } = await import('../api/actions/admin');
const { capturedRealtimeSignals, resetRealtimeCapture } = await import('./helpers/realtimeCapture');
const ORG = '11111111-1111-4111-8111-111111111111';
const run = (action: keyof typeof adminActions, payload: Record<string, unknown>) =>
    Promise.resolve((adminActions[action] as (p: unknown) => unknown)({ organizationId: ORG, userId: 7, user: { id: 7, permissions: [] }, ...payload }));

beforeEach(() => {
    h.inserts = [];
    h.rows = {};
    h.fail = new Set();
    resetRealtimeCapture();
});

const ADDS: Array<[keyof typeof adminActions, string, Record<string, unknown>, string]> = [
    ['admin:add_specialization', 'specialization_tags', { tagData: { name: 'Medic' } }, 'The specialisation was not added.'],
    ['admin:add_certification', 'certifications', { certData: { name: 'Pilot' } }, 'The certificate was not added.'],
    ['admin:add_commendation', 'commendations', { commendData: { name: 'Star', reputationValue: 5 } }, 'The commendation was not added.'],
    ['admin:add_role', 'roles', { roleData: { name: 'Analyst', description: '' } }, 'Could not create the permission set.'],
    ['admin:add_service_type', 'service_types', { name: 'Medical', icon: 'a', color: 'b', isActive: true }, 'Failed to add service type'],
];

describe('a console add answers its new row\'s id', () => {
    it.each(ADDS)('%s: the id alone, read by the insert\'s own `id` select, and the org hears it', async (action, table, payload) => {
        expect(await run(action, payload)).toEqual({ id: 900 });
        expect(h.inserts).toHaveLength(1);
        expect(h.inserts[0]).toMatchObject({ table, select: 'id', row: { organization_id: ORG } });
        expect(capturedRealtimeSignals().map((s) => s.event)).toEqual(['reference_update']);
    });

    it.each(ADDS)('%s: a refused insert is refused in words, answers nothing and announces nothing', async (action, table, payload, words) => {
        h.fail.add(`${table}:insert`);
        await expect(run(action, payload)).rejects.toThrow(words);
        expect(capturedRealtimeSignals()).toEqual([]);
    });

    it('a refused specialisation update is refused in words too', async () => {
        h.fail.add('specialization_tags:update');
        await expect(run('admin:update_specialization', { tagData: { id: 3, name: 'Medic' } })).rejects.toThrow('The specialisation was not saved.');
        expect(capturedRealtimeSignals()).toEqual([]);
    });
});
