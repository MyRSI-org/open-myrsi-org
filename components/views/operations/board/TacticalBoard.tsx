import React, { useState, useRef, useCallback, useMemo, useEffect } from 'react';
import { Stage, Layer, Rect, Circle, Line, Text as KonvaText, Group, Transformer } from 'react-konva';
import Konva from 'konva';
import { HydratedOperation, OperationBoardElement } from '../../../../types';
import { useData } from '../../../../contexts/DataContext';
import apiService from '../../../../services/apiService';
import { createLiveClient, type LiveMessage } from '../../../../lib/liveClient';
import { BOARD_EVENT, LIVE_BOARD_PATH, LIVE_BOARD_REFUSALS, LIVE_NOT_FOUND_WORDS } from '../../../../lib/liveWire';
import { reportRealtimeHealth } from '../../../../lib/realtimeHealth';
import { opRefusalOf } from '../../../../lib/operations/refusal';
import { commandKeyWords, deleteKeyWords } from '../../../../lib/readerKeys';
import { selectionDeleteSays, undoSnapshotOf, type MarkDeleteOutcome } from './boardModel';
import { BOARD_INK, BOARD_NEUTRAL, boardColour } from './boardInk';
import { useDocumentGround } from '../../../../hooks/useDocumentGround';

/**
 * The tactical board. Its deltas come on its own stream from our server; its editor is v15's. BoardHost hosts it at
 * full width on the C tab and as Live's body. `canManage` is the host's verdict: the staff or a deputy with a live RUN
 * grant, before close, and never on a phone. Everyone else who sees the operation reads it; a mark they tap shows its
 * card, read only.
 */

// ── The board's stream ──
// The door refuses a viewer the way the dispatcher refuses operation:board_admit (LIVE_BOARD_REFUSALS, lib/liveWire.ts: 401,
// 403, the ONE 404 for an operation it will not name, 409). Each stops the stream; anything else (a 429, a 503 hold, a 500
// fault) retries with backoff. tests/liveBoard.test.ts drives the real door's refusal into this client.
const BOARD_REFUSALS = LIVE_BOARD_REFUSALS;

/** Said when the server ends the stream for access, or refuses it without words of its own (the door's bare 404 is none). */
export const BOARD_LIVE_ENDED_WORDS = 'Live updates for this board have stopped.';
const endedWords = (words: string | undefined): string => (!words || words === LIVE_NOT_FOUND_WORDS ? BOARD_LIVE_ENDED_WORDS : words);

// crypto.randomUUID is widely available; falls back to a Math.random ID
// only if running in an unusually old environment.
function cryptoUuid(): string {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
    }
    return `cp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}


type ToolType = OperationBoardElement['elementType'] | 'draw' | null;

const TOOL_BUTTON = 'size-8 rounded-lg flex items-center justify-center border motion-safe:transition-colors outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent-line';
const TOOL_ON = 'bg-accent-soft text-accent border-accent-line';
const TOOL_OFF = 'text-dim border-transparent hover:text-ink hover:bg-ghost';
const ZOOM_BUTTON = 'size-8 flex items-center justify-center text-dim hover:text-ink hover:bg-ghost rounded-md motion-safe:transition-colors text-[12px]';
const CARD_LABEL = 'block mb-1 font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-faint';

// The board's own colours. An element's colour is saved with it and drawn for everyone, so this is its palette (data), never
// the org's accent. The values saved are these, picked on dark, and every saved colour is drawn fitted for the ground the page
// wears (boardInk.ts boardColour, at draw time; the saved value never changes). The canvas's own marks (the grid, the
// selection, the label plates) follow the ground in boardInk.ts BOARD_INK. Ship and Icon take the info and alert hues' values
// (no cyan or purple on a screen).
/* eslint-disable myrsi/no-colour-literals -- drawn data: an element's saved colour */
const ELEMENT_TOOLS: { type: OperationBoardElement['elementType']; icon: string; color: string; label: string }[] = [
    { type: 'unit', icon: 'fa-solid fa-users', color: '#3b82f6', label: 'Unit' },
    { type: 'waypoint', icon: 'fa-solid fa-location-dot', color: '#f59e0b', label: 'Waypoint' },
    { type: 'ship', icon: 'fa-solid fa-rocket', color: '#60a5fa', label: 'Ship' },
    { type: 'zone', icon: 'fa-solid fa-draw-polygon', color: '#22c55e', label: 'Zone' },
    { type: 'line', icon: 'fa-solid fa-minus', color: BOARD_NEUTRAL, label: 'Line' },
    { type: 'text', icon: 'fa-solid fa-font', color: '#e2e8f0', label: 'Text' },
    { type: 'icon', icon: 'fa-solid fa-icons', color: '#fb7185', label: 'Icon' },
];
/* eslint-enable myrsi/no-colour-literals */
const FIRST_COLOUR = ELEMENT_TOOLS[0].color;

const ELEMENT_ICONS: Record<string, { icon: string; color: string }> = Object.fromEntries(ELEMENT_TOOLS.map(t => [t.type, { icon: t.icon, color: t.color }]));

/**
 * What a mark saved with no colour is drawn in. Its tool's hue, except an Icon (the tool's hue is the alert's) or a kind
 * the board has no tool for, which take the Line's neutral grey: a legacy mark never paints in alarm. A new Icon still
 * starts in its tool's hue (the colour is saved with it).
 */
const savedOrFallbackColour = (el: Pick<OperationBoardElement, 'color' | 'elementType'>): string =>
    el.color || (el.elementType !== 'icon' && ELEMENT_ICONS[el.elementType] ? ELEMENT_ICONS[el.elementType].color : ELEMENT_ICONS.line.color);

// Unicode symbols for konva text rendering (FontAwesome not available in canvas)
const ELEMENT_SYMBOLS: Record<string, string> = {
    unit: '\u2694', // crossed swords
    waypoint: '\u25C9', // fisheye
    ship: '\u2708', // airplane
    zone: '\u25A1', // square
    line: '\u2500', // line
    text: 'T',
    icon: '\u2605', // star
};

// Distance-based point simplification for freehand strokes
// Keeps points that are at least `minDist` pixels apart from the last kept point
function simplifyPoints(points: number[], minDist: number = 4): number[] {
    if (points.length < 6) return points; // fewer than 3 coordinate pairs
    const result = [points[0], points[1]];
    let lastX = points[0], lastY = points[1];
    for (let i = 2; i < points.length - 2; i += 2) {
        const dx = points[i] - lastX;
        const dy = points[i + 1] - lastY;
        if (dx * dx + dy * dy >= minDist * minDist) {
            result.push(points[i], points[i + 1]);
            lastX = points[i];
            lastY = points[i + 1];
        }
    }
    // Always keep the last point
    result.push(points[points.length - 2], points[points.length - 1]);
    return result;
}

const TacticalBoard: React.FC<{ operation: HydratedOperation; canManage: boolean; onRefresh: () => void }> = ({ operation, canManage, onRefresh }) => {
    const { rpcAction } = useData();
    // Every board write goes through here: a refusal (the grant ended, the operation closed elsewhere, a fault) is said
    // on the board in the server's words, and the next write that lands clears it.
    const [writeError, setWriteError] = useState<string | null>(null);
    const write = useCallback(async (action: string, payload: Record<string, unknown>): Promise<unknown> => {
        try {
            const result: unknown = await rpcAction(action, payload);
            setWriteError(null);
            return result;
        } catch (e) {
            const refusal = opRefusalOf(e);
            setWriteError(refusal.message);
            // A write that matched no mark changed nothing; the board reads itself again so the stale mark goes.
            if (refusal.code === 'OP_MARK_GONE') onRefresh();
            throw e;
        }
    }, [rpcAction, onRefresh]);
    // Memoise the `|| []` fallback so downstream effects/memos that watch
    // baseElements only re-fire when the underlying boardElements array
    // actually changes.
    const baseElements = useMemo(() => operation.boardElements || [], [operation.boardElements]);

    const containerRef = useRef<HTMLDivElement>(null);
    const stageRef = useRef<Konva.Stage>(null);
    const transformerRef = useRef<Konva.Transformer>(null);
    const [stageSize, setStageSize] = useState({ width: 800, height: 600 });

    // Pan/zoom state (refs kept in sync for stable callback access). The raw
    // useState pairs are named `*State` so each setter matches its state var;
    // the public `stagePos` / `zoom` aliases below feed the render + memos, and
    // the `setStagePos` / `setZoom` wrappers keep the refs in sync.
    const [stagePosState, setStagePosState] = useState({ x: 0, y: 0 });
    const [zoomState, setZoomState] = useState(1.0);
    const stagePos = stagePosState;
    const zoom = zoomState;
    const stagePosRef = useRef({ x: 0, y: 0 });
    const zoomRef = useRef(1.0);
    const setStagePos = useCallback((pos: { x: number; y: number }) => {
        stagePosRef.current = pos;
        setStagePosState(pos);
    }, []);
    const setZoom = useCallback((val: number | ((prev: number) => number)) => {
        if (typeof val === 'function') {
            setZoomState(prev => {
                const next = val(prev);
                zoomRef.current = next;
                return next;
            });
        } else {
            zoomRef.current = val;
            setZoomState(val);
        }
    }, []);

    // Tool mode: null = pan/select, element type = click-to-place, 'draw' = freehand
    const [activeTool, setActiveTool] = useState<ToolType>(null);
    const [toolColor, setToolColor] = useState(FIRST_COLOUR);
    // The ground the page wears: the board's own ink follows it, and every saved colour is drawn fitted for it (boardInk.ts).
    const ground = useDocumentGround();
    const ink = BOARD_INK[ground];
    const toolInk = boardColour(toolColor, ground);
    const [saving, setSaving] = useState(false);

    // Snap-to-grid: when enabled, placement / drag-end / nudge round to
    // `GRID_SIZE` pixels. Matches the existing faint grid overlay spacing.
    const GRID_SIZE = 50;
    const [snapEnabled, setSnapEnabled] = useState(false);
    const snap = useCallback(
        (v: number) => snapEnabled ? Math.round(v / GRID_SIZE) * GRID_SIZE : v,
        [snapEnabled],
    );

    // Clipboard for copy/paste. Stores deep-copied element snapshots minus id
    // Paste re-creates fresh rows, so new server-assigned IDs are fine.
    const clipboardRef = useRef<OperationBoardElement[]>([]);

    // Multi-select state: shift-click toggles, drag-box rubber-bands. The
    // properties panel only exposes inline edits when exactly one element is
    // selected (label/color editing is per-element, not batch-friendly).
    const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

    // Inline edit for single-selected element
    const [editLabel, setEditLabel] = useState('');
    const [editColor, setEditColor] = useState('');
    const [savingEdit, setSavingEdit] = useState(false);

    // Freehand drawing state
    const isDrawingRef = useRef(false);
    const [drawingPoints, setDrawingPoints] = useState<number[]>([]);
    const drawingPointsRef = useRef<number[]>([]);
    const drawingFrameRef = useRef(0);

    // Drag-to-create state (zones, lines)
    const drawStartRef = useRef<{ x: number; y: number } | null>(null);
    // State mirror of the draw start point for the render-time preview (refs must
    // not be read during render). Set/cleared alongside drawStartRef below.
    const [drawStart, setDrawStart] = useState<{ x: number; y: number } | null>(null);
    const isDraggingShapeRef = useRef(false);
    const [drawPreview, setDrawPreview] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

    // Rubber-band (drag-box) selection state, activated by shift+drag on empty stage.
    const rubberStartRef = useRef<{ x: number; y: number } | null>(null);
    const [rubberRect, setRubberRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

    // Optimistic elements (shown immediately before server confirmation)
    const [optimisticElements, setOptimisticElements] = useState<OperationBoardElement[]>([]);
    const nextOptimisticIdRef = useRef(-1);

    // ── Realtime delta state (Tier 2) ──
    // Board mutations from other tabs land on the board's stream and
    // merge into liveElements / deletedIds before the next full Tier-1 detail
    // refetch lands. The originating tab still calls onRefresh() for itself.
    // remote tabs avoid that round-trip and apply the delta directly.
    const [liveElements, setLiveElements] = useState<Map<number, OperationBoardElement>>(() => new Map());
    const [deletedIds, setDeletedIds] = useState<Set<number>>(() => new Set());
    // IDs the local user is mid-drag on. Remote `update` deltas for these
    // are dropped so the element doesn't yank out from under the cursor.
    const localDraggingIdsRef = useRef<Set<number>>(new Set());
    // clientNonce → optimistic id mapping. When the broadcast for our own add
    // returns with the matching nonce, we retire the placeholder so the real
    // server-assigned row replaces it without flicker.
    const pendingNoncesRef = useRef<Map<string, number>>(new Map());

    // Stable ref so the stream's handler (which captures it once) sees the
    // latest baseElements without forcing a reopen on every prop change.
    const baseElementsRef = useRef<OperationBoardElement[]>(baseElements);
    useEffect(() => { baseElementsRef.current = baseElements; }, [baseElements]);

    // Held in a ref for the same reason: the stream calls onRefresh() when it
    // recovers from an outage, and taking it as an effect dep would close and
    // reopen the stream every time the parent re-created the callback.
    const onRefreshRef = useRef(onRefresh);
    useEffect(() => { onRefreshRef.current = onRefresh; }, [onRefresh]);

    // Undo/redo history for *position and property edits* only. Tracks forward
    // (user edits push) and backward (undo pops, pushes to redo). Add/delete
    // don't enter history in Phase A. Server IDs change on re-add, which would
    // poison the stack.
    interface HistoryEntry {
        op: 'move' | 'update';
        elementId: number;
        before: Partial<OperationBoardElement>;
        after: Partial<OperationBoardElement>;
    }
    const historyRef = useRef<HistoryEntry[]>([]);
    const futureRef = useRef<HistoryEntry[]>([]);
    const HISTORY_LIMIT = 30;
    const pushHistory = useCallback((entry: HistoryEntry) => {
        historyRef.current.push(entry);
        if (historyRef.current.length > HISTORY_LIMIT) historyRef.current.shift();
        futureRef.current = []; // new edit invalidates redo chain
    }, []);

    // When a fresh server baseline lands (full op-detail refetch), it supersedes
    // everything we've been carrying locally: optimistics, live deltas, and
    // tombstones. Reset the overlay state during render (was a setState-in-effect)
    // so the composed `elements` is correct in the same pass.
    const [prevBaseElements, setPrevBaseElements] = useState(baseElements);
    if (baseElements !== prevBaseElements) {
        setPrevBaseElements(baseElements);
        setOptimisticElements([]);
        setLiveElements(new Map());
        setDeletedIds(new Set());
        const liveIds = new Set(baseElements.map(e => e.id));
        setSelectedIds(prev => {
            let changed = false;
            const next = new Set<number>();
            for (const id of prev) {
                if (liveIds.has(id)) next.add(id); else changed = true;
            }
            return changed ? next : prev;
        });
    }

    // Prune ref-held history/redo + pending nonces of IDs no longer present once
    // the new baseline commits (refs can't be written during render).
    useEffect(() => {
        pendingNoncesRef.current.clear();
        const liveIds = new Set(baseElements.map(e => e.id));
        historyRef.current = historyRef.current.filter(h => liveIds.has(h.elementId));
        futureRef.current = futureRef.current.filter(h => liveIds.has(h.elementId));
    }, [baseElements]);

    // Compose the effective element list: baseline minus tombstones, with each
    // remaining baseline row replaced by its live override if one exists, plus
    // any live-only adds (remote inserts since the last baseline).
    const elements = useMemo<OperationBoardElement[]>(() => {
        const out: OperationBoardElement[] = [];
        for (const el of baseElements) {
            if (deletedIds.has(el.id)) continue;
            out.push(liveElements.get(el.id) ?? el);
        }
        for (const [id, el] of liveElements) {
            if (!baseElements.some(b => b.id === id)) out.push(el);
        }
        return out;
    }, [baseElements, liveElements, deletedIds]);

    const selectedElement = selectedIds.size === 1
        ? elements.find(e => e.id === Array.from(selectedIds)[0]) || null
        : null;

    // Auto-name counter, tracks the merged element count so labels like
    // "Unit 4" stay stable across realtime additions.
    const elementCountRef = useRef(elements.length);
    useEffect(() => { elementCountRef.current = elements.length; }, [elements.length]);

    // The board's deltas (lib/db/ops.ts broadcastBoard{Add,Update,Delete}), on the board's own stream while the board is
    // on screen. The server admits the stream by running operation:board_admit through the dispatcher and re-judges it
    // every 30 s and on any change to the operation's room, so a viewer who loses the operation is ended by the server
    // ('access'), and a refused open stops here: either way the stream stops and the board says so. A resync, and every
    // return after a drop, re-reads the board (a board-only edit reaches nobody another way). Degraded, the board re-reads
    // on the client's widening interval while visible: late, never frozen.
    const [liveEnded, setLiveEnded] = useState<{ operationId: string; words: string } | null>(null);
    const liveEndedWords = liveEnded?.operationId === operation.id ? liveEnded.words : null;
    useEffect(() => {
        const operationId = operation.id;
        const applyDelta = (message: LiveMessage) => {
            const d = message.payload as {
                op: 'add' | 'update' | 'delete';
                element?: OperationBoardElement;
                elementId?: number;
                changes?: Partial<OperationBoardElement>;
                clientNonce?: string;
            };
            if (d.op === 'add' && d.element) {
                const element = d.element;
                if (d.clientNonce && pendingNoncesRef.current.has(d.clientNonce)) {
                    const optId = pendingNoncesRef.current.get(d.clientNonce)!;
                    pendingNoncesRef.current.delete(d.clientNonce);
                    setOptimisticElements(prev => prev.filter(el => el.id !== optId));
                }
                setLiveElements(prev => {
                    if (prev.has(element.id)) return prev;
                    const next = new Map(prev);
                    next.set(element.id, element);
                    return next;
                });
            } else if (d.op === 'update' && typeof d.elementId === 'number' && d.changes) {
                const id = d.elementId;
                if (localDraggingIdsRef.current.has(id)) return;
                const changes = d.changes;
                setLiveElements(prev => {
                    const existing = prev.get(id) ?? baseElementsRef.current.find(b => b.id === id);
                    if (!existing) return prev;
                    const next = new Map(prev);
                    next.set(id, { ...existing, ...changes });
                    return next;
                });
            } else if (d.op === 'delete' && typeof d.elementId === 'number') {
                const id = d.elementId;
                setDeletedIds(prev => { const n = new Set(prev); n.add(id); return n; });
                setLiveElements(prev => {
                    if (!prev.has(id)) return prev;
                    const next = new Map(prev);
                    next.delete(id);
                    return next;
                });
                setSelectedIds(prev => {
                    if (!prev.has(id)) return prev;
                    const next = new Set(prev);
                    next.delete(id);
                    return next;
                });
            }
        };
        const client = createLiveClient({
            path: `${LIVE_BOARD_PATH}/${encodeURIComponent(operationId)}`,
            refusals: BOARD_REFUSALS,
            onRecover: () => onRefreshRef.current(),
            onDegradedRead: () => onRefreshRef.current(),
            // A dead session is the org stream's to settle (it signs the tab out); the board only stops.
            onSessionEnd: (why, words) => {
                if (why === 'forbidden' || why === 'access') setLiveEnded({ operationId, words: endedWords(words) });
                else apiService.tellStandingLost?.();
            },
            // The org stream carries a close to the shell.
            onPlatformClosed: () => undefined,
            onHealth: (status) => reportRealtimeHealth({ channel: 'board', status }),
        });
        client.on(BOARD_EVENT, applyDelta);
        client.start();
        return () => client.stop();
    }, [operation.id]);

    // Resize observer for stage. ResizeObserver delivers an initial observation
    // synchronously-after-observe (per spec), so the first callback below sets
    // the real container size — no separate eager setStageSize in the effect body
    // is needed (which would have been a set-state-in-effect).
    useEffect(() => {
        const el = containerRef.current;
        if (!el) return;
        const observer = new ResizeObserver(entries => {
            for (const entry of entries) {
                setStageSize({ width: entry.contentRect.width, height: entry.contentRect.height });
            }
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);

    // Attach transformer to every selected node so multi-select shows a frame
    // around each element. Konva's Transformer handles N nodes natively.
    useEffect(() => {
        if (!transformerRef.current || !stageRef.current) return;
        const stage = stageRef.current;
        const nodes = Array.from(selectedIds)
            .map(id => stage.findOne(`#el-${id}`))
            .filter(Boolean) as Konva.Node[];
        transformerRef.current.nodes(nodes);
        transformerRef.current.getLayer()?.batchDraw();
    }, [selectedIds, elements]);

    const getAutoName = useCallback((type: OperationBoardElement['elementType']) => {
        const count = elements.filter(e => e.elementType === type).length + 1;
        const names: Record<string, string> = { unit: 'Unit', waypoint: 'WP', ship: 'Ship', zone: 'Zone', line: 'Line', text: 'Text', icon: 'Marker' };
        return `${names[type] || type} ${count}`;
    }, [elements]);

    // Place element at canvas position. Snap applies to discrete placements
    // (units, waypoints, zones, lines) but NOT freehand strokes. Snapping
    // pointed-clicked coords would be fine, but points within a freehand curve
    // should stay where they were drawn.
    const placeElement = useCallback(async (type: OperationBoardElement['elementType'], canvasX: number, canvasY: number, extraData?: Record<string, any>, dimensions?: { width?: number; height?: number }) => {
        const label = getAutoName(type);
        const elWidth = dimensions?.width ?? (type === 'zone' ? 150 : type === 'line' ? 200 : undefined);
        const elHeight = dimensions?.height ?? (type === 'zone' ? 100 : undefined);
        const isFreehand = !!extraData?.freehand;
        const posX = Math.round(isFreehand ? canvasX : snap(canvasX));
        const posY = Math.round(isFreehand ? canvasY : snap(canvasY));

        // Add optimistic element for instant feedback
        const optimisticId = nextOptimisticIdRef.current--;
        const clientNonce = cryptoUuid();
        pendingNoncesRef.current.set(clientNonce, optimisticId);
        setOptimisticElements(prev => [...prev, {
            id: optimisticId,
            operationId: operation.id,
            elementType: type,
            label,
            posX,
            posY,
            width: elWidth,
            height: elHeight,
            rotation: 0,
            color: toolColor,
            data: extraData || {},
            layer: 0,
            sortOrder: elementCountRef.current,
        } as OperationBoardElement]);

        setSaving(true);
        try {
            await write('operation:add_board_element', {
                operationId: operation.id,
                clientNonce,
                data: {
                    elementType: type,
                    label,
                    posX,
                    posY,
                    width: elWidth,
                    height: elHeight,
                    rotation: 0,
                    color: toolColor,
                    data: extraData || {},
                    layer: 0,
                    sortOrder: elementCountRef.current,
                },
            });
            onRefresh();
        } catch {
            // RPC failed. Drop the placeholder and the dangling nonce so the
            // user isn't left with a phantom element.
            pendingNoncesRef.current.delete(clientNonce);
            setOptimisticElements(prev => prev.filter(el => el.id !== optimisticId));
        } finally {
            setSaving(false);
        }
    }, [write, operation.id, toolColor, getAutoName, onRefresh, snap]);

    const handleDeleteElement = useCallback(async (id: number) => {
        try {
            await write('operation:delete_board_element', { elementId: id, operationId: operation.id });
            setSelectedIds(prev => {
                if (!prev.has(id)) return prev;
                const next = new Set(prev);
                next.delete(id);
                return next;
            });
            onRefresh();
        } catch { /* write() says it on the board */ }
    }, [write, operation.id, onRefresh]);

    const handleMoveElement = useCallback(async (id: number, posX: number, posY: number, recordHistory: boolean = true) => {
        const before = elements.find(e => e.id === id);
        try {
            await write('operation:update_board_element', {
                elementId: id,
                data: { posX: Math.round(posX), posY: Math.round(posY) },
                operationId: operation.id,
            });
            if (recordHistory && before) {
                pushHistory({
                    op: 'move',
                    elementId: id,
                    before: { posX: before.posX, posY: before.posY },
                    after: { posX: Math.round(posX), posY: Math.round(posY) },
                });
            }
            onRefresh();
        } catch { /* write() says it on the board */ }
    }, [write, operation.id, onRefresh, elements, pushHistory]);

    const handleUpdateElement = useCallback(async (id: number, data: Record<string, any>, recordHistory: boolean = true) => {
        const before = elements.find(e => e.id === id);
        setSavingEdit(true);
        try {
            await write('operation:update_board_element', { elementId: id, data, operationId: operation.id });
            if (recordHistory && before) {
                const beforeSnap = undoSnapshotOf(before as unknown as Record<string, unknown>, Object.keys(data)) as Partial<OperationBoardElement>;
                pushHistory({ op: 'update', elementId: id, before: beforeSnap, after: data });
            }
            onRefresh();
        } catch { /* write() says it on the board */ } finally {
            setSavingEdit(false);
        }
    }, [write, operation.id, onRefresh, elements, pushHistory]);

    // Undo: rewind the most recent tracked edit by replaying the `before` snapshot.
    // Skips history push on the replay itself (so the inverse doesn't re-enter history).
    const handleUndo = useCallback(async () => {
        const entry = historyRef.current.pop();
        if (!entry) return;
        futureRef.current.push(entry);
        if (entry.op === 'move' && entry.before.posX !== undefined && entry.before.posY !== undefined) {
            await handleMoveElement(entry.elementId, entry.before.posX as number, entry.before.posY as number, false);
        } else if (entry.op === 'update') {
            await handleUpdateElement(entry.elementId, entry.before, false);
        }
    }, [handleMoveElement, handleUpdateElement]);

    const handleRedo = useCallback(async () => {
        const entry = futureRef.current.pop();
        if (!entry) return;
        historyRef.current.push(entry);
        if (entry.op === 'move' && entry.after.posX !== undefined && entry.after.posY !== undefined) {
            await handleMoveElement(entry.elementId, entry.after.posX as number, entry.after.posY as number, false);
        } else if (entry.op === 'update') {
            await handleUpdateElement(entry.elementId, entry.after, false);
        }
    }, [handleMoveElement, handleUpdateElement]);

    // Delete everything in the current selection. Runs sequentially so errors
    // stop at the first failure (rest stay selected for retry).
    const handleDeleteSelected = useCallback(async () => {
        if (selectedIds.size === 0) return;
        const ids = Array.from(selectedIds);
        const outcomes: MarkDeleteOutcome[] = [];
        for (const id of ids) {
            try {
                await write('operation:delete_board_element', { elementId: id, operationId: operation.id });
                outcomes.push({ ok: true });
            } catch (e) {
                const refusal = opRefusalOf(e);
                outcomes.push({ ok: false, code: refusal.code ?? null, message: refusal.message });
            }
        }
        const says = selectionDeleteSays(outcomes);
        if (says !== undefined) setWriteError(says);
        setSelectedIds(new Set());
        onRefresh();
    }, [write, operation.id, onRefresh, selectedIds]);

    // Duplicate the current selection offset by (15, 15). New elements get new
    // server IDs; we select them after the refresh lands.
    const handleDuplicateSelected = useCallback(async () => {
        if (selectedIds.size === 0) return;
        const toClone = elements.filter(e => selectedIds.has(e.id));
        for (const el of toClone) {
            try {
                await write('operation:add_board_element', {
                    operationId: operation.id,
                    data: {
                        elementType: el.elementType,
                        label: el.label,
                        posX: Math.round(el.posX + 15),
                        posY: Math.round(el.posY + 15),
                        width: el.width,
                        height: el.height,
                        rotation: el.rotation,
                        color: el.color,
                        data: el.data,
                        layer: el.layer,
                        sortOrder: el.sortOrder,
                    },
                });
            } catch { /* write() says it on the board */ }
        }
        onRefresh();
    }, [write, operation.id, onRefresh, selectedIds, elements]);

    // Nudge every selected element by (dx, dy). Records ONE history entry per
    // element (mirrors how a drag works), so a 10-step nudge can be undone step
    // by step. With snap on, each arrow already moves one grid cell so we skip
    // the extra snap call.
    const handleNudgeSelected = useCallback(async (dx: number, dy: number) => {
        if (selectedIds.size === 0) return;
        const targets = elements.filter(e => selectedIds.has(e.id));
        for (const el of targets) {
            await handleMoveElement(el.id, el.posX + dx, el.posY + dy);
        }
    }, [selectedIds, elements, handleMoveElement]);

    // Copy: snapshot the currently selected elements to the in-memory clipboard.
    // Shallow clones are fine because paste creates new rows server-side.
    const handleCopySelected = useCallback(() => {
        if (selectedIds.size === 0) return;
        clipboardRef.current = elements.filter(e => selectedIds.has(e.id)).map(e => ({ ...e, data: { ...(e.data || {}) } }));
    }, [selectedIds, elements]);

    // Paste: insert clipboard elements offset by (15, 15), then select the new
    // ones so the user can immediately move them as a group. Sequential calls
    // give us the server-assigned IDs to re-select.
    const handlePaste = useCallback(async () => {
        const clip = clipboardRef.current;
        if (!clip.length || !canManage) return;
        const newIds: number[] = [];
        for (const el of clip) {
            try {
                const result: any = await write('operation:add_board_element', {
                    operationId: operation.id,
                    data: {
                        elementType: el.elementType,
                        label: el.label,
                        posX: Math.round(el.posX + 15),
                        posY: Math.round(el.posY + 15),
                        width: el.width,
                        height: el.height,
                        rotation: el.rotation,
                        color: el.color,
                        data: el.data,
                        layer: el.layer,
                        sortOrder: el.sortOrder,
                    },
                });
                // RPC returns the DB row. Map the numeric id if present so the
                // pasted group can be selected without a round-trip.
                const newId = Number(result?.id);
                if (Number.isFinite(newId) && newId > 0) newIds.push(newId);
            } catch { /* write() says it on the board */ }
        }
        if (newIds.length > 0) setSelectedIds(new Set(newIds));
        onRefresh();
    }, [canManage, write, operation.id, onRefresh]);

    // Select a single element (clears any existing selection). Passing null
    // clears the selection entirely.
    const selectElement = useCallback((id: number | null) => {
        if (id === null) {
            setSelectedIds(new Set());
            return;
        }
        setSelectedIds(new Set([id]));
        const el = elements.find(e => e.id === id);
        if (el) {
            setEditLabel(el.label || '');
            setEditColor(savedOrFallbackColour(el) || FIRST_COLOUR);
        }
    }, [elements]);

    // Shift-click: add or remove from current selection.
    const toggleSelectElement = useCallback((id: number) => {
        setSelectedIds(prev => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id); else next.add(id);
            return next;
        });
    }, []);

    const sortedElements = useMemo(() => [...elements, ...optimisticElements].sort((a, b) => a.layer - b.layer || a.sortOrder - b.sortOrder), [elements, optimisticElements]);

    // ── Konva Event Handlers ──

    const handleWheel = useCallback((e: Konva.KonvaEventObject<WheelEvent>) => {
        e.evt.preventDefault();
        const stage = stageRef.current;
        if (!stage) return;
        const pointer = stage.getPointerPosition();
        if (!pointer) return;
        const oldZoom = zoomRef.current;
        const pos = stagePosRef.current;
        const delta = e.evt.deltaY > 0 ? 0.9 : 1.1;
        const newZoom = Math.min(Math.max(oldZoom * delta, 0.2), 3.0);
        const mousePointTo = { x: (pointer.x - pos.x) / oldZoom, y: (pointer.y - pos.y) / oldZoom };
        setZoom(newZoom);
        setStagePos({ x: pointer.x - mousePointTo.x * newZoom, y: pointer.y - mousePointTo.y * newZoom });
    }, [setZoom, setStagePos]);

    const handleStageClick = useCallback((e: Konva.KonvaEventObject<MouseEvent>) => {
        // If clicked on empty area of stage
        if (e.target === e.target.getStage()) {
            // Zone and line tools use drag-to-create (handled by mouseDown/Up)
            if (activeTool && activeTool !== 'draw' && activeTool !== 'zone' && activeTool !== 'line' && canManage) {
                const stage = stageRef.current;
                if (!stage) return;
                const pointer = stage.getPointerPosition();
                if (!pointer) return;
                const pos = stagePosRef.current;
                const z = zoomRef.current;
                const canvasX = (pointer.x - pos.x) / z;
                const canvasY = (pointer.y - pos.y) / z;
                placeElement(activeTool as OperationBoardElement['elementType'], canvasX, canvasY);
            } else if (!activeTool) {
                selectElement(null);
            }
        }
    }, [activeTool, canManage, placeElement, selectElement]);

    const handleStageMouseDown = useCallback((e: Konva.KonvaEventObject<PointerEvent>) => {
        if (e.target !== e.target.getStage()) return;
        const stage = stageRef.current;
        if (!stage) return;
        const pointer = stage.getPointerPosition();
        if (!pointer) return;
        const pos = stagePosRef.current;
        const z = zoomRef.current;
        const x = (pointer.x - pos.x) / z;
        const y = (pointer.y - pos.y) / z;

        // Shift+drag on empty stage starts a rubber-band selection. Works in
        // any mode (including when no tool is active), and doesn't require
        // canManage since selection itself is read-only.
        if (e.evt.shiftKey && !activeTool) {
            rubberStartRef.current = { x, y };
            setRubberRect({ x, y, w: 0, h: 0 });
            return;
        }

        if (!canManage) return;

        if (activeTool === 'draw') {
            isDrawingRef.current = true;
            drawingPointsRef.current = [x, y];
            drawingFrameRef.current = 0;
            setDrawingPoints([x, y]);
        } else if (activeTool === 'zone' || activeTool === 'line') {
            drawStartRef.current = { x, y };
            setDrawStart({ x, y });
            isDraggingShapeRef.current = false;
        }
    }, [activeTool, canManage]);

    const handleStageMouseMove = useCallback((e: Konva.KonvaEventObject<PointerEvent>) => {
        const stage = stageRef.current;
        if (!stage) return;
        const pointer = stage.getPointerPosition();
        if (!pointer) return;
        const pos = stagePosRef.current;
        const z = zoomRef.current;
        const x = (pointer.x - pos.x) / z;
        const y = (pointer.y - pos.y) / z;

        // Rubber-band rectangle update
        if (rubberStartRef.current) {
            const start = rubberStartRef.current;
            setRubberRect({
                x: Math.min(start.x, x),
                y: Math.min(start.y, y),
                w: Math.abs(x - start.x),
                h: Math.abs(y - start.y),
            });
            return;
        }

        // Freehand draw: accumulate in ref, flush to state every 3rd point for smooth preview
        if (isDrawingRef.current) {
            drawingPointsRef.current.push(x, y);
            drawingFrameRef.current++;
            if (drawingFrameRef.current % 3 === 0) {
                setDrawingPoints([...drawingPointsRef.current]);
            }
            return;
        }

        // Zone/Line drag preview
        if (drawStartRef.current && (activeTool === 'zone' || activeTool === 'line')) {
            const dx = x - drawStartRef.current.x;
            const dy = y - drawStartRef.current.y;
            if (Math.abs(dx) > 5 || Math.abs(dy) > 5) isDraggingShapeRef.current = true;
            setDrawPreview({
                x: Math.min(drawStartRef.current.x, x),
                y: Math.min(drawStartRef.current.y, y),
                w: dx,
                h: dy,
            });
        }
    }, [activeTool]);

    const handleStageMouseUp = useCallback(async (e: Konva.KonvaEventObject<PointerEvent>) => {
        // Rubber-band end: collect elements whose bounding box intersects the rect
        if (rubberStartRef.current) {
            const rect = rubberRect;
            rubberStartRef.current = null;
            setRubberRect(null);
            if (rect && (rect.w > 3 || rect.h > 3)) {
                const hits = new Set<number>();
                for (const el of elements) {
                    const elW = el.width ?? 30;
                    const elH = el.height ?? 30;
                    // For point-style elements (unit/waypoint/ship/icon/text) use a small
                    // hit box around pos. For zones/lines with explicit dims use those.
                    const ax = el.posX;
                    const ay = el.posY;
                    const bx = ax + elW;
                    const by = ay + elH;
                    const intersects = !(bx < rect.x || ax > rect.x + rect.w || by < rect.y || ay > rect.y + rect.h);
                    if (intersects) hits.add(el.id);
                }
                // Shift-drag adds to existing selection; plain drag replaces.
                setSelectedIds(prev => {
                    if (e.evt?.shiftKey) {
                        const next = new Set(prev);
                        for (const id of hits) next.add(id);
                        return next;
                    }
                    return hits;
                });
            }
            return;
        }

        // Freehand draw end
        if (isDrawingRef.current) {
            isDrawingRef.current = false;
            const rawPoints = drawingPointsRef.current;
            drawingPointsRef.current = [];
            if (rawPoints.length >= 4) {
                const simplified = simplifyPoints(rawPoints);
                const minX = Math.min(...simplified.filter((_, i) => i % 2 === 0));
                const minY = Math.min(...simplified.filter((_, i) => i % 2 === 1));
                const normalizedPoints = simplified.map((v, i) => i % 2 === 0 ? v - minX : v - minY);
                await placeElement('line', minX, minY, { points: normalizedPoints, freehand: true });
            }
            setDrawingPoints([]);
            return;
        }

        // Zone/Line drag-to-create end
        if (drawStartRef.current && (activeTool === 'zone' || activeTool === 'line')) {
            const start = drawStartRef.current;
            const wasDragging = isDraggingShapeRef.current;

            // Get final pointer position
            const stage = stageRef.current;
            const pointer = stage?.getPointerPosition();
            const pos = stagePosRef.current;
            const z = zoomRef.current;
            const endX = pointer ? (pointer.x - pos.x) / z : start.x;
            const endY = pointer ? (pointer.y - pos.y) / z : start.y;

            drawStartRef.current = null;
            setDrawStart(null);
            isDraggingShapeRef.current = false;
            setDrawPreview(null);

            if (!wasDragging) {
                // Single click fallback - place with default fixed size
                placeElement(activeTool as OperationBoardElement['elementType'], start.x, start.y);
            } else if (activeTool === 'zone') {
                const w = Math.abs(endX - start.x);
                const h = Math.abs(endY - start.y);
                if (w >= 20 && h >= 20) {
                    const posX = Math.min(start.x, endX);
                    const posY = Math.min(start.y, endY);
                    placeElement('zone', posX, posY, {}, { width: Math.round(w), height: Math.round(h) });
                }
            } else if (activeTool === 'line') {
                const dx = Math.round(endX - start.x);
                const dy = Math.round(endY - start.y);
                placeElement('line', start.x, start.y, { points: [0, 0, dx, dy] });
            }
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional: pointerUp handler keyed on tool + placeElement; elements / rubberRect are read for the marquee-select branch via the latest state in scope at call time, and adding them would re-bind the pointer handler on every elements-array or rubber-rect change (which fires on every mouse-move during a marquee).
    }, [placeElement, activeTool]);

    // Mark id as locally-controlled so remote `update` deltas mid-drag are
    // dropped instead of yanking the element away from the user's cursor.
    const handleDragStart = useCallback((elId: number) => {
        if (!canManage) return;
        localDraggingIdsRef.current.add(elId);
    }, [canManage]);

    const handleDragEnd = useCallback((e: Konva.KonvaEventObject<DragEvent>, elId: number) => {
        if (!canManage) return;
        const node = e.target;
        const nx = snap(node.x());
        const ny = snap(node.y());
        // If snap rounded the visual position, reflect it on the Konva node
        // immediately so the element doesn't flicker before the server refresh.
        if (snapEnabled && (nx !== node.x() || ny !== node.y())) {
            node.position({ x: nx, y: ny });
        }
        localDraggingIdsRef.current.delete(elId);
        handleMoveElement(elId, nx, ny);
    }, [canManage, handleMoveElement, snap, snapEnabled]);

    const handleElementClick = useCallback((e: Konva.KonvaEventObject<MouseEvent | TouchEvent>, elId: number) => {
        e.cancelBubble = true;
        // A mark the server has not confirmed (its placeholder's id is below zero) is no row anyone can write yet: it
        // holds still and opens no card until the add lands, so no edit is sent for an id that does not exist.
        if (elId < 0) return;
        const shift = (e.evt as MouseEvent | TouchEvent).shiftKey;
        if (shift) toggleSelectElement(elId);
        else selectElement(elId);
    }, [selectElement, toggleSelectElement]);

    // Keyboard handler on wrapper div, multi-select aware.
    const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
        // Cancel tools and clear state with Escape
        if (e.key === 'Escape') {
            // Handled only when something was in hand: an Escape with nothing to drop is the host's (it closes a sheet).
            if (activeTool || selectedIds.size > 0 || isDrawingRef.current || rubberStartRef.current) e.preventDefault();
            setActiveTool(null);
            selectElement(null);
            isDrawingRef.current = false;
            setDrawingPoints([]);
            drawStartRef.current = null;
            setDrawStart(null);
            isDraggingShapeRef.current = false;
            setDrawPreview(null);
            rubberStartRef.current = null;
            setRubberRect(null);
            return;
        }

        // Delete / Backspace: remove every selected element
        if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.size > 0 && canManage) {
            e.preventDefault();
            handleDeleteSelected();
            return;
        }

        // Ctrl/Cmd+Z = undo, Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y = redo
        const mod = e.ctrlKey || e.metaKey;
        if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) {
            if (!canManage) return;
            e.preventDefault();
            handleUndo();
            return;
        }
        if (mod && ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y')) {
            if (!canManage) return;
            e.preventDefault();
            handleRedo();
            return;
        }

        // Ctrl/Cmd+D: duplicate selection
        if (mod && e.key.toLowerCase() === 'd' && selectedIds.size > 0 && canManage) {
            e.preventDefault();
            handleDuplicateSelected();
            return;
        }

        // Ctrl/Cmd+C: copy selection to clipboard
        if (mod && e.key.toLowerCase() === 'c' && selectedIds.size > 0) {
            // Don't preventDefault, let browsers still capture copy for text selection
            // if the focus has drifted. Our clipboard is in-memory anyway.
            handleCopySelected();
            return;
        }

        // Ctrl/Cmd+V: paste clipboard (if any)
        if (mod && e.key.toLowerCase() === 'v' && clipboardRef.current.length > 0 && canManage) {
            e.preventDefault();
            handlePaste();
            return;
        }

        // Arrow-key nudge. With snap on, move one grid cell per keystroke
        // (large) or half a cell with Shift (fine). Off-snap: 1px / 10px.
        if (selectedIds.size > 0 && canManage && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
            e.preventDefault();
            const step = snapEnabled
                ? (e.shiftKey ? GRID_SIZE / 2 : GRID_SIZE)
                : (e.shiftKey ? 10 : 1);
            const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
            const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
            handleNudgeSelected(dx, dy);
        }
    }, [activeTool, selectElement, selectedIds, canManage, handleDeleteSelected, handleUndo, handleRedo, handleDuplicateSelected, handleNudgeSelected, handleCopySelected, handlePaste, snapEnabled, GRID_SIZE]);

    // Determine if stage is draggable (pan mode with no active tool)
    const isDraggable = !activeTool;

    // Grid lines generation, tied to GRID_SIZE so the visual overlay matches
    // the snap grid exactly.
    const gridLines = useMemo(() => {
        const lines: { points: number[]; key: string }[] = [];
        const startX = Math.floor((-stagePos.x / zoom - GRID_SIZE) / GRID_SIZE) * GRID_SIZE;
        const endX = Math.ceil((-stagePos.x / zoom + stageSize.width / zoom + GRID_SIZE) / GRID_SIZE) * GRID_SIZE;
        const startY = Math.floor((-stagePos.y / zoom - GRID_SIZE) / GRID_SIZE) * GRID_SIZE;
        const endY = Math.ceil((-stagePos.y / zoom + stageSize.height / zoom + GRID_SIZE) / GRID_SIZE) * GRID_SIZE;
        for (let x = startX; x <= endX; x += GRID_SIZE) {
            lines.push({ points: [x, startY, x, endY], key: `v-${x}` });
        }
        for (let y = startY; y <= endY; y += GRID_SIZE) {
            lines.push({ points: [startX, y, endX, y], key: `h-${y}` });
        }
        return lines;
    }, [stagePos, zoom, stageSize, GRID_SIZE]);

    return (
        <div className="@container flex flex-col h-full" data-testid="tactical-board-root">
            {/* The edit tools: drawn only for someone who may draw (the host decides; never on a phone). */}
            {canManage && (
                <div role="toolbar" aria-label="Board tools" className="shrink-0 px-3 py-2 bg-chrome border-b border-line-2 flex items-center gap-1.5 flex-wrap" data-testid="board-tools">
                    <button type="button" onClick={() => setActiveTool(null)} aria-pressed={!activeTool} aria-label="Pan and select"
                        className={`${TOOL_BUTTON} ${!activeTool ? TOOL_ON : TOOL_OFF}`}
                        title="Pan and select (Esc)">
                        <i className="fa-solid fa-hand text-xs" aria-hidden="true"></i>
                    </button>
                    <span className="w-px h-6 bg-line mx-0.5" aria-hidden="true"></span>
                    {ELEMENT_TOOLS.map(tool => (
                        <button type="button" key={tool.type} onClick={() => setActiveTool(activeTool === tool.type ? null : tool.type)}
                            aria-pressed={activeTool === tool.type} aria-label={`Place a ${tool.label.toLowerCase()}`}
                            className={`${TOOL_BUTTON} ${activeTool === tool.type ? TOOL_ON : TOOL_OFF}`}
                            title={`Place a ${tool.label.toLowerCase()}`}>
                            <i className={`${tool.icon} text-xs`} aria-hidden="true"></i>
                        </button>
                    ))}
                    <span className="w-px h-6 bg-line mx-0.5" aria-hidden="true"></span>
                    <button type="button" onClick={() => setActiveTool(activeTool === 'draw' ? null : 'draw')} aria-pressed={activeTool === 'draw'} aria-label="Draw freehand"
                        className={`${TOOL_BUTTON} ${activeTool === 'draw' ? TOOL_ON : TOOL_OFF}`}
                        title="Draw freehand">
                        <i className="fa-solid fa-pencil text-xs" aria-hidden="true"></i>
                    </button>
                    <span className="w-px h-6 bg-line mx-0.5" aria-hidden="true"></span>
                    <input type="color" value={toolColor} onChange={e => setToolColor(e.target.value)} aria-label="Colour for new marks" title="Colour for new marks"
                        className="size-8 rounded-lg cursor-pointer bg-transparent border border-line p-0.5" />
                    <span className="w-px h-6 bg-line mx-0.5" aria-hidden="true"></span>
                    <button type="button" onClick={() => setSnapEnabled(v => !v)} aria-pressed={snapEnabled} aria-label="Snap to grid"
                        className={`${TOOL_BUTTON} ${snapEnabled ? TOOL_ON : TOOL_OFF}`}
                        title="Snap to grid">
                        <i className="fa-solid fa-border-all text-xs" aria-hidden="true"></i>
                    </button>
                    <span className="flex-1" aria-hidden="true"></span>
                    <span className="font-mono text-[10px] tabular-nums text-faint" aria-live="polite">
                        {activeTool === 'draw' ? <span className="text-accent">Draw freehand · Esc to stop</span> :
                         (activeTool === 'zone' || activeTool === 'line') ? <span className="text-accent">Drag to draw a {activeTool}</span> :
                         activeTool ? <span className="text-accent">Click to place a {activeTool}</span> : `${Math.round(zoom * 100)}%`}
                        {saving && <i className="fa-solid fa-spinner motion-safe:animate-spin ml-2 text-accent" aria-hidden="true"></i>}
                        {selectedIds.size > 0 && (
                            <span className="ml-2 text-ink-2">{selectedIds.size} selected</span>
                        )}
                        <span className="ml-2">{elements.length === 1 ? '1 mark' : `${elements.length} marks`}</span>
                        {snapEnabled && <span className="ml-2 text-accent">Snap {GRID_SIZE}px</span>}
                        <span className="ml-2 hidden @min-[64rem]:inline">{`· Shift+drag selects · ${deleteKeyWords()} deletes · ${commandKeyWords('Z')} undo · ${commandKeyWords('C')}/V copy · ${commandKeyWords('D')} duplicate · arrows nudge`}</span>
                    </span>
                </div>
            )}

            {liveEndedWords && (
                <p role="status" className="shrink-0 flex items-center gap-2 border-b border-line bg-ghost px-3 py-2 text-[12px] text-dim" data-testid="board-live-ended">
                    <i className="fa-solid fa-tower-broadcast text-[11px]" aria-hidden="true"></i>
                    <span className="min-w-0 flex-1">{liveEndedWords}</span>
                </p>
            )}

            {writeError && (
                <p role="alert" className="shrink-0 flex items-center gap-2 border-b border-risk/25 bg-risk/8 px-3 py-2 text-[12px] text-risk" data-testid="board-refusal">
                    <i className="fa-solid fa-circle-exclamation text-[11px]" aria-hidden="true"></i>
                    <span className="min-w-0 flex-1">{writeError}</span>
                    <button type="button" onClick={() => setWriteError(null)} aria-label="Dismiss" className="size-6 shrink-0 grid place-items-center rounded-md hover:bg-ghost"><i className="fa-solid fa-xmark text-[11px]" aria-hidden="true"></i></button>
                </p>
            )}

            {/* The canvas, and the selected mark's card beside it (over it, on a narrow board) */}
            <div className="relative flex-1 min-h-0 flex overflow-hidden">
                <div ref={containerRef} className="relative flex-1 min-h-0 overflow-hidden bg-ground outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-line"
                    onKeyDown={handleKeyDown} tabIndex={0} data-capture-label="Tactical board" aria-label={canManage ? 'Tactical board. Pick a tool, then click to place.' : 'Tactical board, read only. Tap a mark for its card.'}
                    // While a tool is in hand a finger draws on the board; it never scrolls the page under it.
                    style={{ cursor: activeTool === 'draw' ? 'crosshair' : activeTool ? 'crosshair' : 'grab', touchAction: activeTool && canManage ? 'none' : undefined }}>

                    {/* Tool mode indicator */}
                    {activeTool && (
                        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 bg-accent-soft border border-accent-line text-accent font-mono text-[10px] font-semibold uppercase tracking-[0.12em] px-3 py-1.5 rounded-lg backdrop-blur-xs flex items-center gap-2 pointer-events-none">
                            {activeTool === 'draw' ? (
                                <><i className="fa-solid fa-pencil"></i> Click & drag to draw · Esc to cancel</>
                            ) : activeTool === 'zone' || activeTool === 'line' ? (
                                <><i className={`${ELEMENT_ICONS[activeTool]?.icon}`}></i> Click to place or drag to size · Esc to cancel</>
                            ) : (
                                <><i className={`${ELEMENT_ICONS[activeTool]?.icon}`}></i> Click to place · Esc to cancel</>
                            )}
                        </div>
                    )}

                    <Stage
                        ref={stageRef}
                        width={stageSize.width}
                        height={stageSize.height}
                        scaleX={zoom}
                        scaleY={zoom}
                        x={stagePos.x}
                        y={stagePos.y}
                        draggable={isDraggable}
                        onDragStart={(e) => {
                            // If a rubber-band selection is in progress, block the stage
                            // from panning at the same time. Shift-drag should select, not pan.
                            if (rubberStartRef.current && e.target === stageRef.current) {
                                e.target.stopDrag();
                            }
                        }}
                        onDragEnd={(e) => {
                            if (e.target === stageRef.current) {
                                setStagePos({ x: e.target.x(), y: e.target.y() });
                            }
                        }}
                        onWheel={handleWheel}
                        onClick={handleStageClick}
                        // Konva's pointer events: a mouse, a pen and a finger all send them (a touch sends no mouse
                        // events but a tap's click), so dragging out a zone, a line or a stroke works by touch too.
                        onPointerDown={handleStageMouseDown}
                        onPointerMove={handleStageMouseMove}
                        onPointerUp={handleStageMouseUp}
                    >
                        {/* Grid Layer: brighter when snap is active so the user sees what they'll snap to */}
                        <Layer listening={false}>
                            {gridLines.map(l => (
                                <Line key={l.key} points={l.points} stroke={ink.mark} strokeWidth={0.5 / zoom} opacity={snapEnabled ? 0.18 : 0.05} />
                            ))}
                        </Layer>

                        {/* Elements Layer */}
                        <Layer>
                            {sortedElements.map(el => {
                                const saved = savedOrFallbackColour(el);
                                const color = boardColour(saved, ground);
                                const word = boardColour(saved, ground, 'word');
                                const isSelected = selectedIds.has(el.id);

                                // Zone: dashed rectangle
                                if (el.elementType === 'zone' && el.width && el.height) {
                                    return (
                                        <Group key={el.id} id={`el-${el.id}`}
                                            x={el.posX} y={el.posY}
                                            draggable={canManage && el.id > 0}
                                            onDragStart={() => handleDragStart(el.id)} onDragEnd={(e) => handleDragEnd(e, el.id)}
                                            onClick={(e) => handleElementClick(e, el.id)}
                                            onTap={(e) => handleElementClick(e, el.id)}>
                                            <Rect width={el.width} height={el.height}
                                                stroke={color + '60'} strokeWidth={2}
                                                dash={[8, 4]}
                                                fill={color + '10'}
                                                cornerRadius={8}
                                                rotation={el.rotation || 0} />
                                            {el.label && (
                                                <KonvaText text={el.label} fill={word}
                                                    fontSize={10} fontStyle="bold"
                                                    width={el.width} align="center"
                                                    y={(el.height || 0) / 2 - 5} />
                                            )}
                                            {isSelected && (
                                                <Rect width={el.width} height={el.height}
                                                    stroke={ink.mark} strokeWidth={2} opacity={0.5}
                                                    cornerRadius={8} listening={false} />
                                            )}
                                        </Group>
                                    );
                                }

                                // Line (freehand, dragged, or straight)
                                if (el.elementType === 'line') {
                                    const hasCustomPoints = el.data?.points && Array.isArray(el.data.points) && el.data.points.length >= 4;
                                    const isFreehand = !!el.data?.freehand;
                                    const linePoints = hasCustomPoints
                                        ? el.data.points as number[]
                                        : [0, 0, el.width || 200, 0];
                                    return (
                                        <Group key={el.id} id={`el-${el.id}`}
                                            x={el.posX} y={el.posY}
                                            draggable={canManage && el.id > 0}
                                            onDragStart={() => handleDragStart(el.id)} onDragEnd={(e) => handleDragEnd(e, el.id)}
                                            onClick={(e) => handleElementClick(e, el.id)}
                                            onTap={(e) => handleElementClick(e, el.id)}>
                                            <Line points={linePoints}
                                                stroke={color}
                                                strokeWidth={isFreehand ? 3 : 2}
                                                lineCap="round" lineJoin="round"
                                                tension={isFreehand ? 0.5 : 0}
                                                hitStrokeWidth={12}
                                                rotation={el.rotation || 0} />
                                            {el.label && !isFreehand && (
                                                <KonvaText text={el.label} fill={word}
                                                    fontSize={9} fontStyle="bold"
                                                    x={(el.width || 200) + 8} y={-4} />
                                            )}
                                            {isSelected && (
                                                <Line points={linePoints}
                                                    stroke={ink.mark} strokeWidth={isFreehand ? 5 : 4}
                                                    opacity={0.3} lineCap="round" lineJoin="round"
                                                    tension={isFreehand ? 0.5 : 0} listening={false} />
                                            )}
                                        </Group>
                                    );
                                }

                                // Text element
                                if (el.elementType === 'text') {
                                    return (
                                        <Group key={el.id} id={`el-${el.id}`}
                                            x={el.posX} y={el.posY}
                                            draggable={canManage && el.id > 0}
                                            onDragStart={() => handleDragStart(el.id)} onDragEnd={(e) => handleDragEnd(e, el.id)}
                                            onClick={(e) => handleElementClick(e, el.id)}
                                            onTap={(e) => handleElementClick(e, el.id)}>
                                            <KonvaText text={el.label || 'Text'} fill={word}
                                                fontSize={14} fontStyle="bold"
                                                rotation={el.rotation || 0} />
                                            {isSelected && (
                                                <Rect x={-3} y={-3}
                                                    width={((el.label || 'Text').length * 8) + 6}
                                                    height={20}
                                                    stroke={ink.mark} strokeWidth={1.5} opacity={0.5}
                                                    cornerRadius={3} listening={false} />
                                            )}
                                        </Group>
                                    );
                                }

                                // Default: marker-style element (unit, waypoint, ship, icon)
                                const symbol = ELEMENT_SYMBOLS[el.elementType] || '\u2605';
                                return (
                                    <Group key={el.id} id={`el-${el.id}`}
                                        x={el.posX} y={el.posY}
                                        draggable={canManage && el.id > 0}
                                        onDragStart={() => handleDragStart(el.id)} onDragEnd={(e) => handleDragEnd(e, el.id)}
                                        onClick={(e) => handleElementClick(e, el.id)}
                                        onTap={(e) => handleElementClick(e, el.id)}>
                                        {/* Outer glow */}
                                        <Circle radius={22}
                                            fill={color + '20'}
                                            stroke={color + '80'}
                                            strokeWidth={isSelected ? 3 : 2} />
                                        {/* Symbol: on its own glow (boardInk.ts boardColour 'symbol') */}
                                        <KonvaText text={symbol}
                                            fontSize={16} fill={boardColour(saved, ground, 'symbol')}
                                            offsetX={8} offsetY={8}
                                            fontStyle="bold" />
                                        {/* Label below */}
                                        {el.label && (
                                            <>
                                                <Rect x={-(Math.max(el.label.length * 5, 20)) / 2} y={26}
                                                    width={Math.max(el.label.length * 5, 20)}
                                                    height={14}
                                                    fill={isSelected ? ink.platePicked : ink.plate}
                                                    cornerRadius={3}
                                                    stroke={isSelected ? ink.mark : undefined}
                                                    strokeWidth={isSelected ? 1 : 0} />
                                                <KonvaText text={el.label}
                                                    fontSize={9} fontStyle="bold" fill={ink.labelInk}
                                                    y={28}
                                                    offsetX={(el.label.length * 4.5) / 2}
                                                    align="center" />
                                            </>
                                        )}
                                        {isSelected && (
                                            <Circle radius={26}
                                                stroke={ink.mark} strokeWidth={2} opacity={0.6}
                                                listening={false} />
                                        )}
                                    </Group>
                                );
                            })}
                        </Layer>

                        {/* Drawing Layer - current freehand stroke + drag-to-create preview */}
                        <Layer listening={false}>
                            {drawingPoints.length >= 4 && (
                                <Line points={drawingPoints}
                                    stroke={toolInk}
                                    strokeWidth={3}
                                    lineCap="round" lineJoin="round"
                                    tension={0.5}
                                    opacity={0.8} />
                            )}
                            {drawPreview && activeTool === 'zone' && (
                                <Rect
                                    x={drawPreview.x}
                                    y={drawPreview.y}
                                    width={Math.abs(drawPreview.w)}
                                    height={Math.abs(drawPreview.h)}
                                    stroke={toolInk}
                                    strokeWidth={2}
                                    dash={[8, 4]}
                                    fill={toolInk + '10'}
                                    cornerRadius={8}
                                    opacity={0.8} />
                            )}
                            {drawPreview && activeTool === 'line' && drawStart && (
                                <Line
                                    points={[drawStart.x, drawStart.y, drawStart.x + drawPreview.w, drawStart.y + drawPreview.h]}
                                    stroke={toolInk}
                                    strokeWidth={2}
                                    dash={[8, 4]}
                                    lineCap="round"
                                    opacity={0.8} />
                            )}
                            {rubberRect && (rubberRect.w > 0 || rubberRect.h > 0) && (
                                <Rect
                                    x={rubberRect.x}
                                    y={rubberRect.y}
                                    width={rubberRect.w}
                                    height={rubberRect.h}
                                    stroke={ink.mark}
                                    strokeWidth={1.5 / zoom}
                                    dash={[4, 4]}
                                    fill={ink.markWash}
                                />
                            )}
                        </Layer>

                        {/* Transformer Layer */}
                        <Layer>
                            <Transformer ref={transformerRef}
                                rotateEnabled={false}
                                enabledAnchors={[]}
                                borderStroke={ink.mark}
                                borderStrokeWidth={2}
                                borderDash={[4, 4]} />
                        </Layer>
                    </Stage>

                    {/* Empty state */}
                    {elements.length === 0 && !activeTool && (
                        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                            <div className="text-center">
                                <i className="fa-solid fa-map text-3xl mb-3 text-faint" aria-hidden="true"></i>
                                <p className="text-[13px] font-semibold text-mute" data-testid="board-empty">Nothing on the board yet.</p>
                                {canManage && <p className="mt-1 text-[12px] text-dim">Pick a tool, then click to place.</p>}
                            </div>
                        </div>
                    )}

                    <div className="absolute bottom-3 right-3 bg-chrome/90 border border-line rounded-lg backdrop-blur-xs p-1 flex flex-col gap-1 z-10">
                        <button type="button" onClick={() => setZoom(z => Math.min(z * 1.2, 3.0))} className={ZOOM_BUTTON} aria-label="Zoom in" title="Zoom in">
                            <i className="fa-solid fa-plus" aria-hidden="true"></i>
                        </button>
                        <button type="button" onClick={() => setZoom(z => Math.max(z * 0.8, 0.2))} className={ZOOM_BUTTON} aria-label="Zoom out" title="Zoom out">
                            <i className="fa-solid fa-minus" aria-hidden="true"></i>
                        </button>
                        <span className="border-t border-line my-0.5" aria-hidden="true"></span>
                        <button type="button" onClick={() => { setStagePos({ x: 0, y: 0 }); setZoom(1.0); }} className={ZOOM_BUTTON} aria-label="Reset the view" title="Reset the view">
                            <i className="fa-solid fa-crosshairs" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>

                {/* The selected mark's card: beside the canvas on a wide board, over its right edge on a narrow one. Who
                    may not draw reads it; the inputs are only for who may. */}
                {selectedElement && (
                    <aside aria-label="The selected mark" data-testid="board-card"
                        className="absolute inset-y-0 right-0 z-20 w-56 max-w-[85%] shadow-[-12px_0_24px_-12px_rgb(0_0_0/calc(0.6*var(--sf-drop-scale)))] @min-[40rem]:static @min-[40rem]:shadow-none shrink-0 bg-chrome border-l border-line overflow-y-auto motion-safe:animate-slide-in-right">
                        <div className="p-3 border-b border-line-2 flex items-center justify-between">
                            <p className="font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-accent" data-testid="board-card-title">The mark</p>
                            <button type="button" onClick={() => selectElement(null)} aria-label="Close the card" className="size-6 grid place-items-center rounded-md text-dim hover:text-ink hover:bg-ghost text-xs"><i className="fa-solid fa-xmark" aria-hidden="true"></i></button>
                        </div>
                        <div className="p-3 space-y-3">
                            <div>
                                <p className={CARD_LABEL}>Kind</p>
                                <div className="flex items-center gap-2 text-[12.5px] text-ink-2">
                                    <i className={`${ELEMENT_ICONS[selectedElement.elementType]?.icon}`} data-testid="board-card-kind-icon" style={{ color: boardColour(savedOrFallbackColour(selectedElement), ground) }} aria-hidden="true"></i>
                                    <span className="capitalize font-semibold">{selectedElement.elementType}</span>
                                </div>
                            </div>
                            {canManage ? (
                                <>
                                    <div>
                                        <label htmlFor={`mark-label-${selectedElement.id}`} className={CARD_LABEL}>Label</label>
                                        <input id={`mark-label-${selectedElement.id}`} type="text" value={editLabel} onChange={e => setEditLabel(e.target.value)}
                                            onBlur={() => { if (editLabel !== (selectedElement.label || '')) handleUpdateElement(selectedElement.id, { label: editLabel }); }}
                                            onKeyDown={e => { if (e.key === 'Enter') handleUpdateElement(selectedElement.id, { label: editLabel }); }}
                                            className="w-full bg-well border border-line text-ink text-[13px] rounded-lg px-3 py-2 outline-hidden focus:border-accent-line focus:ring-1 focus:ring-accent-line motion-safe:transition-colors" />
                                    </div>
                                    <div>
                                        <label htmlFor={`mark-colour-${selectedElement.id}`} className={CARD_LABEL}>Colour</label>
                                        <div className="flex items-center gap-2">
                                            <input id={`mark-colour-${selectedElement.id}`} type="color" value={editColor} onChange={e => setEditColor(e.target.value)}
                                                onBlur={() => { if (editColor !== (selectedElement.color || '')) handleUpdateElement(selectedElement.id, { color: editColor }); }}
                                                className="size-8 rounded-sm cursor-pointer bg-transparent border border-line p-0.5" />
                                            <span className="text-[10px] font-mono text-dim">{editColor}</span>
                                        </div>
                                    </div>
                                </>
                            ) : (
                                <div>
                                    <p className={CARD_LABEL}>Label</p>
                                    <p className="text-[13px] text-ink break-words" data-testid="board-card-label">{selectedElement.label || 'No label'}</p>
                                </div>
                            )}
                            <div>
                                <p className={CARD_LABEL}>Where</p>
                                <p className="text-[10.5px] font-mono tabular-nums text-dim">
                                    X {Math.round(selectedElement.posX)} · Y {Math.round(selectedElement.posY)}
                                </p>
                            </div>
                            {savingEdit && <p className="text-[11px] text-dim"><i className="fa-solid fa-spinner motion-safe:animate-spin mr-1" aria-hidden="true"></i>Saving…</p>}
                            {canManage && (
                                <div className="pt-2 border-t border-line-2">
                                    <button type="button" onClick={() => handleDeleteElement(selectedElement.id)}
                                        className="w-full flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-risk/8 text-risk border border-risk/25 text-[12px] font-semibold hover:bg-risk/15 motion-safe:transition-colors">
                                        <i className="fa-solid fa-trash text-[11px]" aria-hidden="true"></i> Delete the mark
                                    </button>
                                </div>
                            )}
                        </div>
                    </aside>
                )}
            </div>
        </div>
    );
};

export default TacticalBoard;
