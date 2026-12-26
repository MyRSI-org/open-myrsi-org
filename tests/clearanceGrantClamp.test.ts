import { describe, it, expect, beforeEach, vi } from 'vitest';

// =============================================================================
// Clearance grants — you cannot hand out what you do not hold
// =============================================================================
// THE BUG: `admin:user:manage_clearance` is a delegatable catalogue permission,
// the sort an admin might reasonably give a personnel clerk. updateUserClearance
// validated that the level and markers were IN-ORG and that the target was
// in-org, and never compared the grant against the ACTOR's own clearance. The
// dispatcher forces actor-identity fields but deliberately not target-identity
// ones, so the holder could POST their OWN id as targetUserId, award themselves
// the org's highest clearance plus every compartment marker, and read all
// classified intel and wiki content — MEMBER_DEFAULT_PERMS already grants
// intel:view / wiki:view / operations:view / warrant:view to everyone, and
// viewerCanSeeWikiPage has no permission bypass, so clearance was the only gate.
//
// It is the third of three privilege-delegation doors: role PERMISSIONS and role
// ASSIGNMENT were already clamped. This one was not.
//
// Three properties pinned here, each of which would otherwise break something:
//   1. The escape is the system Admin ROLE ID — not tier (reachable via
//      admin:access, a seeded Dispatcher default) and not the role name.
//   2. That escape must work for a fresh org's Admin, who has NO clearance row
//      at all (clearance_level_id is nullable with no default). Without it the
//      clamp bricks the clearance module at provisioning.
//   3. Revocation is always allowed, or the clamp becomes a ratchet that traps
//      an over-grant in place.

const h = vi.hoisted(() => ({
    rows: {} as Record<string, any[]>,
    // A placed Client role nobody here holds.
    sysRoles: { admin: { id: 90 }, client: { id: 93 } } as any,
    writes: [] as string[],
}));

vi.mock('../lib/db/common', () => {
    const makeBuilder = (table: string) => {
        const filters: Array<[string, any]> = [];
        let inFilter: [string, any[]] | null = null;
        const rowsFor = () => (h.rows[table] ?? []).filter((row: any) =>
            filters.every(([c, v]) => row?.[c] === v) && (!inFilter || inFilter[1].includes(row?.[inFilter[0]])));
        const resolve = () => Promise.resolve({ data: rowsFor(), error: null });
        const builder: any = {
            select: () => builder,
            eq: (c: string, v: any) => { filters.push([c, v]); return builder; },
            in: (c: string, v: any[]) => { inFilter = [c, v]; return builder; },
            order: () => builder,
            limit: () => builder,
            maybeSingle: () => resolve().then((r: any) => ({ data: r.data[0] ?? null, error: null })),
            single: () => resolve().then((r: any) => ({ data: r.data[0] ?? null, error: null })),
            update: () => { h.writes.push(`update:${table}`); return builder; },
            delete: () => { h.writes.push(`delete:${table}`); return builder; },
            insert: () => { h.writes.push(`insert:${table}`); return Promise.resolve({ data: null, error: null }); },
            upsert: () => { h.writes.push(`upsert:${table}`); return Promise.resolve({ data: null, error: null }); },
            then: (onF: any, onR: any) => resolve().then(onF, onR),
        };
        return builder;
    };
    return {
        supabase: { from: (t: string) => makeBuilder(t) },
        handleSupabaseError: () => {},
        getSystemRoles: async () => h.sysRoles,
        broadcastToOrg: () => {},
        safeFetch: async (q: any, fb: any) => { try { const r: any = await q; return r?.data ?? fb; } catch { return fb; } },
        hasFeature: async () => true,
        getOrgFeatures: async () => ({}),
        invalidateFeatureCache: () => {},
    };
});
vi.mock('../lib/db/assertIds', () => ({
    // In-org validation is covered by assertIdsInOrg.test.ts; here it must not
    // pre-empt the clamp, so it passes the ids through unchanged.
    assertIdsInOrg: async (_t: string, ids: any[]) => (ids || []).map(Number),
}));
vi.mock('../lib/audit', () => ({ securityAudit: vi.fn(), auditLog: vi.fn() }));
// A grant files a vetting case decided in the same act (tests/clearanceGrantFilesCase.test.ts pins that); here the
// clamp alone is under test, so the case filing and the owed-work answer are stubbed.
vi.mock('../lib/db/vetting', () => ({
    fileGrantedVettingCase: vi.fn(async () => ({ caseId: 'case-1' })),
    withdrawFiledCase: vi.fn(async () => {}),
    withdrawRecordGrant: vi.fn(async () => {}),
    settleRecordGrant: vi.fn(async () => {}),
    vettingReasonOf: (raw: unknown) => (typeof raw === 'string' ? raw.trim() : ''),
}));
vi.mock('../lib/db/clearanceNotices', () => ({ resolveClearanceOwedWork: vi.fn(async () => {}) }));

import { updateUserClearance, bulkUpdateUserClearances, assertCanGrantClearanceLevel } from '../lib/db/users';
import { clearanceGrantCeiling } from '../lib/db/clearanceGrant';
import { clearanceGrantable } from '../lib/hireFollowUps';
import { SecurityDenial } from '../lib/errors';

const ORG = 'org-1';
const CLERK = 7;      // holds admin:user:manage_clearance, clearance level 1
const ADMIN = 8;      // holds the system Admin ROLE (id 90)
const TARGET = 42;

// levels: id 100 = level 1 (the clerk's), id 500 = level 5 (top secret)
const CLEARANCES = [
    { id: 100, level: 1, organization_id: ORG },
    { id: 500, level: 5, organization_id: ORG },
];

beforeEach(() => {
    h.writes = [];
    h.sysRoles = { admin: { id: 90 }, client: { id: 93 } };
    h.rows = {
        users: [
            { id: CLERK, organization_id: ORG, role_id: 55, clearance_level_id: 100 },
            { id: ADMIN, organization_id: ORG, role_id: 90, clearance_level_id: null },
            { id: TARGET, organization_id: ORG, role_id: 55, clearance_level_id: null },
        ],
        security_clearances: CLEARANCES,
        user_limiting_markers: [{ user_id: CLERK, marker_id: 11 }],
        clearance_history: [],
    };
});

const denial = async (fn: () => Promise<any>) => {
    try { await fn(); } catch (e: any) { return e; }
    return null;
};

describe('clearance grant clamp — level', () => {
    it('BLOCKS self-elevation to a level above the actor\'s own', async () => {
        const err = await denial(() => updateUserClearance(CLERK, CLERK, 500, [], ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.clearance_grant.denied');
        // Nothing was written before the denial.
        expect(h.writes).toEqual([]);
    });

    it('BLOCKS granting a higher level to someone else, not just to self', async () => {
        const err = await denial(() => updateUserClearance(TARGET, CLERK, 500, [], ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.writes).toEqual([]);
    });

    it('ALLOWS granting at or below the actor\'s own level', async () => {
        await updateUserClearance(TARGET, CLERK, 100, [], ORG);
        expect(h.writes).toContain('update:users');
    });

    it('compares the numeric level, not the surrogate row id', async () => {
        // id 100 = level 1, id 500 = level 5. If the clamp compared ids it would
        // reach the same verdict here by accident, so invert them: give the clerk
        // the HIGH level under a LOW id and grant the LOW level under a HIGH id.
        h.rows.security_clearances = [
            { id: 100, level: 5, organization_id: ORG },
            { id: 500, level: 1, organization_id: ORG },
        ];
        await updateUserClearance(TARGET, CLERK, 500, [], ORG); // level 1 <= level 5
        expect(h.writes).toContain('update:users');
    });
});

describe('clearance grant clamp — markers', () => {
    it('BLOCKS attaching a marker the actor does not hold', async () => {
        const err = await denial(() => updateUserClearance(TARGET, CLERK, null, [11, 22], ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditEvent).toBe('authz.clearance_grant.denied');
        expect(h.writes).toEqual([]);
    });

    it('ALLOWS attaching a marker the actor holds', async () => {
        await updateUserClearance(TARGET, CLERK, null, [11], ORG);
        // TARGET holds no level, so null is no level change: the marker is the write.
        expect(h.writes).toContain('insert:user_limiting_markers');
    });
});

describe('the Admin escape is keyed on system-role IDENTITY', () => {
    it('lets a fresh org\'s Admin grant despite holding NO clearance themselves', async () => {
        // The provisioning case: clearance_level_id is nullable with no default,
        // so a new org's Admin is at level 0. Without the identity bypass this
        // grant fails and the clearance module is unusable on every fresh install.
        await updateUserClearance(TARGET, ADMIN, 500, [11, 22], ORG);
        expect(h.writes).toContain('update:users');
    });

    it('does NOT accept a custom role carrying admin:access as an Admin', async () => {
        // roleTier awards tier 4 to any role holding admin:access — a seeded
        // DISPATCHER default — so keying on tier would widen, not narrow.
        h.rows.users = h.rows.users.map((u: any) => u.id === CLERK ? { ...u, role_id: 77 } : u);
        const err = await denial(() => updateUserClearance(TARGET, CLERK, 500, [], ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
    });

    it('fails closed when the system Admin role cannot be resolved', async () => {
        h.sysRoles = { admin: undefined };
        const err = await denial(() => updateUserClearance(TARGET, ADMIN, 500, [], ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
    });
});

describe('revocation is never clamped', () => {
    it('ALLOWS clearing a level the actor could not have granted', async () => {
        h.rows.users = h.rows.users.map((u: any) => u.id === TARGET ? { ...u, clearance_level_id: 500 } : u);
        await updateUserClearance(TARGET, CLERK, null, [], ORG);
        expect(h.writes).toContain('update:users');
    });

    it('treats level 0 as clearing, not as a grant', async () => {
        h.rows.users = h.rows.users.map((u: any) => u.id === TARGET ? { ...u, clearance_level_id: 500 } : u);
        await updateUserClearance(TARGET, CLERK, 0, [], ORG);
        expect(h.writes).toContain('update:users');
    });
});

describe('fail-closed on an unresolvable actor', () => {
    it('denies when the actor is not a member of the org', async () => {
        const err = await denial(() => updateUserClearance(TARGET, 9999, 100, [], ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditFields?.reason).toBe('actor_not_in_org');
    });

    it('scopes the actor lookup to the org — a row in another tenant must not resolve', async () => {
        // Under the RLS-bypassing service-role key the lookup would find the
        // foreign row and adopt ITS clearance as the ceiling. Seeded at level 5
        // so dropping the scope would turn this denial into an allow, which is
        // what makes the assertion bite.
        h.rows.users.push({ id: 9998, organization_id: 'other-org', role_id: 55, clearance_level_id: 500 });
        const err = await denial(() => updateUserClearance(TARGET, 9998, 500, [], ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(err.auditFields?.reason).toBe('actor_not_in_org');
    });
});

describe('the bulk path is clamped too, and aborts before any write', () => {
    it('BLOCKS an over-grant across a batch without touching a single user', async () => {
        const err = await denial(() => bulkUpdateUserClearances([TARGET, CLERK], CLERK, 500, [], 'replace', ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        // The clamp runs before the per-user loop: a partially-applied batch would
        // be worse than a rejected one.
        expect(h.writes).toEqual([]);
    });

    it('BLOCKS an unheld marker across a batch', async () => {
        const err = await denial(() => bulkUpdateUserClearances([TARGET], CLERK, null, [22], 'add', ORG));
        expect(err).toBeInstanceOf(SecurityDenial);
        expect(h.writes).toEqual([]);
    });

    it('ALLOWS a batch within the actor\'s own level', async () => {
        const res = await bulkUpdateUserClearances([TARGET], CLERK, 100, [11], 'replace', ORG);
        expect(res.total).toBe(1);
        expect(h.writes).toContain('update:users');
    });
});

// The Decide box offers a Clearance level only up to the accepter's ceiling (12-10, fix 2): the ceiling is the clamp's own
// rule, so every level it offers the clamp passes and every level it leaves out the clamp refuses. A ceiling read wider than
// the clamp offers a level whose pick refuses the whole accept; narrower hides one the accepter may grant.
describe('the grant ceiling (the Decide facts) is the clamp\'s own verdict, level by level', () => {
    const LEVELS = [
        { id: 100, level: 1, organization_id: ORG },
        { id: 300, level: 3, organization_id: ORG },
        { id: 500, level: 5, organization_id: ORG },
    ];
    const agree = async (actor: number) => {
        const ceiling = await clearanceGrantCeiling(ORG, actor);
        const out: Array<[number, boolean, boolean]> = [];
        for (const l of LEVELS) {
            const passes = await assertCanGrantClearanceLevel(actor, l.id, ORG, 'test').then(() => true, () => false);
            out.push([l.level, clearanceGrantable(l.level, ceiling), passes]);
        }
        for (const [level, offered, passes] of out) expect([level, offered]).toEqual([level, passes]);
        return ceiling;
    };
    beforeEach(() => { h.rows.security_clearances = LEVELS; });

    it('a clerk at level 1: level 1 only', async () => {
        expect(await agree(CLERK)).toBe(1);
        expect(LEVELS.filter((l) => clearanceGrantable(l.level, 1)).map((l) => l.level)).toEqual([1]);
    });

    it('a clerk at level 3: up to 3', async () => {
        h.rows.users = h.rows.users.map((u: any) => u.id === CLERK ? { ...u, clearance_level_id: 300 } : u);
        expect(await agree(CLERK)).toBe(3);
    });

    it('a member with no clearance: 0, none offered', async () => {
        expect(await agree(TARGET)).toBe(0);
    });

    it('the system Admin role by id, with no clearance of their own: any', async () => {
        expect(await agree(ADMIN)).toBe('any');
    });

    it('a custom role carrying admin:access is no Admin; an unresolved Admin role fails closed', async () => {
        h.rows.users = h.rows.users.map((u: any) => u.id === CLERK ? { ...u, role_id: 77 } : u);
        expect(await agree(CLERK)).toBe(1);
        h.sysRoles = { admin: undefined };
        expect(await agree(ADMIN)).toBe(0);
    });

    it('an actor not in the org grants nothing', async () => {
        expect(await agree(999)).toBeNull();
    });
});
