
import * as db from '../../lib/db.js';
import type { PlatformLocationKind } from '../../types.js';

interface OrganizationScopedPayload {
    organizationId?: string;
}

interface SearchLocationsPayload {
    query?: string | number;
    kind?: PlatformLocationKind;
    starSystemId?: number | string;
    limit?: number;
}

interface CreateApiKeyPayload {
    label: unknown;
    organizationId?: string;
    /** Dispatcher-forced (ACTOR_ID_FIELDS): the member who makes the key. */
    userId?: number;
}

interface DeleteApiKeyPayload {
    keyId: string;
    organizationId?: string;
    /** Dispatcher-forced actor id (ACTOR_ID_FIELDS) — recorded as revoked_by. */
    userId?: number;
}

interface BroadcastPayload {
    message: string;
    organizationId?: string;
}

export const systemActions = {
    'system:get_push_config': async () => ({ publicKey: process.env.VAPID_PUBLIC_KEY }),
    // REMOVED: 'system:get_clearances' / 'system:get_markers'. They returned the org's
    // clearance ladder and its limiting-marker (NOFORN et al) vocabulary to ANY
    // authenticated session — they were mapped to the 'user:manage:self' pseudo-perm,
    // which the dispatcher waves through. That is the same data as the
    // securityClearances + limitingMarkers bundle slices, which 9cd97e3 gated on
    // STAFF_VIEW_PERMS precisely because, joined to a roster's per-member
    // clearanceLevel, they compose a compartmentalisation map. Gating the bundle while
    // an ungated RPC served the identical rows left the boundary decorative.
    // Deleted rather than re-gated: they had zero callers anywhere in the repo, and
    // staff already receive both slices in the bundle. Restore only with a real
    // permission (intel:view / admin:user:manage_clearance), never 'user:manage:self'.
    'system:get_onlycitizens_feed': () => db.getOnlyCitizensFeed(),

    // Tenant-readable platform location search — backs the location autocomplete
    // on the service request modals. Returns reference data (UEX-sourced), so
    // any authenticated user can call it; gated as 'user:manage:self' in
    // services.ts.
    'system:search_locations': ({ query, kind, starSystemId, limit }: SearchLocationsPayload) =>
        db.searchPlatformLocations({
            query: String(query || ''),
            kind: kind || undefined,
            starSystemId: starSystemId ? Number(starSystemId) : undefined,
            limit: typeof limit === 'number' ? limit : undefined,
        }),

    // --- API KEYS ---
    'api:create_key': ({ label, organizationId, userId }: CreateApiKeyPayload) => db.createApiKey(label, organizationId, userId),
    // Soft revoke (the row is retained with revoked_at set, so the trail survives).
    // `userId` is dispatcher-forced (ACTOR_ID_FIELDS), so revoked_by is server-derived. An alliance's key is refused here
    // (409, revokeConsoleApiKey): it ends with the alliance or its sharing, whose teardown revokes it itself.
    'api:delete_key': ({ keyId, organizationId, userId }: DeleteApiKeyPayload) => db.revokeConsoleApiKey(keyId, organizationId, userId),
    'api:list_keys': (payload: OrganizationScopedPayload) => db.listApiKeys(payload?.organizationId),

    // --- BROADCASTS --- The emergency action message (`broadcast:eam` and its four neighbours) lives in
    // api/actions/eam.ts.
    'broadcast:alert': ({ message, organizationId }: BroadcastPayload) => db.broadcastSystemAlert(message, organizationId),
};
