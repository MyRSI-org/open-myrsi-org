// Who holds a permission — the pure half (Foundation 02). The inverse of the resolver: a role
// "holds" P when its grants satisfy P the way the gate does (permissionSatisfied, the implication
// ladder), unless a caller asks for an exact list (`{ anyOf }`) to keep a deliberate narrower
// rule. lib/db/permissionHolders.ts (usersHoldingPermission) and the uplift steps (which may not
// import lib/db) both decide "does this role hold it" here, so the frozen counts on release day
// and the live answers never disagree.
import { PERMISSION_SATISFIED_BY, permissionSatisfied } from './permissionImplications.js';

/** 'ladder' = the gate's answer. `{ anyOf }` = exactly these grants (a deliberate narrower rule). */
export type HolderMatch = 'ladder' | { readonly anyOf: readonly string[] };

/** The grants that would satisfy `permission` under `match` — what a role must hold one of. */
export function grantsSatisfying(permission: string, match: HolderMatch = 'ladder'): string[] {
    if (match !== 'ladder') return [...new Set(match.anyOf)];
    const alternatives = Object.prototype.hasOwnProperty.call(PERMISSION_SATISFIED_BY, permission)
        ? PERMISSION_SATISFIED_BY[permission]
        : [];
    return [permission, ...alternatives.filter((a) => a !== permission)];
}

/** Does a role with `grants` hold `permission` under `match`? */
export function grantsHold(grants: readonly string[], permission: string, match: HolderMatch = 'ladder'): boolean {
    if (match === 'ladder') return permissionSatisfied(grants, permission);
    return match.anyOf.some((p) => grants.includes(p));
}

/** The role ids (ascending) whose grants hold `permission` under `match`. */
export function rolesHolding(
    roleGrants: ReadonlyMap<number, readonly string[]>,
    permission: string,
    match: HolderMatch = 'ladder',
): number[] {
    const out: number[] = [];
    for (const [roleId, grants] of roleGrants) if (grantsHold(grants, permission, match)) out.push(roleId);
    return out.sort((a, b) => a - b);
}
