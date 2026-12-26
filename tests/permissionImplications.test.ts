import { describe, it, expect } from 'vitest';
import { readFileSync  } from 'node:fs';
import { join } from 'node:path';
import { PERMISSION_SATISFIED_BY, permissionSatisfied } from '../lib/permissionImplications';
import { CLIENT_DEFAULT_PERMS } from '../lib/clientRolePermissions';
import { rolesHolding } from '../lib/permissionHolders';

/**
 * Permission implications are a CROSS-ARTIFACT contract in the same family as the
 * realtime and read-perm parity suites.
 *
 * A gate that applies an implication the others do not is a caller who can write
 * something they cannot read back, or a UI control rendered out for someone the
 * server would have permitted. The rule used to be duplicated as an inline compare
 * (`requiredPerm === 'intel:view' && perms.includes('intel:view:clearance')`) in two
 * files, with the client-side gate implementing neither. This pins the single table
 * AND pins that every gate consults it.
 */
const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// The canonical permission universe — same construction as readPermParity.test.ts.
const canonical = new Set<string>();
{
    const sources = [
        read('lib/db/system.ts'),
        read('lib/db/seeder.ts'),
        read('schema.sql'),
    ].join('\n');
    for (const m of sources.matchAll(/['"]([a-z][a-z0-9_]*:[a-z0-9_:]+)['"]/g)) canonical.add(m[1]);
}

describe('the permission implication table', () => {
    it('is non-empty and every key/value is a real, defined permission', () => {
        const entries = Object.entries(PERMISSION_SATISFIED_BY);
        expect(entries.length).toBeGreaterThan(0);
        const names = new Set<string>();
        for (const [required, alternatives] of entries) {
            names.add(required);
            expect(Array.isArray(alternatives)).toBe(true);
            // An EMPTY alternatives array is dead weight that reads as if an
            // implication exists — it would silently do nothing.
            expect(alternatives.length, `${required} has no alternatives`).toBeGreaterThan(0);
            for (const alt of alternatives) names.add(alt);
        }
        const unknown = [...names].filter(p => !canonical.has(p));
        expect(unknown, `implication perms not found in any permission seed/grant: ${unknown.join(', ')}`).toEqual([]);
    });

    it('is pre-expanded — no value is itself a key (implications resolve in one hop)', () => {
        // permissionSatisfied deliberately does NOT walk transitively; a chain here
        // would silently under-grant. academy:view must list academy:manage directly
        // rather than reaching it via academy:instruct.
        for (const [required, alternatives] of Object.entries(PERMISSION_SATISFIED_BY)) {
            for (const alt of alternatives) {
                const reachable = PERMISSION_SATISFIED_BY[alt] ?? [];
                const missing = reachable.filter(deep => !alternatives.includes(deep) && deep !== required);
                expect(missing, `${required} is satisfied by ${alt}, which is itself satisfied by ${missing.join(', ')} — pre-expand it`).toEqual([]);
            }
        }
    });

    it('never lets a Client default permission satisfy something else', () => {
        // A Client holding request:create must not thereby satisfy a staff gate.
        for (const [required, alternatives] of Object.entries(PERMISSION_SATISFIED_BY)) {
            const fromClient = alternatives.filter(a => (CLIENT_DEFAULT_PERMS as readonly string[]).includes(a));
            expect(fromClient, `${required} would be satisfied by Client-default perm(s): ${fromClient.join(', ')}`).toEqual([]);
        }
    });

    // The shape checks above pass a new WRONG rung (admin:access satisfying warehouse:view, say). This pins the ladder
    // itself: every gated permission and, for each, exactly the permissions that satisfy it, written out and sorted.
    it('is exactly this ladder, key for key (a change here is a security change)', () => {
        const PINNED: Record<string, string[]> = {
            'academy:instruct': ['academy:manage'],
            'academy:view': ['academy:instruct', 'academy:manage'],
            'alliance:view': ['alliance:manage', 'alliance:sign'],
            'comms:manage': ['radio:manage'],
            'fleet:view': ['fleet:manage'],
            'gov:view': ['gov:admin', 'gov:electoral_officer', 'gov:manage'],
            'hr:manager': ['hr:admin'],
            'hr:recruiter': ['hr:admin', 'hr:manager'],
            'intel:verify': ['intel:manage'],
            'intel:view': ['intel:manage', 'intel:verify', 'intel:view:clearance'],
            'org:places:manage': ['qm:manage', 'warehouse:manage'],
            'org:places:view': ['org:places:manage', 'qm:manage', 'qm:view', 'warehouse:manage', 'warehouse:view'],
        };
        const actual = Object.fromEntries(Object.entries(PERMISSION_SATISFIED_BY)
            .sort(([x], [y]) => x.localeCompare(y))
            .map(([required, by]) => [required, [...by].sort()]));
        expect(actual, 'lib/permissionImplications.ts changed the ladder: update this pin AND docs/contracts/permissions.md in the same change').toEqual(PINNED);
    });

    it('no permission implies itself (a no-op entry hiding a typo)', () => {
        for (const [required, alternatives] of Object.entries(PERMISSION_SATISFIED_BY)) {
            expect(alternatives).not.toContain(required);
        }
    });
});

describe('permissionSatisfied', () => {
    it('is satisfied by the exact permission', () => {
        expect(permissionSatisfied(['hr:view'], 'hr:view')).toBe(true);
    });

    it('fails closed on empty/missing input', () => {
        expect(permissionSatisfied([], 'hr:view')).toBe(false);
        expect(permissionSatisfied(undefined, 'hr:view')).toBe(false);
        expect(permissionSatisfied(null, 'hr:view')).toBe(false);
        expect(permissionSatisfied(['hr:view'], '')).toBe(false);
    });

    it('does not invent implications for unrelated permissions', () => {
        expect(permissionSatisfied(['hr:view'], 'intel:view')).toBe(false);
        expect(permissionSatisfied(['warehouse:view'], 'finance:view')).toBe(false);
    });

    it('applies the intel clearance synonym (the rule that used to be inlined twice)', () => {
        expect(permissionSatisfied(['intel:view:clearance'], 'intel:view')).toBe(true);
        // ...and not the other way round: plain intel:view is the WEAKER read.
        expect(permissionSatisfied(['intel:view'], 'intel:view:clearance')).toBe(false);
    });

    describe('the academy ladder — manage ⊇ instruct ⊇ view', () => {
        it('instruct and manage both satisfy the member baseline', () => {
            expect(permissionSatisfied(['academy:instruct'], 'academy:view')).toBe(true);
            expect(permissionSatisfied(['academy:manage'], 'academy:view')).toBe(true);
        });

        it('manage satisfies instruct', () => {
            expect(permissionSatisfied(['academy:manage'], 'academy:instruct')).toBe(true);
        });

        // The direction that matters for the staff surfaces.
        it('the baseline does NOT climb', () => {
            expect(permissionSatisfied(['academy:view'], 'academy:instruct')).toBe(false);
            expect(permissionSatisfied(['academy:view'], 'academy:manage')).toBe(false);
            expect(permissionSatisfied(['academy:instruct'], 'academy:manage')).toBe(false);
        });
    });

    // Places got their own permissions, and no role was re-granted anything — the stores
    // permissions that reached places before keep reaching them, one rung each.
    describe('the places ladder — the stores permissions that reached places still do', () => {
        it.each(['qm:view', 'qm:manage', 'warehouse:view', 'warehouse:manage', 'org:places:manage'])('%s reads places', (perm) => {
            expect(permissionSatisfied([perm], 'org:places:view')).toBe(true);
        });

        it.each(['qm:manage', 'warehouse:manage'])('%s manages places', (perm) => {
            expect(permissionSatisfied([perm], 'org:places:manage')).toBe(true);
        });

        // Viewing a store never let anyone create, rename or remove a place; nor do the admin
        // rungs, which were never on the location actions.
        it.each(['qm:view', 'warehouse:view', 'org:places:view', 'qm:admin', 'warehouse:admin', 'qm:request', 'warehouse:request'])('%s does NOT manage places', (perm) => {
            expect(permissionSatisfied([perm], 'org:places:manage')).toBe(false);
        });

        it('the place permissions grant nothing in the stores (the ladder runs one way)', () => {
            const both = ['org:places:view', 'org:places:manage'];
            for (const storePerm of ['qm:view', 'qm:manage', 'warehouse:view', 'warehouse:manage']) {
                expect(permissionSatisfied(both, storePerm), storePerm).toBe(false);
            }
        });

        it('both place permissions are catalogued (GLOBAL_PERMISSIONS), not only in a v16 migration', () => {
            expect(canonical.has('org:places:view')).toBe(true);
            expect(canonical.has('org:places:manage')).toBe(true);
        });
    });

    // Reading the Alliances console needs view, which anyone who can manage or sign also has.
    describe('the alliance rungs: manage and sign each read the console, nothing climbs', () => {
        it.each(['alliance:manage', 'alliance:sign'])('%s reads the console', (perm) => {
            expect(permissionSatisfied([perm], 'alliance:view')).toBe(true);
        });

        it('signing does not manage, managing does not sign, and view does neither', () => {
            expect(permissionSatisfied(['alliance:sign'], 'alliance:manage')).toBe(false);
            expect(permissionSatisfied(['alliance:manage'], 'alliance:sign')).toBe(false);
            expect(permissionSatisfied(['alliance:view'], 'alliance:manage')).toBe(false);
            expect(permissionSatisfied(['alliance:view'], 'alliance:sign')).toBe(false);
        });

        it('alliance:sign is catalogued (GLOBAL_PERMISSIONS), not only', () => {
            expect(canonical.has('alliance:sign')).toBe(true);
        });
    });

    // Each Government staff permission reads Government; nothing else moves.
    describe('the Government rungs: gov:admin, gov:manage and gov:electoral_officer each read Government', () => {
        const STAFF = ['gov:admin', 'gov:manage', 'gov:electoral_officer'] as const;

        it.each(STAFF)('%s satisfies gov:view', (perm) => {
            expect(permissionSatisfied([perm], 'gov:view')).toBe(true);
        });

        it('gov:view climbs to none of them, and none of them reaches another', () => {
            for (const staff of STAFF) {
                expect(permissionSatisfied(['gov:view'], staff), staff).toBe(false);
                for (const other of STAFF) if (other !== staff) expect(permissionSatisfied([staff], other), `${staff} -> ${other}`).toBe(false);
            }
        });

        it('nothing else reads Government: gov:participate and the retired names stay outside it', () => {
            for (const perm of ['gov:participate', 'gov:elected_official', 'gov:issue_orders', 'admin:access', 'admin:config:features']) {
                expect(permissionSatisfied([perm], 'gov:view'), perm).toBe(false);
            }
            expect(PERMISSION_SATISFIED_BY['gov:view']).toEqual([...STAFF]);
            // The staff rungs gate nothing new: none of them is itself satisfied by another permission.
            for (const staff of STAFF) expect(PERMISSION_SATISFIED_BY[staff], staff).toBeUndefined();
        });

        it('the holder walk (usersHoldingPermission\'s role half) counts a staff-only role as a gov:view holder', () => {
            const roles = new Map<number, readonly string[]>([
                [1, ['gov:admin']], [2, ['gov:manage']], [3, ['gov:electoral_officer']], [4, ['gov:participate']], [5, ['gov:elected_official']],
            ]);
            expect(rolesHolding(roles, 'gov:view')).toEqual([1, 2, 3]);
            expect(rolesHolding(roles, 'gov:admin')).toEqual([1]);
        });
    });

    // Manage Intelligence includes Verify Intelligence (the review queue). The bypass stays an exact grant.
    describe('the Intelligence rungs: intel:manage works the review queue, nothing climbs to it', () => {
        it('intel:manage satisfies intel:verify and, pre-expanded, intel:view', () => {
            expect(permissionSatisfied(['intel:manage'], 'intel:verify')).toBe(true);
            expect(permissionSatisfied(['intel:manage'], 'intel:view')).toBe(true);
        });

        it('nothing climbs to intel:manage, and only intel:manage reaches intel:verify', () => {
            for (const perm of ['intel:view', 'intel:view:clearance', 'intel:verify', 'intel:create', 'warrant:manage', 'admin:access']) {
                expect(permissionSatisfied([perm], 'intel:manage'), perm).toBe(false);
                if (perm !== 'intel:verify') expect(permissionSatisfied([perm], 'intel:verify'), perm).toBe(false);
            }
            expect(PERMISSION_SATISFIED_BY['intel:manage']).toBeUndefined();
        });

        it('the holder walk counts a Manage-only role as a Verify holder, and a role with neither as none', () => {
            const roles = new Map<number, readonly string[]>([
                [1, ['intel:manage']], [2, ['intel:verify']], [3, ['intel:view', 'intel:create']], [4, ['intel:view:clearance']],
            ]);
            expect(rolesHolding(roles, 'intel:verify')).toEqual([1, 2]);
            expect(rolesHolding(roles, 'intel:manage')).toEqual([1]);
        });
    });
});

/**
 * Gate parity. Each of these three is a place a permission requirement is decided;
 * all three must route through the shared helper rather than re-implementing it.
 */
describe('every permission gate consults the shared table', () => {
    it('the RPC dispatcher (api/services.ts)', () => {
        const src = read('api/services.ts');
        expect(src).toMatch(/from '\.\.\/lib\/permissionImplications\.js'/);
        expect(src).toMatch(/permissionSatisfied\(user\?\.permissions, requiredPerm\)/);
        // The inline intel synonym it replaced must be gone, or the two can drift.
        expect(src).not.toMatch(/requiredPerm === 'intel:view' && user\?\.permissions\?\.includes/);
    });

    it('the read gate (api/query.ts callerHasSubsetPermission)', () => {
        const src = read('api/query.ts');
        expect(src).toMatch(/from '\.\.\/lib\/permissionImplications\.js'/);
        expect(src).toMatch(/return permissionSatisfied\(currentUser\?\.permissions, requiredPerm\)/);
        expect(src).not.toMatch(/requiredPerm === 'intel:view' && perms\.includes/);
    });

    it('the client-side gate (contexts/SessionContext.tsx hasPermission)', () => {
        const src = read('contexts/SessionContext.tsx');
        expect(src).toMatch(/from '\.\.\/lib\/permissionImplications'/);
        expect(src).toMatch(/permissionSatisfied\(currentUser\.permissions, permission\)/);
    });

    it('the media-upload gate (api/orgUpload.ts)', () => {
        const src = read('api/orgUpload.ts');
        expect(src).toMatch(/from '\.\.\/lib\/permissionImplications\.js'/);
        expect(src).toMatch(/requiredPerms\.some\(p => permissionSatisfied\(userPerms, p\)\)/);
    });

    // Two questions in one file: which gated refetches fire, and whether the viewer
    // joins the staff realtime channel at all.
    it('the realtime gates (contexts/DataCoreContext.tsx)', () => {
        const src = read('contexts/DataCoreContext.tsx');
        expect(src).toMatch(/from '\.\.\/lib\/permissionImplications'/);
        expect(src).toMatch(/permissionSatisfied\(\[\.\.\.viewPermissionsRef\.current\], perm\)/);
        expect(src).toMatch(/STAFF_JOIN_PERMS\.some\(p => permissionSatisfied/);
        // The inline intel synonym it replaced must be gone.
        expect(src).not.toMatch(/perm === 'intel:view' && perms\.has\('intel:view:clearance'\)/);
    });

    // The staff-vs-customer discriminator. api/query.ts evaluates STAFF_VIEW_PERMS
    // through callerHasSubsetPermission (ladder-aware) for the bundle slice, so if
    // hasAnyStaffViewPerm answered a stricter question the same caller would keep the
    // org taxonomy on one code path and lose it on the other, inside one request.
    it('the staff discriminator (lib/staffPerms.ts hasAnyStaffViewPerm)', () => {
        const src = read('lib/staffPerms.ts');
        expect(src).toMatch(/from '\.\/permissionImplications\.js'/);
        expect(src).toMatch(/STAFF_VIEW_PERMS\.some\(\(p\) => permissionSatisfied\(permissions, p\)\)/);
    });

    // A release notice's audience is ONE permission string, evaluated per row by the reader. A
    // bare `includes` there would hide an academy notice from the Learning Manager and an intel
    // one from a clearance reader. The behaviour is pinned in tests/releaseNoticesRead.test.ts
    // ("an IMPLIED permission is shown"); this pins the route.
    it('the release-notice audience (lib/db/releaseNotices.ts getReleaseBriefing)', () => {
        const src = read('lib/db/releaseNotices.ts');
        expect(src).toMatch(/from '\.\.\/permissionImplications\.js'/);
        expect(src).toMatch(/permissionSatisfied\(held, row\.audience_permission\)/);
        expect(src).not.toMatch(/\.includes\(row\.audience_permission\)/);
    });
});
