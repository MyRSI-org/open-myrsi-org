// The permission resolver.
//
// ONE place computes what a member may do. `toUser` (lib/db/mappers.ts) calls it, so every gate —
// the dispatcher, the read gates, the bundle strip, the client's hasPermission — reads the same
// resolved set off `user.permissions`, composed at the gate with lib/permissionImplications.ts
// (never a bare includes for a ladder key).
//
// Sources: the member's role grants, and (live in v16.0, opt in per org) the grants of the offices
// they hold through a LIVE seat (lib/officeGrants.ts). `toUser` stays synchronous and passes role
// grants only, so every user it maps (a roster row, another member's record) carries exactly its
// role's grants: role_permissions has a (role_id, permission_id) primary key, so there is nothing
// to deduplicate, and order is kept. Only the ACTING user's read adds the office half:
// lib/db/officeGrants.ts resolveActingUser reads the org's switch uncached and the member's live
// seats, then calls this again with all five inputs (a failed read there is role grants only).
//
// The TIER (lib/db/mappers.ts inferUserRoleTier) is derived from ROLE grants, never from this
// set: request:accept and user:toggle_duty are tier inputs that are not on the office denylist,
// so an office must never move a member between tiers.
//
// A member on the org's system Client ROLE ID resolves to the Client set alone (CLIENT_DEFAULT_PERMS), whatever their role
// holds: a grant left on a Client role (before the Client lock, or by a direct edit) never reaches a gate. The caller decides
// who is a Client, by the role id (lib/db/officeGrants.ts resolveActingUser); this is the one clamp.
//
// Pure — no database import — so the server, the client, the uplift and the tests share it.
import { effectiveOfficeGrants } from './officeGrants.js';
import { CLIENT_DEFAULT_PERMS } from './clientRolePermissions.js';

export interface ResolveInput {
    /** The member's role grants (role_permissions → permissions.name). */
    roleGrants: readonly (string | null | undefined)[];
    /** The union of `permissions_granted` over the offices the member holds a LIVE seat in. */
    officeGrants?: readonly string[];
    /** The org's kill switch (office_grant_policy.grants_enabled). Off (the default) ⇒ offices confer nothing. */
    officeGrantsEnabled?: boolean;
    /** The permissions the org released for offices (office_grant_policy.released). */
    releasedList?: readonly string[];
    /** The member is on the org's system Client role: only the Client set of the role's grants, and no office. */
    isClientRole?: boolean;
}

/** The member's resolved permissions: role grants ∪ (live office grants), deduplicated, in order. A Client: the Client set only. */
export function resolvePermissions(input: ResolveInput): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    const add = (p: unknown) => {
        if (typeof p !== 'string' || p === '' || seen.has(p)) return;
        seen.add(p);
        out.push(p);
    };
    if (input.isClientRole === true) {
        for (const p of input.roleGrants) if (typeof p === 'string' && CLIENT_DEFAULT_PERMS.includes(p)) add(p);
        return out;
    }
    for (const p of input.roleGrants) add(p);
    if (input.officeGrantsEnabled === true) {
        for (const p of effectiveOfficeGrants(input.officeGrants ?? [], input.releasedList ?? [])) add(p);
    }
    return out;
}
