import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// home_layout rides the SELF read only, never the roster
// =============================================================================
// `users.home_layout` is a self-only preference (the member's home arrangement). The two
// readers that carry the self row — the boot bundle's `currentUser` and `user_detail?id=self` —
// both go through getUserById → USER_SELECT_QUERY, so the column rides THAT projection alone.
// The roster list (USER_LIST_SELECT_QUERY: every member, ROSTER_CAP rows, on every `main` fetch
// by every member) must not select it: it would be read for everyone and then stripped for all
// but self. And the second User projection, blankSensitiveUserFields (minifyUser / toMiniUser),
// must agree with userFilters and blank it.
//
// The stub below is a PROJECTING client: it returns the seeded row cut down to the columns
// the query string actually names, top level, the way PostgREST does — so a column that
// leaves the select leaves the row, and the real getUserById + the real mapper decide what
// the User carries. The fallback branch of getUserById (the full query fails → the LIST
// query) is how the roster projection is executed through a real function.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    /** Every select string the users table received, in order. */
    selects: [] as string[],
    /** When set, the NEXT users select whose string satisfies it fails with this error. */
    failWhen: null as null | { test: (select: string) => boolean; error: { code: string; message: string } },
}));

/**
 * PostgREST-style top-level projection of a select string: `id, name, role:roles!inner(...)`
 * → ['id', 'name', 'role']. Commas inside an embed's parentheses do not split.
 */
function topLevelKeys(select: string): string[] {
    const keys: string[] = [];
    let depth = 0;
    let cur = '';
    for (const ch of select) {
        if (ch === '(') depth++;
        if (ch === ')') depth--;
        if (ch === ',' && depth === 0) { keys.push(cur); cur = ''; continue; }
        cur += ch;
    }
    keys.push(cur);
    return keys.map(k => k.trim()).filter(Boolean).map(k => k.split(':')[0].split('!')[0].split('(')[0].trim());
}

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, unknown]> = [];
        let selected: string[] | null = null;
        let selectString = '';
        const rowsFor = () => (h.rows[table] ?? [])
            .filter(row => filters.every(([c, v]) => v === null ? (row[c] === null || row[c] === undefined) : row[c] === v))
            .map(row => selected ? Object.fromEntries(selected.filter(k => k in row).map(k => [k, row[k]])) : row);
        const settle = () => {
            if (table === 'users' && h.failWhen && h.failWhen.test(selectString)) {
                const { error } = h.failWhen; h.failWhen = null;
                return { data: null, error };
            }
            return { data: rowsFor(), error: null };
        };
        const builder: Record<string, unknown> = {
            select: (cols?: string) => { if (table === 'users' && typeof cols === 'string') { selectString = cols; h.selects.push(cols); selected = topLevelKeys(cols); } return builder; },
            eq: (c: string, v: unknown) => { filters.push([c, v]); return builder; },
            is: (c: string, v: unknown) => { filters.push([c, v]); return builder; },
            in: () => builder,
            order: () => builder,
            limit: () => builder,
            single: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error ?? (s.data && s.data.length === 0 ? { code: 'PGRST116', message: 'no rows' } : null) }; },
            maybeSingle: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(settle()).then(onF, onR),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error }: { error: unknown }) => { if (error) throw error; },
        getSystemRoles: async () => ({}),
        broadcastToOrg: () => undefined,
        safeFetch: async (q: unknown, fb: unknown) => { try { const r = await (q as Promise<{ data?: unknown }>); return r?.data ?? fb; } catch { return fb; } },
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => undefined,
    };
});
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));

const { getUserById, USER_SELECT_QUERY, USER_LIST_SELECT_QUERY } = await import('../lib/db/users');
const { minifyUser, toMiniUser } = await import('../lib/db/mappers');
const { stripSensitiveUserFields, stripSensitiveUserFieldsBulk } = await import('../lib/db/userFilters');

const ORG = 'org-1';
const SELF = 8;
const OTHER = 9;
const LAYOUT = { v: 1, widgets: [{ key: 'assigned_work', size: 'L' }, { key: 'on_duty_now', size: 'S' }] };

const userRow = (id: number, extra: Record<string, unknown> = {}) => ({
    id, organization_id: ORG, created_at: '2026-09-01T00:00:00.000Z', discord_id: `d-${id}`, name: `Member ${id}`, avatar_url: null,
    rsi_handle: `handle${id}`, reputation: 100, role_id: 2, rank_id: null, unit_id: null, clearance_level_id: null, position_id: null,
    secondary_position_id: null, job_title: null, is_duty: false, admin_notes: null, personnel_notes: null, voice_channel_name: null,
    deleted_at: null, rsi_handle_pending: null, rsi_verification_code: null, probation_start: null, probation_end: null,
    display_name: null, timezone: null, date_format: null, is_affiliate: false, is_vip: false, tenure_start_date: null,
    tokens_valid_from: null, home_layout: LAYOUT,
    role: { id: 2, name: 'Member', description: null, role_permissions: [{ permission: { name: 'request:accept' } }] },
    rank: null, unit: null, position: null, secondaryPosition: null, clearance_level: null, limiting_markers: [],
    specializations: [], certifications: [], commendations: [], conductRecord: [],
    ...extra,
});

beforeEach(() => {
    h.rows = { users: [userRow(SELF), userRow(OTHER, { home_layout: { v: 1, widgets: [{ key: 'intel', size: 'M' }] } })] };
    h.selects.length = 0;
    h.failWhen = null;
});

describe('the two projections', () => {
    it('USER_SELECT_QUERY (the by-id / self detail read) names home_layout at the top level; USER_LIST_SELECT_QUERY (the roster) does not', () => {
        expect(topLevelKeys(USER_SELECT_QUERY)).toContain('home_layout');
        expect(topLevelKeys(USER_LIST_SELECT_QUERY)).not.toContain('home_layout');
        // …and neither hides it inside an embed.
        expect(USER_LIST_SELECT_QUERY).not.toMatch(/home_layout/);
    });
});

describe('getUserById — the self read carries the arrangement', () => {
    it('reads home_layout through USER_SELECT_QUERY and maps it to a parsed homeLayout', async () => {
        const user = await getUserById(SELF, ORG);
        expect(h.selects).toHaveLength(1);
        expect(topLevelKeys(h.selects[0])).toContain('home_layout');
        expect(user?.homeLayout).toEqual(LAYOUT);
    });

    it('a stored arrangement that is not a layout maps to null (the parser, not a passthrough)', async () => {
        h.rows.users[0].home_layout = { v: 2, widgets: 'nope' };
        const user = await getUserById(SELF, ORG);
        expect(user?.homeLayout).toBeNull();
    });

    it('the roster projection (the fallback branch runs USER_LIST_SELECT_QUERY for real) carries NO homeLayout — the column was never selected', async () => {
        h.failWhen = { test: (s) => topLevelKeys(s).includes('home_layout'), error: { code: '42703', message: 'column does not exist' } };
        const user = await getUserById(SELF, ORG);
        expect(h.selects).toHaveLength(2);
        expect(topLevelKeys(h.selects[1])).not.toContain('home_layout');
        expect(user).toBeDefined();
        expect(user?.id).toBe(SELF);
        expect(user?.homeLayout).toBeUndefined();
    });
});

describe('the two User projections agree: self only', () => {
    it('minifyUser / toMiniUser blank homeLayout (the public projection of ANOTHER member)', async () => {
        const full = await getUserById(OTHER, ORG);
        expect(full?.homeLayout).toBeDefined();
        expect(minifyUser(full)?.homeLayout).toBeUndefined();
        expect(toMiniUser(h.rows.users[1] as never)?.homeLayout).toBeUndefined();
    });

    it('stripSensitiveUserFields keeps it for self and drops it for everyone else, whatever they hold', async () => {
        const full = await getUserById(OTHER, ORG);
        expect(stripSensitiveUserFields(full!, { id: OTHER, role: 'Member', permissions: [] }).homeLayout).toEqual(full!.homeLayout);
        expect(stripSensitiveUserFields(full!, { id: SELF, role: 'Admin', permissions: ['admin:access', 'user:view:roster', 'admin:user:manage_clearance'] })).not.toHaveProperty('homeLayout');
        const bulk = stripSensitiveUserFieldsBulk([full!], { id: SELF, role: 'Admin', permissions: ['admin:access'] });
        expect(bulk[0]).not.toHaveProperty('homeLayout');
    });
});
