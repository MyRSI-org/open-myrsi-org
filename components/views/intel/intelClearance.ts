import type { User } from '../../../types';

/**
 * The v15 hub's client-side clearance check, kept as it was so the bodies the v16 shell mounts draw exactly what they
 * drew before: the author sees their own; otherwise the item's level is at or below the viewer's and every marker on it
 * is one the viewer holds. It is a display filter over what the server already sent, never the boundary (the server's
 * reads are).
 */
export interface ClearanceItem {
    classificationLevel?: number | null;
    limitingMarkers?: readonly { id: number }[] | null;
    createdById?: number | null;
    createdBy?: { id?: number | null } | null;
}

export function clearsForViewer(item: ClearanceItem, user: Pick<User, 'id' | 'clearanceLevel' | 'limitingMarkers'> | null | undefined): boolean {
    const authorId = item.createdBy?.id || item.createdById;
    if (user && authorId === user.id) return true;
    const userLevel = user?.clearanceLevel?.level || 0;
    if ((item.classificationLevel ?? 0) > userLevel) return false;
    const markers = item.limitingMarkers ?? [];
    if (markers.length > 0) {
        const held = new Set((user?.limitingMarkers ?? []).map((m) => m.id));
        return markers.every((m) => held.has(m.id));
    }
    return true;
}
