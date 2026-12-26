import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Who holds a permission: usersHoldingPermission / userHoldsPermission, and the seven
// helpers that now ask them
// =============================================================================
// lib/db/permissionHolders.ts is the inverse of the resolver, and its defaults are the GATE's
// answer:
//
//     u ∈ usersHoldingPermission(org, P)  ⇔  live(u) ∧ ¬client(u) ∧ permissionSatisfied(resolvePermissions({ roleGrants }), P)
//
// This file proves that equivalence for EVERY catalogue permission over one fixture org (the four
// system roles, a drifted Client, an Admin missing two module permissions, ladder-only holders,
// deleted and banned members, a custom role NAMED "Client", a foreign org), then runs each OLD
// who-holds helper — copied verbatim from b7f23a8 below — against the NEW one on the same rows and
// names every accepted difference. The Supabase stub is behaviour-true (eq / in / is / gt / order
// on several columns / limit / range / head counts / the permissions + nested role embeds / dotted
// `.in('permission.name')`, and `maxRows`, PostgREST's server row cap, which trims a response below
// what it asked for), and the REAL lib/db/common.ts runs over it (getSystemRoles reads the seeded
// is_system roles).

const h = vi.hoisted(() => {
    type Row = Record<string, unknown>;
    type Pred = { op: 'eq' | 'in' | 'is' | 'gt'; col: string; val: unknown };
    type Call = { table: string; select: string; preds: Pred[]; limit: number | null; range: [number, number] | null; head: boolean };
    const state = {
        rows: {} as Record<string, Row[]>,
        /** table → the error the NEXT read of that table returns (then cleared). */
        errors: {} as Record<string, { code: string; message: string } | undefined>,
        /** Any call → an error for it (null = answer normally). */
        failWhen: null as ((c: Call) => { code: string; message: string } | null) | null,
        /** PostgREST max-rows: trims every row read BELOW what limit/range asked for (null = none). */
        maxRows: null as number | null,
        /** Called before each read settles — a test can change the rows "mid-read". */
        beforeSettle: null as ((c: Call) => void) | null,
        /** A head count that comes back without its number. */
        nullCounts: false,
        calls: [] as Call[],
    };
    const getPath = (r: Row, col: string): unknown =>
        col.split('.').reduce<unknown>((a, k) => (a && typeof a === 'object' ? (a as Row)[k] : undefined), r);
    const nameOf = (permissionId: unknown): { name: string } | null => {
        const p = (state.rows.permissions || []).find((x) => x.id === permissionId);
        return p ? { name: String(p.name) } : null;
    };
    /** The two embeds the code under test (and the OLD code below) select. */
    const hydrate = (table: string, select: string, row: Row): Row => {
        const out: Row = { ...row };
        if (table === 'role_permissions' && /permission:permissions/.test(select)) out.permission = nameOf(row.permission_id);
        if (table === 'users' && /role:roles\(/.test(select)) {
            const role = (state.rows.roles || []).find((r) => r.id === row.role_id);
            out.role = role
                ? { role_permissions: (state.rows.role_permissions || []).filter((g) => g.role_id === role.id).map((g) => ({ permission: nameOf(g.permission_id) })) }
                : null;
        }
        return out;
    };
    function makeBuilder(table: string) {
        const preds: Pred[] = [];
        let select = '';
        let head = false;
        let counted = false;
        let limitN: number | null = null;
        let rangeN: [number, number] | null = null;
        const orderBy: Array<{ col: string; ascending: boolean }> = [];
        const settle = (): { data: Row[] | null; count: number | null; error: { code: string; message: string } | null } => {
            // `preds` is the builder's own list: a beforeSettle hook that edits it changes this read.
            const call: Call = { table, select, preds, limit: limitN, range: rangeN, head };
            state.calls.push(call);
            state.beforeSettle?.(call);
            const injected = state.errors[table] ?? state.failWhen?.(call) ?? undefined;
            if (injected) { state.errors[table] = undefined; return { data: null, count: null, error: injected }; }
            const inner = /!inner/.test(select);
            let rows = (state.rows[table] || []).map((r) => hydrate(table, select, r));
            if (inner && table === 'role_permissions') rows = rows.filter((r) => r.permission);
            rows = rows.filter((r) => preds.every((p) => {
                const v = getPath(r, p.col);
                if (p.op === 'eq') return String(v) === String(p.val);
                if (p.op === 'in') return (p.val as unknown[]).map(String).includes(String(v));
                if (p.op === 'gt') return typeof v === 'number' && typeof p.val === 'number' ? v > p.val : String(v) > String(p.val);
                return p.val === null ? (v === null || v === undefined) : v === p.val;
            }));
            rows.sort((a, b) => {
                for (const { col, ascending } of orderBy) {
                    const x = a[col]; const y = b[col];
                    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
                    if (c !== 0) return ascending ? c : -c;
                }
                return 0;
            });
            if (head) return { data: null, count: state.nullCounts ? null : rows.length, error: null };
            const total = rows.length;
            if (rangeN) rows = rows.slice(rangeN[0], rangeN[1] + 1);
            if (limitN !== null) rows = rows.slice(0, limitN);
            if (state.maxRows !== null) rows = rows.slice(0, state.maxRows);
            return { data: rows, count: counted ? total : null, error: null };
        };
        const b: Record<string, unknown> = {
            select: (cols?: string, opts?: { head?: boolean; count?: string }) => {
                select = String(cols ?? '');
                if (opts?.head) head = true;
                if (opts?.count) counted = true;
                return b;
            },
            eq: (col: string, val: unknown) => { preds.push({ op: 'eq', col, val }); return b; },
            in: (col: string, val: unknown) => { preds.push({ op: 'in', col, val }); return b; },
            is: (col: string, val: unknown) => { preds.push({ op: 'is', col, val }); return b; },
            gt: (col: string, val: unknown) => { preds.push({ op: 'gt', col, val }); return b; },
            order: (col: string, opts?: { ascending?: boolean }) => { orderBy.push({ col, ascending: opts?.ascending ?? true }); return b; },
            limit: (n: number) => { limitN = n; return b; },
            range: (from: number, to: number) => { rangeN = [from, to]; return b; },
            maybeSingle: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            single: async () => { const s = settle(); return { data: s.data?.[0] ?? null, error: s.error }; },
            then: (resolve: (v: unknown) => unknown) => resolve(settle()),
        };
        return b;
    }
    const warn = vi.fn();
    const logger = { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn(), child: (): unknown => logger };
    return { state, stub: { from: (t: string) => makeBuilder(t), channel: () => ({ httpSend: async () => ({ success: true }) }), removeChannel: () => undefined }, warn, logger };
});

vi.mock('../lib/supabaseServer.js', () => ({
    supabase: h.stub,
    handleSupabaseError: ({ error, message }: { error: unknown; message: string }) => { if (error) throw new Error(message); },
}));
vi.mock('../lib/log.js', () => ({ log: h.logger }));
vi.mock('../lib/pushTransport.js', () => ({ deliverPush: vi.fn(async () => undefined), loadRecipientProfiles: vi.fn(async () => new Map()) }));
// hr.ts imports one helper from users.ts; keep the rest of that module graph out of this file.
vi.mock('../lib/db/users.js', () => ({ logHrPositionChange: vi.fn(async () => undefined) }));

import { usersHoldingPermission, userHoldsPermission, HolderLookupUnavailable, HOLDER_CAP_MAX, HOLDER_PAGE_SIZE } from '../lib/db/permissionHolders';
import { resolveAudience } from '../lib/db/notificationAudience';
import { getBanReviewerIds } from '../lib/db/bans';
import { getCraftNotifyIds } from '../lib/db/blueprints';
import { getEligibleHROfficers } from '../lib/db/hr';
import { getSystemRoles, safeFetch } from '../lib/db/common';
import { permissionSatisfied, PERMISSION_SATISFIED_BY } from '../lib/permissionImplications';
import { resolvePermissions } from '../lib/permissionResolver';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';
import { isRetiredPermission, RETIRED_PERMISSIONS } from '../lib/retiredPermissions';
import { permissionCatalogue } from './fixtures/permissionCatalogue';

type Row = Record<string, unknown>;
const ORG = 'org-h';
const FOREIGN = 'org-f';
const NOW = Date.now();
const PAST = new Date(NOW - 86_400_000).toISOString();
const FUTURE = new Date(NOW + 86_400_000).toISOString();

const CATALOGUE = [...permissionCatalogue()].sort();
const PERM_ID = new Map(CATALOGUE.map((name, i) => [name, i + 1]));
const pid = (name: string): number => {
    const id = PERM_ID.get(name);
    if (id === undefined) throw new Error(`fixture: ${name} is not in the catalogue`);
    return id;
};

// ── the fixture org ─────────────────────────────────────────────────────────────
const R = { client: 1, member: 2, dispatcher: 3, admin: 4, analyst: 5, hrLead: 6, hrManager: 7, recruiter: 8, learningManager: 9, instructor: 10, crafter: 11, namedClient: 12, empty: 13, foreign: 20 };
/** The Client role DRIFTED: grants the Roles UI refuses today, from before the lock. */
const CLIENT_DRIFT = ['blueprint:craft', 'admin:user:ban', 'gov:participate', 'request:accept', 'hr:recruiter', 'academy:manage'];
/** The Admin role is missing two module permissions (added to the catalogue after seed, repair not yet run). */
const ADMIN_MISSING = ['finance:approve', 'blueprint:craft'];
const ROLE_GRANTS: Record<number, string[]> = {
    [R.client]: [...CLIENT_DEFAULT_PERMS, ...CLIENT_DRIFT],
    [R.member]: ['request:accept', 'request:create', 'user:toggle_duty', 'intel:view', 'intel:view:clearance', 'academy:view', 'gov:participate', 'gov:view', 'hr:view'],
    [R.dispatcher]: ['admin:access', 'request:dispatch', 'request:triage', 'request:accept', 'user:toggle_duty', 'admin:config:notices'],
    [R.admin]: CATALOGUE.filter((p) => !ADMIN_MISSING.includes(p)),
    [R.analyst]: ['intel:view:clearance'],
    [R.hrLead]: ['hr:admin'],
    [R.hrManager]: ['hr:manager'],
    [R.recruiter]: ['hr:recruiter'],
    [R.learningManager]: ['academy:manage'],
    [R.instructor]: ['academy:instruct'],
    [R.crafter]: ['blueprint:craft', 'user:toggle_duty'],
    [R.namedClient]: ['finance:approve'],
    [R.empty]: [],
    [R.foreign]: CATALOGUE,
};
const ORG_ROLES = [R.client, R.member, R.dispatcher, R.admin, R.analyst, R.hrLead, R.hrManager, R.recruiter, R.learningManager, R.instructor, R.crafter, R.namedClient, R.empty];

interface U { id: number; organization_id: string; role_id: number | null; name: string; display_name: string | null; avatar_url: string | null; deleted_at: string | null }
const u = (id: number, role: number | null, over: Partial<U> = {}): U =>
    ({ id, organization_id: ORG, role_id: role, name: `Member ${id}`, display_name: null, avatar_url: null, deleted_at: null, ...over });
const USERS: U[] = [
    u(101, R.client), u(102, R.client),
    u(111, R.member), u(112, R.member, { display_name: 'Cdr Vale' }), u(113, R.member, { deleted_at: PAST }), u(114, R.member), u(115, R.member), u(116, R.member),
    u(121, R.dispatcher),
    u(131, R.admin), u(132, R.admin),
    u(141, R.analyst), u(151, R.hrLead), u(161, R.hrManager),
    u(171, R.recruiter), u(172, R.recruiter, { deleted_at: PAST }), u(173, R.recruiter),
    u(181, R.learningManager), u(191, R.instructor),
    u(201, R.crafter), u(202, R.crafter),
    u(211, R.namedClient), u(221, R.empty), u(231, null),
    u(901, R.foreign, { organization_id: FOREIGN }),
    // Another org's member pointed at THIS org's Member role: the users read is org-scoped, so never.
    u(902, R.member, { organization_id: FOREIGN }),
];
const BANS = [
    { organization_id: ORG, user_id: 114, expires_at: null, lifted_at: null },        // active, permanent
    { organization_id: ORG, user_id: 173, expires_at: FUTURE, lifted_at: null },      // active, temporary
    { organization_id: ORG, user_id: 102, expires_at: null, lifted_at: null },        // an actively banned Client
    { organization_id: ORG, user_id: 115, expires_at: PAST, lifted_at: null },        // expired
    { organization_id: ORG, user_id: 116, expires_at: null, lifted_at: PAST },        // lifted
    { organization_id: FOREIGN, user_id: 111, expires_at: null, lifted_at: null },    // another org's ban
];

function seed() {
    h.state.rows = {
        permissions: CATALOGUE.map((name) => ({ id: pid(name), name })),
        roles: [
            { id: R.client, organization_id: ORG, name: 'Client', is_system: true },
            { id: R.member, organization_id: ORG, name: 'Member', is_system: true },
            { id: R.dispatcher, organization_id: ORG, name: 'Dispatcher', is_system: true },
            { id: R.admin, organization_id: ORG, name: 'Admin', is_system: true },
            { id: R.analyst, organization_id: ORG, name: 'Analyst', is_system: false },
            { id: R.hrLead, organization_id: ORG, name: 'HR Lead', is_system: false },
            { id: R.hrManager, organization_id: ORG, name: 'HR Manager', is_system: false },
            { id: R.recruiter, organization_id: ORG, name: 'Recruiter', is_system: false },
            { id: R.learningManager, organization_id: ORG, name: 'Learning Manager', is_system: false },
            { id: R.instructor, organization_id: ORG, name: 'Instructor', is_system: false },
            { id: R.crafter, organization_id: ORG, name: 'Crafter', is_system: false },
            // A custom role NAMED "Client": the Client exclusion is by the system role's ID, never a name.
            { id: R.namedClient, organization_id: ORG, name: 'Client', is_system: false },
            { id: R.empty, organization_id: ORG, name: 'Empty', is_system: false },
            { id: R.foreign, organization_id: FOREIGN, name: 'Everything', is_system: false },
        ],
        role_permissions: Object.entries(ROLE_GRANTS).flatMap(([roleId, names]) => names.map((n) => ({ role_id: Number(roleId), permission_id: pid(n) }))),
        users: USERS.map((x) => ({ ...x })),
        organization_bans: BANS.map((b) => ({ ...b })),
    };
    h.state.errors = {};
    h.state.failWhen = null;
    h.state.maxRows = null;
    h.state.beforeSettle = null;
    h.state.nullCounts = false;
    h.state.calls = [];
    h.warn.mockClear();
}
beforeEach(seed);

// ── the oracle: the gate's answer, computed from the fixture in plain code ─────────
const live = (x: U) => x.organization_id === ORG && x.deleted_at === null;
const gateHolds = (x: U, p: string) =>
    x.role_id !== null && ORG_ROLES.includes(x.role_id) && permissionSatisfied(resolvePermissions({ roleGrants: ROLE_GRANTS[x.role_id] ?? [] }), p);
const activelyBanned = (id: number) => BANS.some((b) => b.organization_id === ORG && b.user_id === id && b.lifted_at === null
    && (b.expires_at === null || new Date(b.expires_at).getTime() > NOW));
function oracle(p: string, o: { excludeClients?: boolean; includeAdmin?: boolean; excludeBanned?: boolean } = {}): number[] {
    return USERS.filter((x) => live(x)
        && (o.excludeClients === false || x.role_id !== R.client)
        && (gateHolds(x, p) || (o.includeAdmin === true && x.role_id === R.admin))
        && (o.excludeBanned !== true || !activelyBanned(x.id)))
        .map((x) => x.id).sort((a, b) => a - b);
}
const exactRoleHolds = (roleId: number | null, p: string) => roleId !== null && (ROLE_GRANTS[roleId] ?? []).includes(p);
const sorted = (ids: readonly number[]) => [...ids].sort((a, b) => a - b);
const minus = (a: readonly number[], b: readonly number[]) => a.filter((x) => !b.includes(x));

const PROBES = [...CATALOGUE, 'nope:never'];

describe('the fixture is what it claims (so the parity below is not vacuous)', () => {
    it('the catalogue is the real one and the fixture exercises every hard case', () => {
        expect(CATALOGUE.length).toBeGreaterThan(80);
        for (const k of Object.keys(PERMISSION_SATISFIED_BY)) expect(CATALOGUE).toContain(k);
        expect(oracle('intel:view')).toContain(141);                   // ladder-only (clearance)
        expect(oracle('hr:recruiter')).toEqual(expect.arrayContaining([151, 161, 171, 173]));
        expect(oracle('finance:approve')).toEqual([211]);              // the Admin lacks it; the named-"Client" role holds it
        expect(oracle('blueprint:craft', { excludeClients: false })).toEqual([101, 102, 201, 202]);
        expect(oracle('request:accept', { excludeBanned: true })).not.toContain(114);
    });
});

describe('usersHoldingPermission ≡ the gate, for every catalogue permission', () => {
    it('defaults: live, not a Client, holds it through the ladder — ordered by id, not saturated', async () => {
        for (const p of PROBES) {
            const res = await usersHoldingPermission(ORG, p);
            expect(res.ids, p).toEqual(oracle(p));
            expect(res.saturated, p).toBe(false);
        }
    });

    it('excludeClients: false keeps the system Client role (the ban peer rule, the election quorum)', async () => {
        for (const p of PROBES) expect((await usersHoldingPermission(ORG, p, { excludeClients: false })).ids, p).toEqual(oracle(p, { excludeClients: false }));
    });

    it('excludeBanned: true drops an ACTIVE ban only — not an expired one, a lifted one, or another org\'s', async () => {
        for (const p of PROBES) expect((await usersHoldingPermission(ORG, p, { excludeBanned: true })).ids, p).toEqual(oracle(p, { excludeBanned: true }));
        const holders = (await usersHoldingPermission(ORG, 'request:accept', { excludeBanned: true })).ids;
        expect(holders).not.toContain(114);
        expect(holders).toEqual(expect.arrayContaining([111, 115, 116]));
    });

    it('includeSystemAdminRole: true is the only way an Admin who lacks P is added — the default never does', async () => {
        for (const p of PROBES) expect((await usersHoldingPermission(ORG, p, { includeSystemAdminRole: true })).ids, p).toEqual(oracle(p, { includeAdmin: true }));
        expect((await usersHoldingPermission(ORG, 'finance:approve')).ids).not.toContain(131);
        expect((await usersHoldingPermission(ORG, 'nope:never')).ids).toEqual([]);
    });

    it('countOnly is the same answer as a number (an exact head count), with and without the ban filter', async () => {
        for (const p of PROBES) {
            expect((await usersHoldingPermission(ORG, p, { countOnly: true })).count, p).toBe(oracle(p).length);
            expect((await usersHoldingPermission(ORG, p, { countOnly: true, excludeBanned: true })).count, p).toBe(oracle(p, { excludeBanned: true }).length);
        }
    });

    it('{ anyOf } is an EXACT list: hr:manager alone does not satisfy [hr:recruiter, hr:admin]', async () => {
        const ids = (await usersHoldingPermission(ORG, 'hr:recruiter', { match: { anyOf: ['hr:recruiter', 'hr:admin'] } })).ids;
        expect(ids).toContain(151);
        expect(ids).toContain(171);
        expect(ids).not.toContain(161);
        expect((await usersHoldingPermission(ORG, 'hr:recruiter')).ids).toContain(161); // …the ladder does
    });
});

describe('userHoldsPermission — the single-member answer, the same as the list', () => {
    it('for every catalogue permission and every member (and a foreign one, and a missing id)', async () => {
        const ids = [...USERS.map((x) => x.id), 999_999];
        for (const p of PROBES) {
            const expected = oracle(p);
            for (const id of ids) {
                expect(await userHoldsPermission(ORG, id, p), `${p} / ${id}`).toBe(expected.includes(id));
            }
        }
    });

    it('its options agree with the list\'s: Clients kept, banned dropped, Admin added', async () => {
        expect(await userHoldsPermission(ORG, 101, 'request:accept')).toBe(false);
        expect(await userHoldsPermission(ORG, 101, 'request:accept', { excludeClients: false })).toBe(true);
        expect(await userHoldsPermission(ORG, 114, 'request:accept')).toBe(true);
        expect(await userHoldsPermission(ORG, 114, 'request:accept', { excludeBanned: true })).toBe(false);
        expect(await userHoldsPermission(ORG, 131, 'finance:approve')).toBe(false);
        expect(await userHoldsPermission(ORG, 131, 'finance:approve', { includeSystemAdminRole: true })).toBe(true);
        expect(await userHoldsPermission(ORG, 0, 'request:accept')).toBe(false);
    });
});

// Manage Intelligence includes Verify Intelligence. A role holding intel:manage alone is a Verify holder (the review
// queue's owed work and notices go to it), written out by id so undoing the rung turns this red.
describe('a head of Intelligence (intel:manage alone) is counted as an intel:verify holder', () => {
    const HEAD_ROLE = 14;
    const HEAD = 241;
    const VERIFIER = 242;
    beforeEach(() => {
        h.state.rows.roles.push({ id: HEAD_ROLE, organization_id: ORG, name: 'Head of Intelligence', is_system: false }, { id: 15, organization_id: ORG, name: 'Verifier', is_system: false });
        h.state.rows.role_permissions.push({ role_id: HEAD_ROLE, permission_id: pid('intel:manage') }, { role_id: 15, permission_id: pid('intel:verify') });
        h.state.rows.users.push({ ...u(HEAD, HEAD_ROLE) }, { ...u(VERIFIER, 15) });
    });

    it('the list, the count and the one-member answer each name the Manage-only member; a role with neither is not', async () => {
        const verify = await usersHoldingPermission(ORG, 'intel:verify');
        expect(verify.ids).toContain(HEAD);
        expect(verify.ids).toContain(VERIFIER);
        expect(verify.ids).not.toContain(141); // intel:view:clearance reads Intelligence, never verifies
        expect(verify.ids).not.toContain(111); // the Member reads, never verifies
        expect(verify.ids.filter((id) => id === HEAD)).toHaveLength(1);
        expect((await usersHoldingPermission(ORG, 'intel:verify', { countOnly: true })).count).toBe(verify.ids.length);
        expect(await userHoldsPermission(ORG, HEAD, 'intel:verify')).toBe(true);
        expect(await userHoldsPermission(ORG, 141, 'intel:verify')).toBe(false);
    });

    it('it runs one way: a Verify-only member is no intel:manage holder', async () => {
        const manage = (await usersHoldingPermission(ORG, 'intel:manage')).ids;
        expect(manage).toContain(HEAD);
        expect(manage).not.toContain(VERIFIER);
        expect(await userHoldsPermission(ORG, VERIFIER, 'intel:manage')).toBe(false);
    });
});

describe('the walk: org roles first, org-scoped at every hop', () => {
    it('reads THIS org\'s roles, bounds role_permissions by those role ids, and never answers with another org\'s member', async () => {
        const ids = (await usersHoldingPermission(ORG, 'finance:approve', { excludeClients: false, includeSystemAdminRole: false })).ids;
        const roles = h.state.calls.find((c) => c.table === 'roles' && !c.preds.some((p) => p.col === 'is_system'));
        expect(roles?.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        const grants = h.state.calls.find((c) => c.table === 'role_permissions');
        const roleFilter = grants?.preds.find((p) => p.col === 'role_id');
        expect(sorted(roleFilter?.val as number[])).toEqual(sorted(ORG_ROLES));
        expect(roleFilter?.val).not.toContain(R.foreign);
        const users = h.state.calls.filter((c) => c.table === 'users').at(-1);
        expect(users?.preds).toContainEqual({ op: 'eq', col: 'organization_id', val: ORG });
        expect(users?.preds).toContainEqual({ op: 'is', col: 'deleted_at', val: null });
        expect(ids).not.toContain(901);
        expect(ids).not.toContain(902);
    });

    it('the Client exclusion is the system Client ROLE ID: a custom role NAMED "Client" is not excluded', async () => {
        const sys = await getSystemRoles(ORG);
        expect(sys.client?.id).toBe(R.client);
        expect((await usersHoldingPermission(ORG, 'finance:approve')).ids).toEqual([211]);
        expect((await usersHoldingPermission(ORG, 'blueprint:craft')).ids).toEqual([201, 202]); // 101/102 are on the system Client role
    });

    it('accepted (named): a member pointing at ANOTHER org\'s role holds nothing here — the gate would read that role\'s grants', async () => {
        // A corrupted row (users.role_id has no org check at the FK). The walk only trusts this
        // org's roles, so the answer is the narrower one; toUser would hand the member role 20's grants.
        h.state.rows.users.push({ ...u(241, R.foreign) });
        expect((await usersHoldingPermission(ORG, 'fleet:manage')).ids).not.toContain(241);
    });

    it('fails CLOSED without an org, before any read', async () => {
        await expect(usersHoldingPermission('', 'request:accept')).rejects.toThrow('usersHoldingPermission: organizationId is required');
        await expect(userHoldsPermission('', 111, 'request:accept')).rejects.toThrow('userHoldsPermission: organizationId is required');
        expect(h.state.calls).toEqual([]);
    });
});

/** A fixed-seed shuffle (mulberry32), so "shuffled insertion order" is the same on every run. */
function shuffle<T>(xs: readonly T[], seed = 20260923): T[] {
    const out = [...xs];
    let s = seed >>> 0;
    const rand = () => {
        s = (s + 0x6D2B79F5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

/** `n` more live members on `role`, ids `firstId…`, INSERTED in a shuffled order. Returns the ids ascending. */
function addMembers(role: number, firstId: number, n: number): number[] {
    const ids = Array.from({ length: n }, (_, i) => firstId + i);
    for (const id of shuffle(ids, firstId)) h.state.rows.users.push({ ...u(id, role) });
    return ids;
}

/** The gate's answer over whatever h.state.rows holds now (the fixture after a test grew it). */
function stateOracle(p: string, o: { excludeClients?: boolean } = {}): number[] {
    const rows = h.state.rows;
    const nameOf = new Map(rows.permissions.map((x) => [x.id, String(x.name)]));
    const orgRoles = new Set(rows.roles.filter((r) => r.organization_id === ORG).map((r) => r.id));
    const grants = new Map<unknown, string[]>();
    for (const g of rows.role_permissions) {
        const name = nameOf.get(g.permission_id);
        if (!orgRoles.has(g.role_id) || name === undefined) continue;
        grants.set(g.role_id, [...(grants.get(g.role_id) ?? []), name]);
    }
    return rows.users
        .filter((x) => x.organization_id === ORG && x.deleted_at === null && orgRoles.has(x.role_id)
            && (o.excludeClients === false || x.role_id !== R.client)
            && permissionSatisfied(resolvePermissions({ roleGrants: grants.get(x.role_id) ?? [] }), p))
        .map((x) => Number(x.id)).sort((a, b) => a - b);
}

const usersPages = () => h.state.calls.filter((c) => c.table === 'users' && !c.head);

describe('the cap', () => {
    it('keeps the first N by id, marks the answer saturated, and asks the database for N', async () => {
        const res = await usersHoldingPermission(ORG, 'request:accept', { cap: 3 });
        expect(res).toEqual({ ids: oracle('request:accept').slice(0, 3), saturated: true });
        expect(usersPages().map((c) => c.limit)).toEqual([3]);
        expect(h.warn).toHaveBeenCalledWith('usersHoldingPermission: cap hit', { organizationId: ORG, cap: 3 });
    });

    it('saturated means MORE holders than the cap: exactly the cap is a whole answer', async () => {
        const all = oracle('request:accept');
        expect(await usersHoldingPermission(ORG, 'request:accept', { cap: all.length })).toEqual({ ids: all, saturated: false });
        expect(await usersHoldingPermission(ORG, 'request:accept', { cap: all.length - 1 })).toEqual({ ids: all.slice(0, -1), saturated: true });
        expect(h.warn).toHaveBeenCalledTimes(1);
    });

    it('is clamped to HOLDER_CAP_MAX (and a nonsense cap means the max); no page asks for more than HOLDER_PAGE_SIZE', async () => {
        const added = addMembers(R.member, 10_000, HOLDER_CAP_MAX + 100);
        const all = sorted([...oracle('request:accept'), ...added]);
        for (const cap of [99_999, Number.NaN, undefined]) {
            h.state.calls = [];
            const res = await usersHoldingPermission(ORG, 'request:accept', { cap });
            expect(res.ids, String(cap)).toEqual(all.slice(0, HOLDER_CAP_MAX));
            expect(res.saturated, String(cap)).toBe(true);
            expect(usersPages().length, String(cap)).toBeGreaterThan(1);
            for (const c of usersPages()) expect(c.limit, String(cap)).toBeLessThanOrEqual(HOLDER_PAGE_SIZE);
        }
        expect(HOLDER_PAGE_SIZE).toBeLessThanOrEqual(1000);
        expect((await usersHoldingPermission(ORG, 'request:accept', { cap: 0 })).ids).toEqual(all.slice(0, 1));
    });

    it('excludeUserIds is applied AFTER the cap (where notify() applies its own) — the crafter fan-out keeps its old shape', async () => {
        const first = oracle('request:accept').slice(0, 2);
        const res = await usersHoldingPermission(ORG, 'request:accept', { cap: 2, excludeUserIds: [first[0]] });
        expect(res.ids).toEqual([first[1]]);
    });

    it('an org with more roles than the role cap is saturated — a guard must not trust the answer', async () => {
        for (let i = 0; i < 500; i++) h.state.rows.roles.push({ id: 10_000 + i, organization_id: ORG, name: `R${i}`, is_system: false });
        expect((await usersHoldingPermission(ORG, 'hr:admin')).saturated).toBe(true);
        await expect(getBanReviewerIds(ORG)).rejects.toBeInstanceOf(HolderLookupUnavailable);
    });

    it('an org with EXACTLY the role cap has read every role: not saturated, and the ban guards still answer', async () => {
        const have = h.state.rows.roles.filter((r) => r.organization_id === ORG).length;
        for (let i = 0; i < 500 - have; i++) h.state.rows.roles.push({ id: 10_000 + i, organization_id: ORG, name: `R${i}`, is_system: false });
        expect(h.state.rows.roles.filter((r) => r.organization_id === ORG)).toHaveLength(500);
        expect(await usersHoldingPermission(ORG, 'hr:admin')).toEqual({ ids: oracle('hr:admin'), saturated: false });
        expect(await getBanReviewerIds(ORG)).toEqual(oracle('admin:user:ban', { excludeClients: false }));
    });
});

// =============================================================================
// PAGED past the server's row limit. PostgREST trims every response to its max-rows (1000 by
// default, lower if an operator sets it) and says nothing. A single `.limit(2000)` users read came
// back cut at 1000 with `saturated` never set, so the ban peer rule failed OPEN. The stub's
// `maxRows` is that server cap; every answer below must be the whole answer anyway.
// =============================================================================
describe('paged past the server row limit', () => {
    /** 20 more custom roles holding the whole hr ladder, 3 members each: more grants and holders than the cap below. */
    function widen(): void {
        for (let i = 0; i < 20; i++) {
            const roleId = 300 + i;
            h.state.rows.roles.push({ id: roleId, organization_id: ORG, name: `HR ${i}`, is_system: false });
            for (const p of ['hr:recruiter', 'hr:manager', 'hr:admin']) h.state.rows.role_permissions.push({ role_id: roleId, permission_id: pid(p) });
            addMembers(roleId, 5_000 + i * 10, 3);
        }
    }

    it('for every catalogue permission: the whole answer, with users AND grants trimmed by the server', async () => {
        widen();
        h.state.maxRows = 40;   // ≥ the org's 33 roles (an unpaged, ≤ 500 read), < the grants and holders
        expect(h.state.rows.roles.filter((r) => r.organization_id === ORG).length).toBeLessThanOrEqual(40);
        expect(stateOracle('hr:recruiter').length, 'vacuity: more holders than one trimmed page').toBeGreaterThan(40);
        for (const p of PROBES) {
            h.state.calls = [];
            expect(await usersHoldingPermission(ORG, p), p).toEqual({ ids: stateOracle(p), saturated: false });
        }
        h.state.calls = [];
        await usersHoldingPermission(ORG, 'hr:recruiter');
        const grantPages = h.state.calls.filter((c) => c.table === 'role_permissions' && !c.head);
        expect(grantPages.length, 'vacuity: the grants took more than one page').toBeGreaterThan(1);
        expect(usersPages().length, 'vacuity: the holders took more than one page').toBeGreaterThan(1);
        // Keyset on id: every page after the first starts after the last id seen.
        expect(usersPages().slice(1).every((c) => c.preds.some((q) => q.op === 'gt' && q.col === 'id'))).toBe(true);
    });

    it('the ban reviewers past 1,000 are all there (the peer rule\'s list is whole), and past the cap the guard refuses', async () => {
        h.state.maxRows = 1000;
        const added = addMembers(R.admin, 20_000, 1_500);
        const reviewers = await getBanReviewerIds(ORG);
        expect(reviewers).toEqual(sorted([...oracle('admin:user:ban', { excludeClients: false }), ...added]));
        expect(reviewers.length).toBeGreaterThan(1000);
        addMembers(R.admin, 30_000, HOLDER_CAP_MAX);
        await expect(getBanReviewerIds(ORG)).rejects.toBeInstanceOf(HolderLookupUnavailable);
    });

    it('a server row limit below the cap: the capped answer is the lowest ids, and saturated', async () => {
        h.state.maxRows = 20;   // ≥ the org's 13 roles; < the 32 crafters and the cap
        const added = addMembers(R.crafter, 7_000, 30);
        const res = await usersHoldingPermission(ORG, 'blueprint:craft', { cap: 25 });
        expect(res).toEqual({ ids: sorted([201, 202, ...added]).slice(0, 25), saturated: true });
        expect(usersPages().map((c) => c.limit)).toEqual([25, 5]);
    });

    it('a head count that fails, or comes back without its number, is a failed read, never zero', async () => {
        h.state.failWhen = (c) => (c.table === 'users' && c.head ? { code: '57014', message: 'canceled' } : null);
        const err = await usersHoldingPermission(ORG, 'request:accept').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HolderLookupUnavailable);
        expect((err as HolderLookupUnavailable).step).toBe('users');
        expect((err as HolderLookupUnavailable).pgCode).toBe('57014');
        h.state.failWhen = (c) => (c.table === 'role_permissions' && c.head ? { code: '08006', message: 'down' } : null);
        const grantErr = await usersHoldingPermission(ORG, 'request:accept').catch((e: unknown) => e);
        expect(grantErr).toBeInstanceOf(HolderLookupUnavailable);
        expect((grantErr as HolderLookupUnavailable).step).toBe('role_permissions');
        expect((grantErr as HolderLookupUnavailable).pgCode).toBe('08006');
        h.state.failWhen = null;
        h.state.nullCounts = true;
        await expect(usersHoldingPermission(ORG, 'request:accept')).rejects.toBeInstanceOf(HolderLookupUnavailable);
        await expect(getBanReviewerIds(ORG)).rejects.toBeInstanceOf(HolderLookupUnavailable);
    });

    it('a server that ignores the cursor is refused, not looped on', async () => {
        h.state.maxRows = 2;
        h.state.beforeSettle = (c) => {
            if (c.table !== 'users' || c.head) return;
            const at = c.preds.findIndex((q) => q.op === 'gt');
            if (at >= 0) c.preds.splice(at, 1);
        };
        const err = await usersHoldingPermission(ORG, 'request:accept').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HolderLookupUnavailable);
        expect((err as HolderLookupUnavailable).step).toBe('users');
    });

    it('a grant removed mid-read (the rows run out before the count) refuses the answer', async () => {
        widen();
        h.state.maxRows = 40;
        let pages = 0;
        h.state.beforeSettle = (c) => {
            if (c.table !== 'role_permissions' || c.head) return;
            pages++;
            // Before the second page: one grant already read goes away, so the offsets skip one.
            if (pages === 2) h.state.rows.role_permissions = h.state.rows.role_permissions.filter((g) => !(g.role_id === R.hrLead && g.permission_id === pid('hr:admin')));
        };
        const err = await usersHoldingPermission(ORG, 'hr:recruiter').catch((e: unknown) => e);
        expect(pages).toBeGreaterThan(1);
        expect(err).toBeInstanceOf(HolderLookupUnavailable);
        expect((err as HolderLookupUnavailable).step).toBe('role_permissions');
    });

    it('a grant ADDED mid-read (a page shifts, a row comes twice) is counted once, and the last grant is still read', async () => {
        widen();
        // The LAST grant row by (role_id, permission_id) is this role's only hold on the ladder, so a
        // read that stopped one row short would lose its member.
        h.state.rows.roles.push({ id: 400, organization_id: ORG, name: 'Last', is_system: false });
        h.state.rows.role_permissions.push({ role_id: 400, permission_id: pid('hr:manager') });
        h.state.rows.users.push({ ...u(6_000, 400) });
        h.state.maxRows = 40;
        let pages = 0;
        h.state.beforeSettle = (c) => {
            if (c.table !== 'role_permissions' || c.head) return;
            pages++;
            // A grant that sorts FIRST lands before the second page: the offsets shift by one.
            if (pages === 2) h.state.rows.role_permissions.push({ role_id: R.client, permission_id: pid('hr:manager') });
        };
        const before = stateOracle('hr:recruiter');
        expect(before).toContain(6_000);
        expect(await usersHoldingPermission(ORG, 'hr:recruiter')).toEqual({ ids: before, saturated: false });
        expect(pages).toBeGreaterThan(1);
    });

    it('more than 2,000 grant rows (many names across many roles) are read WHOLE: the walk saturates on roles, never on grants', async () => {
        const names = ['fleet:manage', 'fleet:view', 'intel:create', 'intel:view', 'gov:view'].filter((n) => PERM_ID.has(n));
        expect(names).toHaveLength(5);
        const wide: number[] = [];
        for (let i = 0; i < 420; i++) {
            const roleId = 1_000 + i;
            h.state.rows.roles.push({ id: roleId, organization_id: ORG, name: `Wide ${i}`, is_system: false });
            for (const n of names) h.state.rows.role_permissions.push({ role_id: roleId, permission_id: pid(n) });
            // One member on each: the last role's must be found too.
            h.state.rows.users.push({ ...u(10_000 + i, roleId) });
            wide.push(10_000 + i);
        }
        // 420 × 5 = 2,100 grant rows of these names among the org's 433 roles (under the 500-role cap):
        // more than the old fixed 2,000-row read, which called this saturated and refused every EAM
        // (whose receive set is ~25 names) at about 114 rank roles.
        const res = await usersHoldingPermission(ORG, 'fleet:manage', { match: { anyOf: names } });
        expect(res.saturated).toBe(false);
        expect(res.ids).toEqual(expect.arrayContaining(wide));
        expect(res.ids).toContain(10_419);
        await expect(getBanReviewerIds(ORG)).resolves.toBeDefined();   // the ban permission has few grant rows: not saturated
    });
});

// =============================================================================
// Which holders survive a cap: the OLD reads had no `.order()`, so the members kept at a cap were
// whichever the database returned first. NEW keeps the lowest ids. Proven over holders INSERTED
// in a shuffled order, where the two answers differ.
// =============================================================================
describe('at a cap, NEW keeps the lowest ids (holders inserted in a shuffled order)', () => {
    it('getCraftNotifyIds (cap 50, requester dropped after): the lowest 50 by id', async () => {
        const added = addMembers(R.crafter, 4_000, 70);
        const all = sorted([201, 202, ...added]);
        const inserted = h.state.rows.users.filter((x) => x.role_id === R.crafter).map((x) => Number(x.id));
        expect(inserted.slice(0, 50), 'vacuity: insertion order is not id order').not.toEqual(all.slice(0, 50));
        const after = await getCraftNotifyIds(ORG, 202);
        expect(after).toEqual(all.slice(0, 50).filter((id) => id !== 202));
        // OLD kept the first 50 the database happened to return (here, insertion order) — the named difference.
        seed();
        addMembers(R.crafter, 4_000, 70);
        const oldCrafters = sorted(minus(await OLD_usersWithPermission(ORG, 'blueprint:craft', 50), [...CLIENTS, 202]));
        expect(oldCrafters.length).toBeGreaterThan(40);
        expect(oldCrafters).not.toEqual(all.filter((id) => id !== 202).slice(0, oldCrafters.length));
    });

    it('the academy audience (cap 500): the lowest 500 by id', async () => {
        const added = addMembers(R.learningManager, 50_000, 520);
        const res = await usersHoldingPermission(ORG, 'academy:manage', { cap: 500 });
        expect(res.ids).toEqual(sorted([...oracle('academy:manage'), ...added]).slice(0, 500));
        expect(res.saturated).toBe(true);
    });
});

describe('a failed read throws HolderLookupUnavailable naming the step — the caller decides', () => {
    it.each(['permissions', 'roles', 'role_permissions', 'users'])('%s', async (table) => {
        h.state.errors[table] = { code: '57014', message: 'canceled' };
        const err = await usersHoldingPermission(ORG, 'hr:admin').catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HolderLookupUnavailable);
        expect((err as HolderLookupUnavailable).step).toBe(table);
        expect((err as HolderLookupUnavailable).pgCode).toBe('57014');
        expect((err as Error).message).toBe('Could not check permissions. Try again.');
    });

    it('the ban read too, when bans are excluded (a ban check that failed never reads as "not banned")', async () => {
        h.state.errors.organization_bans = { code: '08006', message: 'down' };
        const err = await usersHoldingPermission(ORG, 'request:accept', { excludeBanned: true }).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(HolderLookupUnavailable);
        expect((err as HolderLookupUnavailable).step).toBe('organization_bans');
    });

    it('a Client role that cannot be placed fails closed for every holder answer: the list, the count, the one member (2026-11-03)', async () => {
        const { cache } = await import('../lib/cache');
        const client = h.state.rows.roles.find((r) => r.id === R.client) as { name: string; is_system: boolean };
        // The system Client renamed AND off the flag: three system roles left, so nothing places it.
        const was = { name: client.name, is_system: client.is_system };
        client.name = 'Customers';
        client.is_system = false;
        cache.invalidate(`system_roles:${ORG}`);
        try {
            await expect(usersHoldingPermission(ORG, 'request:accept')).rejects.toMatchObject({ step: 'system_roles' });
            await expect(usersHoldingPermission(ORG, 'request:accept', { countOnly: true })).rejects.toMatchObject({ step: 'system_roles' });
            await expect(userHoldsPermission(ORG, 111, 'request:accept')).rejects.toMatchObject({ step: 'system_roles' });
            // A caller that does not leave Clients out still has its answer.
            await expect(usersHoldingPermission(ORG, 'request:accept', { excludeClients: false })).resolves.toHaveProperty('ids');
        } finally {
            Object.assign(client, was);
            cache.invalidate(`system_roles:${ORG}`);
        }
    });

    it('userHoldsPermission throws on its own reads — so a blip is never "yes" (the crew ask)', async () => {
        h.state.errors.users = { code: '57014', message: 'canceled' };
        await expect(userHoldsPermission(ORG, 111, 'request:accept')).rejects.toBeInstanceOf(HolderLookupUnavailable);
        h.state.errors.role_permissions = { code: '57014', message: 'canceled' };
        await expect(userHoldsPermission(ORG, 111, 'request:accept')).rejects.toBeInstanceOf(HolderLookupUnavailable);
    });

    it('the ban reviewers fail CLOSED (ban:place\'s peer and last-lifter guards run on this list)', async () => {
        h.state.errors.role_permissions = { code: '57014', message: 'canceled' };
        await expect(getBanReviewerIds(ORG)).rejects.toBeInstanceOf(HolderLookupUnavailable);
    });

    it('the crafter fan-out is best-effort: nobody, and a warning', async () => {
        h.state.errors.roles = { code: '57014', message: 'canceled' };
        expect(await getCraftNotifyIds(ORG, 201)).toEqual([]);
        expect(h.warn).toHaveBeenCalledWith('getCraftNotifyIds: holder lookup failed', expect.objectContaining({ organizationId: ORG }));
    });
});

// =============================================================================
// OLD ≡ NEW, helper by helper. Every difference is named; anything else fails.
// =============================================================================
const sb = h.stub;
async function OLD_usersByPermission(organizationId: string, permission: string): Promise<number[]> {
    // lib/db/notificationAudience.ts usersByPermission + usersByRoles
    const grantRoleIds = new Set<number>();
    if (typeof permission === 'string' && permission.trim()) {
        const { data: perms } = await (sb.from('permissions') as any).select('id').eq('name', permission).limit(50);
        const permIds = (perms || []).map((p: { id: number }) => p.id);
        if (permIds.length > 0) {
            const { data: orgRoles } = await (sb.from('roles') as any).select('id').eq('organization_id', organizationId).order('id', { ascending: true }).limit(500);
            const orgRoleIds = (orgRoles || []).map((r: { id: number }) => r.id);
            if (orgRoleIds.length > 0) {
                const { data: grants } = await (sb.from('role_permissions') as any).select('role_id').in('permission_id', permIds).in('role_id', orgRoleIds).limit(2000);
                for (const g of grants || []) grantRoleIds.add((g as { role_id: number }).role_id);
            }
        }
    }
    const sys = await getSystemRoles(organizationId);
    if (sys.admin) grantRoleIds.add(sys.admin.id);
    const roleIds = [...grantRoleIds];
    if (roleIds.length === 0) return [];
    const { data } = await (sb.from('users') as any).select('id').eq('organization_id', organizationId).in('role_id', roleIds).is('deleted_at', null).order('id', { ascending: true }).limit(2000);
    return (data || []).map((x: { id: number }) => x.id);
}
async function OLD_notifyHRStaffIds(organizationId: string): Promise<number[]> {
    // lib/db/hr.ts notifyHRStaff's recipient resolution
    const { data: orgRoles } = await (sb.from('roles') as any).select('id').eq('organization_id', organizationId).order('id', { ascending: true }).limit(500);
    const orgRoleIds = (orgRoles || []).map((r: { id: number }) => r.id);
    if (orgRoleIds.length === 0) return [];
    const { data: roles } = await (sb.from('role_permissions') as any).select('role_id, permission:permissions!inner(name)').in('role_id', orgRoleIds).in('permission.name', ['hr:recruiter', 'hr:manager', 'hr:admin']).order('role_id', { ascending: true }).limit(20000);
    const roleIds = new Set<number>();
    roles?.forEach((r: { role_id: number }) => roleIds.add(r.role_id));
    const sysRoles = await getSystemRoles(organizationId);
    if (sysRoles.admin) roleIds.add(sysRoles.admin.id);
    if (roleIds.size === 0) return [];
    const { data: users } = await (sb.from('users') as any).select('id').in('role_id', Array.from(roleIds)).is('deleted_at', null).eq('organization_id', organizationId).order('id', { ascending: true }).limit(2000);
    return users?.map((x: { id: number }) => x.id) || [];
}
async function OLD_usersWithPermission(organizationId: string, permission: string, cap: number): Promise<number[]> {
    // lib/db/academy.ts usersWithPermission (cap 500); lib/db/bans.ts getBanReviewerIds (cap 500);
    // lib/db/blueprints.ts getCraftNotifyIds (cap 50, then the requester filtered) — one body, three caps.
    const { data: perms } = await (sb.from('permissions') as any).select('id').eq('name', permission).limit(50);
    const permIds = (perms || []).map((p: { id: number }) => p.id);
    if (permIds.length === 0) return [];
    const { data: roleRows } = await (sb.from('roles') as any).select('id').eq('organization_id', organizationId).limit(500);
    const roleIds = (roleRows || []).map((r: { id: number }) => r.id);
    if (roleIds.length === 0) return [];
    const { data: rp } = await (sb.from('role_permissions') as any).select('role_id').in('permission_id', permIds).in('role_id', roleIds).limit(2000);
    const grantRoleIds = [...new Set((rp || []).map((r: { role_id: number }) => r.role_id))];
    if (grantRoleIds.length === 0) return [];
    const { data: users } = await (sb.from('users') as any).select('id').eq('organization_id', organizationId).in('role_id', grantRoleIds).is('deleted_at', null).limit(cap);
    return (users || []).map((x: { id: number }) => x.id);
}
async function OLD_countEligibleVoters(organizationId: string): Promise<number> {
    // lib/db/government/elections.ts countEligibleVoters
    const { data: orgRoles } = await (sb.from('roles') as any).select('id').eq('organization_id', organizationId).order('id', { ascending: true }).limit(500);
    const orgRoleIds = (orgRoles || []).map((r: { id: number }) => r.id);
    if (orgRoleIds.length === 0) return 0;
    const { data: grants } = await (sb.from('role_permissions') as any).select('role_id, permission:permissions!inner(name)').in('role_id', orgRoleIds).in('permission.name', ['gov:participate']).order('role_id', { ascending: true }).limit(5000);
    const votingRoleIds = Array.from(new Set((grants || []).map((g: { role_id: number }) => g.role_id)));
    if (votingRoleIds.length === 0) return 0;
    const { count } = await (sb.from('users') as any).select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('role_id', votingRoleIds).is('deleted_at', null).limit(100_000);
    return count ?? 0;
}
const OLD_HR_SCOPES = new Map<string, readonly string[]>([['officer', ['hr:recruiter', 'hr:admin', 'hr:manager']], ['interviewer', ['hr:recruiter', 'hr:admin']]]);
async function OLD_getEligibleHROfficers(organizationId: string, scope: string): Promise<Array<{ id: number; name: string; avatarUrl: string }>> {
    const wanted = OLD_HR_SCOPES.get(scope) ?? [];
    const query = (sb.from('users') as any).select('id, name, display_name, avatar_url, role:roles(role_permissions(permission:permissions(name)))').eq('organization_id', organizationId).is('deleted_at', null).order('name', { ascending: true }).limit(10000);
    const rows = await safeFetch(query, [], 'Eligible HR officers fetch fail') as unknown as Array<{ id: number; name: string | null; display_name: string | null; avatar_url: string | null; role?: { role_permissions?: Array<{ permission?: { name?: string | null } | null }> | null } | null }>;
    return rows
        .filter((x) => (x.role?.role_permissions || []).some((rp) => rp.permission?.name && wanted.includes(rp.permission.name)))
        .map((x) => ({ id: x.id, name: (x.display_name && x.display_name.trim()) ? x.display_name.trim() : (x.name || 'Unknown'), avatarUrl: x.avatar_url || 'https://cdn.discordapp.com/embed/avatars/0.png' }));
}
async function OLD_canAnswerAsk(organizationId: string, memberId: number): Promise<boolean> {
    // lib/db/requests.ts assertCanAnswerAsk (true ⇔ it did not throw CANNOT_ACCEPT)
    const { data: target } = await (sb.from('users') as any).select('id, role_id').eq('id', memberId).eq('organization_id', organizationId).is('deleted_at', null).maybeSingle();
    const roleId = (target as { role_id?: number | null } | null)?.role_id ?? null;
    if (!target || !roleId) return false;
    const sys = await getSystemRoles(organizationId);
    if (sys.client && roleId === sys.client.id) return false;
    const { data: grants } = await (sb.from('role_permissions') as any).select('permission:permissions(name)').eq('role_id', roleId).order('permission_id', { ascending: true }).limit(1000);
    const names = ((grants || []) as Array<{ permission?: { name?: string } | { name?: string }[] | null }>)
        .map((rp) => (Array.isArray(rp.permission) ? rp.permission[0]?.name : rp.permission?.name))
        .filter((n): n is string => typeof n === 'string');
    return permissionSatisfied(names, 'request:accept');
}

const liveOn = (roleId: number) => USERS.filter((x) => live(x) && x.role_id === roleId).map((x) => x.id);
const CLIENTS = liveOn(R.client);
const ADMINS = liveOn(R.admin);

describe('OLD ≡ NEW — the { permission } notification audience (resolveAudience)', () => {
    it('differs ONLY by the four accepted changes, and each one is named with the permissions it touches', async () => {
        const adminDrops: string[] = [];
        const clientDrops: string[] = [];
        const ladderAdds: string[] = [];
        const retiredDrops: string[] = [];
        for (const p of PROBES) {
            seed();
            const before = sorted(await OLD_usersByPermission(ORG, p));
            seed();
            const after = sorted(await resolveAudience(ORG, { permission: p }));
            // (1) no system-Admin top-up: an Admin is told only if the Admin ROLE holds P.
            const adminTopUp = gateHolds(u(0, R.admin), p) ? [] : ADMINS;
            // (2) the system Client role is out, even when its role holds P (drift).
            const clients = CLIENTS;
            // (3) the ladder: a non-Client whose role satisfies P only by implication is now told.
            const ladder = USERS.filter((x) => live(x) && x.role_id !== R.client && gateHolds(x, p) && !exactRoleHolds(x.role_id, p)).map((x) => x.id);
            // A retired permission (lib/retiredPermissions.ts) gates nothing and is no audience.
            if (isRetiredPermission(p)) {
                expect(after, p).toEqual([]);
                if (before.length > 0) retiredDrops.push(p);
                continue;
            }
            const expected = sorted([...minus(minus(before, adminTopUp), clients), ...ladder]);
            expect(after, p).toEqual(expected);
            if (minus(before, after).some((id) => ADMINS.includes(id))) adminDrops.push(p);
            if (minus(before, after).some((id) => CLIENTS.includes(id))) clientDrops.push(p);
            if (minus(after, before).length > 0) ladderAdds.push(p);
        }
        expect(adminDrops.sort()).toEqual(['blueprint:craft', 'finance:approve', 'nope:never']);
        expect(clientDrops.sort()).toEqual([...new Set([...CLIENT_DEFAULT_PERMS, ...CLIENT_DRIFT])].sort());
        expect(ladderAdds.sort()).toEqual(['academy:instruct', 'academy:view', 'hr:manager', 'hr:recruiter', 'intel:view']);
        // vacuity: every retired name the catalogue holds had holders before, and has none now
        expect(retiredDrops.sort()).toEqual(Object.keys(RETIRED_PERMISSIONS).filter((p) => PROBES.includes(p)).sort());
        expect(retiredDrops.length).toBeGreaterThan(0);
    });
});

describe('OLD ≡ NEW — notifyHRStaff (now { permission: "hr:recruiter" })', () => {
    it('identical but for the drifted Client (their role held hr:recruiter); the Admin top-up changes nothing here (Admin holds hr:admin)', async () => {
        const before = sorted(await OLD_notifyHRStaffIds(ORG));
        seed();
        const after = sorted(await resolveAudience(ORG, { permission: 'hr:recruiter' }));
        expect(minus(before, after)).toEqual(CLIENTS);
        expect(minus(after, before)).toEqual([]);
    });
});

describe('OLD ≡ NEW — academy usersWithPermission("academy:manage")', () => {
    it('identical but for the drifted Client (academy: is denied to Clients at the dispatcher anyway)', async () => {
        const before = sorted(await OLD_usersWithPermission(ORG, 'academy:manage', 500));
        seed();
        const after = (await usersHoldingPermission(ORG, 'academy:manage', { cap: 500 })).ids;
        expect(minus(before, after)).toEqual(CLIENTS);
        expect(minus(after, before)).toEqual([]);
    });
});

describe('OLD ≡ NEW — getBanReviewerIds (the peer and last-lifter guards)', () => {
    it('identical: Clients kept (the gate keeps them), banned kept (the guard filters them itself)', async () => {
        const before = sorted(await OLD_usersWithPermission(ORG, 'admin:user:ban', 500));
        seed();
        const after = await getBanReviewerIds(ORG);
        expect(after).toEqual(before);
        expect(after).toEqual(expect.arrayContaining([...CLIENTS, 131, 132]));
    });
});

describe('OLD ≡ NEW — getCraftNotifyIds', () => {
    it('identical but for the drifted Client (canCraft keeps Clients off the board); the requester is still dropped', async () => {
        const before = sorted((await OLD_usersWithPermission(ORG, 'blueprint:craft', 50)).filter((id) => id !== 201));
        seed();
        const after = await getCraftNotifyIds(ORG, 201);
        expect(minus(before, after)).toEqual(CLIENTS);
        expect(minus(after, before)).toEqual([]);
        expect(after).toEqual([202]);
    });
});

describe('OLD ≡ NEW — countEligibleVoters (the quorum denominator)', () => {
    it('identical: Clients and banned members stay in the count', async () => {
        const before = await OLD_countEligibleVoters(ORG);
        seed();
        const after = await usersHoldingPermission(ORG, 'gov:participate', { countOnly: true, excludeClients: false });
        expect(after).toEqual({ count: before, saturated: false });
        expect(before).toBe(oracle('gov:participate', { excludeClients: false }).length);
    });
});

describe('OLD ≡ NEW — getEligibleHROfficers (both scopes keep their exact lists)', () => {
    it.each(['officer', 'interviewer'])('%s', async (scope) => {
        const before = await OLD_getEligibleHROfficers(ORG, scope);
        seed();
        const after = await getEligibleHROfficers(ORG, scope);
        expect(after).toEqual(before);
        expect(after.length).toBeGreaterThan(0);
    });

    it('the interviewer scope still refuses an hr:manager-only member the ladder would admit', async () => {
        const ids = (await getEligibleHROfficers(ORG, 'interviewer')).map((x) => x.id);
        expect(ids).not.toContain(161);
        expect((await getEligibleHROfficers(ORG, 'officer')).map((x) => x.id)).toContain(161);
    });
});

describe('OLD ≡ NEW — assertCanAnswerAsk (now userHoldsPermission(org, id, "request:accept"))', () => {
    it('identical for every member, a foreign member and a missing id', async () => {
        for (const id of [...USERS.map((x) => x.id), 999_999]) {
            const before = await OLD_canAnswerAsk(ORG, id);
            expect(await userHoldsPermission(ORG, id, 'request:accept'), String(id)).toBe(before);
        }
    });
});
