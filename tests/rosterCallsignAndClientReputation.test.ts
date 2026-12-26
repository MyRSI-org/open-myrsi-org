import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// What the boot roster carries about a person (the REAL lib/db.ts over a row stub)
// =============================================================================
// Two things the lanes left to the fold, both on the one read every member's app starts from:
//
//  1. The callsign. Every users select embeds `profile:member_profiles!…(callsign)`, but until
//     toUser mapped it no roster row and no self user carried one, so every "shown with your name"
//     surface was blank. PostgREST sends the to-one embed as an object (or null); an array is
//     normalised. A row read WITHOUT the embed says nothing (undefined), never "no callsign".
//  2. A Client's reputation on the roster. Reputation is a client object: the strip keeps it for
//     self and for a subject on the system Client ROLE ID, and for nobody else. getState stripped
//     the roster with NO ctx, so staff lost every Client's reputation on the boot bundle (the
//     `main` refresh, stripped in api/query.ts with the ctx, put it back). An unreadable role list
//     is "Client role unknown" — no reputation for anyone but self, fail closed.

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    const state = { rows: {} as Record<string, Row[]>, failRoles: false, throwRoles: false };
    function makeBuilder(table: string) {
        const eqs: Array<[string, unknown]> = [];
        const iss: Array<[string, unknown]> = [];
        let head = false;
        let counted = false;
        let limitN = Infinity;
        let selected = '';
        const settle = () => {
            // Every roles read but the roster's own read of its roles' grants (that one failing fails the roster,
            // tests/rosterPaging.test.ts); here the Client role is what cannot be told.
            if (table === 'roles' && state.failRoles && !selected.includes('grants:')) return { data: null, count: null, error: { code: '57014', message: 'timeout' } };
            // The system-roles read alone (the org's role list feeds other slices, which must still load).
            if (table === 'roles' && state.throwRoles && eqs.some(([c]) => c === 'is_system')) throw new Error('socket hang up');
            const rows = (state.rows[table] || []).filter(r =>
                eqs.every(([c, v]) => c.includes('.') || String(r[c]) === String(v))
                && iss.every(([c, v]) => (v === null ? r[c] === null || r[c] === undefined : r[c] === v)));
            if (head) return { data: null, count: rows.length, error: null };
            return { data: rows.slice(0, Math.min(limitN, 1000)), count: counted ? rows.length : null, error: null };
        };
        const b: Record<string, unknown> = new Proxy({}, {
            get(_t, prop: string) {
                if (prop === 'then') return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(settle).then(resolve, reject);
                if (prop === 'select') return (c?: string, opts?: { head?: boolean; count?: string }) => { selected = c ?? ''; if (opts?.head) head = true; if (opts?.count) counted = true; return b; };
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

const { getState } = await import('../lib/db');
const { toUser } = await import('../lib/db/mappers');
const { projectSelf, stripSensitiveUserFields } = await import('../lib/db/userFilters');

const CLIENT_ROLE = 1;
const MEMBER_ROLE = 2;
const VIEWER_ID = 1;
const CLIENT_ID = 2;
const MEMBER_ID = 3;
// A board viewer on a staff role: sees the whole roster, may read a Client's reputation.
const VIEWER = { id: VIEWER_ID, role: 'Admin', roleId: 4, permissions: ['request:dispatch', 'request:triage', 'user:view:roster', 'warrant:view'] };

const userRow = (id: number, roleId: number, org: string, over: Record<string, unknown> = {}) => ({
    id, organization_id: org, deleted_at: null, name: `m${id}`, role_id: roleId, reputation: 40 + id,
    role: { id: roleId, name: 'Role', role_permissions: [] },
    ...over,
});
// `grants`: what the roster's once-per-role read answers.
const systemRoles = (org: string) => [
    { id: CLIENT_ROLE, organization_id: org, name: 'Client', is_system: true, grants: [] },
    { id: MEMBER_ROLE, organization_id: org, name: 'Member', is_system: true, grants: [] },
    { id: 3, organization_id: org, name: 'Dispatcher', is_system: true, grants: [] },
    { id: 4, organization_id: org, name: 'Admin', is_system: true, grants: [] },
];

/** Each test uses its own org: getSystemRoles caches per org. */
let orgSeq = 0;
function seed(): string {
    const org = `org-${++orgSeq}`;
    h.state.failRoles = false;
    h.state.throwRoles = false;
    h.state.rows = {
        users: [
            userRow(VIEWER_ID, 4, org, { profile: { callsign: 'Kestrel' } }),
            userRow(CLIENT_ID, CLIENT_ROLE, org, { profile: null }),
            userRow(MEMBER_ID, MEMBER_ROLE, org, { profile: [{ callsign: 'Vesper' }] }),
        ],
        roles: systemRoles(org),
        settings: [],
    };
    return org;
}
const byId = (users: Array<Record<string, unknown>>, id: number) => users.find((u) => u.id === id) as Record<string, unknown>;

beforeEach(() => { h.logger.warn.mockClear(); });

describe('the boot roster (getState) strips with the Client ROLE ID', () => {
    it("a Client subject keeps its reputation; a member subject's never rides; the viewer keeps their own", async () => {
        const org = seed();
        const state = await getState(org, VIEWER);
        expect(byId(state.users, CLIENT_ID).reputation).toBe(42);
        expect(byId(state.users, MEMBER_ID)).not.toHaveProperty('reputation');
        expect(byId(state.users, VIEWER_ID).reputation).toBe(41);
    });

    // Fold 3: a Client's score reaches only client-facing staff
    // (CLIENT_REPUTATION_PERMS). A stock member's browser gets no customer's standing.
    it("a stock MEMBER viewer gets no Client's reputation and no other member's; they keep their own", async () => {
        const org = seed();
        const { MEMBER_DEFAULT_PERMS } = await import('../lib/db/seeder');
        expect(MEMBER_DEFAULT_PERMS.length, 'vacuity: the Member defaults were read').toBeGreaterThan(5);
        const member = { id: MEMBER_ID, role: 'Member', roleId: MEMBER_ROLE, permissions: [...MEMBER_DEFAULT_PERMS] };
        const state = await getState(org, member);
        expect(byId(state.users, CLIENT_ID), 'vacuity: the Client row is on the roster').toBeDefined();
        expect(byId(state.users, CLIENT_ID)).not.toHaveProperty('reputation');
        expect(byId(state.users, VIEWER_ID)).not.toHaveProperty('reputation');
        expect(byId(state.users, MEMBER_ID).reputation).toBe(43);
    });

    it('an unreadable role list is "Client role unknown": no reputation for anyone but self (fail closed)', async () => {
        const org = seed();
        h.state.failRoles = true;
        const state = await getState(org, VIEWER);
        expect(byId(state.users, CLIENT_ID)).not.toHaveProperty('reputation');
        expect(byId(state.users, MEMBER_ID)).not.toHaveProperty('reputation');
        expect(byId(state.users, VIEWER_ID).reputation).toBe(41);
    });

    it('a role read that THROWS (the request never came back) is the same: no guess, no reputation but self, and the bundle still loads', async () => {
        const org = seed();
        h.state.throwRoles = true;
        const state = await getState(org, VIEWER);
        expect(state.users).toHaveLength(3);
        expect(byId(state.users, CLIENT_ID)).not.toHaveProperty('reputation');
        expect(byId(state.users, MEMBER_ID)).not.toHaveProperty('reputation');
        expect(byId(state.users, VIEWER_ID).reputation).toBe(41);
    });
});

describe('the callsign rides the roster and the self user', () => {
    it('every roster row carries its callsign off the profile embed (object or array); no profile row is null', async () => {
        const org = seed();
        const state = await getState(org, VIEWER);
        expect(byId(state.users, VIEWER_ID).callsign).toBe('Kestrel');
        expect(byId(state.users, MEMBER_ID).callsign).toBe('Vesper');
        expect(byId(state.users, CLIENT_ID).callsign).toBeNull();
    });

    it('a peer sees it (it has no hide switch) and the member sees their own through projectSelf', () => {
        const row = userRow(MEMBER_ID, MEMBER_ROLE, 'org-x', { profile: { callsign: 'Vesper' } });
        const user = toUser(row as unknown as Parameters<typeof toUser>[0]);
        if (!user) throw new Error('toUser returned nothing');
        expect(stripSensitiveUserFields(user, { id: 99, role: 'Member' as never, permissions: [] }, { clientRoleId: CLIENT_ROLE }).callsign).toBe('Vesper');
        expect(projectSelf(user).callsign).toBe('Vesper');
    });

    it('a row read without the embed claims nothing (undefined); a blank callsign reads as none', () => {
        const without = toUser(userRow(5, MEMBER_ROLE, 'org-x') as unknown as Parameters<typeof toUser>[0]);
        expect(without?.callsign).toBeUndefined();
        const blank = toUser(userRow(5, MEMBER_ROLE, 'org-x', { profile: { callsign: '  ' } }) as unknown as Parameters<typeof toUser>[0]);
        expect(blank?.callsign).toBeNull();
        const empty = toUser(userRow(5, MEMBER_ROLE, 'org-x', { profile: [] }) as unknown as Parameters<typeof toUser>[0]);
        expect(empty?.callsign).toBeNull();
    });
});
