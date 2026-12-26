import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// A missing member_profiles relation degrades to "no callsign"
// =============================================================================
// The login's select, the session resolver and the roster included; AND on getUserById's auth
// fallback, the query that exists to keep sign-in alive when a new migration is missing. Every
// request of every signed-in member 500'd and nobody could sign in. Now.
//   - every read that carries the embed retries ONCE without it on a relation-missing error
//     (PGRST200 / 42P01 / "Could not find a relationship"), so the member resolves with callsign
//     undefined ("not read" — toUser's own reading of an absent embed);
//   - the auth fallback (getUserById / getUserByAuthId) never names member_profiles at all.
// The stub below is PostgREST-shaped enough: it projects the seeded row to the select's top-level
// keys, refuses any select naming member_profiles while `missing` is set, and records every select.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, Array<Record<string, unknown>>>,
    selects: [] as Array<{ table: string; verb: string; select: string }>,
    /** A select naming member_profiles is refused. */
    missing: true,
    missingError: { code: 'PGRST200', message: "Could not find a relationship between 'users' and 'member_profiles' in the schema cache" } as { code: string; message: string },
    /** When set, the next users select whose string satisfies it fails with this error (one shot). */
    failOnce: null as null | { test: (s: string) => boolean; error: { code: string; message: string } },
    writes: [] as Array<{ table: string; verb: string; patch: unknown }>,
}));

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
    return keys.map((k) => k.trim()).filter(Boolean).map((k) => k.split(':')[0].split('!')[0].split('(')[0].trim());
}

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<(r: Record<string, unknown>) => boolean> = [];
        let verb = 'select';
        let selectString: string | null = null;
        let wantCount = false;
        let patch: Record<string, unknown> | null = null;
        const project = (row: Record<string, unknown>) => {
            if (selectString === null) return row;
            const keys = topLevelKeys(selectString);
            return Object.fromEntries(keys.filter((k) => k in row).map((k) => [k, row[k]]));
        };
        const settle = (): { data: Array<Record<string, unknown>> | null; error: { code: string; message: string } | null; count?: number } => {
            if (selectString !== null) h.selects.push({ table, verb, select: selectString });
            if (table === 'users' && selectString !== null && h.missing && selectString.includes('member_profiles')) {
                return { data: null, error: h.missingError };
            }
            if (table === 'users' && selectString !== null && h.failOnce && h.failOnce.test(selectString)) {
                const { error } = h.failOnce; h.failOnce = null;
                return { data: null, error };
            }
            const all = h.rows[table] ?? [];
            if (verb === 'insert' && patch) {
                const row = { id: 100 + all.length, ...patch };
                all.push(row);
                h.rows[table] = all;
                h.writes.push({ table, verb, patch });
                return { data: [project({ ...baseUser(row.id as number), ...row })], error: null };
            }
            const hit = all.filter((r) => filters.every((f) => f(r)));
            if (verb === 'update' && patch) {
                for (const r of hit) Object.assign(r, patch);
                h.writes.push({ table, verb, patch });
            }
            return { data: hit.map(project), error: null, ...(wantCount ? { count: hit.length } : {}) };
        };
        const b: Record<string, unknown> = {
            select: (cols?: string, opts?: { count?: string }) => { selectString = cols ?? ''; wantCount = opts?.count === 'exact'; return b; },
            insert: (p: Record<string, unknown>) => { verb = 'insert'; patch = p; return b; },
            update: (p: Record<string, unknown>) => { verb = 'update'; patch = p; return b; },
            eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return b; },
            is: (c: string, v: unknown) => { filters.push((r) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v)); return b; },
            gt: (c: string, v: number) => { filters.push((r) => Number(r[c]) > v); return b; },
            ilike: () => b,
            in: () => b,
            order: () => b,
            limit: () => b,
            single: async () => { const s = settle(); if (s.error) return { data: null, error: s.error }; return s.data && s.data.length === 1 ? { data: s.data[0], error: null } : { data: null, error: { code: 'PGRST116', message: 'no rows' } }; },
            maybeSingle: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) => Promise.resolve(settle()).then(onF, onR),
        };
        return b;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
        getSystemRoles: async () => ({ client: { id: 1, name: 'Client' }, member: { id: 2, name: 'Member' }, dispatcher: { id: 3, name: 'Dispatcher' }, admin: { id: 4, name: 'Admin' } }),
        broadcastToOrg: async () => undefined,
        safeFetch: async (q: unknown, fb: unknown) => { try { const r = await (q as Promise<{ data?: unknown }>); return r?.data ?? fb; } catch { return fb; } },
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => undefined,
    };
});
vi.mock('../lib/db/organizations.js', () => ({
    updateOrgMemberCount: async () => undefined,
    canAddMember: async () => ({ allowed: true }),
    calculateMemberCount: async () => 0,
    getTierLimits: async () => ({}),
}));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));

const users = await import('../lib/db/users');
const { getUserById, getUserByAuthId, findUserByDiscordId, readRosterWindow, createUser, reactivateUser, USER_SELECT_QUERY, ROSTER_SELECT, isProfileRelationMissing } = users;

const ORG = 'org-1';
const SELF = 8;

function baseUser(id: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id, organization_id: ORG, created_at: '2026-09-01T00:00:00.000Z', discord_id: `d-${id}`, name: `Member ${id}`, avatar_url: null,
        rsi_handle: `handle${id}`, reputation: 100, role_id: 2, rank_id: null, unit_id: null, clearance_level_id: null, position_id: null,
        secondary_position_id: null, job_title: null, is_duty: false, admin_notes: null, personnel_notes: null, voice_channel_name: null,
        deleted_at: null, rsi_handle_pending: null, rsi_verification_code: null, probation_start: null, probation_end: null,
        display_name: null, timezone: null, date_format: null, is_affiliate: false, is_vip: false, tenure_start_date: null,
        tokens_valid_from: null, home_layout: null, auth_user_id: `auth-${id}`,
        role: { id: 2, name: 'Member', description: null, role_permissions: [{ permission: { name: 'request:accept' } }] },
        rank: null, unit: null, position: null, secondaryPosition: null, clearance_level: null, limiting_markers: [],
        specializations: [], certifications: [], commendations: [], conductRecord: [],
        profile: { callsign: `Call${id}` },
        ...extra,
    };
}

const usersSelects = () => h.selects.filter((s) => s.table === 'users').map((s) => s.select);

beforeEach(() => {
    // The roster reads its roles' grants once (ROSTER_ROLE_GRANTS_SELECT), apart from its rows.
    h.rows = { users: [baseUser(SELF), baseUser(9)], security_clearances: [], service_requests: [], roles: [{ id: 2, organization_id: ORG, grants: [{ permission: { name: 'request:accept' } }] }] };
    h.selects = [];
    h.writes = [];
    h.missing = true;
    h.failOnce = null;
    h.missingError = { code: 'PGRST200', message: "Could not find a relationship between 'users' and 'member_profiles' in the schema cache" };
});

describe('Sign-in and the session still resolve, with no callsign', () => {
    it('getUserById (the session resolver): one refused read, one read without the embed, the member resolves', async () => {
        const user = await getUserById(SELF, ORG);
        expect(user?.id).toBe(SELF);
        expect(user?.callsign).toBeUndefined();
        expect(usersSelects()).toHaveLength(2);
        expect(usersSelects()[0]).toBe(USER_SELECT_QUERY);
        expect(usersSelects()[1]).not.toMatch(/member_profiles/);
        // Nothing else of the self read was dropped: home_layout still rides the detail select.
        expect(topLevelKeys(usersSelects()[1])).toContain('home_layout');
    });

    it.each([
        ['42P01 (undefined table)', { code: '42P01', message: 'relation "public.member_profiles" does not exist' }],
        ['the words alone', { code: 'XX000', message: 'Could not find a relationship between users and member_profiles' }],
    ])('a relation-missing error spelled as %s retries too', async (_label, err) => {
        h.missingError = err;
        expect((await getUserById(SELF, ORG))?.id).toBe(SELF);
    });

    it('the AUTH FALLBACK never names member_profiles (it exists to survive a missing migration)', async () => {
        h.missing = false;
        // The full query fails for another reason (a new column missing), so the fallback runs.
        h.failOnce = { test: (s) => topLevelKeys(s).includes('home_layout'), error: { code: '42703', message: 'column does not exist' } };
        const user = await getUserById(SELF, ORG);
        expect(user?.id).toBe(SELF);
        expect(usersSelects()).toHaveLength(2);
        expect(usersSelects()[1]).not.toMatch(/member_profiles/);
        expect(user?.callsign).toBeUndefined();
    });

    it('getUserByAuthId: resolves without the embed, and its fallback never names it', async () => {
        expect((await getUserByAuthId('auth-8', ORG))?.id).toBe(SELF);
        h.selects = [];
        h.missing = false;
        h.failOnce = { test: (s) => topLevelKeys(s).includes('home_layout'), error: { code: '42703', message: 'column does not exist' } };
        expect((await getUserByAuthId('auth-8', ORG))?.id).toBe(SELF);
        expect(usersSelects()[1]).not.toMatch(/member_profiles/);
    });

    it('findUserByDiscordId (the login\'s own read) resolves the member', async () => {
        const user = await findUserByDiscordId('d-8', ORG);
        expect(user?.id).toBe(SELF);
        expect(user?.callsign).toBeUndefined();
    });

    it('createUser (a first sign-in) and reactivateUser (a returning one) write and return the member', async () => {
        const created = await createUser({ discordId: 'd-new', name: 'New', avatarUrl: 'https://cdn.example/a.png', rsiHandle: 'NewPilot', isAdmin: false, organizationId: ORG });
        expect(created?.name).toBe('New');
        expect(h.writes.filter((w) => w.table === 'users' && w.verb === 'insert')).toHaveLength(1);
        h.rows.users[1].deleted_at = '2026-09-01T00:00:00.000Z';
        const back = await reactivateUser(9, { name: 'Back' }, ORG);
        expect(back?.id).toBe(9);
    });

    it('the roster reads whole, with no callsigns (never "no roster")', async () => {
        const w = await readRosterWindow(ORG);
        expect(w.failed).toBe(false);
        if (w.failed) return;
        expect(w.rows.map((r) => (r as { id: number }).id)).toEqual([SELF, 9]);
        expect(usersSelects().filter((s) => s.includes('member_profiles'))).toHaveLength(1); // one refusal, then the rest without it
        // The retry is the roster's own select minus the embed (never the list select, whose role carries its grants).
        expect(usersSelects()[0]).toBe(ROSTER_SELECT);
        expect(topLevelKeys(usersSelects()[1])).toEqual(topLevelKeys(ROSTER_SELECT).filter((k) => k !== 'profile'));
        expect(usersSelects()[1]).not.toMatch(/role_permissions/);
        // Each row's role carries its grants as the list select's embed did.
        for (const r of w.rows) expect(r.role?.role_permissions).toEqual([{ permission: { name: 'request:accept' } }]);
    });
});

// Fold 2: the two readers the fold wrapped that no case reached. Neither is a sign-in path, but the
// record page and the admin fan-out (getAdmins) must not 500 for a missed 012 either.
describe('The record\'s subject read and getAdmins retry without the embed too', () => {
    it('getUserForRecord: one refused read, one without the embed; the member and their award ids resolve', async () => {
        h.rows.users[0].commendations = [{ id: 901, commendation: { id: 71 } }];
        const found = await users.getUserForRecord(SELF, ORG);
        expect(found?.user.id).toBe(SELF);
        expect(found?.user.callsign).toBeUndefined();
        expect(found?.commendationAwardIds).toEqual([901]);
        expect(usersSelects()).toHaveLength(2);
        expect(usersSelects()[0]).toBe(USER_SELECT_QUERY);
        expect(usersSelects()[1]).not.toMatch(/member_profiles/);
        // The retry is the same detail select minus the embed (read parity with user_detail).
        expect(topLevelKeys(usersSelects()[1])).toEqual(topLevelKeys(USER_SELECT_QUERY).filter((k) => k !== 'profile'));
    });

    it('getUserForRecord: any OTHER error is a failed read (it throws), never a silent retry', async () => {
        h.missing = false;
        h.failOnce = { test: () => true, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
        await expect(users.getUserForRecord(SELF, ORG)).rejects.toThrow(/Failed to load member/);
        expect(usersSelects()).toHaveLength(1);
    });

    it('getAdmins: one refused read, one without the embed; the org\'s Admin-role holders resolve', async () => {
        h.rows.users[1].role_id = 4;
        const admins = await users.getAdmins(ORG);
        expect(admins.map((u) => u.id)).toEqual([9]);
        expect(admins[0].callsign).toBeUndefined();
        expect(usersSelects()).toHaveLength(2);
        expect(usersSelects()[0]).toBe(USER_SELECT_QUERY);
        expect(usersSelects()[1]).not.toMatch(/member_profiles/);
    });

    it('applied both read once, with the callsign', async () => {
        h.missing = false;
        h.rows.users[1].role_id = 4;
        expect((await users.getUserForRecord(SELF, ORG))?.user.callsign).toBe('Call8');
        expect((await users.getAdmins(ORG)).map((u) => u.callsign)).toEqual(['Call9']);
        expect(usersSelects()).toEqual([USER_SELECT_QUERY, USER_SELECT_QUERY]);
    });
});

describe('The callsign rides and nobody retries', () => {
    beforeEach(() => { h.missing = false; });

    it('getUserById reads once, with the callsign', async () => {
        const user = await getUserById(SELF, ORG);
        expect(user?.callsign).toBe('Call8');
        expect(usersSelects()).toEqual([USER_SELECT_QUERY]);
    });

    it('the roster carries the callsign', async () => {
        const w = await readRosterWindow(ORG);
        if (w.failed) throw new Error('roster failed');
        expect(usersSelects()).toEqual([ROSTER_SELECT]);
    });

    it('any OTHER error is not a missing relation: no silent retry without the embed', async () => {
        expect(isProfileRelationMissing({ code: '57014', message: 'canceling statement due to statement timeout' })).toBe(false);
        expect(isProfileRelationMissing(null)).toBe(false);
        expect(isProfileRelationMissing({ code: 'PGRST200', message: 'x' })).toBe(true);
    });
});
