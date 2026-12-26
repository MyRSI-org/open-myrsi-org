import React from 'react';
import type { OperationCommandNode } from '../../../../types';
import { MemberChip } from '../../../shared/ui';
import { cx } from '../../../shared/ui/surface/cx';
import { FOCUS } from './planParts';
import { commandTreeLayout, type TreeEdge } from './commandModel';

/**
 * The command tree (#37 returns: v15's ORBAT node graph, read as a tree). The nodes hang from their `parent_id`; a
 * tree whose every node has a saved place (`pos_x` / `pos_y`, written by v15's graph editor) is drawn where it was
 * put, any other is laid out top-down, each parent centred over its children. Read only: an editor opens a node's
 * dialog from it, the same as from the list.
 */

const ICON: Readonly<Record<OperationCommandNode['nodeType'], string>> = Object.freeze({
    command: 'fa-star', unit: 'fa-people-group', position: 'fa-user',
});

/** A 'down' edge is an elbow (down half the gap, across, down); a 'side' edge runs down the indent, then across. */
const elbow = (e: TreeEdge) => {
    if (e.kind === 'side') return `M ${e.x1} ${e.y1} V ${e.y2} H ${e.x2}`;
    const mid = e.y1 + (e.y2 - e.y1) / 2;
    return `M ${e.x1} ${e.y1} V ${mid} H ${e.x2} V ${e.y2}`;
};

export default function CommandTree({ nodes, onEdit }: {
    nodes: readonly OperationCommandNode[] | null | undefined;
    /** Opens a node's dialog; absent for someone who may not change the command list. */
    onEdit?: (node: OperationCommandNode) => void;
}) {
    const layout = commandTreeLayout(nodes);
    // An element's filled positions ("3 of 5 filled"), shown where a holder would be.
    const fill = new Map<number, string>();
    for (const b of layout.boxes) {
        if (b.node.nodeType === 'position') continue;
        const positions = layout.boxes.filter((c) => c.parent?.id === b.node.id && c.node.nodeType === 'position');
        if (positions.length === 0) continue;
        const filled = positions.filter((c) => c.node.assignedUser || c.node.assignedUnit).length;
        fill.set(b.node.id, `${filled} of ${positions.length} filled`);
    }
    if (layout.boxes.length === 0) return <p className="text-[12.5px] text-dim">No command roles yet.</p>;
    // Focusable so a keyboard can scroll a tree wider or taller than its box (a reader's tree has no buttons in it).
    return (
        <div tabIndex={0} role="region" aria-label="Command tree" className={cx('max-h-[70vh] overflow-auto rounded-[11px] border border-line bg-ground overscroll-contain', FOCUS)} data-testid="command-tree" data-placed={layout.placed}>
            <div className="relative" style={{ width: layout.width, height: layout.height }}>
                <svg className="pointer-events-none absolute inset-0" width={layout.width} height={layout.height} aria-hidden="true">
                    {layout.edges.map((e) => (
                        <path key={e.childId} d={elbow(e)} fill="none" className="stroke-line-strong" strokeWidth={1.25} />
                    ))}
                </svg>
                <ul aria-label="Roles" className="contents">
                    {layout.boxes.map((b, i) => {
                        const n = b.node;
                        const open = n.nodeType === 'position' && !n.assignedUser && !n.assignedUnit;
                        const body = (
                            <>
                                <span className="flex min-w-0 items-center gap-1.5">
                                    <i className={cx('fa-solid shrink-0 text-[10px]', ICON[n.nodeType], n.nodeType === 'command' ? 'text-accent' : 'text-mute')} aria-hidden="true" />
                                    <span className={cx('min-w-0 truncate', n.nodeType === 'position' ? 'font-mono text-[10px] uppercase tracking-[0.1em] text-dim' : 'text-[12.5px] font-bold uppercase tracking-[0.02em] text-ink')}>{n.label}</span>
                                </span>
                                <span className="mt-1.5 block min-w-0">
                                    {/* Inside an editor's button the holder is a name, never a second control (a chip may be a link). */}
                                    {n.assignedUser && onEdit
                                        ? <span className="block truncate text-[12px] font-semibold text-ink">{n.assignedUser.name}</span>
                                        : n.assignedUser
                                        ? <MemberChip userId={n.assignedUser.id} person={{ id: n.assignedUser.id, name: n.assignedUser.name, avatarUrl: n.assignedUser.avatarUrl }} density="inline" />
                                        : n.assignedUnit ? <span className="block truncate text-[12px] text-ink-2">{n.assignedUnit.name}</span>
                                            : open ? <span className="text-[11.5px] italic text-dim">Open</span>
                                                : fill.has(n.id) ? <span className="font-mono text-[10px] tabular-nums text-dim" data-testid="tree-fill">{fill.get(n.id)}</span> : null}
                                </span>
                                {b.parent && <span className="sr-only">, under {b.parent.label}</span>}
                            </>
                        );
                        const box = cx(
                            'block h-full w-full rounded-[10px] border px-3 py-2 text-left',
                            n.nodeType === 'command' ? 'border-accent-line bg-accent-soft/40' : open ? 'border-dashed border-line-strong bg-panel/60' : 'border-line bg-panel',
                        );
                        return (
                            <li
                                key={n.id}
                                data-testid="tree-node"
                                data-node={n.id}
                                className="absolute motion-safe:animate-rise"
                                style={{ left: b.x, top: b.y, width: b.w, height: b.h, animationDelay: `${Math.min(i, 12) * 18}ms` }}
                            >
                                {onEdit
                                    ? <button type="button" onClick={() => onEdit(n)} aria-label={`Change ${n.label}`} className={cx(box, 'hover:border-accent-line motion-safe:transition-colors', FOCUS)}>{body}</button>
                                    : <div className={box}>{body}</div>}
                            </li>
                        );
                    })}
                </ul>
            </div>
        </div>
    );
}
