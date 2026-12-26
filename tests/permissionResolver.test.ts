import { describe, it, expect, vi, afterEach } from 'vitest';
import { resolvePermissions } from '../lib/permissionResolver';
import { NEVER_OFFICE_GRANTABLE } from '../lib/officeGrants';
import { toUser, inferUserRoleTier } from '../lib/db/mappers';
import { UserRole } from '../types';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The resolver seam: ONE resolved set, computed in toUser
// =============================================================================
// lib/permissionResolver.ts decides what a member may do; lib/db/mappers.ts toUser calls it, so
// every gate (the dispatcher, the read gates, the bundle strip, the client's hasPermission) reads
// the same answer off `user.permissions`. In v16.0 it is fed ROLE grants only, so "the resolver's
// first run changes nothing anybody can do" is pinned here byte for byte against the expression
// toUser used before. The office half (kill switch, released list, denylist, no Client) is pinned
// at the resolver so the day it goes live it is already bounded. The TIER is derived from role
// grants alone: an office must never move a member between tiers.

type RpRow = { permission?: { name?: string | null } | null } | { permission?: null };
const dbUser = (grants: RpRow[] | null | undefined, over: Record<string, unknown> = {}) => ({
    id: 42, organization_id: 'org-a', role_id: 7, name: 'Vale', display_name: null, discord_id: 'd42',
    role: grants === undefined ? undefined : { id: 7, name: 'Custom', description: null, organization_id: 'org-a', is_system: false, created_at: null, role_permissions: grants },
    ...over,
});
const rp = (name: string | null | undefined): RpRow => ({ permission: name === undefined ? null : { name } });

const preF02Permissions = (u: ReturnType<typeof dbUser>): string[] =>
    (u.role as { role_permissions?: RpRow[] | null } | undefined)?.role_permissions
        ?.map((r) => (r as { permission?: { name?: string | null } | null }).permission?.name).filter(Boolean) as string[] || [];

describe('resolvePermissions — role grants in, the same array out (v16.0)', () => {
    it('keeps every role grant, in order, once', () => {
        const roleGrants = ['request:accept', 'intel:view', 'hr:view', 'academy:view', 'gov:participate'];
        expect(resolvePermissions({ roleGrants })).toEqual(roleGrants);
    });

    it('drops null/undefined/empty entries and collapses a repeat to its first place', () => {
        expect(resolvePermissions({ roleGrants: ['a:b', null, '', undefined, 'c:d', 'a:b'] })).toEqual(['a:b', 'c:d']);
        expect(resolvePermissions({ roleGrants: [] })).toEqual([]);
    });

    it('offices OFF (the default, and v16.0) add nothing, whatever the office names and the org released', () => {
        const officeGrants = ['fleet:manage', 'ops:create'];
        const releasedList = ['fleet:manage', 'ops:create'];
        expect(resolvePermissions({ roleGrants: ['hr:view'], officeGrants, releasedList })).toEqual(['hr:view']);
        expect(resolvePermissions({ roleGrants: ['hr:view'], officeGrants, releasedList, officeGrantsEnabled: false })).toEqual(['hr:view']);
    });

    it('offices ON: role grants ∪, deduped, role grants first', () => {
        const out = resolvePermissions({
            roleGrants: ['hr:view', 'fleet:view'],
            officeGrants: ['fleet:view', 'fleet:manage', 'ops:create', 'admin:config:roles', 'gov:electoral_officer', 'wiki:edit'],
            releasedList: ['fleet:view', 'fleet:manage', 'admin:config:roles', 'gov:electoral_officer', 'wiki:edit'],
            officeGrantsEnabled: true,
        });
        // ops:create is not released; admin:config:roles and gov:electoral_officer are released but denylisted.
        expect(out).toEqual(['hr:view', 'fleet:view', 'fleet:manage', 'wiki:edit']);
    });

    it('no denylisted name ever comes from an office, even when every one is released and named', () => {
        const out = resolvePermissions({
            roleGrants: [],
            officeGrants: [...NEVER_OFFICE_GRANTABLE],
            releasedList: [...NEVER_OFFICE_GRANTABLE],
            officeGrantsEnabled: true,
        });
        expect(out).toEqual([]);
        // …while a ROLE may still grant them (union only: an office never removes anything).
        expect(resolvePermissions({ roleGrants: ['admin:access'], officeGrants: ['admin:access'], releasedList: ['admin:access'], officeGrantsEnabled: true }))
            .toEqual(['admin:access']);
    });

    it('a Client role gets no office grant, even with offices on', () => {
        const input = { roleGrants: ['request:create'], officeGrants: ['fleet:manage'], releasedList: ['fleet:manage'], officeGrantsEnabled: true };
        expect(resolvePermissions({ ...input, isClientRole: true })).toEqual(['request:create']);
        expect(resolvePermissions({ ...input, isClientRole: false })).toEqual(['request:create', 'fleet:manage']);
    });
});

describe('toUser — the seam', () => {
    it('output equals the pre- expression byte for byte (permissions AND tier) over every embed shape', () => {
        const fixtures = [
            dbUser([rp('request:accept'), rp('intel:view'), rp('user:toggle_duty')]),
            dbUser([rp('admin:access'), rp('request:dispatch'), rp('hr:admin')]),
            dbUser([rp('request:triage')]),
            dbUser([rp('request:create'), rp('request:rate')]),
            dbUser([rp(null), rp(undefined), rp(''), rp('academy:view'), { permission: null }]),
            dbUser([]),
            dbUser(null),
            dbUser(undefined),
            dbUser([rp('intel:view:clearance'), rp('academy:manage'), rp('hr:recruiter')], { role_id: null }),
        ];
        for (const f of fixtures) {
            const u = toUser(f as never);
            expect(u, 'toUser returned nothing').toBeDefined();
            const before = preF02Permissions(f);
            expect(JSON.stringify(u?.permissions)).toBe(JSON.stringify(before));
            expect(u?.role).toBe(inferUserRoleTier(before));
        }
    });

    it('accepted difference (named): a duplicated grant — impossible under role_permissions\' (role_id, permission_id) key — now appears once', () => {
        const f = dbUser([rp('hr:view'), rp('hr:view'), rp('intel:view')]);
        expect(preF02Permissions(f)).toEqual(['hr:view', 'hr:view', 'intel:view']);
        expect(toUser(f as never)?.permissions).toEqual(['hr:view', 'intel:view']);
    });

    it('the tier comes from ROLE grants: Admin / Dispatcher / Member / Client by permission, never by role name', () => {
        expect(toUser(dbUser([rp('admin:access')]) as never)?.role).toBe(UserRole.Admin);
        expect(toUser(dbUser([rp('request:triage')]) as never)?.role).toBe(UserRole.Dispatcher);
        expect(toUser(dbUser([rp('user:toggle_duty')]) as never)?.role).toBe(UserRole.Member);
        expect(toUser(dbUser([rp('request:create')], { role: { id: 7, name: 'Admin', role_permissions: [rp('request:create')] } }) as never)?.role).toBe(UserRole.Client);
    });
});

describe('toUser — the tier ignores anything the resolver adds beyond role grants', () => {
    afterEach(() => {
        vi.doUnmock('../lib/permissionResolver.js');
        vi.resetModules();
    });

    it('a resolver that adds a tier input (request:accept) does not move a Client-grant member to Member tier', async () => {
        // Stand in for v16.x: the resolver returns more than the role grants (an office grant).
        // The member's permissions carry it — every gate reads the resolved set — but the TIER is
        // inferred from the role grants alone, so an office can never change a member's tier.
        vi.resetModules();
        vi.doMock('../lib/permissionResolver.js', () => ({
            resolvePermissions: (input: { roleGrants: readonly string[] }) => [...input.roleGrants, 'request:accept', 'admin:access'],
        }));
        const { toUser: toUserWithOffices } = await import('../lib/db/mappers');
        const u = toUserWithOffices(dbUser([rp('request:create')]) as never);
        expect(u?.permissions).toEqual(['request:create', 'request:accept', 'admin:access']);
        expect(u?.role).toBe(UserRole.Client);
    });

    it('…and the permissions ARE the resolver\'s answer (toUser does not bypass it)', async () => {
        vi.resetModules();
        vi.doMock('../lib/permissionResolver.js', () => ({
            resolvePermissions: () => ['resolved:only'],
        }));
        const { toUser: toUserWithOffices } = await import('../lib/db/mappers');
        expect(toUserWithOffices(dbUser([rp('hr:view')]) as never)?.permissions).toEqual(['resolved:only']);
    });
});

// =============================================================================
// A member on the system Client ROLE ID resolves to the Client set alone, whatever the role holds.
// =============================================================================
describe('the Client clamp', () => {
    it('a Client whose role holds every permission in the map resolves to exactly the Client set, offices on or off', async () => {
        const { CLIENT_DEFAULT_PERMS } = await import('../lib/clientRolePermissions');
        const { fullPermissionMap } = await import('../api/services');
        const every = [...new Set([...Object.values(fullPermissionMap), ...CLIENT_DEFAULT_PERMS, 'admin:access', 'request:dispatch'])];
        for (const officeGrantsEnabled of [false, true]) {
            const out = resolvePermissions({ roleGrants: every, officeGrants: every, officeGrantsEnabled, releasedList: every, isClientRole: true });
            expect([...out].sort()).toEqual([...CLIENT_DEFAULT_PERMS].sort());
        }
        // A Client role holding less keeps only what it holds of the set.
        expect(resolvePermissions({ roleGrants: ['request:create', 'admin:access'], isClientRole: true })).toEqual(['request:create']);
    }, timeBudget(60_000));
});
