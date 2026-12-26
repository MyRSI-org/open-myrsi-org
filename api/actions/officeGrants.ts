// What an office carries: the one preview the office editor runs before a save (lib/db/officeGrantReads.ts).
//
// `gov:preview_office_grants { positionId, permissions }` is a `gov:` action, so the dispatcher refuses it to a Client by
// the system Client ROLE ID (CLIENT_DENIED_NAMESPACES), while Government is off (OPTIONAL_FEATURE_NAMESPACES) and to anyone
// without gov:admin (fullPermissionMap), before this handler runs. It hands NAMED fields to the reader (never a spread of
// the payload) with the dispatcher's forced caller as the actor (only its id and ROLE id are read: the delegation rule).
// The save itself stays `gov:update_position { permissionsGranted }`.
import { previewOfficeGrantChange } from '../../lib/db/officeGrantReads.js';

interface PreviewOfficeGrantsPayload {
    organizationId: string;
    positionId?: unknown;
    permissions?: unknown;
    user?: { id?: number; roleId?: number | null } | null;
}

export const officeGrantActions = {
    'gov:preview_office_grants': ({ positionId, permissions, organizationId, user }: PreviewOfficeGrantsPayload) =>
        previewOfficeGrantChange({ organizationId, positionId, permissions, actor: { id: user?.id, roleId: user?.roleId ?? null } }),
};
