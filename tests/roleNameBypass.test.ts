import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { toolVisibleTo } from '../lib/toolAudience';
import { drawsOrgCap, resolvesOrgCap } from '../components/ui/orgCap';
import type { OrgMeta, User } from '../types';

/**
 * Class-level lock: `user.role` is NOT a permission fact, so it may never be the
 * thing that GRANTS an authorization decision on the server.
 *
 * `role` is inferred, not stored. inferUserRoleTier (lib/db/mappers.ts) maps any
 * role whose NAME is admin / administrator / commander / director to
 * UserRole.Admin BEFORE a single permission is consulted, and role names are free
 * text — addRole applies no reserved-name check, and "Commander" / "Director" are
 * ordinary names for a Star Citizen org. Every `role === 'Admin'` bypass therefore
 * silently granted its permission to any org that happened to name a role that
 * way: academy:manage, admin:award:certification, academy:view, blueprint:manage,
 * blueprint:craft, marketplace:admin, fleet:manage, request:dispatch,
 * operations:manage, units:view_all, admin:user:update_role and the role-config
 * escalation guards.
 *
 * lib/db/userFilters.ts fixed the first instance of this class (see the NO
 * ROLE-NAME BYPASS comment in its body). This file pins the whole class across
 * the two server directories where authorization is actually decided, so the next
 * one cannot be reintroduced quietly; a source scan in the style of
 * tests/tenantScopeSweep.test.ts, for the same reason given there.
 */

const ROOT = process.cwd();
const read = (p: string) => readFileSync(p, 'utf8');

/** Directories where a role compare would be a real server-side authz decision. */
const SCAN_DIRS = ['api/actions', 'lib/db'];

/**
 * Sites allowed to keep a role-name compare, with the reason. EMPTY on purpose:
 * every site the audit found had a permission standing behind it, and each one
 * is provably held by the seeded Admin role (GLOBAL_PERMISSIONS + the per-module
 * migrations, all synced onto Admin by seedNewOrganization / repairDatabase).
 *
 * Adding an entry here is a deliberate act: it means "this org can grant a
 * capability by naming a role Commander". Justify it in the comment.
 */
const ALLOWLIST: { file: string; why: string }[] = [];

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) out.push(...walk(full));
        else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) out.push(full);
    }
    return out;
}

/**
 * Strip comments so the explanatory notes left behind at each fixed site (which
 * quote the removed `role === 'Admin'` line verbatim) don't read as violations.
 * Block comments go first, then any line whose first non-space character opens a
 * line comment or continues a JSDoc block. A TRAILING `// …` is deliberately left
 * alone — stripping it could swallow a real match earlier on the same line, and a
 * comment tail cannot produce a false positive on its own.
 */
function stripComments(src: string): string {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter(line => !/^\s*(\/\/|\*)/.test(line))
        .join('\n');
}

/**
 * A role-name compare used as a DECISION: `<expr>.role === 'Admin'` and its
 * `!==` / `==` / UserRole.Admin spellings. Deliberately anchored on `.role` so
 * seeding data (`{ name: 'Admin', … }`), role lookups by name, and audience lists
 * don't trip it.
 */
const ROLE_COMPARE = /\.role\s*[=!]==?\s*(?:'Admin'|"Admin"|UserRole\.Admin)|(?:'Admin'|"Admin"|UserRole\.Admin)\s*[=!]==?\s*[\w?.]*\.role\b/g;

describe('no server authorization decision is made from a role NAME', () => {
    const files = SCAN_DIRS.flatMap(d => walk(join(ROOT, d)));

    it('finds the files it means to scan', () => {
        expect(files.length).toBeGreaterThan(30);
        const rel = files.map(f => relative(ROOT, f).split(sep).join('/'));
        for (const expected of [
            'api/actions/academy.ts',
            'api/actions/blueprints.ts',
            'api/actions/fleet.ts',
            'api/actions/marketplace.ts',
            'api/actions/operations.ts',
            'api/actions/requests.ts',
            'api/actions/user.ts',
            'lib/db/users.ts',
            'lib/db/userFilters.ts',
            // Who acts for an org side (behaviour: tests/marketplaceOrgParty.test.ts, roles NAMED Admin and Member, and
            // a Client role holding the permission).
            'lib/db/marketplace/sides.ts',
            'lib/db/marketplace/orgListings.ts',
        ]) {
            expect(rel, `${expected} is no longer being scanned`).toContain(expected);
        }
    });

    it('api/actions/** and lib/db/** contain no role === Admin authorization check', () => {
        const offenders: string[] = [];
        for (const file of files) {
            const rel = relative(ROOT, file).split(sep).join('/');
            if (ALLOWLIST.some(a => a.file === rel)) continue;
            const code = stripComments(read(file));
            for (const m of code.matchAll(ROLE_COMPARE)) {
                offenders.push(`${rel}: ${m[0].trim()}`);
            }
        }
        expect(
            offenders,
            'role is inferred from the role row NAME (inferUserRoleTier), so this grants the '
            + 'capability to any role named Commander/Director. Use the permission instead, or '
            + 'add the site to ALLOWLIST with a reason.\n' + offenders.join('\n'),
        ).toEqual([]);
    });

    it('lib/maintenanceAdmin.ts asks no role at all: not the name, and not the tier', () => {
        // Not under either scan dir, but it is the same defect: the maintenance / force-logout
        // bypass for BOTH the services dispatcher and the query read path is decided here. An
        // exact Discord id, never a role (tests/maintenanceOwnerIdentity.test.ts).
        const src = stripComments(read(join(ROOT, 'lib/maintenanceAdmin.ts')));
        expect(src).not.toMatch(ROLE_COMPARE);
        expect(src).not.toMatch(/roleTier\(|\.roleId\b|\.role\b/);
    });

    it('inferUserRoleTier no longer maps ANY name — there is no role-name boundary', () => {
        // The names are gone entirely now, so the pin is inverted.
        //
        // Commander/Director/Officer/Recruit were never system roles — they were
        // aliases for "common renames", so an org that invented a role with one of
        // those ordinary Star Citizen names was handed a tier. And the SYSTEM names
        // were forgeable too: addRole applies no reserved-name check, so an org could
        // create a second permissionless role literally named "Admin".
        const src = read(join(ROOT, 'lib/db/mappers.ts'));
        expect(src).not.toMatch(/'admin', 'administrator', 'commander', 'director'/);
        expect(src).not.toMatch(/'dispatcher', 'officer'/);
        expect(src).not.toMatch(/'member', 'recruit'/);
        // ...and the signature cannot even ACCEPT a name to be tempted by.
        expect(src).toMatch(/inferUserRoleTier = \(permissions: readonly string\[\] = \[\]\)/);
    });
});

describe('each fixed site now asks for the permission it was standing in for', () => {
    // Pinned individually as well as by the sweep.
    it.each([
        ['api/actions/academy.ts', /const isManager = .*includes\('academy:manage'\)/],
        ['api/actions/academy.ts', /const isAwarder = .*includes\('admin:award:certification'\)/],
        // Through the implication ladder now, never a bare includes.
        ['api/actions/blueprints.ts', /canManageBlueprints[\s\S]{0,200}?permissionSatisfied\(user\?\.permissions, 'blueprint:manage'\)/],
        ['api/actions/blueprints.ts', /canCraft[\s\S]{0,200}?permissionSatisfied\(user\?\.permissions, 'blueprint:craft'\)/],
        // The fleet staff gate moved into the register's writers, through the implication ladder.
        ['lib/db/fleetRegister.ts', /const manages = \(actor: FleetActor\): boolean => permissionSatisfied\(actor\.permissions \?\? \[\], 'fleet:manage'\)/],
        ['api/actions/marketplace.ts', /canModerateListings[\s\S]{0,200}?includes\('marketplace:admin'\)/],
        // An org side is answered by whoever holds marketplace:sell_as_org, through the holder resolver.
        ['lib/db/marketplace/sides.ts', /export async function mayActForOrg[\s\S]{0,200}?userHoldsPermission\(organizationId, userId, SELL_AS_ORG/],
        ['api/actions/requests.ts', /canDispatchRequests[\s\S]{0,300}?includes\('request:dispatch'\)/],
        // Removing someone else from an operation asks the operation's staff flag, which is
        // operations:manage in the HOST org (or the op's owner) — never a role name.
        ['api/actions/operations.ts', /if \(!g\.flags\.staff\)/],
        ['lib/operations/projection.ts', /function isOperationStaff[\s\S]{0,400}?permissionSatisfied\(viewer\.permissions, 'operations:manage'\)/],
        ['api/actions/user.ts', /canModerate = .*includes\('units:view_all'\)/],
    ])('%s still gates on its permission', (file, pattern) => {
        expect(stripComments(read(join(ROOT, file)))).toMatch(pattern);
    });

    it('the Client DENIALS in blueprints.ts are kept, but no longer keyed on a name', () => {
        // The denials themselves are load-bearing — removing them hands a Client the
        // crafting board, owner identity included. What changed is what they ASK.
        //
        // That reasoning was wrong: the tier resolved by NAME first, so a
        // permissionless role named "Commander" mapped to Admin and passed every one
        // of them. They now ask isClientCaller, which keys on the system Client ROLE
        // ID.
        const src = stripComments(read(join(ROOT, 'api/actions/blueprints.ts')));
        expect(src).not.toMatch(/role === 'Client'/);
        expect((src.match(/isClientCaller\(/g) || []).length).toBeGreaterThanOrEqual(3);
    });

    it('operations:leave refuses through SecurityDenial so the refusal is audited', () => {
        const src = read(join(ROOT, 'api/actions/operations.ts'));
        expect(src).toMatch(/refusedDenial\("Removing other participants is for the operation's staff\./);
        expect(src).toMatch(/auditEvent: 'authz\.permission_denied'/);
    });
});

describe('the role-config escalation guards use the tier, not the name', () => {
    const src = () => stripComments(read(join(ROOT, 'lib/db/users.ts')));

    it('assertCanAssignRole requires admin:user:update_role outright', () => {
        // The old `isActorAdmin ||` short-circuit meant a role named "Commander"
        // holding only admin:user:update could promote anyone, including to Admin.
        expect(src()).toMatch(/if \(!actorPerms\.includes\('admin:user:update_role'\)\)/);
        expect(src()).not.toMatch(/isActorAdmin/);
    });

    // BOTH absolute Admin escapes gate on role IDENTITY, never on a tier.
    //
    // Tier is the wrong test here and gating on it was a WIDENING, caught in review:
    // roleTier() awards ADMIN_ROLE_TIER to any custom role carrying admin:access, and
    // admin:access is in DISPATCHER_DEFAULT_PERMS. Meanwhile inferUserRoleTier (the old
    // `actor.role === 'Admin'` source) short-circuits on NAME before consulting
    // permissions — so a custom role named "officer"/"dispatcher"/"member"/"recruit"/
    // "client" holding admin:access resolved BELOW Admin and was correctly caught by
    // these guards. Keying the escape on tier would have handed exactly that role the
    // ability to grant itself every permission and assign itself the system Admin role.
    // Tier remains correct for the RELATIVE comparisons (target vs actor).
    it('assigning the Admin role is gated on holding the system Admin role, not a tier', () => {
        expect(src()).toMatch(/actorHoldsAdminRole = .*sysRoles\.admin.*actor\.roleId === sysRoles\.admin\.id/s);
        expect(src()).toMatch(/targetRole\.id === sysRoles\.admin\.id && !actorHoldsAdminRole/);
        expect(src(), 'the absolute Admin escape must not key on a permission-derived tier')
            .not.toMatch(/targetRole\.id === sysRoles\.admin\.id && actorTier < ADMIN_ROLE_TIER/);
    });

    it('assertCanManageRolePermissions escapes on role identity, not on tier or name', () => {
        // The async guard and the pure rule it throws on (checkRoleEscalation, which the
        // roles editor's preview also reads) both escape on the system Admin role's ID.
        expect(src()).toMatch(/if \(sysRoles\.admin && actor\.roleId && actor\.roleId === sysRoles\.admin\.id\) return;/);
        expect(src()).toMatch(/if \(sysRoles\.admin && actorRoleId && actorRoleId === sysRoles\.admin\.id\) return \{ refused: false \};/);
        expect(src()).not.toMatch(/if \(actorTier >= ADMIN_ROLE_TIER\) return/);
        // The relative ceiling still uses the tier — that comparison is the right one —
        // now for the role's current AND proposed set.
        expect(src()).toMatch(/const actorTier = tierForRole\(actorRoleId, actorRoleGrants, sysRoles\);/);
        expect(src()).toMatch(/if \(currentTier >= actorTier \|\| proposedTier >= actorTier\)/);
    });

    it('tier resolution fails closed when the actor has no role id', () => {
        // `sysIds.indexOf(undefined)` matches whichever system-role slot
        // getSystemRoles could not resolve — up to and including Admin.
        const s = src();
        expect(s).toMatch(/if \(!roleId\) return CLIENT_ROLE_TIER;/g);
        expect((s.match(/if \(!roleId\) return CLIENT_ROLE_TIER;/g) || []).length)
            .toBe(3); // tierForRole (pure) + tierOfRole (inline) + roleTier (exported)
    });

    it('the roles editor locks the Client role by its system role ID, never a name', () => {
        const editor = stripComments(read(join(ROOT, 'lib/db/rolesEditor.ts')));
        expect(editor).toMatch(/if \(sysRoles\.client\?\.id === roleId\)/);
        expect(editor).not.toMatch(/name\s*===\s*'(Client|Admin)'/);
    });
});

describe('External Tools gates on nothing by role', () => {
    // The v15 read was `audience.includes(currentUser.role)`, on the client and the server. The audience is now everyone or one
    // permission, and a tier word gives nothing (tests/toolAudience.test.ts holds the rule in behaviour, the reader included).
    const ANY_ROLE_READ = /\.role\b|\brole\s*[:)]|\bUserRole\b/;
    const files = [
        'lib/toolAudience.ts', 'lib/db/uplift/steps/toolsV16.ts', 'components/views/tools/ExternalToolsView.tsx',
        'components/views/tools/toolLinks.ts', 'components/views/home/widgets/ExternalToolsWidget.tsx',
        'components/modals/ExternalToolModal.tsx', 'components/views/admin/console/connections/LinksPage.tsx',
    ];

    it('the scanner bites: the v15 read, as it was written, is caught', () => {
        expect("    const visibleTools = externalTools.filter(tool => tool.audience.includes(currentUser.role));").toMatch(ANY_ROLE_READ);
        expect("const audienceOptions = Object.values(UserRole);").toMatch(ANY_ROLE_READ);
    });

    it.each(files)('%s reads no role', (file) => {
        expect(stripComments(read(join(ROOT, file)))).not.toMatch(ANY_ROLE_READ);
    });

    it('the tier a viewer carries moves nothing: Admin on the role field with no permission reads what a recruit reads', () => {
        const asTier = (role: string) => ({ role, permissions: [] as string[], isClient: false });
        for (const stored of [['Admin'], ['Dispatcher'], ['Member'], ['admin:access'], ['request:dispatch']]) {
            for (const role of ['Admin', 'Dispatcher', 'Member', 'Client']) {
                expect(toolVisibleTo(stored, asTier(role)), `${role} on ${stored[0]}`).toBe(false);
            }
        }
    });
});

describe('The dock gates on nothing by role', () => {
    // A derived tier the token minter never asks (it asks a staff permission and the Client ROLE ID). The dock now
    // offers exactly what `voice_nets` lists (tests/radioWidgetMissions.test.tsx proves it in behaviour); this pins
    // the family: no radio file may decide anything from a role field, of any name.
    const radioDir = join(ROOT, 'components/ui/radio');
    const files = ['contexts/RadioContext.tsx', 'components/ui/RadioWidget.tsx', ...readdirSync(radioDir).map((n) => `components/ui/radio/${n}`)];
    const ANY_ROLE_COMPARE = /\.role\s*[=!]==?|[=!]==?\s*[\w?.]*\.role\b|\bUserRole\.\w+|\.role\b\s*\)/;

    it("finds the dock's files", () => {
        expect(files).toEqual(expect.arrayContaining(['components/ui/radio/NetStack.tsx', 'components/ui/radio/DockBar.tsx', 'components/ui/radio/MoveCard.tsx']));
        expect(stripComments("    const isClient = currentUser?.role === UserRole.Client;")).toMatch(ANY_ROLE_COMPARE);
    });

    it.each(files)('%s compares no role', (file) => {
        expect(stripComments(read(join(ROOT, file)))).not.toMatch(ANY_ROLE_COMPARE);
    });
});

// The over-cap way out (the grace strip, the demotions behind the lock) is for whoever may change a role, by that permission
// through the ladder; the derived tier 'Admin' (admin:access, a seeded Dispatcher default) widens nothing.
describe('the over-cap way out gates on admin:user:update_role, never the role tier', () => {
    const grace = { memberLimit: 10, memberCount: 12, isLocked: false, gracePeriodEndsAt: '2026-12-01T00:00:00Z' } as OrgMeta;
    const viewer = (role: string, permissions: string[]) => ({ id: 5, role, permissions }) as unknown as User;

    it("a viewer whose tier is 'Admin' without the permission is not shown the grace strip", () => {
        const tierOnly = viewer('Admin', ['admin:access', 'request:dispatch']);
        expect(resolvesOrgCap(tierOnly)).toBe(false);
        expect(drawsOrgCap(grace, tierOnly)).toBe(false);
    });

    it('a viewer holding it is, whatever their tier; nobody is without the grace window, and the lock is for everyone', () => {
        const holder = viewer('Member', ['admin:user:update_role']);
        expect(resolvesOrgCap(holder)).toBe(true);
        expect(drawsOrgCap(grace, holder)).toBe(true);
        expect(drawsOrgCap({ ...grace, gracePeriodEndsAt: null } as OrgMeta, holder)).toBe(false);
        expect(drawsOrgCap({ ...grace, isLocked: true, gracePeriodEndsAt: null } as OrgMeta, viewer('Admin', ['admin:access']))).toBe(true);
        expect(resolvesOrgCap(null)).toBe(false);
    });
});
