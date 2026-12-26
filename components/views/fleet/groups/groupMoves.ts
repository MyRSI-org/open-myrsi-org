/**
 * Every reorder, reparent and placement in the command reading as the writes it makes. The drag and the keyboard both
 * ask this module, so a drag and its keyboard twin (Move up, Move down, Move under…, Move to group…, Place in…) are
 * the same calls by construction (nothing is drag-only). Pure.
 *
 * The writes are the v15 group actions (api/actions/fleet.ts), unchanged: a sibling order is `reorder_groups` with the
 * whole sibling list; a reparent is `reparent_group` (across parents, then the new siblings' order); a hull's order
 * in its group is `reorder_group_ships` with the hulls this viewer sees (a withheld placement keeps its own place);
 * a hull moved between groups is placed first and then taken out of the old group, so a refused placement never
 * loses the one it had.
 */
import type { FleetGroupView } from '../../../../types';

export interface MoveGroup {
    id: number;
    parentId: number | null;
    sortOrder: number;
    /** The hulls shown in it, in order (the assignment id carries the order). */
    hulls: ReadonlyArray<{ assignmentId: number; hullId: number }>;
}

/** A group of the read as the planners see it. */
export const toMove = (g: FleetGroupView): MoveGroup => ({
    id: g.id, parentId: g.parentId, sortOrder: g.sortOrder, hulls: g.hulls.map((x) => ({ assignmentId: x.assignmentId, hullId: x.hull.id })),
});

export interface Op { action: string; payload: Record<string, unknown> }

export type GroupDrop = 'before' | 'after' | 'inside';

const order = (a: MoveGroup, b: MoveGroup) => a.sortOrder - b.sortOrder || a.id - b.id;

export function siblingsOf(groups: readonly MoveGroup[], parentId: number | null): MoveGroup[] {
    return groups.filter((g) => (g.parentId ?? null) === parentId).sort(order);
}

/**
 * The sort order that puts a group after every one now under `parentId`: past the largest order there, never a count
 * (orders are not 10-spaced after a delete or in v15 data, so (n + 1) * 10 could land mid-list or tie).
 */
export function endOrder(groups: readonly MoveGroup[], parentId: number | null): number {
    return siblingsOf(groups, parentId).reduce((m, g) => Math.max(m, g.sortOrder), 0) + 10;
}

/**
 * A reparent to the end of `parentId`'s children: past the largest order, then (when it has siblings there) the new
 * siblings' order written whole, as the cross-parent drop does, so the end is the end whatever the stored orders were.
 */
function reparentToEnd(groups: readonly MoveGroup[], id: number, parentId: number | null): Op[] {
    const sibs = siblingsOf(groups, parentId).filter((g) => g.id !== id);
    const ops: Op[] = [{ action: 'fleet:reparent_group', payload: { groupId: id, newParentId: parentId, newSortOrder: endOrder(groups, parentId) } }];
    if (sibs.length > 0) ops.push({ action: 'fleet:reorder_groups', payload: { orderedIds: [...sibs.map((g) => g.id), id] } });
    return ops;
}

/** Every group under `id`, at any depth (a group may not move beneath one of them). */
export function descendantsOf(groups: readonly MoveGroup[], id: number): Set<number> {
    const out = new Set<number>();
    const walk = (pid: number) => {
        for (const g of groups) {
            if (g.parentId === pid && !out.has(g.id)) { out.add(g.id); walk(g.id); }
        }
    };
    walk(id);
    return out;
}

/** The sibling ids with `dragId` placed before or after `targetId`. */
function reordered(sibs: readonly MoveGroup[], dragId: number, targetId: number, position: 'before' | 'after'): number[] {
    const ids = sibs.map((g) => g.id).filter((id) => id !== dragId);
    const at = ids.indexOf(targetId);
    if (at < 0) return ids;
    ids.splice(position === 'before' ? at : at + 1, 0, dragId);
    return ids;
}

/** A group dropped on another: before or after it among its siblings, or inside it as its last child. Null: no move. */
export function planGroupDrop(groups: readonly MoveGroup[], dragId: number, targetId: number, position: GroupDrop): Op[] | null {
    if (dragId === targetId) return null;
    const drag = groups.find((g) => g.id === dragId);
    const target = groups.find((g) => g.id === targetId);
    if (!drag || !target) return null;
    if (descendantsOf(groups, dragId).has(targetId)) return null;
    if (position === 'inside') {
        if (drag.parentId === target.id) return null;
        return reparentToEnd(groups, dragId, target.id);
    }
    const parentId = target.parentId ?? null;
    const orderedIds = reordered(siblingsOf(groups, parentId), dragId, targetId, position);
    if ((drag.parentId ?? null) === parentId) {
        const now = siblingsOf(groups, parentId).map((g) => g.id);
        if (now.length === orderedIds.length && now.every((id, i) => id === orderedIds[i])) return null;
        return [{ action: 'fleet:reorder_groups', payload: { orderedIds } }];
    }
    return [
        { action: 'fleet:reparent_group', payload: { groupId: dragId, newParentId: parentId, newSortOrder: (orderedIds.indexOf(dragId) + 1) * 10 } },
        { action: 'fleet:reorder_groups', payload: { orderedIds } },
    ];
}

/** Move up / Move down among its siblings: the drop before the one above, or after the one below. */
export function planGroupStep(groups: readonly MoveGroup[], id: number, dir: 'up' | 'down'): Op[] | null {
    const g = groups.find((x) => x.id === id);
    if (!g) return null;
    const sibs = siblingsOf(groups, g.parentId ?? null);
    const at = sibs.findIndex((x) => x.id === id);
    const next = sibs[dir === 'up' ? at - 1 : at + 1];
    return next ? planGroupDrop(groups, id, next.id, dir === 'up' ? 'before' : 'after') : null;
}

/** Move under… a group (the drop inside it), or to the top level (null) as the last of the top groups. */
export function planGroupUnder(groups: readonly MoveGroup[], id: number, parentId: number | null): Op[] | null {
    if (parentId !== null) return planGroupDrop(groups, id, parentId, 'inside');
    const g = groups.find((x) => x.id === id);
    if (!g || g.parentId === null) return null;
    return reparentToEnd(groups, id, null);
}

/** The groups a group may move under: not itself, not one beneath it, not the parent it already has. */
export function parentChoices(groups: readonly MoveGroup[], id: number): MoveGroup[] {
    const below = descendantsOf(groups, id);
    const self = groups.find((g) => g.id === id);
    return groups.filter((g) => g.id !== id && !below.has(g.id) && g.id !== self?.parentId);
}

export interface HullDrag { groupId: number; assignmentId: number; hullId: number }
export type HullTarget = { kind: 'hull'; groupId: number; assignmentId: number; position: 'before' | 'after' } | { kind: 'group'; groupId: number };

/** A placed hull dropped on a hull row (its order, or a move to that row's group) or on a group (a move to it). */
export function planHullDrop(groups: readonly MoveGroup[], drag: HullDrag, target: HullTarget): Op[] | null {
    const from = groups.find((g) => g.id === drag.groupId);
    const to = groups.find((g) => g.id === target.groupId);
    if (!from || !to) return null;
    if (to.id !== from.id) {
        if (to.hulls.some((x) => x.hullId === drag.hullId)) return null;
        return [
            { action: 'fleet:assign_ship', payload: { fleetGroupId: to.id, userShipId: drag.hullId } },
            { action: 'fleet:unassign_ship', payload: { fleetGroupId: from.id, userShipId: drag.hullId } },
        ];
    }
    if (target.kind === 'group') return null;
    const ids = from.hulls.map((x) => x.assignmentId).filter((a) => a !== drag.assignmentId);
    const at = ids.indexOf(target.assignmentId);
    if (at < 0) return null;
    ids.splice(target.position === 'before' ? at : at + 1, 0, drag.assignmentId);
    const now = from.hulls.map((x) => x.assignmentId);
    if (now.every((a, i) => a === ids[i])) return null;
    return [{ action: 'fleet:reorder_group_ships', payload: { fleetGroupId: from.id, orderedAssignmentIds: ids } }];
}

/** Move up / Move down inside its group: the drop before the hull above, or after the one below. */
export function planHullStep(groups: readonly MoveGroup[], groupId: number, assignmentId: number, dir: 'up' | 'down'): Op[] | null {
    const g = groups.find((x) => x.id === groupId);
    if (!g) return null;
    const at = g.hulls.findIndex((x) => x.assignmentId === assignmentId);
    const next = g.hulls[dir === 'up' ? at - 1 : at + 1];
    if (at < 0 || !next) return null;
    return planHullDrop(groups, { groupId, assignmentId, hullId: g.hulls[at].hullId }, { kind: 'hull', groupId, assignmentId: next.assignmentId, position: dir === 'up' ? 'before' : 'after' });
}

/** Move to group… (the drop on that group). */
export function planHullToGroup(groups: readonly MoveGroup[], drag: HullDrag, toGroupId: number): Op[] | null {
    return planHullDrop(groups, drag, { kind: 'group', groupId: toGroupId });
}

/** Place a hull that is in no group (or one more group): the one placement. */
export function planPlace(groups: readonly MoveGroup[], hullId: number, groupId: number): Op[] | null {
    const g = groups.find((x) => x.id === groupId);
    if (!g || g.hulls.some((x) => x.hullId === hullId)) return null;
    return [{ action: 'fleet:assign_ship', payload: { fleetGroupId: groupId, userShipId: hullId } }];
}

/** Where a pointer over a group's head drops: the top quarter before it, the bottom quarter after, else inside. */
export function groupDropAt(offsetY: number, height: number): GroupDrop {
    if (!(height > 0)) return 'inside';
    if (offsetY < height * 0.25) return 'before';
    if (offsetY > height * 0.75) return 'after';
    return 'inside';
}
