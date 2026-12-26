import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// getState's assembly of the list metas (the REAL lib/db.ts over a row-store stub)
// =============================================================================
// The boot bundle is ONE flat spread of every reader plus the org's settings blob, whose keys are
// whatever rows the settings table holds. So:
//   * the computed sidecars (usersMeta / warrantsMeta / requestsMeta / requestCounts) are assigned
//     AFTER the settings spread — a stored row of the same name never stands in for them;
//   * no generic `_meta` / `counts` is ever on the bundle (the client lands the named keys first,
//     and a generic one would shadow the requests window);
//   * a failed roster read ships neither `users` nor `usersMeta` — not even a stored row of either
//     name.
// The settings rows below go through the real getAllSettings reduce, so "a settings row named
// usersMeta" is exactly what production would read.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = {
        rows: {} as Record<string, Row[]>,
        failUsers: false,
        failTables: new Set<string>(),
        duty: { mode: 'availability', onDutyCount: 0 } as { mode: string; onDutyCount: number; unknown?: true },
    };
    function makeBuilder(table: string) {
        const eqs: Array<[string, unknown]> = [];
        const iss: Array<[string, unknown]> = [];
        let head = false;
        let counted = false;
        let limitN = Infinity;
        const settle = () => {
            if (table === 'users' && state.failUsers) return { data: null, count: null, error: { code: '57014', message: 'timeout' } };
            if (state.failTables.has(table)) return { data: null, count: null, error: { code: '57014', message: 'timeout' } };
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
    getDutyReading: async () => h.state.duty,
}));

import { getDiscordState, getMainState, getOperationsState, getState } from '../lib/db';

const ORG = 'org-1';
// A board viewer, so the requests window is the org's (no responder scope to resolve).
const VIEWER = { id: 1, role: 'Admin', permissions: ['request:dispatch', 'request:triage', 'user:view:roster', 'warrant:view'] };
const setting = (key: string, value: unknown) => ({ organization_id: ORG, key, value });
const IMPOSTOR = { cap: 1, returned: 1, saturated: false, oldestIncludedAt: null, planted: true };

beforeEach(() => {
    h.state.failUsers = false;
    h.state.failTables = new Set();
    h.state.duty = { mode: 'availability', onDutyCount: 0 };
    h.state.rows = {
        users: [1, 2, 3].map(id => ({ id, organization_id: ORG, deleted_at: null, name: `m${id}`, role: { id: 1, name: 'Member', role_permissions: [] } })),
        warrants: [{ id: 'w1', organization_id: ORG, target_rsi_handle: 't', reason: 'r', action: 'Detain', status: 'Active', uec_reward: 0, created_at: '2026-09-10T00:00:00Z', updated_at: '2026-09-10T00:00:00Z' }],
        service_requests: [{ id: 'SR-000001', organization_id: ORG, client_id: 2, status: 'Submitted', created_at: '2026-09-20T10:00:00Z', request_responders: [] }],
        settings: [],
    };
});

/** The roster's roles, read once with their grants (lib/db/users.ts ROSTER_ROLE_GRANTS_SELECT); no role answered, no roster. */
const ROSTER_ROLES = [{ id: 1, organization_id: ORG, name: 'Member', grants: [] }];

describe('getState — the sidecars are the server\'s, never a stored row', () => {
    it('No retired Intelligence key rides the bundle, not even from a settings row of that name', async () => {
        h.state.rows.settings = [setting('warrants', [{ id: 'planted' }]), setting('intelTargetIndex', [{ targetId: 'planted' }]),
            setting('intelHubStats', { totalReports: 99 }), setting('activeBulletins', [{ id: 'planted' }])];
        const state = await getState(ORG, VIEWER);
        for (const k of ['warrants', 'warrantsMeta', 'intelTargetIndex', 'intelHubStats', 'activeBulletins']) expect(state).not.toHaveProperty(k);
        expect(JSON.stringify(state)).not.toContain('planted');
    });
    it('carries each meta beside its list, the ListMeta ones with exactly four keys', async () => {
        h.state.rows.roles = ROSTER_ROLES;
        const state = await getState(ORG, VIEWER);
        expect(state.users).toHaveLength(3);
        expect(state.usersMeta).toEqual({ cap: 10_000, returned: 3, saturated: false, oldestIncludedAt: null });
        // The warrant board left the bundle (advisories are Intelligence's own lazy, gated read).
        expect(state).not.toHaveProperty('warrants');
        expect(state).not.toHaveProperty('warrantsMeta');
        expect(Object.keys(state.usersMeta).sort()).toEqual(['cap', 'oldestIncludedAt', 'returned', 'saturated']);
        expect(state.requestsMeta).toMatchObject({ cap: 200, returned: 1, saturated: false, oldestIncludedId: 'SR-000001' });
        expect(state.requestCounts).toMatchObject({ all: 1 });
    });

    it('no top-level `_meta` or `counts` — not from a reader, not from a settings row of that name', async () => {
        h.state.rows.settings = [setting('_meta', IMPOSTOR), setting('counts', { open: 99 })];
        const state = await getState(ORG, VIEWER);
        expect(state).not.toHaveProperty('_meta');
        expect(state).not.toHaveProperty('counts');
    });

    it('settings rows named usersMeta / warrantsMeta / requestsMeta / requestCounts cannot shadow', async () => {
        h.state.rows.settings = [
            setting('usersMeta', IMPOSTOR), setting('warrantsMeta', IMPOSTOR),
            setting('requestsMeta', IMPOSTOR), setting('requestCounts', { open: 99 }),
            setting('brandingConfig', { name: 'Org' }),
        ];
        h.state.rows.roles = ROSTER_ROLES;
        const state = await getState(ORG, VIEWER);
        expect(state.usersMeta).toEqual({ cap: 10_000, returned: 3, saturated: false, oldestIncludedAt: null });
        expect(state).not.toHaveProperty('warrantsMeta');
        expect(state.requestsMeta).toMatchObject({ cap: 200, returned: 1 });
        expect(state.requestCounts).toMatchObject({ all: 1 });
        expect(JSON.stringify(state)).not.toContain('planted');
        // The rest of the blob still rides.
        expect(state.brandingConfig).toEqual({ name: 'Org' });
    });

    it('a failed roster read omits `users` AND `usersMeta` — a stored row of either name included', async () => {
        h.state.failUsers = true;
        h.state.rows.settings = [setting('users', [{ id: 99, name: 'Planted' }]), setting('usersMeta', IMPOSTOR)];
        const state = await getState(ORG, VIEWER);
        expect(state).not.toHaveProperty('users');
        expect(state).not.toHaveProperty('usersMeta');
        // Everything else still boots, and the answer says the roster is what it could not read.
        expect(state.requestsMeta).toMatchObject({ returned: 1 });
        expect(state.rosterUnread).toBe(true);
    });
});

// =============================================================================
// The sweep's slips: a list that could not be read is OFF the answer, never [], and a duty reading that could not be taken is
// off it too. A list that was read empty is still [].
// =============================================================================
const LISTS = [
    ['ranks', 'ranks'], ['units', 'units'], ['roles', 'roles'], ['locations', 'locations'], ['specialization_tags', 'specializationTags'],
    ['certifications', 'certifications'], ['commendations', 'commendations'], ['radio_channels', 'radioChannels'],
] as const;

describe('a reference list that could not be read is omitted, never []', () => {
    for (const [table, key] of LISTS) {
        it(`${key}`, async () => {
            const read = await getMainState(ORG) as Record<string, unknown>;
            expect(read[key]).toEqual([]);
            h.state.failTables = new Set([table]);
            const failed = await getMainState(ORG) as Record<string, unknown>;
            expect(failed).not.toHaveProperty(key);
            // The others still ride.
            for (const [, other] of LISTS) if (other !== key) expect(failed[other]).toEqual([]);
            expect(h.logger.warn).toHaveBeenCalledWith(expect.stringMatching(/reference list/), { organizationId: ORG, list: key });
        });
    }

    it("the Discord roles, and the role map's two halves together", async () => {
        expect(await getDiscordState(ORG, { config: false })).toEqual({ syncedDiscordRoles: [], rankMappings: {}, roleMappings: {} });
        h.state.failTables = new Set(['synced_discord_roles']);
        expect(await getDiscordState(ORG, { config: false })).toEqual({ rankMappings: {}, roleMappings: {} });
        h.state.failTables = new Set(['rank_mappings']);
        expect(await getDiscordState(ORG, { config: false })).toEqual({ syncedDiscordRoles: [] });
    });
});

const READER = { ...VIEWER, organizationId: ORG };
describe('the operations slice says what it could not read', () => {
    it('a template read that failed omits its key and the board stands; one that read none is []', async () => {
        // The templates' window says it held them all (nothing near its cap).
        expect(await getOperationsState(ORG, READER)).toMatchObject({ operations: [], operationTemplates: [], operationTemplatesMeta: { cap: 100, returned: 0, saturated: false, oldestIncludedAt: null } });
        h.state.failTables = new Set(['operation_templates']);
        const failed = await getOperationsState(ORG, READER);
        expect(failed).toHaveProperty('operations');
        expect(failed).not.toHaveProperty('operationTemplates');
        expect(failed).not.toHaveProperty('operationTemplatesMeta');
        expect(failed).not.toHaveProperty('operationsUnread');
    });

    it('an operations read that failed omits its key and says so, its templates read or not, on the bundle too', async () => {
        h.state.failTables = new Set(['operations']);
        const failed = await getOperationsState(ORG, READER);
        expect(failed).not.toHaveProperty('operations');
        expect(failed).toMatchObject({ operationsUnread: true, operationTemplates: [] });
        h.state.failTables = new Set(['operations', 'operation_templates']);
        expect(await getOperationsState(ORG, READER)).toEqual({ operationsUnread: true });
        expect((await getState(ORG, READER)).operationsUnread).toBe(true);
        h.state.failTables = new Set();
        h.state.rows.settings = [setting('operationsUnread', true)];
        expect(await getState(ORG, READER)).not.toHaveProperty('operationsUnread');
    });
});

describe("main's duty reading", () => {
    it('taken, it rides; not taken, neither the mode nor a count does (a 0 would be nobody on duty)', async () => {
        expect(await getMainState(ORG)).toMatchObject({ dutyMode: 'availability', onDutyCount: 0 });
        h.state.duty = { mode: 'availability', onDutyCount: 0, unknown: true };
        const unread = await getMainState(ORG);
        expect(unread).not.toHaveProperty('onDutyCount');
        expect(unread).not.toHaveProperty('dutyMode');
    });
});
