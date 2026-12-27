import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { StructureUnitRow } from '../../../../../types';
import { Select, TextInput } from '../../../../shared/ui';
import { cx } from '../../../../shared/ui/surface/cx';
import { EM_SPACE, descendantsOf, dropAt, grouped, plural, siblingSet, treeParentOf, unitTreeRows } from './structureModel';

/**
 * 2b's tree: the units, nested, beside the one open in the pane; Unassigned sits at the foot, marked as not a real
 * unit, because hiding it is how people stay invisible to every unit-scoped rota.
 *
 * Order: a drag is an ACCELERATOR for the moves the keyboard makes — a drop on a sibling's upper or lower edge is the
 * same `admin:reorder_units` call as Move up / Move down (and ⌥↑ / ⌥↓ on a focused row), with the same order; a drop
 * on a unit's middle nests the dragged unit under it, the same write as "Move under…". Nothing here writes: the page
 * owns the calls, and this hands it the order or the parent.
 */
export type UnitSelection = number | 'unassigned';

interface Drop { id: number; zone: 'before' | 'after' | 'inside' }

export interface UnitTreeProps {
    units: readonly StructureUnitRow[];
    /** Live members with no unit; null when that count could not be read. */
    unassigned: number | null;
    selected: UnitSelection | null;
    onSelect: (s: UnitSelection) => void;
    /** A row's key: it stays with a unit through its add (saveQueue.ts `keyOf`). */
    rowKey: (id: number) => string;
    /** The id a row just made has now: a drag may begin before it has one. */
    realId: (id: number) => number;
    onReorder: (parentId: number | null, ids: number[], movedId: number) => void;
    onNest: (unitId: number, parentId: number) => void;
    /** The unit that just moved: it rises into its new place. */
    movedId: number | null;
}

const ROW_PAD = 10;
const DEPTH_PAD = 12;

export default function UnitTree({ units, unassigned, selected, onSelect, rowKey, realId, onReorder, onNest, movedId }: UnitTreeProps) {
    const [query, setQuery] = useState('');
    const [collapsed, setCollapsed] = useState<ReadonlySet<number>>(() => new Set());
    const [dragId, setDragId] = useState<number | null>(null);
    const [drop, setDrop] = useState<Drop | null>(null);
    const rows = useMemo(() => unitTreeRows(units, { collapsed, query }), [units, collapsed, query]);
    const searching = query.trim() !== '';
    const draggable = !searching;

    // After a keyboard move the focus stays on the unit that moved.
    const buttonsRef = useRef(new Map<number, HTMLButtonElement>());
    const refocusRef = useRef<number | null>(null);
    useEffect(() => {
        const id = refocusRef.current;
        if (id === null) return;
        refocusRef.current = null;
        buttonsRef.current.get(id)?.focus();
    }, [units]);

    const toggle = (id: number) => setCollapsed((prev) => {
        const next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
    });

    const moveByKey = (unit: StructureUnitRow, step: -1 | 1) => {
        const { parentId, ids } = siblingSet(units, unit.id);
        const at = ids.indexOf(unit.id);
        const to = at + step;
        if (at < 0 || to < 0 || to >= ids.length) return;
        const next = [...ids];
        next.splice(at, 1);
        next.splice(to, 0, unit.id);
        refocusRef.current = unit.id;
        onReorder(parentId, next, unit.id);
    };

    /** The drop a pointer over `target` would make, or null where none is allowed. */
    const dropFor = (target: StructureUnitRow, e: React.DragEvent<HTMLElement>): Drop | null => {
        const from = dragId === null ? null : realId(dragId);
        if (from === null || from === target.id) return null;
        const dragged = units.find((u) => u.id === from);
        if (!dragged) return null;
        const rect = e.currentTarget.getBoundingClientRect();
        const y = e.clientY - rect.top;
        const zone: Drop['zone'] = y < rect.height * 0.3 ? 'before' : y > rect.height * 0.7 ? 'after' : 'inside';
        if (zone === 'inside') {
            if (descendantsOf(units, dragged.id).has(target.id) || treeParentOf(units, dragged) === target.id) return null;
            return { id: target.id, zone };
        }
        // An edge drop reorders siblings only; moving to another parent is a nest (or "Move under…") first.
        return treeParentOf(units, dragged) === treeParentOf(units, target) ? { id: target.id, zone } : null;
    };

    const onDragOver = (target: StructureUnitRow) => (e: React.DragEvent<HTMLElement>) => {
        const d = dropFor(target, e);
        if (!d) { if (drop?.id === target.id) setDrop(null); return; }
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (drop?.id !== d.id || drop.zone !== d.zone) setDrop(d);
    };
    const endDrag = () => { setDragId(null); setDrop(null); };
    const onDrop = (target: StructureUnitRow) => (e: React.DragEvent<HTMLElement>) => {
        const d = dropFor(target, e) ?? (drop?.id === target.id ? drop : null);
        const from = dragId === null ? null : realId(dragId);
        endDrag();
        if (!d || from === null) return;
        e.preventDefault();
        if (d.zone === 'inside') {
            onNest(from, target.id);
            return;
        }
        const { parentId, ids } = siblingSet(units, from);
        const next = dropAt(ids, from, target.id, d.zone === 'after');
        if (next) onReorder(parentId, next, from);
    };

    return (
        <div className="flex min-h-0 flex-1 flex-col" data-testid="unit-tree">
            <div className="shrink-0 px-4 pt-4 pb-3">
                <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-ink">{plural(units.length, 'unit', 'units')}</h2>
                <div className="relative mt-3">
                    <i className="fa-solid fa-magnifying-glass pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[11px] text-faint" aria-hidden="true" />
                    <TextInput type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search units" aria-label="Search units" autoComplete="off" className="pl-8 py-[9px]" />
                </div>
            </div>
            <ul className="border-t border-line-2" aria-label="Units">
                {rows.map(({ unit, depth, hasChildren }) => {
                    const isSelected = selected === unit.id;
                    const empty = unit.members === 0 && !hasChildren;
                    const open = !collapsed.has(unit.id) || searching;
                    const dropHere = drop?.id === unit.id ? drop.zone : null;
                    return (
                        <li
                            key={rowKey(unit.id)}
                            data-unit-row={unit.id}
                            onDragOver={draggable ? onDragOver(unit) : undefined}
                            onDrop={draggable ? onDrop(unit) : undefined}
                            onDragLeave={(e) => { if (e.currentTarget === e.target && drop?.id === unit.id) setDrop(null); }}
                            className={cx(
                                'group relative border-b border-line-2 transition-[background-color,opacity] duration-150',
                                isSelected ? 'bg-accent-soft' : empty ? 'bg-warn/6' : 'hover:bg-ghost',
                                dragId === unit.id && 'opacity-50',
                                dropHere === 'inside' && 'ring-2 ring-inset ring-accent-line',
                                movedId === unit.id && 'animate-rise',
                            )}
                        >
                            {dropHere === 'before' && <span aria-hidden="true" className="absolute inset-x-0 top-0 h-0.5 bg-accent" />}
                            {dropHere === 'after' && <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-accent" />}
                            <div className="flex items-center gap-1 pr-3" style={{ paddingLeft: ROW_PAD + depth * DEPTH_PAD }}>
                                <span
                                    draggable={draggable}
                                    onDragStart={(e) => {
                                        setDragId(unit.id);
                                        e.dataTransfer.effectAllowed = 'move';
                                        e.dataTransfer.setData('text/plain', unit.name);
                                    }}
                                    onDragEnd={endDrag}
                                    title={draggable ? 'Drag to reorder or nest' : undefined}
                                    data-testid="unit-drag-handle"
                                    className={cx(
                                        'flex size-5 flex-none items-center justify-center text-faint',
                                        draggable ? 'cursor-grab opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 active:cursor-grabbing' : 'opacity-0',
                                    )}
                                >
                                    <i className="fa-solid fa-grip-vertical text-[10px]" aria-hidden="true" />
                                </span>
                                {hasChildren ? (
                                    <button
                                        type="button"
                                        onClick={() => toggle(unit.id)}
                                        aria-expanded={open}
                                        aria-label={`${open ? 'Hide' : 'Show'} units under ${unit.name}`}
                                        className="flex size-5 flex-none items-center justify-center rounded text-dim hover:text-ink max-md:size-11 outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line"
                                    >
                                        <i className={cx('fa-solid fa-chevron-down text-[9px] transition-[transform] duration-150', !open && '-rotate-90')} aria-hidden="true" />
                                    </button>
                                ) : <span className="size-5 flex-none" aria-hidden="true" />}
                                <button
                                    type="button"
                                    ref={(el) => { if (el) buttonsRef.current.set(unit.id, el); else buttonsRef.current.delete(unit.id); }}
                                    onClick={() => onSelect(unit.id)}
                                    onKeyDown={(e) => {
                                        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                                        e.preventDefault();
                                        moveByKey(unit, e.key === 'ArrowUp' ? -1 : 1);
                                    }}
                                    aria-current={isSelected ? 'true' : undefined}
                                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                                    className="flex min-w-0 flex-1 items-center gap-2 py-[7px] text-left outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line max-md:min-h-11"
                                >
                                    <span className="min-w-0 flex-1">
                                        <span className={cx('block truncate text-[14px] font-semibold', isSelected ? 'text-accent' : 'text-ink')}>{unit.name}</span>
                                        <span className={cx('block truncate font-mono text-[11px]', empty ? 'text-warn' : 'text-faint')}>
                                            {empty ? 'empty' : plural(unit.members, 'member', 'members')}
                                            {unit.isRestricted ? ' · restricted' : ''}
                                        </span>
                                    </span>
                                    {isSelected && <i className="fa-solid fa-chevron-right flex-none text-[11px] text-accent" aria-hidden="true" />}
                                </button>
                            </div>
                        </li>
                    );
                })}
                {rows.length === 0 && (
                    <li className="px-4 py-6 text-[12.5px] text-mute">{searching ? 'No results' : 'No units'}</li>
                )}
                {unassigned !== null && !searching && (
                    <li className={cx('border-b border-line-2 transition-[background-color] duration-150', selected === 'unassigned' ? 'bg-accent-soft' : unassigned > 0 ? 'bg-warn/6' : 'hover:bg-ghost')}>
                        <button
                            type="button"
                            onClick={() => onSelect('unassigned')}
                            aria-current={selected === 'unassigned' ? 'true' : undefined}
                            className="flex w-full items-center gap-2.5 py-[7px] pr-3 text-left outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent-line max-md:min-h-11"
                            style={{ paddingLeft: ROW_PAD + 4 }}
                            data-testid="unassigned-row"
                        >
                            <i className={cx('fa-solid fa-user-slash w-5 text-center text-[12px]', unassigned > 0 ? 'text-warn' : 'text-faint')} aria-hidden="true" />
                            <span className="min-w-0 flex-1">
                                <span className={cx('block text-[14px] font-semibold', unassigned > 0 ? 'text-warn' : 'text-ink-2')}>Unassigned</span>
                                <span className="block font-mono text-[11px] text-faint">{plural(unassigned, 'member', 'members')}</span>
                            </span>
                        </button>
                    </li>
                )}
            </ul>
            <p className="shrink-0 px-4 py-4 text-[12px] leading-[1.5] text-faint">
                {searching
                    ? 'Clear the search to reorder.'
                    : 'Drag to reorder or nest, or use a unit\'s Move up, Move down and Move under.'}
            </p>
        </div>
    );
}

/** The narrow screens' picker (2b at 390: the tree becomes a unit picker above the pane). */
export function UnitPicker({ units, unassigned, selected, onSelect }: Pick<UnitTreeProps, 'units' | 'unassigned' | 'selected' | 'onSelect'>) {
    const rows = useMemo(() => unitTreeRows(units), [units]);
    const value = selected === null ? '' : String(selected);
    return (
        <Select
            aria-label="Unit"
            value={value}
            onChange={(e) => {
                const v = e.target.value;
                if (v === 'unassigned') onSelect('unassigned');
                else if (/^-?\d+$/.test(v)) onSelect(Number(v));
            }}
            data-testid="unit-picker"
        >
            {selected === null && <option value="">Select a unit</option>}
            {rows.map(({ unit, depth }) => (
                <option key={unit.id} value={unit.id}>{`${EM_SPACE.repeat(depth)}${unit.name} · ${unit.members === 0 ? 'empty' : grouped(unit.members)}`}</option>
            ))}
            {unassigned !== null && <option value="unassigned">{`Unassigned · ${grouped(unassigned)} · not a real unit`}</option>}
        </Select>
    );
}
