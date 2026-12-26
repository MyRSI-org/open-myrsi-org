// The org's places. All four actions sit on `org:places:manage` (api/services.ts
// fullPermissionMap), which the qm:manage / warehouse:manage ladder satisfies, and outside every
// module switch (`org:` is not an optional namespace). The read is the `places` subset.
//
// The legacy `qm:*_location` / `warehouse:*_location` actions are thin aliases onto these
// handlers (api/actions/quartermaster.ts, api/actions/warehouse.ts). Their delete ARCHIVES.
import * as db from '../../lib/db.js';

interface OrgPayload {
    organizationId: string;
    /** Dispatcher-forced to the authenticated user (ACTOR_ID_FIELDS). */
    userId?: number;
    /** Dispatcher-forced too: the writer's resolved permissions, read when a place names a hull. */
    user?: { permissions?: string[] };
}

/**
 * The target place. `placeId` is the name; `locationId` is what the legacy location actions
 * (and their callers) always sent, so the aliases need no payload rewrite.
 */
interface PlaceTargetPayload extends OrgPayload {
    placeId?: unknown;
    locationId?: unknown;
}

interface PlaceFieldsPayload extends OrgPayload {
    name?: unknown;
    type?: unknown;
    parentId?: unknown;
    description?: unknown;
    sortOrder?: unknown;
    platformLocationId?: unknown;
    userShipId?: unknown;
}

const targetOf = (p: PlaceTargetPayload): unknown => (p.placeId !== undefined ? p.placeId : p.locationId);

export const createPlaceAction = ({ organizationId, user, name, type, parentId, description, sortOrder, platformLocationId, userShipId }: PlaceFieldsPayload) =>
    db.createPlace(organizationId, { name, type, parentId, description, sortOrder, platformLocationId, userShipId }, user);

export const updatePlaceAction = (payload: PlaceFieldsPayload & PlaceTargetPayload) => {
    const { organizationId, user, name, type, parentId, description, sortOrder, platformLocationId, userShipId } = payload;
    return db.updatePlace(organizationId, { placeId: targetOf(payload), name, type, parentId, description, sortOrder, platformLocationId, userShipId }, user);
};

export const archivePlaceAction = (payload: PlaceTargetPayload) =>
    db.archivePlace(payload.organizationId, targetOf(payload), payload.userId);

export const restorePlaceAction = (payload: PlaceTargetPayload) =>
    db.restorePlace(payload.organizationId, targetOf(payload));

export const placesActions = {
    'org:places:create': createPlaceAction,
    'org:places:update': updatePlaceAction,
    'org:places:archive': archivePlaceAction,
    'org:places:restore': restorePlaceAction,
};
