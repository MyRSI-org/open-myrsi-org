import { describe, it, expect } from 'vitest';
import {
    NEVER_OFFICE_GRANTABLE,
    OFFICE_GRANT_MAX,
    isNeverOfficeGrantable,
    effectiveOfficeGrants,
    officeGrantProblems,
} from '../lib/officeGrants';
import { resolvePermissions } from '../lib/permissionResolver';
import { fullPermissionMap } from '../api/services';

// =============================================================================
// Offices ship INERT, and the rule that bounds them ships with them
// =============================================================================
// An office's `permissions_granted` is honoured only ∩ the org's released list,
// behind a kill switch that defaults OFF, under a hard denylist. In v16.0 nothing
// turns the switch on, so the resolver's first run changes nothing anybody can
// do; what ships is the rule, so the day grants go live they are already bounded.
//
// This file pins the pure module (lib/officeGrants.ts) and the resolver's OFF
// behaviour. The CHECK on office_grant_policy.released is pinned to the same
// constant.

const D21_WRITTEN = [
    'admin:config:roles',
    'admin:user:update_role',
    'admin:user:manage_clearance',
    'admin:user:ban',
    'admin:config:features',
    'admin:config:api',
    'admin:config:discord',
    'gov:admin',
    'gov:manage',
    'hr:admin',
    'finance:admin',
    'admin:access',
    'request:dispatch',
    'request:triage',
];
// The electoral officer runs the election whose conclusion seats the winner. An era start zeroes the org's whole
// stores; is never office-grantable either. Deleting old records, sending an emergency message and receiving one.
const D21_BY_CLAUSE = ['gov:electoral_officer', 'admin:data:era', 'admin:data:purge', 'admin:broadcast:eam', 'user:receive:eam',
    // Break glass, the recusal override, recording a departure.
    'hr:case:break_glass', 'hr:case:override_recusal', 'personnel:record_departure',
    'alliance:sign',
    'marketplace:sell_as_org',
    // A rank edit can carry a permission set through the Discord push and the member's own sync.
    'admin:user:update'];

describe('NEVER_OFFICE_GRANTABLE — as code', () => {
    it('is exactly the written list plus gov:electoral_officer, admin:data:era, the three names, the three People Ops names, signing, selling for the org and the rank editor', () => {
        expect([...NEVER_OFFICE_GRANTABLE].sort()).toEqual([...D21_WRITTEN, ...D21_BY_CLAUSE].sort());
    });

    it('has no duplicate entries', () => {
        expect(new Set(NEVER_OFFICE_GRANTABLE).size).toBe(NEVER_OFFICE_GRANTABLE.length);
    });

    it('cannot be widened or narrowed at runtime', () => {
        expect(Object.isFrozen(NEVER_OFFICE_GRANTABLE)).toBe(true);
        expect(() => { (NEVER_OFFICE_GRANTABLE as string[]).push('fleet:view'); }).toThrow();
        expect(() => { (NEVER_OFFICE_GRANTABLE as string[]).pop(); }).toThrow();
    });

    it('isNeverOfficeGrantable answers every listed name', () => {
        for (const p of [...D21_WRITTEN, ...D21_BY_CLAUSE]) {
            expect(isNeverOfficeGrantable(p), p).toBe(true);
        }
    });

    it('isNeverOfficeGrantable is an exact match — a near miss is not on the list', () => {
        // A retired name is not on the denylist (it is refused elsewhere, lib/retiredPermissions.ts).
        expect(isNeverOfficeGrantable('gov:elected_official')).toBe(false);
        for (const nearMiss of ['gov:admin ', 'Gov:admin', 'gov:admin:x', 'admin:config', 'admin:config:role', 'hr', '']) {
            expect(isNeverOfficeGrantable(nearMiss), JSON.stringify(nearMiss)).toBe(false);
        }
    });

    // The permission that gates each capability lives in the dispatcher's
    // fullPermissionMap, so the list is checked against it: if one of these actions is
    // ever re-gated onto a new permission, that permission must join the denylist in
    // the same change.
    it('every action that edits roles, assigns them, bans, seats or unseats is gated on a listed permission', () => {
        const capabilityActions = [
            // writes role_permissions / the roles themselves
            'admin:update_role_permissions', 'admin:add_role', 'admin:update_role', 'admin:delete_role',
            // assigns roles
            'admin:promote_user', 'admin:bulk_promote_users', 'admin:bulk_demote_to_client', 'admin:bulk_set_role',
            // clearance, bans, modules, keys, the Discord role sync
            'admin:update_user_clearance', 'admin:bulk_update_user_clearances',
            'ban:place', 'ban:lift', 'ban:decide_appeal',
            'admin:update_features', 'api:create_key',
            'admin:update_discord_config', 'admin:sync_discord_roles', 'admin:sync_all_member_roles',
            'admin:sync_user_roles', 'admin:update_rank_mapping',
            // seats and unseats holders, directly or by election, and the seats themselves (gov:create_election and
            // gov:call_by_election left this list. Calling an election seats nobody, and the call is the electoral
            // officer's OR a live seat's that can call one, decided in the database layer and pinned by
            // tests/govSeatAuthority.test.ts; the certify that seats stays here.)
            'gov:appoint_holder', 'gov:remove_holder',
            'gov:advance_election', 'gov:certify_results',
            'gov:create_position', 'gov:update_position', 'gov:delete_position', 'gov:apply_template',
            // Abolishing a branch.
            'gov:delete_branch',
        ];
        const ungated = capabilityActions.filter(a => !(a in fullPermissionMap));
        expect(ungated, 'actions missing from fullPermissionMap').toEqual([]);
        const grantable = capabilityActions
            .map(a => [a, fullPermissionMap[a]] as const)
            .filter(([, perm]) => !isNeverOfficeGrantable(perm));
        expect(grantable, 'an office could be granted the permission behind these actions').toEqual([]);
    });
});

describe('effectiveOfficeGrants — granted ∩ released − denylist', () => {
    it('keeps only what the org released', () => {
        expect(effectiveOfficeGrants(['wiki:view', 'fleet:view'], ['wiki:view']))
            .toEqual(['wiki:view']);
    });

    it('never confers a retired permission, released or not', () => {
        expect(effectiveOfficeGrants(['gov:elected_official', 'gov:issue_orders', 'fleet:view'], ['gov:elected_official', 'gov:issue_orders', 'fleet:view']))
            .toEqual(['fleet:view']);
    });

    it('drops a denylisted name even when the org released it', () => {
        // The CHECK refuses such a released list, but the resolver must not depend on it.
        expect(effectiveOfficeGrants(['gov:manage', 'gov:admin', 'fleet:view'], ['gov:manage', 'gov:admin', 'fleet:view']))
            .toEqual(['fleet:view']);
        for (const p of NEVER_OFFICE_GRANTABLE) {
            expect(effectiveOfficeGrants([p], [p]), p).toEqual([]);
        }
    });

    it("keeps the office's own order, not the released list's", () => {
        expect(effectiveOfficeGrants(['c:c', 'a:a', 'b:b'], ['a:a', 'b:b', 'c:c'])).toEqual(['c:c', 'a:a', 'b:b']);
    });

    it('deduplicates', () => {
        expect(effectiveOfficeGrants(['a:a', 'b:b', 'a:a', 'b:b'], ['a:a', 'b:b'])).toEqual(['a:a', 'b:b']);
    });

    it('nothing released means nothing granted', () => {
        expect(effectiveOfficeGrants(['gov:elected_official', 'fleet:view'], [])).toEqual([]);
    });

    it('ignores a non-string entry rather than throwing', () => {
        const granted = ['a:a', 7, null, 'b:b'] as unknown as string[];
        expect(effectiveOfficeGrants(granted, ['a:a', 'b:b'])).toEqual(['a:a', 'b:b']);
    });
});

describe('officeGrantProblems — what a position write refuses', () => {
    it('accepts what the UI sends', () => {
        expect(officeGrantProblems([])).toEqual([]);
        expect(officeGrantProblems(['gov:elected_official'])).toEqual([]);
    });

    it('refuses anything that is not a list', () => {
        for (const v of [undefined, null, 'gov:elected_official', 7, { 0: 'gov:elected_official' }]) {
            expect(officeGrantProblems(v).length, JSON.stringify(v)).toBeGreaterThan(0);
        }
    });

    it(`allows exactly ${OFFICE_GRANT_MAX} names and refuses one more`, () => {
        const names = Array.from({ length: OFFICE_GRANT_MAX + 1 }, (_, i) => `mod:perm_${String.fromCharCode(97 + (i % 26))}${'x'.repeat(Math.floor(i / 26))}`);
        expect(new Set(names).size).toBe(OFFICE_GRANT_MAX + 1);
        expect(officeGrantProblems(names.slice(0, OFFICE_GRANT_MAX))).toEqual([]);
        expect(officeGrantProblems(names)).toContain(`at most ${OFFICE_GRANT_MAX} permissions`);
    });

    it('refuses a malformed permission name', () => {
        for (const bad of ['gov', 'gov:', ':admin', 'Gov:Admin', 'gov:admin ', 'gov:elected-official', '', 7, null]) {
            expect(officeGrantProblems([bad]), JSON.stringify(bad)).toEqual(['not a permission name']);
        }
    });

    it('refuses every denylisted name, and names it', () => {
        for (const p of NEVER_OFFICE_GRANTABLE) {
            expect(officeGrantProblems([p]), p).toEqual([`${p} can never be granted by an office`]);
        }
    });

    it('reports every problem in a mixed list', () => {
        const problems = officeGrantProblems(['gov:elected_official', 'gov:manage', 'nope', 'hr:admin']);
        expect(problems).toEqual([
            'gov:manage can never be granted by an office',
            'not a permission name',
            'hr:admin can never be granted by an office',
        ]);
    });
});

describe('the resolver with office grants OFF equals the role grants, whatever the office holds', () => {
    const roleGrants = ['request:create', 'gov:view', 'fleet:view'];
    const officeLists: string[][] = [
        [],
        ['gov:elected_official'],
        ['gov:manage', 'gov:admin', 'admin:config:roles'],
        ['fleet:manage', 'intel:view', 'gov:elected_official'],
    ];
    const releasedLists: string[][] = [[], ['gov:elected_official', 'fleet:manage', 'intel:view'], [...NEVER_OFFICE_GRANTABLE]];

    it('with the switch absent, false, or anything but literal true', () => {
        for (const officeGrants of officeLists) {
            for (const releasedList of releasedLists) {
                for (const officeGrantsEnabled of [undefined, false, 'true' as unknown as boolean, 1 as unknown as boolean]) {
                    for (const isClientRole of [undefined, false]) {
                        expect(
                            resolvePermissions({ roleGrants, officeGrants, officeGrantsEnabled, releasedList, isClientRole }),
                            JSON.stringify({ officeGrants, releasedList, officeGrantsEnabled, isClientRole }),
                        ).toEqual(roleGrants);
                    }
                }
            }
        }
    });

    it('a Client (isClientRole) resolves to the Client set of its role grants alone, the switch and the offices whatever they are', () => {
        for (const officeGrants of officeLists) {
            for (const officeGrantsEnabled of [undefined, false, true]) {
                expect(resolvePermissions({ roleGrants, officeGrants, officeGrantsEnabled, releasedList: [...releasedLists[1]], isClientRole: true })).toEqual(['request:create']);
            }
        }
    });

    it('toUser in v16.0 passes role grants only, so the output is the role grants in order', () => {
        expect(resolvePermissions({ roleGrants })).toEqual(roleGrants);
    });

    it('ON (v16.x): role grants first, then office ∩ released − denylist, deduplicated', () => {
        expect(resolvePermissions({
            roleGrants: ['gov:view', 'fleet:view'],
            officeGrants: ['fleet:view', 'gov:manage', 'fleet:manage', 'intel:view'],
            officeGrantsEnabled: true,
            releasedList: ['fleet:view', 'gov:manage', 'fleet:manage'],
        })).toEqual(['gov:view', 'fleet:view', 'fleet:manage']);
    });

    it('ON: a Client is granted nothing by an office', () => {
        expect(resolvePermissions({
            roleGrants: ['request:create'],
            officeGrants: ['fleet:manage'],
            officeGrantsEnabled: true,
            releasedList: ['fleet:manage'],
            isClientRole: true,
        })).toEqual(['request:create']);
    });

    it('ON: an office never removes a role grant, even a denylisted one the role holds', () => {
        expect(resolvePermissions({
            roleGrants: ['gov:manage', 'admin:access'],
            officeGrants: [],
            officeGrantsEnabled: true,
            releasedList: [],
        })).toEqual(['gov:manage', 'admin:access']);
    });
});
