// May THIS viewer seat someone by hand in each office, by the delegation rule the seat writer holds
// (lib/db/government/internal.ts assertMaySeatWithGrants)? An office whose grantable named permissions include a
// RELEASED one the viewer's ROLE lacks refuses them, unless they hold the org's system Admin role (by id). The same two
// reads as the writer (lib/db/officeDelegation.ts), made once for every office asked about. The gate (gov:manage) and
// the apex ceiling (gov:admin) stay the client's, from the viewer's own permissions; this answers only what the client
// cannot know: the role's grants by id and the released list. A viewer without gov:manage is not asked about (no read).
// Null when the answer could not be read: the act stays offered and the server decides in words, never a guessed no.
import { namesActorRoleLacks, readReleasedNamesStrict } from '../../officeDelegation.js';
import { isNeverOfficeGrantable } from '../../../officeGrants.js';
import { isRetiredPermission } from '../../../retiredPermissions.js';
import { permissionSatisfied } from '../../../permissionImplications.js';
import { log, type GovViewer } from './common.js';

/** The names an office could ever confer (the writer's filter): a string, not on the never list, not retired. */
export function grantableNamesOf(named: readonly unknown[] | null | undefined): string[] {
    return (Array.isArray(named) ? named : [])
        .filter((n): n is string => typeof n === 'string' && n !== '' && !isNeverOfficeGrantable(n) && !isRetiredPermission(n));
}

/**
 * Each office's answer for this viewer: true (the delegation rule lets them seat there), false (it refuses), or absent
 * from the map when the viewer is not asked about (no gov:manage). Null when the reads failed.
 */
export async function handSeatOf(
    organizationId: string,
    viewer: GovViewer | undefined,
    offices: ReadonlyArray<{ id: number; permissions_granted?: readonly unknown[] | null }>,
): Promise<Map<number, boolean> | null> {
    if (!organizationId) throw new Error('handSeatOf: organizationId is required');
    const out = new Map<number, boolean>();
    if (!viewer || !permissionSatisfied(viewer.permissions, 'gov:manage')) return out;
    const namesOf = new Map<number, string[]>();
    for (const o of offices) {
        const names = grantableNamesOf(o.permissions_granted);
        namesOf.set(o.id, names);
        if (names.length === 0) out.set(o.id, true);
    }
    const union = [...new Set([...namesOf.values()].flat())];
    if (union.length === 0) return out;
    try {
        const lacking = new Set(await namesActorRoleLacks(organizationId, { id: viewer.id, roleId: viewer.roleId ?? null }, union));
        const released = lacking.size === 0 ? new Set<string>() : new Set(await readReleasedNamesStrict(organizationId));
        for (const [id, names] of namesOf) {
            if (names.length > 0) out.set(id, !names.some((n) => lacking.has(n) && released.has(n)));
        }
        return out;
    } catch (err) {
        log.warn('hand seating: the delegation rule could not be read', { organizationId, err });
        return null;
    }
}
