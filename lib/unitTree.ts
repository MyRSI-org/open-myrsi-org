import type { OrganizationalUnit } from '../types.js';

// Shared unit-hierarchy helpers. buildUnitTree is used by DutyRosterView (hierarchical roster mode)
// and OrganisationView (org chart); keeping one builder keeps the surfaces in lock-step when units
// change shape and avoids duplicating the recursive-sort logic.
//
// Nothing in the schema stops a unit being made its own ancestor (the parent writer's cycle guard
// is newer than the data). So every walk here is cycle-safe: the tree builder surfaces a cycle's
// units as roots instead of losing them, and the ancestor walk stops at the first repeat or at
// `max`.

export interface UnitNode extends OrganizationalUnit {
    children: UnitNode[];
}

/** The two links the walks follow; OrganizationalUnit satisfies it. */
export interface UnitLink {
    id: number;
    parentUnitId?: number | null;
    leaderId?: number | null;
}

/** A unit's parent id, or null when it has none (0 is not a unit id). */
export const parentIdOf = (u: UnitLink): number | null =>
    typeof u.parentUnitId === 'number' && u.parentUnitId !== 0 ? u.parentUnitId : null;

/**
 * The ids of every unit that sits ON a parent cycle (a self-parent is a cycle of one). A unit that
 * merely hangs below a cycle is not on it. Each unit is walked once.
 */
function unitsOnCycles(byId: ReadonlyMap<number, UnitLink>): Set<number> {
    const onCycle = new Set<number>();
    const settled = new Set<number>();
    for (const start of byId.keys()) {
        if (settled.has(start)) continue;
        const path: number[] = [];
        const inPath = new Set<number>();
        let cur: number | null = start;
        while (cur !== null && byId.has(cur) && !settled.has(cur)) {
            if (inPath.has(cur)) {
                for (let i = path.indexOf(cur); i < path.length; i++) onCycle.add(path[i]);
                break;
            }
            inPath.add(cur);
            path.push(cur);
            const unit = byId.get(cur);
            cur = unit ? parentIdOf(unit) : null;
        }
        for (const id of path) settled.add(id);
    }
    return onCycle;
}

/**
 * The unit forest, children sorted by sortOrder then name. A unit whose parent is missing is a root.
 * A unit on a parent cycle is also a root (its link into the cycle is dropped), with its subtree
 * under it: every unit in the input appears exactly once, and no walk of the result can loop.
 */
export function buildUnitTree(units: readonly OrganizationalUnit[]): UnitNode[] {
    const nodes: UnitNode[] = units.map(u => ({ ...u, children: [] }));
    const nodeMap = new Map(nodes.map(n => [n.id, n]));
    const onCycle = unitsOnCycles(nodeMap);
    const roots: UnitNode[] = [];

    for (const node of nodes) {
        const parentId = parentIdOf(node);
        const parent = parentId === null || onCycle.has(node.id) ? undefined : nodeMap.get(parentId);
        if (parent) parent.children.push(node);
        else roots.push(node);
    }

    const sortNodes = (nodeList: UnitNode[]) => {
        nodeList.sort((a, b) =>
            (a.sortOrder || 0) - (b.sortOrder || 0)
            || a.name.localeCompare(b.name)
        );
        nodeList.forEach(n => sortNodes(n.children));
    };
    sortNodes(roots);

    return roots;
}

/**
 * The unit's ancestors, nearest parent first. Stops at a unit with no (known) parent, at the first
 * unit already walked (a cycle — the start included), or after `max` ancestors. An unknown unitId has
 * none.
 */
export function ancestorsOf<T extends UnitLink>(units: readonly T[], unitId: number, max = 64): T[] {
    const byId = new Map(units.map(u => [u.id, u]));
    const start = byId.get(unitId);
    if (!start) return [];
    const seen = new Set<number>([start.id]);
    const out: T[] = [];
    let parentId = parentIdOf(start);
    while (parentId !== null && out.length < max) {
        if (seen.has(parentId)) break;
        const parent = byId.get(parentId);
        if (!parent) break;
        seen.add(parentId);
        out.push(parent);
        parentId = parentIdOf(parent);
    }
    return out;
}

/**
 * The leads (units.leader_id) of the unit and of each unit above it, nearest first, each once; a
 * unit with no lead adds nothing. The walk is ancestorsOf's (cycle-safe, capped at 64).
 */
export function leadsOf<T extends UnitLink>(units: readonly T[], unitId: number): number[] {
    const unit = units.find(u => u.id === unitId);
    if (!unit) return [];
    const leads: number[] = [];
    for (const u of [unit, ...ancestorsOf(units, unitId)]) {
        const lead = u.leaderId;
        if (typeof lead === 'number' && !leads.includes(lead)) leads.push(lead);
    }
    return leads;
}
