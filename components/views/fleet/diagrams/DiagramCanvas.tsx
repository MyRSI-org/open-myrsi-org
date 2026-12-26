import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useData } from '../../../../contexts/DataContext';
import { useNotification } from '../../../../contexts/NotificationContext';
import { useOperations } from '../../../../contexts/OperationsContext';
import { OperationStatus, type FleetHull } from '../../../../types';
import { CAPABILITY_GROUPS, CAPABILITY_WORDS, isCapabilityGroup, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { HULL_SIZES, SIZE_WORDS, isHullSize, type HullSize } from '../../../../lib/fleet/sizes';
import { footprintOf, type DiagramElementView, type DiagramNodeView, type DiagramView } from '../../../../lib/fleet/diagrams';
import {
    ActionButton, DiagramGrid, DiagramLoose, DiagramScaleLegend, DiagramTile, ElementFrame, MemberChip, Popover, Select,
    type DiagramControl, type PopoverTriggerProps,
} from '../../../shared/ui';
import { landGroups, landRegister } from '../fleetReads';
import { useFleetRead } from '../useFleetRead';
import { BlockSkeleton, Unavailable } from '../shell/states';
import { AddGroupDialog, AttachDialog, SaveTemplateDialog, type DiagramRun } from './DiagramDialogs';
import {
    ARROW_STEP, bookAllLabel, bookResultWords, cellAt, crewOf, elementLine, extentOf, fitsAt, freeCellIn, groupAt, hullModel, hullName,
    hullState, inOrder, landBookAll, newGroupArea, nodeArea, rungWord, stepped, steppedFree, wallCell, wantWords,
} from './canvasModel';
import { useDiagramPresence } from './useDiagramPresence';
import { flyName } from './readingModel';

/**
 * A diagram's canvas (Fleet 1m) on `fleet_diagram`; its groups as labelled areas, its slots as tiles by their size, one
 * wall on the canvas, a card in an operation and a stacked list on a phone (the kit DiagramGrid, `@container`). Fleet
 * staff (`fleet:manage`, every diagram writer's key) draw on it; nobody else sees a control (hidden, never greyed), and
 * the server asks again on every write.
 *
 *   move a slot      a drag, the arrow keys, or the inspector's Move buttons       fleet:move_node on the cell SEEN
 *   change its group a drag into another group, or the inspector's Group and Move  fleet:move_node with elementId
 *   inspect          a click, or Enter (the inspector, a kit Popover)
 *   clear            Delete, or the inspector's Take the ship off / Remove the slot fleet:clear_node
 *   move a group     the arrow keys on its head, or its inspector's Move buttons    fleet:update_element
 * An arrow or a Move button steps to the next cell that way where the slot fits in its group (past a neighbour). The
 * inspector's pickers only choose; a button commits (Move, Set, Place), so browsing one with the keys writes nothing.
 * Tab walks the groups and their slots in sort order (the DOM order). A move is a compare-and-set on the cell this read
 * showed (`expectedAt`): STALE comes back in the server's words and the latest is read and drawn. One write at a time.
 *
 * A ship kept private is ONE cell that names nothing (no hull, model, size or owner), whatever it is. Presence is the
 * heartbeat's `editorIds` and nothing else (useDiagramPresence). Book all's answer is drawn ship by ship.
 */
export interface DiagramCanvasProps {
    view: DiagramView;
    manage: boolean;
    has: (perm: string) => boolean;
    meId: number | null;
    run: DiagramRun;
    busy: string | null;
    onRetry: () => void;
}

type BookAll = NonNullable<ReturnType<typeof landBookAll>>;
type Dialog = 'attach' | 'group' | 'template' | null;

const KEYS = 'ArrowLeft ArrowRight ArrowUp ArrowDown Enter Delete';
const MOVES: ReadonlyArray<readonly [string, string, string]> = [
    ['ArrowLeft', 'Move left', 'fa-arrow-left'], ['ArrowUp', 'Move up', 'fa-arrow-up'],
    ['ArrowDown', 'Move down', 'fa-arrow-down'], ['ArrowRight', 'Move right', 'fa-arrow-right'],
];

function MoveButtons({ onStep }: { onStep: (key: string) => void }) {
    return (
        <div className="flex items-center gap-1" role="group" aria-label="Move">
            {MOVES.map(([key, label, icon]) => (
                <ActionButton key={key} variant="ghost" size="sm" aria-label={label} onClick={() => onStep(key)} data-move={key}>
                    <i className={`fa-solid ${icon}`} aria-hidden="true" />
                </ActionButton>
            ))}
        </div>
    );
}

/** Enter opens the inspector (the trigger's own click, so a pointer and a key make the same call); every other key is the part's. */
const withEnter = (p: PopoverTriggerProps, keys: (e: React.KeyboardEvent<HTMLButtonElement>) => void) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); p.onClick(); return; }
    keys(e);
};

/** A hull the server would place in this slot: live, sized, not private, not on the diagram, and its footprint fits at the slot's cell. */
const placeable = (h: FleetHull, onIt: ReadonlySet<number>, fits: (size: HullSize) => boolean) =>
    !h.archived && h.size !== null && (h.orgOwned || h.claimLevel !== 'private') && !onIt.has(h.id) && fits(h.size);

export default function DiagramCanvas({ view, manage, has, meId, run, busy, onRetry }: DiagramCanvasProps) {
    const { rpcAction } = useData();
    const { confirm } = useNotification();
    const { operations } = useOperations();
    const editors = useDiagramPresence(view.id, manage, rpcAction);
    const [open, setOpen] = useState<string | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const [dialog, setDialog] = useState<Dialog>(null);
    const [booked, setBooked] = useState<BookAll | null>(null);
    // The open inspector's pickers, chosen and not yet committed (a button commits; reset as an inspector opens or closes).
    const [draft, setDraft] = useState<Record<string, string>>({});
    const choose = (k: string) => (e: React.ChangeEvent<HTMLSelectElement>) => { const v = e.target.value; setDraft((d) => ({ ...d, [k]: v })); };
    const flightRef = useRef(false);
    const wallRef = useRef<HTMLDivElement | null>(null);
    const dragRef = useRef<{ nodeId: string; dc: number; dr: number } | null>(null);

    const layout = view.layout.status === 'ok' ? view.layout : null;
    const order = useMemo(() => (layout ? inOrder(layout.elements, layout.nodes) : null), [layout]);
    const extent = useMemo(() => (layout ? extentOf(layout.elements, layout.nodes) : { cols: 6, rows: 3 }), [layout]);
    const openNode = layout && open?.startsWith('n:') ? layout.nodes.find((n) => `n:${n.id}` === open) ?? null : null;
    const openElement = layout && open?.startsWith('e:') ? layout.elements.find((e) => `e:${e.id}` === open) ?? null : null;
    // Read only while the inspector that needs it is open (minimal hydration): the hulls for an empty slot, the command groups for a group.
    const hullsRead = useFleetRead(manage && !view.isTemplate && openNode?.tile.kind === 'empty' ? 'fleet_register' : null, landRegister);
    const groupsRead = useFleetRead(manage && openElement ? 'fleet_groups' : null, landGroups);

    /** One write at a time (a second key press would name a cell the first is moving away from). */
    const write = useCallback(async <T,>(action: string, payload: Record<string, unknown>, done: string | ((res: T) => string | null)): Promise<T | null> => {
        if (flightRef.current) return null;
        flightRef.current = true;
        try { return await run<T>(action, payload, done); } finally { flightRef.current = false; }
    }, [run]);

    const moveNode = (n: DiagramNodeView, to: { col: number; row: number }, elementId?: string | null) => {
        if (to.col === n.col && to.row === n.row && (elementId === undefined || elementId === n.elementId)) return;
        void write('fleet:move_node', { nodeId: n.id, col: to.col, row: to.row, ...(elementId !== undefined ? { elementId } : {}), expectedAt: { col: n.col, row: n.row } }, () => null);
    };
    const clearNode = (n: DiagramNodeView, remove: boolean) => {
        setOpen(null);
        void write('fleet:clear_node', remove ? { nodeId: n.id, remove: true } : { nodeId: n.id }, remove ? 'Slot removed.' : 'Taken off.');
    };
    const elementOf = (n: DiagramNodeView): DiagramElementView | null => layout?.elements.find((e) => e.id === n.elementId) ?? null;
    const stepNode = (n: DiagramNodeView, key: string) => {
        if (n.tile.kind === 'withheld' || !layout) return;
        const to = steppedFree(n, key, elementOf(n), layout.nodes);
        if (to) moveNode(n, to);
    };
    const toGroup = (n: DiagramNodeView, value: string) => {
        if (!layout || n.tile.kind === 'withheld') return;
        if (value === '') { moveNode(n, n, null); return; }
        const target = layout.elements.find((e) => e.id === value);
        if (!target) return;
        const size: HullSize | null = n.tile.kind === 'hull' ? n.tile.hull.size : n.tile.wantSize;
        const at = size ? freeCellIn(target, size, layout.nodes, n.id) : null;
        if (!at) { setNote(`No room in ${target.name}.`); return; }
        moveNode(n, at, target.id);
    };
    const stepElement = (e: DiagramElementView, key: string) => {
        const to = stepped(e, key);
        if (to) void write('fleet:update_element', { elementId: e.id, col: to.col, row: to.row }, () => null);
    };
    const removeElement = async (e: DiagramElementView) => {
        const yes = await confirm({ title: `Remove ${e.name}?`, message: 'Its slots stay where they are, in no group.', confirmText: 'Remove', variant: 'danger' });
        if (!yes) return;
        setOpen(null);
        void write('fleet:remove_element', { elementId: e.id }, 'Group removed.');
    };
    const addSlot = (e: DiagramElementView) => {
        if (!layout) return;
        const at = freeCellIn(e, 'small', layout.nodes);
        if (!at) { setNote(`No room in ${e.name}.`); return; }
        void write('fleet:place_node', { diagramId: view.id, col: at.col, row: at.row, elementId: e.id, wantSize: 'small' }, 'Slot added.');
    };

    const tileKeys = (n: DiagramNodeView) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (ARROW_STEP[e.key]) { e.preventDefault(); stepNode(n, e.key); return; }
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); clearNode(n, n.tile.kind !== 'hull'); }
    };
    const elementKeys = (el: DiagramElementView) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (ARROW_STEP[e.key]) { e.preventDefault(); stepElement(el, e.key); return; }
        if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); void removeElement(el); }
    };
    const onDragStart = (n: DiagramNodeView) => (e: React.DragEvent<HTMLButtonElement>) => {
        const wall = wallRef.current;
        const at = wall ? cellAt(e.clientX, e.clientY, wall.getBoundingClientRect(), wallCell(wall)) : null;
        dragRef.current = { nodeId: n.id, dc: at ? Math.max(0, at.col - n.col) : 0, dr: at ? Math.max(0, at.row - n.row) : 0 };
        if (e.dataTransfer) { e.dataTransfer.setData('text/plain', n.id); e.dataTransfer.effectAllowed = 'move'; }
    };
    const onDragOver = (e: React.DragEvent<HTMLDivElement>) => { if (dragRef.current) e.preventDefault(); };
    const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
        const d = dragRef.current;
        dragRef.current = null;
        if (!d || !layout || !wallRef.current) return;
        e.preventDefault();
        const n = layout.nodes.find((x) => x.id === d.nodeId);
        const at = cellAt(e.clientX, e.clientY, wallRef.current.getBoundingClientRect(), wallCell(wallRef.current));
        if (!n || !at) return;
        const to = { col: Math.max(0, at.col - d.dc), row: Math.max(0, at.row - d.dr) };
        moveNode(n, to, groupAt(to, layout.elements)?.id ?? null);
    };

    // ── The operation's acts: only where the server would take them ──────────────────────────────────────────────
    const op = view.operation ?? null;
    const opOpen = op !== null && op.status !== OperationStatus.Concluded;
    const runsAll = has('operations:manage');
    const runsAny = runsAll || operations.some((o) => meId !== null && o.ownerId === meId && o.status !== OperationStatus.Concluded);
    const runsThis = op !== null && (runsAll || operations.some((o) => o.id === op.id && meId !== null && o.ownerId === meId));
    const ships = layout ? layout.nodes.filter((n) => n.tile.kind === 'hull').length : 0;
    const canAttach = manage && !view.isTemplate && op === null && runsAny;
    const canDetach = manage && opOpen && runsThis;
    const canBook = manage && opOpen && ships > 0;

    const detach = async () => {
        if (!op) return;
        const yes = await confirm({ title: `Take ${view.name} off ${op.name}?`, message: `${op.name} loses its ORBAT.`, confirmText: 'Take it off', variant: 'danger' });
        if (yes) void write('fleet:attach_diagram', { diagramId: view.id, operationId: null }, 'Taken off the operation.');
    };
    const bookAll = async () => {
        const res = await write<unknown>('fleet:book_diagram', { diagramId: view.id }, (r) => {
            const b = landBookAll(r);
            if (!b) return null;
            const count = (o: string) => b.results.filter((x) => x.outcome === o).length;
            const parts = [[count('booked'), 'booked'], [count('asked'), 'asked'], [count('refused'), 'refused']].filter(([n]) => (n as number) > 0).map(([n, w]) => `${n} ${w}`);
            return parts.length > 0 ? `${parts.join(', ')}.` : null;
        });
        setBooked(res === null ? null : landBookAll(res));
    };
    const nameOfNode = (id: string): string => {
        const n = layout?.nodes.find((x) => x.id === id);
        return n && n.tile.kind === 'hull' ? hullName(n.tile) : 'A ship';
    };

    if (!layout || !order) return <Unavailable what="what is on it" onRetry={onRetry} />;

    const onIt = new Set(layout.nodes.flatMap((n) => (n.tile.kind === 'hull' ? [n.tile.hull.id] : [])));

    const inspector = (n: DiagramNodeView) => {
        const group = draft.group ?? (n.elementId ?? '');
        const groupPicker = n.tile.kind !== 'withheld' && layout.elements.length > 0 ? (
            <div className="flex items-center gap-2">
                <Select aria-label="Group" value={group} onChange={choose('group')} data-testid="inspector-group" className="min-w-0 flex-1">
                    <option value="">In no group</option>
                    {order.groups.map(({ element }) => <option key={element.id} value={element.id}>{element.name}</option>)}
                </Select>
                {group !== (n.elementId ?? '') && <ActionButton variant="ghost" size="sm" onClick={() => toGroup(n, group)} data-testid="inspector-group-move">Move</ActionButton>}
            </div>
        ) : null;
        const remove = <ActionButton variant="ghost" size="sm" onClick={() => clearNode(n, true)} data-testid="inspector-remove">Remove the slot</ActionButton>;
        const said = note ? <p className="m-0 text-[12px] text-warn" role="status" data-inspector-note="">{note}</p> : null;
        if (n.tile.kind === 'withheld') {
            return <div className="flex w-60 flex-col gap-2 p-1" data-inspector="withheld"><p className="m-0 text-[13px] font-semibold text-accent">Kept private</p>{remove}</div>;
        }
        if (n.tile.kind === 'hull') {
            const t = n.tile;
            const crew = crewOf(t);
            return (
                <div className="flex w-64 flex-col gap-2 p-1" data-inspector="hull">
                    <p className="m-0 text-[13px] font-semibold text-accent" data-capture="classified">{hullName(t)}</p>
                    <p className="m-0 text-[11.5px] text-mute">{`${hullModel(t)} · ${rungWord(t)} · ${hullState(t).word}${crew ? ` · ${crew.of === null ? `${crew.have} crew` : `${crew.have} of ${crew.of} crew`}` : ''}`}</p>
                    <MoveButtons onStep={(k) => stepNode(n, k)} />
                    {groupPicker}
                    <div className="flex flex-wrap gap-2">
                        <ActionButton variant="ghost" size="sm" onClick={() => clearNode(n, false)} data-testid="inspector-take-off">Take the ship off</ActionButton>
                        {remove}
                    </div>
                    {said}
                </div>
            );
        }
        const t = n.tile;
        const setWant = (size: string, cap: string) => {
            if (!isHullSize(size)) return;
            void write('fleet:set_node_want', { nodeId: n.id, wantSize: size, wantCapability: isCapabilityGroup(cap) ? cap : null }, () => null);
        };
        const element = elementOf(n);
        const fits = (size: HullSize) => fitsAt({ col: n.col, row: n.row, ...footprintOf(size) }, element, layout.nodes, n.id);
        const hulls = hullsRead.state.status === 'ok' && hullsRead.state.data.hulls.status === 'ok'
            ? hullsRead.state.data.hulls.rows.filter((h) => placeable(h, onIt, fits))
                .sort((a, b) => Number(b.size === t.wantSize) - Number(a.size === t.wantSize) || (a.name ?? '').localeCompare(b.name ?? ''))
            : null;
        const wantSize = draft.size ?? t.wantSize;
        const wantRole = draft.role ?? (t.wantCapability ?? '');
        const placeId = Number(draft.place ?? '');
        return (
            <div className="flex w-72 flex-col gap-2 p-1" data-inspector="empty">
                <p className="m-0 text-[13px] font-semibold text-accent">{wantWords(t.wantSize, t.wantCapability)}</p>
                <div className="grid grid-cols-2 gap-2">
                    <Select aria-label="Size" value={wantSize} onChange={choose('size')} data-testid="inspector-want-size">
                        {HULL_SIZES.map((s) => <option key={s} value={s}>{SIZE_WORDS[s]}</option>)}
                    </Select>
                    <Select aria-label="Role" value={wantRole} onChange={choose('role')} data-testid="inspector-want-role">
                        <option value="">Any role</option>
                        {CAPABILITY_GROUPS.map((c: CapabilityGroup) => <option key={c} value={c}>{CAPABILITY_WORDS[c]}</option>)}
                    </Select>
                </div>
                {(wantSize !== t.wantSize || wantRole !== (t.wantCapability ?? '')) && (
                    <ActionButton variant="ghost" size="sm" className="self-start" onClick={() => setWant(wantSize, wantRole)} data-testid="inspector-want-set">Set</ActionButton>
                )}
                {!view.isTemplate && (hullsRead.state.status === 'loading' ? <BlockSkeleton rows={1} label="Loading the hulls" />
                    : hulls === null ? <Unavailable what="the hulls" onRetry={hullsRead.reload} />
                        : hulls.length === 0 ? <p className="m-0 text-[12px] text-mute" data-testid="inspector-no-hulls">No ship to put in it.</p> : (
                            <div className="flex items-center gap-2">
                                <Select aria-label="Put a ship in it" value={draft.place ?? ''} onChange={choose('place')} data-testid="inspector-place" className="min-w-0 flex-1">
                                    <option value="">Put a ship in it</option>
                                    {hulls.map((h) => <option key={h.id} value={h.id}>{`${h.name?.trim() || h.ship?.name || 'A ship'} · ${h.size ? SIZE_WORDS[h.size] : ''}`}</option>)}
                                </Select>
                                {Number.isSafeInteger(placeId) && placeId > 0 && (
                                    <ActionButton variant="ghost" size="sm" data-testid="inspector-place-go"
                                        onClick={() => { setOpen(null); void write('fleet:place_node', { nodeId: n.id, userShipId: placeId }, 'Placed.'); }}>Place</ActionButton>
                                )}
                            </div>
                        ))}
                <MoveButtons onStep={(k) => stepNode(n, k)} />
                {groupPicker}
                {remove}
                {said}
            </div>
        );
    };

    const elementInspector = (e: DiagramElementView) => {
        const rows = groupsRead.state.status === 'ok' && groupsRead.state.data.groups.status === 'ok' ? groupsRead.state.data.groups.rows : null;
        const options = rows ? rows.map((g) => ({ id: g.id, name: g.name })) : [];
        if (e.group && !options.some((g) => g.id === e.group?.id)) options.unshift({ id: e.group.id, name: e.group.name });
        const current = e.group ? String(e.group.id) : '';
        const commandGroup = draft.commandGroup ?? current;
        return (
            <div className="flex w-64 flex-col gap-2 p-1" data-inspector="element">
                <p className="m-0 text-[13px] font-semibold text-accent" data-capture="classified">{e.name}</p>
                {groupsRead.state.status === 'loading' ? <BlockSkeleton rows={1} label="Loading the command groups" />
                    : rows === null ? <Unavailable what="the command groups" onRetry={groupsRead.reload} /> : (
                        <div className="flex items-center gap-2">
                            <Select aria-label="Command group" value={commandGroup} onChange={choose('commandGroup')} data-testid="inspector-command-group" className="min-w-0 flex-1">
                                <option value="">No command group</option>
                                {options.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                            </Select>
                            {commandGroup !== current && (
                                <ActionButton variant="ghost" size="sm" data-testid="inspector-command-group-set"
                                    onClick={() => void write('fleet:update_element', { elementId: e.id, fleetGroupId: commandGroup === '' ? null : Number(commandGroup) }, () => null)}>Set</ActionButton>
                            )}
                        </div>
                    )}
                <MoveButtons onStep={(k) => stepElement(e, k)} />
                <div className="flex flex-wrap gap-2">
                    <ActionButton variant="ghost" size="sm" onClick={() => addSlot(e)} data-testid="inspector-add-slot">Add a slot</ActionButton>
                    <ActionButton variant="ghost" size="sm" onClick={() => void removeElement(e)} data-testid="inspector-remove-group">Remove the group</ActionButton>
                </div>
                {note ? <p className="m-0 text-[12px] text-warn" role="status" data-inspector-note="">{note}</p> : null}
            </div>
        );
    };

    const opened = (key: string) => (o: boolean) => { setNote(null); setDraft({}); setOpen(o ? key : null); };

    const tile = (n: DiagramNodeView, origin?: { col: number; row: number }) => {
        const area = nodeArea(n);
        const face = n.tile.kind === 'hull'
            ? { kind: 'hull' as const, name: hullName(n.tile), model: hullModel(n.tile), rung: rungWord(n.tile), state: hullState(n.tile), crew: crewOf(n.tile) }
            : n.tile.kind === 'empty'
                ? { kind: 'empty' as const, want: wantWords(n.tile.wantSize, n.tile.wantCapability), hint: manage && !view.isTemplate ? 'Put a ship in it' : undefined }
                : { kind: 'withheld' as const };
        if (!manage) return <DiagramTile key={n.id} area={area} origin={origin} fly={flyName(n.id)} data-diagram-tile={n.id} {...face} />;
        const key = `n:${n.id}`;
        const control = (p: PopoverTriggerProps): DiagramControl => ({
            ...p, onKeyDown: withEnter(p, tileKeys(n)), 'aria-keyshortcuts': KEYS,
            ...(n.tile.kind !== 'withheld' ? { draggable: true, onDragStart: onDragStart(n) } : {}),
        });
        return (
            <Popover key={n.id} open={open === key} onOpenChange={opened(key)} label={n.tile.kind === 'hull' ? hullName(n.tile) : n.tile.kind === 'empty' ? 'Empty slot' : 'Kept private'}
                trigger={(p) => <DiagramTile area={area} origin={origin} fly={flyName(n.id)} control={control(p)} data-diagram-tile={n.id} {...face} />}>
                {open === key ? inspector(n) : null}
            </Popover>
        );
    };

    const frame = ({ element: e, nodes }: { element: DiagramElementView; nodes: DiagramNodeView[] }) => {
        const line = elementLine(nodes);
        const props = { area: e, name: e.name, purpose: e.purpose, line: line.text, lineTone: line.short ? 'warn' as const : 'ok' as const, hollow: e.hollow, 'data-diagram-group': e.id };
        const tiles = nodes.map((n) => tile(n, e));
        if (!manage) return <ElementFrame key={e.id} {...props}>{tiles}</ElementFrame>;
        const key = `e:${e.id}`;
        return (
            <Popover key={e.id} open={open === key} onOpenChange={opened(key)} label={e.name}
                trigger={(p) => <ElementFrame {...props} control={{ ...p, onKeyDown: withEnter(p, elementKeys(e)), 'aria-keyshortcuts': KEYS }}>{tiles}</ElementFrame>}>
                {open === key ? elementInspector(e) : null}
            </Popover>
        );
    };

    const nothing = layout.elements.length === 0 && layout.nodes.length === 0;
    return (
        <div className="flex flex-col gap-4" data-diagram-canvas="">
            {Array.isArray(editors) && editors.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-2" data-diagram-presence="editors" role="status">
                    <span className="text-mute">Also editing:</span>
                    {editors.map((id) => <MemberChip key={id} userId={id} density="inline" />)}
                </div>
            )}
            {editors === 'failed' && <p className="m-0 text-[12px] text-mute" data-diagram-presence="failed">Couldn&apos;t check who else is editing.</p>}
            {nothing ? <p className="text-[13px] text-mute" data-testid="diagram-empty">Nothing drawn yet.</p> : (
                <div className="flex flex-col gap-2">
                    {/* 1m: the scale key at the wall's top right. */}
                    <DiagramScaleLegend className="self-end" />
                    <DiagramGrid cols={extent.cols} rows={extent.rows} label={view.name} wallRef={wallRef}
                        onDragOver={manage ? onDragOver : undefined} onDrop={manage ? onDrop : undefined}>
                        {order.groups.map(frame)}
                        {order.loose.length > 0 && <DiagramLoose>{order.loose.map((n) => tile(n))}</DiagramLoose>}
                    </DiagramGrid>
                </div>
            )}
            {manage && (
                <div className="flex flex-wrap items-center gap-2" data-diagram-acts="">
                    {canAttach && <ActionButton variant="primary" size="sm" onClick={() => setDialog('attach')} data-testid="diagram-attach">Make this the op&apos;s ORBAT</ActionButton>}
                    {canDetach && op && <ActionButton variant="ghost" size="sm" onClick={() => void detach()} data-testid="diagram-detach">{`Take it off ${op.name}`}</ActionButton>}
                    {canBook && <ActionButton variant="ghost" size="sm" loading={busy === 'fleet:book_diagram'} onClick={() => void bookAll()} data-testid="diagram-book-all">{bookAllLabel(ships)}</ActionButton>}
                    {!view.isTemplate && <ActionButton variant="ghost" size="sm" onClick={() => setDialog('template')} data-testid="diagram-save-template">Save as template</ActionButton>}
                    <ActionButton variant="ghost" size="sm" onClick={() => setDialog('group')} data-testid="diagram-add-group">Add a group</ActionButton>
                </div>
            )}
            {booked && (
                <section className="rounded-xl border border-line bg-panel px-4 py-3" aria-labelledby="diagram-book-head" data-book-results="">
                    <h3 id="diagram-book-head" className="m-0 text-[12.5px] font-semibold text-accent">Book all</h3>
                    {booked.results.length === 0 && booked.withheld === 0 ? <p className="m-0 mt-2 text-[12.5px] text-mute">No ship to book.</p> : (
                        <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
                            {booked.results.map((r) => (
                                <li key={r.nodeId} className="text-[12.5px]" data-book-result={r.outcome}>
                                    <span className="font-semibold text-ink" data-capture="classified">{nameOfNode(r.nodeId)}</span>
                                    <span className={r.outcome === 'refused' ? 'text-risk' : r.outcome === 'asked' ? 'text-ink-2' : 'text-ok'}>{` · ${bookResultWords(r)}`}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                    {booked.withheld > 0 && <p className="m-0 mt-2 text-[12.5px] text-mute" data-book-withheld="">{`${booked.withheld.toLocaleString('en-GB')} kept private ${booked.withheld === 1 ? 'was' : 'were'} not booked.`}</p>}
                </section>
            )}
            {dialog === 'attach' && <AttachDialog diagram={view} runsAll={runsAll} meId={meId} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
            {dialog === 'group' && <AddGroupDialog diagram={view} area={newGroupArea(layout.elements, layout.nodes)} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
            {dialog === 'template' && <SaveTemplateDialog diagram={view} busy={busy !== null} onClose={() => setDialog(null)} run={run} />}
        </div>
    );
}

