/**
 * The command list's rules, pure (C · Command & Signal and the tests read them): who may change it, and the tree's
 * layout (#37 returns).
 */
import type { OperationCommandNode } from '../../../../types';
import type { OpAbilities } from '../shell/shellModel';

/**
 * What the viewer may do to the command list (the server's rules, lib/operations/phase.ts): add and change a role
 * until the close (live class: the staff, and a deputy with a live RUN grant, host org only; a live change is a
 * log line under "command"); delete one only before go-live (plan class, staff only).
 */
export function commandRightsOf(a: Pick<OpAbilities, 'staff' | 'deputy' | 'host' | 'prelive' | 'live' | 'concluded'>): { build: boolean; remove: boolean; reassignLive: boolean } {
    const build = !a.concluded && a.host && (a.staff || a.deputy);
    return { build, remove: a.staff && a.prelive, reassignLive: build && a.live };
}

const BOX: Readonly<Record<'group' | 'position', { w: number; h: number }>> = Object.freeze({
    group: { w: 216, h: 64 },
    position: { w: 184, h: 58 },
});
const H_GAP = 20;
const V_GAP = 44;
const PAD = 16;
/** A parent whose children are all leaves stacks them in a column under it, indented by this much. */
const INDENT = 22;
const STACK_GAP = 8;

export interface TreeBox {
    node: OperationCommandNode;
    x: number;
    y: number;
    w: number;
    h: number;
    depth: number;
    parent: OperationCommandNode | null;
}

export interface TreeEdge {
    childId: number;
    /**
     * 'down': from the parent's bottom centre to the child's top centre (an elbow). 'side': a stacked leaf, from the
     * parent's bottom edge down the indent to the child's left middle.
     */
    kind: 'down' | 'side';
    x1: number; y1: number; x2: number; y2: number;
}

export interface TreeLayout {
    boxes: TreeBox[];
    edges: TreeEdge[];
    width: number;
    height: number;
    /** 'saved': every node had a place of its own; 'auto': laid out here. */
    placed: 'saved' | 'auto';
}

const sizeOf = (n: OperationCommandNode) => BOX[n.nodeType === 'position' ? 'position' : 'group'];
const bySort = (a: OperationCommandNode, b: OperationCommandNode) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.id - b.id;
const hasPlace = (n: OperationCommandNode) => Number.isFinite(n.posX) && Number.isFinite(n.posY) && (n.posX !== 0 || n.posY !== 0);

/** The tree, laid out (pure; the tests read it). A node under a missing parent, or in a loop, is a root. */
export function commandTreeLayout(nodes: readonly OperationCommandNode[] | null | undefined): TreeLayout {
    const list = [...(nodes ?? [])].sort(bySort);
    const ids = new Set(list.map((n) => n.id));
    const kids = new Map<number, OperationCommandNode[]>();
    for (const n of list) {
        if (n.parentId != null && n.parentId !== n.id && ids.has(n.parentId)) kids.set(n.parentId, [...(kids.get(n.parentId) ?? []), n]);
    }
    const byId = new Map(list.map((n) => [n.id, n] as const));
    // Roots: no parent in the set; then anything a loop left unreached.
    const seen = new Set<number>();
    const order: Array<{ node: OperationCommandNode; depth: number; parent: OperationCommandNode | null }> = [];
    const walk = (n: OperationCommandNode, depth: number, parent: OperationCommandNode | null) => {
        if (seen.has(n.id)) return;
        seen.add(n.id);
        order.push({ node: n, depth, parent });
        for (const c of kids.get(n.id) ?? []) walk(c, depth + 1, n);
    };
    const roots = list.filter((n) => n.parentId == null || n.parentId === n.id || !ids.has(n.parentId));
    for (const r of roots) walk(r, 0, null);
    for (const n of list) if (!seen.has(n.id)) walk(n, 0, null);
    const childrenOf = (id: number) => (kids.get(id) ?? []).filter((c) => order.some((o) => o.node.id === c.id && o.parent?.id === id));

    const boxes = new Map<number, TreeBox>();
    const sideKids = new Set<number>();
    let placed: TreeLayout['placed'] = 'auto';
    if (list.length > 0 && list.every(hasPlace)) {
        placed = 'saved';
        const minX = Math.min(...list.map((n) => n.posX));
        const minY = Math.min(...list.map((n) => n.posY));
        for (const o of order) {
            const { w, h } = sizeOf(o.node);
            boxes.set(o.node.id, { node: o.node, x: o.node.posX - minX + PAD, y: o.node.posY - minY + PAD, w, h, depth: o.depth, parent: o.parent });
        }
    } else {
        // An element whose children are all leaves (its positions) stacks them in a column: the tree stays as wide as
        // its elements, not as wide as every position side by side.
        const stacked = (n: OperationCommandNode) => {
            const cs = childrenOf(n.id);
            return cs.length > 0 && cs.every((c) => childrenOf(c.id).length === 0);
        };
        const widthMemo = new Map<number, number>();
        const subtreeWidth = (n: OperationCommandNode): number => {
            const memo = widthMemo.get(n.id);
            if (memo !== undefined) return memo;
            const cs = childrenOf(n.id);
            const own = sizeOf(n).w;
            const sum = cs.length === 0 ? own
                : stacked(n) ? Math.max(own, INDENT + Math.max(...cs.map((c) => sizeOf(c).w)))
                    : Math.max(own, cs.reduce((t, c) => t + subtreeWidth(c), 0) + H_GAP * (cs.length - 1));
            widthMemo.set(n.id, sum);
            return sum;
        };
        const place = (n: OperationCommandNode, left: number, top: number, depth: number, parent: OperationCommandNode | null) => {
            const { w, h } = sizeOf(n);
            const span = subtreeWidth(n);
            if (stacked(n)) {
                boxes.set(n.id, { node: n, x: left, y: top, w, h, depth, parent });
                let y = top + h + STACK_GAP + 4;
                for (const c of childrenOf(n.id)) {
                    const s = sizeOf(c);
                    boxes.set(c.id, { node: c, x: left + INDENT, y, w: s.w, h: s.h, depth: depth + 1, parent: n });
                    sideKids.add(c.id);
                    y += s.h + STACK_GAP;
                }
                return;
            }
            boxes.set(n.id, { node: n, x: left + (span - w) / 2, y: top, w, h, depth, parent });
            let x = left;
            for (const c of childrenOf(n.id)) {
                place(c, x, top + h + V_GAP, depth + 1, n);
                x += subtreeWidth(c) + H_GAP;
            }
        };
        let left = PAD;
        for (const o of order) {
            if (o.depth !== 0) continue;
            place(o.node, left, PAD, 0, null);
            left += subtreeWidth(o.node) + H_GAP * 2;
        }
    }

    const ordered = order.map((o) => boxes.get(o.node.id)).filter((b): b is TreeBox => !!b);
    const edges: TreeEdge[] = [];
    for (const b of ordered) {
        if (!b.parent) continue;
        const p = boxes.get(b.parent.id);
        if (!p || !byId.has(b.parent.id)) continue;
        edges.push(sideKids.has(b.node.id)
            ? { childId: b.node.id, kind: 'side', x1: p.x + INDENT / 2, y1: p.y + p.h, x2: b.x, y2: b.y + b.h / 2 }
            : { childId: b.node.id, kind: 'down', x1: p.x + p.w / 2, y1: p.y + p.h, x2: b.x + b.w / 2, y2: b.y });
    }
    const width = ordered.reduce((m, b) => Math.max(m, b.x + b.w), 0) + PAD;
    const height = ordered.reduce((m, b) => Math.max(m, b.y + b.h), 0) + PAD;
    return { boxes: ordered, edges, width, height, placed };
}
