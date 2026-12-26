import { describe, it, expect, beforeEach, vi } from 'vitest';

// The boot bundle (lib/db.ts getState, the REAL assembly over a row-store stub) carries the `hr` slice, and the slice
// degrades on its own: a failed hr read leaves `hr` off the bundle, never the whole boot. A settings row named `hr` never
// stands in for the slice that could not be read.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = { rows: {} as Record<string, Row[]>, hr: null as null | (() => Promise<unknown>) };
    function makeBuilder(table: string) {
        const eqs: Array<[string, unknown]> = [];
        const iss: Array<[string, unknown]> = [];
        let head = false;
        let counted = false;
        let limitN = Infinity;
        const settle = () => {
            const rows = (state.rows[table] || []).filter(r =>
                eqs.every(([c, v]) => c.includes('.') || String(r[c]) === String(v))
                && iss.every(([c, v]) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v)));
            if (head) return { data: null, count: rows.length, error: null };
            return { data: rows.slice(0, Math.min(limitN, 1000)), count: counted ? rows.length : null, error: null };
        };
        const b: Record<string, unknown> = new Proxy({}, {
            get(_t, prop: string) {
                if (prop === 'then') return (resolve: (v: unknown) => unknown) => Promise.resolve(settle()).then(resolve);
                if (prop === 'select') return (_c?: string, opts?: { head?: boolean; count?: string }) => { if (opts?.head) head = true; if (opts?.count) counted = true; return b; };
                if (prop === 'eq') return (c: string, v: unknown) => { eqs.push([c, v]); return b; };
                if (prop === 'is') return (c: string, v: unknown) => { iss.push([c, v]); return b; };
                if (prop === 'limit') return (n: number) => { limitN = n; return b; };
                if (prop === 'single' || prop === 'maybeSingle') return async () => { const s = settle(); return { data: (s.data as Row[] | null)?.[0] ?? null, error: s.error }; };
                return () => b;
            },
        }) as Record<string, unknown>;
        return b;
    }
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), child: (): unknown => logger };
    return {
        state,
        supabase: {
            from: (t: string) => makeBuilder(t),
            rpc: async () => ({ data: null, error: null }),
            channel: () => ({ httpSend: async () => ({ success: true }) }),
            removeChannel: () => undefined,
        },
        logger,
    };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.supabase,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/db/duty.js', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/db/duty.js')>()),
    getDutyReading: async () => ({ mode: 'availability', onDutyCount: 0 }),
}));
vi.mock('../lib/db/hr.js', async (importOriginal) => {
    const real = await importOriginal<typeof import('../lib/db/hr.js')>();
    return { ...real, getHRState: (...a: Parameters<typeof real.getHRState>) => (h.state.hr ? h.state.hr() : real.getHRState(...a)) };
});

import { getState } from '../lib/db';

const ORG = 'org-1';
const VIEWER = { id: 1, role: 'Admin', permissions: ['request:dispatch', 'request:triage', 'user:view:roster', 'hr:recruiter'] };
const setting = (key: string, value: unknown) => ({ organization_id: ORG, key, value });
const SLICE = { hr: { applicants: [{ id: 'a-1' }], interviews: [], templates: [], jobs: [], transfers: [], positions: [] } };

beforeEach(() => {
    h.state.hr = null;
    h.state.rows = {
        users: [1, 2].map(id => ({ id, organization_id: ORG, deleted_at: null, name: `m${id}`, role: { id: 1, name: 'Member', role_permissions: [] } })),
        // The roster's roles, read once with their grants (ROSTER_ROLE_GRANTS_SELECT).
        roles: [{ id: 1, organization_id: ORG, name: 'Member', grants: [] }],
        service_requests: [{ id: 'SR-000001', organization_id: ORG, client_id: 2, status: 'Submitted', created_at: '2026-09-20T10:00:00Z', request_responders: [] }],
        settings: [],
    };
});

describe('getState: the hr slice degrades on its own', () => {
    it('a read hr slice rides the bundle', async () => {
        h.state.hr = async () => SLICE;
        const state = await getState(ORG, VIEWER);
        expect(state.hr).toEqual(SLICE.hr);
    });

    it('a failed hr read leaves `hr` off the bundle and the rest still boots; a settings row named `hr` never stands in', async () => {
        h.state.hr = async () => { throw new Error('readUnitOf: member 99 is not in the org'); };
        h.state.rows.settings = [setting('hr', { applicants: [{ id: 'planted' }] }), setting('brandingConfig', { name: 'Org' })];
        const state = await getState(ORG, VIEWER);
        expect(state).not.toHaveProperty('hr');
        expect(JSON.stringify(state)).not.toContain('planted');
        expect(state.users).toHaveLength(2);
        expect(state.requestsMeta).toMatchObject({ returned: 1 });
        expect(state.brandingConfig).toEqual({ name: 'Org' });
        expect(h.logger.warn).toHaveBeenCalledWith('getState: the hr slice could not be read', expect.objectContaining({ organizationId: ORG }));
    });
});

// The bundle carries the placed settings keys alone (lib/settingsKeys.ts). A row nobody placed (a new writer, a v15 row,
// a hand-edited row) and a server-only row never ride it, whatever stripSecrets would have made of them.
describe('getState: the settings blob rides as its placed keys alone', () => {
    it('a placed key rides; an unplaced key and a server-only key do not', async () => {
        h.state.hr = async () => SLICE;
        h.state.rows.settings = [
            setting('brandingConfig', { name: 'Org' }), setting('themeConfig', { enabled: true }),
            setting('webhookRelay', { target: 'planted-unplaced' }), setting('systemConfig', { appUrl: 'planted-server' }),
            setting('intelSharingConfig', { maxShareableClearance: 3 }),
        ];
        const state = await getState(ORG, VIEWER);
        expect(state.brandingConfig).toEqual({ name: 'Org' });
        expect(state.themeConfig).toEqual({ enabled: true });
        expect(state).not.toHaveProperty('webhookRelay');
        expect(state).not.toHaveProperty('systemConfig');
        expect(state).not.toHaveProperty('intelSharingConfig');
        expect(JSON.stringify(state)).not.toContain('planted');
    });
});
