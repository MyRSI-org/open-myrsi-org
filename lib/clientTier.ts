/**
 * Which app a viewer gets: the client product or the member shell.
 *
 * The server's client boundary is the system Client ROLE ID (`isClientCaller`, lib/db/common.ts
 * — never the name-derived tier). The browser has the same fact once the boot bundle carries
 * `orgMeta.clientRoleId` (lib/db.ts getState), so the product switch reads it FIRST: a member on
 * a permission-light custom role, whose derived `role` falls back to `UserRole.Client`
 * (lib/db/mappers.ts inferUserRoleTier), stays in the member shell with whatever `*:view`
 * perms they hold. The derived tier is the fallback only while `orgMeta` is absent (a boot
 * behind a failed orgmeta read — the existing "no orgMeta" degradation).
 *
 * A chrome choice, not a boundary: every subset a client view reads is gated on the server.
 */

export interface TierViewer {
    roleId?: number | null;
    role?: string | null;
}

export interface TierOrgMeta {
    clientRoleId?: number | null;
}

export function isClientTier(viewer: TierViewer | null | undefined, orgMeta: TierOrgMeta | null | undefined): boolean {
    if (!viewer) return false;
    const clientRoleId = orgMeta?.clientRoleId;
    if (typeof clientRoleId === 'number') return viewer.roleId === clientRoleId;
    return viewer.role === 'Client';
}
