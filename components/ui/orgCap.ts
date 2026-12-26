import type { OrgMeta, User } from '../../types';
import { permissionSatisfied } from '../../lib/permissionImplications';
import { isClientTier } from '../../lib/clientTier';

/**
 * Who is shown the way out of an over-cap org: the strip in the grace window, the demotions behind the lock. The server decides both.
 * By the permission that changes a role, through the ladder, never by the derived role tier.
 */
export const resolvesOrgCap = (viewer: User | null | undefined): boolean =>
    permissionSatisfied(viewer?.permissions, 'admin:user:update_role');

/** Whether the over-cap response draws anything for this viewer: the lock for everyone, the grace strip for whoever can act on it. */
export function drawsOrgCap(orgMeta: OrgMeta | null | undefined, viewer: User | null | undefined): boolean {
    if (!orgMeta) return false;
    // A Client (by the system Client ROLE ID) is sent no plan facts: the server's lock alone says services are unavailable.
    if (isClientTier(viewer, orgMeta)) return orgMeta.isLocked;
    if (orgMeta.memberLimit == null || orgMeta.memberCount <= orgMeta.memberLimit) return false;
    return orgMeta.isLocked || (Boolean(orgMeta.gracePeriodEndsAt) && resolvesOrgCap(viewer));
}
