// Offices and the permissions they may grant.
//
// Pure — imported by the resolver (lib/permissionResolver.ts), the government position writers, the policy
// writer, the uplift, the client and the tests, and mirrored by the CHECKs on office_grant_policy.released.
// Granted by office = permissions_granted ∩ the org's released list − NEVER_OFFICE_GRANTABLE − retired, only
// while the org's switch is on (read uncached on every request, lib/db/officeGrants.ts), only through a LIVE
// seat, never to a Client (by the Client ROLE ID), union only (an office never removes a permission somebody
// holds by role).

import { isRetiredPermission } from './retiredPermissions.js';

/**
 * Never grantable by an office, whatever an org releases. A term-limited office that could edit
 * roles, seat holders or flip a tier input would make itself permanent. `gov:electoral_officer`
 * is here under the "seats holders" clause: it runs the election that seats the winner.
 */
export const NEVER_OFFICE_GRANTABLE: readonly string[] = Object.freeze([
    'admin:config:roles',
    'admin:user:update_role',
    'admin:user:manage_clearance',
    'admin:user:ban',
    'admin:config:features',
    'admin:config:api',
    'admin:config:discord',
    'gov:admin',
    'gov:manage',
    'gov:electoral_officer',
    'hr:admin',
    'finance:admin',
    'admin:access',
    'request:dispatch',
    'request:triage',
    // Starting or undoing an era zeroes or restores the org's whole stores.
    'admin:data:era',
    // Deleting old records, sending an emergency message, and receiving one. Who receives an EAM stays decided by roles
    // (eam_send selects by role ids), and an elected office sending one stays 16.x.
    'admin:data:purge',
    'admin:broadcast:eam',
    'user:receive:eam',
    // Break glass, the recusal override and recording a departure.
    'hr:case:break_glass',
    'hr:case:override_recusal',
    'personnel:record_departure',
    // Signing for the org accepts alliances and hands another org a live key to our intelligence feed, so it is a
    // role's alone, like the API-key and role-editing permissions.
    'alliance:sign',
    // Selling for the org sells the org's stock, armoury and builds and moves its money, so it is a role's alone.
    'marketplace:sell_as_org',
    // Editing a member's record sets their rank, and a rank's Discord role can hand out a permission set through the push and
    // the member's own sync, so a term-limited office holding it could seat itself for good.
    'admin:user:update',
]);

// The rules that stay on ROLE grants once offices grant, each because an office would otherwise reach a tier input or a
// role-decided set this list does not cover.
//   - the HR hire's promote of a Client to Member (lib/db/hirePromote.ts, the accept's) needs the hirer's ROLE to hold
//     the hire permission (`hr:recruiter`); an office-granted recruiter is refused in words, nothing written;
//   - who receives an EAM is decided by role ids (eam_send), and every receipt decision reads `roleGrantsOf`;
//   - the org notice audience words (lib/orgNotices.ts, read by getAnnouncementsState and both homes) read `roleGrantsOf`,
//     since `request:accept` and `user:toggle_duty` are Member-tier inputs this list does not cover;
//   - the roles editor's zero-holder guard and the ban's last-lifter guard count ROLE holders only.
// The tier itself (lib/db/mappers.ts inferUserRoleTier) is derived from role grants and never from this set.

/** The most permissions one position may name. */
export const OFFICE_GRANT_MAX = 32;

const PERMISSION_NAME_RE = /^[a-z_]+(?::[a-z_]+)+$/;

export const isNeverOfficeGrantable = (permission: string): boolean => NEVER_OFFICE_GRANTABLE.includes(permission);

/**
 * What an office would actually confer: its named permissions that the org released, minus the
 * denylist and the retired names (lib/retiredPermissions.ts: they gate nothing), deduplicated in
 * the office's own order. The caller decides whether grants are on.
 */
export function effectiveOfficeGrants(granted: readonly string[], released: readonly string[]): string[] {
    const releasedSet = new Set(released);
    const out: string[] = [];
    for (const p of granted) {
        if (typeof p !== 'string' || !releasedSet.has(p) || isNeverOfficeGrantable(p) || isRetiredPermission(p) || out.includes(p)) continue;
        out.push(p);
    }
    return out;
}

/**
 * Why a position's `permissions_granted` would be refused at write (shape and denylist). Whether
 * each name is a real permission is the writer's catalogue check.
 */
export function officeGrantProblems(names: unknown): string[] {
    if (!Array.isArray(names)) return ['must be a list of permissions'];
    const out: string[] = [];
    if (names.length > OFFICE_GRANT_MAX) out.push(`at most ${OFFICE_GRANT_MAX} permissions`);
    for (const n of names) {
        if (typeof n !== 'string' || !PERMISSION_NAME_RE.test(n)) { out.push('not a permission name'); continue; }
        if (isNeverOfficeGrantable(n)) out.push(`${n} can never be granted by an office`);
    }
    return out;
}

/**
 * The permissions a member holds through their ROLE: their resolved set minus what only an office gives them
 * (`officePermissions`, set by the acting-user read and carried on their own record). An object the server never
 * resolved carries no `officePermissions`, and its `permissions` ARE its role grants. The rules that must not move with
 * an office read this: the notice audience words and EAM receipt.
 */
export function roleGrantsOf(user: { permissions?: readonly string[] | null; officePermissions?: readonly string[] | null } | null | undefined): string[] {
    const held = Array.isArray(user?.permissions) ? user.permissions : [];
    const office = Array.isArray(user?.officePermissions) ? new Set(user.officePermissions) : null;
    return office ? held.filter((p) => !office.has(p)) : [...held];
}

// ── The org's policy: the switch and the released list ────────────────────────────────

/** 006's office_grant_policy_released_max: the most permissions an org releases for offices. */
export const OFFICE_POLICY_RELEASED_MAX = 64;

/** One permission name: 006's office_grant_policy_released_shape, element by element. */
const POLICY_NAME_RE = /^[a-z_]+(?::[a-z_]+)+$/;

/** Why a released list would be refused, before the catalogue check (006, 019, 022's CHECKs, plus the retired names). */
export function officePolicyProblems(released: unknown): string[] {
    if (!Array.isArray(released)) return ['must be a list of permissions'];
    const out: string[] = [];
    if (released.length > OFFICE_POLICY_RELEASED_MAX) out.push(`at most ${OFFICE_POLICY_RELEASED_MAX} permissions`);
    const seen = new Set<string>();
    for (const n of released) {
        if (typeof n !== 'string' || !POLICY_NAME_RE.test(n)) { out.push('not a permission name'); continue; }
        if (seen.has(n)) { out.push(`${n} is listed twice`); continue; }
        seen.add(n);
        if (isNeverOfficeGrantable(n)) out.push(`${n} can never be granted by an office`);
        else if (isRetiredPermission(n)) out.push(`${n} is no longer used`);
    }
    return out;
}

/** The policy's version for a compare-and-set: the stored `updated_at`, or `none` when the org has no row (off). */
export function officePolicyVersion(updatedAt: string | null | undefined): string {
    return typeof updatedAt === 'string' && updatedAt !== '' ? `ogp1:${updatedAt}` : 'ogp1:none';
}

const POLICY_VERSION_RE = /^ogp1:(none|\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}(?::?\d{2})?))$/;

/** The `updated_at` a version names (null for `none`), or undefined when the string is not a version this server wrote. */
export function parseOfficePolicyVersion(raw: unknown): string | null | undefined {
    if (typeof raw !== 'string' || raw.length > 64) return undefined;
    const m = POLICY_VERSION_RE.exec(raw);
    if (!m) return undefined;
    return m[1] === 'none' ? null : m[1];
}
