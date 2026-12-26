/**
 * The operation-visibility predicate, as a PURE module (no database, no I/O).
 *
 * It lived in lib/db/ops.ts; it moved here so lib/db/fleetBookings.ts can apply the same rule
 * without importing ops.ts, which imports fleetBookings.ts for the conclude/delete hooks. ops.ts
 * re-exports both the predicate and its two shapes, so every existing importer is unchanged.
 */
import { permissionSatisfied } from './permissionImplications.js';

/**
 * Minimal shapes the operation-visibility predicate reads. Declared as narrow
 * interfaces (not the full HydratedOperation / User) so the SAME predicate can be
 * reused by callers outside the ops module that hold only these fields — notably
 * the hull-booking path (lib/db/fleetBookings.ts).
 * HydratedOperation / User are structurally assignable to these, so getOperations /
 * getOperationById / getFullOperationDetails keep passing their full objects unchanged.
 *
 * `organizationId`: the operation's HOST org and the viewer's org. When both are known, the
 * operations:manage bypass holds only inside the host org.
 */
export interface OpVisibility {
    ownerId?: number;
    organizationId?: string | null;
    clearanceLevel?: number | null;
    limitingMarkers?: Array<{ id: number }> | null;
}
export interface OpViewer {
    id?: number;
    organizationId?: string | null;
    permissions?: string[] | null;
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}

/**
 * Server-side visibility predicate for a single operation, shared by getOperations and getOperationById so the two
 * stay in EXACT lockstep (the realtime read-parity contract in lib/db/ops.ts demands it). It once had a client-side
 * twin in the Search Centre; it adds the operations:manage / owner BYPASS that the server clearance filter already
 * grants (see the long "no ops loading" rationale in getOperations): an operations manager — or the op's owner — sees
 * the op regardless of clearance OR markers.
 *
 * Order of checks (fail-closed):
 *   1. bypass — operations:manage IN THE HOST ORG (an accepted ally's manager is not
 *      one — the bypass needs the same org when both orgs are known) OR ownerId ===
 *      viewer → visible.
 *   2. clearance  — op.clearanceLevel must be <= the viewer's clearance level.
 *   3. markers    — EVERY limiting marker on the op must be held by the viewer.
 *                   Anti-over-restriction: an op with NO markers is visible to a
 *                   viewer with NO markers (only MARKED ops the viewer lacks drop).
 *
 * Marker leak: before this, limiting-marker membership was enforced ONLY in the
 * React client, so the server shipped marked ops the viewer lacked. This is the
 * server leg; the client filter stays as defense-in-depth.
 *
 * Fail-closed: an absent viewer is treated as no perms / level 0 / no markers, so a
 * no-viewer (allied / unauthenticated) caller drops every marked-or-classified op.
 */
export function viewerCanSeeOperation(op: OpVisibility, user?: OpViewer | null): boolean {
    // Bypass: operations managers OF THE HOST ORG and the op's owner see everything. Matches the
    // clearance bypass that already existed on getOperations — do NOT widen it. (No viewer → no
    // bypass; ownerId === undefined never matches a real op owner.) The manage bypass is read
    // through permissionSatisfied, and an ally's manager — whose org is not the host's — gets
    // the clearance and marker checks like any member.
    const sameOrg = !op.organizationId || !user?.organizationId || op.organizationId === user.organizationId;
    if (sameOrg && permissionSatisfied(user?.permissions, 'operations:manage')) return true;
    if (op.ownerId != null && op.ownerId === user?.id) return true;

    // Clearance cap.
    const userClearance = user?.clearanceLevel?.level || 0;
    if ((op.clearanceLevel || 0) > userClearance) return false;

    // Limiting-marker membership: an op carrying any marker is visible IFF the
    // viewer holds ALL of those markers. No markers on the op → no marker gate.
    const opMarkers = op.limitingMarkers || [];
    if (opMarkers.length > 0) {
        const userMarkerIds = new Set<number>((user?.limitingMarkers || []).map(m => m.id));
        if (!opMarkers.every(m => userMarkerIds.has(m.id))) return false;
    }
    return true;
}
