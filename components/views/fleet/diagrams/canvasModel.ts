import { CAPABILITY_WORDS, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { CLAIM_WORDS } from '../../../../lib/fleet/claim';
import { CONDITION_WORDS } from '../../../../lib/fleet/condition';
import { SIZE_WORDS, type HullSize } from '../../../../lib/fleet/sizes';
import {
    GRID_CELLS, UNACHIEVABLE_WORDS, areaInside, areasOverlap, footprintOf, isCell,
    type Area, type DiagramElementView, type DiagramNodeView, type DiagramTileView,
} from '../../../../lib/fleet/diagrams';
import type { DiagramTone } from '../../../shared/ui/surface/DiagramGrid';

/**
 * The canvas's pure part (Fleet 1m); what each tile and group says, where things are, and the cell a key or a drop names.
 * Every write it leads to is the server's to accept; nothing here decides a refusal.
 */
type HullTile = Extract<DiagramTileView, { kind: 'hull' }>;

/** A slot's footprint as THIS reader may draw it: a ship kept private is one cell, never its size. */
export function nodeArea(n: Pick<DiagramNodeView, 'col' | 'row' | 'tile'>): Area {
    const size = n.tile.kind === 'hull' ? n.tile.hull.size : n.tile.kind === 'empty' ? n.tile.wantSize : null;
    return { col: n.col, row: n.row, ...(size ? footprintOf(size) : { cols: 1, rows: 1 }) };
}

/** What an empty slot wants, in words: "Escort · Small", or the size alone. */
export function wantWords(size: HullSize, capability: CapabilityGroup | null): string {
    return capability ? `${CAPABILITY_WORDS[capability]} · ${SIZE_WORDS[size]}` : SIZE_WORDS[size];
}

/** A ship's name as drawn: its own name, else its model's, else "A ship". */
export const hullName = (t: HullTile): string => t.hull.name?.trim() || t.hull.ship?.name || 'A ship';

/** "RSI Carrack · Large" (the size said in words beside the tile's footprint). */
export function hullModel(t: HullTile): string {
    const model = t.hull.ship ? `${t.hull.ship.manufacturer ? `${t.hull.ship.manufacturer} ` : ''}${t.hull.ship.name}` : 'Model not known';
    return t.hull.size ? `${model} · ${SIZE_WORDS[t.hull.size]}` : model;
}

/** The rung word (the claim): "Org-owned" for the org's own. */
export const rungWord = (t: HullTile): string => (t.hull.orgOwned ? 'Org-owned' : CLAIM_WORDS[t.hull.claimLevel].label);

/** A ship's state: a reason it stops the diagram, else Needs work, else On loan, else Ready. */
export function hullState(t: HullTile): { word: string; tone: DiagramTone } {
    if (t.reasons.length > 0) return { word: UNACHIEVABLE_WORDS[t.reasons[0]], tone: 'risk' };
    if (t.hull.condition === 'needs_work') return { word: CONDITION_WORDS.needs_work, tone: 'warn' };
    if (t.hull.condition !== 'flyable') return { word: CONDITION_WORDS[t.hull.condition], tone: 'risk' };
    if (t.hull.lentOut) return { word: 'On loan', tone: 'info' };
    return { word: 'Ready', tone: 'ok' };
}

/** The crew on the ship for its operation (only with the operation), against its model's crew where the catalogue says. */
export function crewOf(t: HullTile): { have: number; of: number | null } | null {
    if (!t.crew) return null;
    const max = t.hull.ship?.crewMax;
    return { have: t.crew.memberIds.length + t.crew.guests, of: typeof max === 'number' && max > 0 ? max : null };
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/**
 * A group's count (1m): its crew against its ships' crew where every ship's crew can be said ("6 of 8 crew"); otherwise
 * its ships against its slots ("0 of 2 hulls"), a ship kept private counted as a ship and never described.
 */
export function elementLine(nodes: readonly DiagramNodeView[]): { text: string; short: boolean } {
    const hulls = nodes.filter((n): n is DiagramNodeView & { tile: HullTile } => n.tile.kind === 'hull');
    const withheld = nodes.filter((n) => n.tile.kind === 'withheld').length;
    const crews = hulls.map((n) => crewOf(n.tile));
    if (hulls.length > 0 && withheld === 0 && crews.every((c) => c !== null && c.of !== null)) {
        const have = crews.reduce((s, c) => s + (c?.have ?? 0), 0);
        const of = crews.reduce((s, c) => s + (c?.of ?? 0), 0);
        return { text: `${have.toLocaleString('en-GB')} of ${of.toLocaleString('en-GB')} crew`, short: have < of };
    }
    const filled = hulls.length + withheld;
    return { text: `${filled.toLocaleString('en-GB')} of ${plural(nodes.length, 'hull', 'hulls')}`, short: filled < nodes.length };
}

/** The cells to draw: the layout's extent and one spare each way (a move to the edge has somewhere to land), at least 6 by 3. */
export function extentOf(elements: readonly Area[], nodes: readonly DiagramNodeView[]): { cols: number; rows: number } {
    let cols = 0; let rows = 0;
    for (const a of [...elements, ...nodes.map(nodeArea)]) { cols = Math.max(cols, a.col + a.cols); rows = Math.max(rows, a.row + a.rows); }
    return { cols: Math.min(GRID_CELLS, Math.max(6, cols + 1)), rows: Math.min(GRID_CELLS, Math.max(3, rows + 1)) };
}

/** The four arrow keys, a cell each way. */
export const ARROW_STEP: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
});

/** The cell a step leads to, or null off the grid (nothing is sent for it). */
export function stepped(at: { col: number; row: number }, key: string): { col: number; row: number } | null {
    const d = ARROW_STEP[key];
    if (!d) return null;
    const next = { col: at.col + d[0], row: at.row + d[1] };
    return isCell(next.col, next.row) ? next : null;
}

/**
 * Would a footprint at its cell stand on the grid, inside `element` (when it is in one), over no other slot (`except`
 * excepted)? The server's own fit (assertTileFits) on what this reader sees: a ship kept private is one cell here and there
 * (its size never told), so the two agree.
 */
export function fitsAt(area: Area, element: Area | null, nodes: readonly DiagramNodeView[], except: string | null): boolean {
    if (!isCell(area.col, area.row) || area.col + area.cols > GRID_CELLS || area.row + area.rows > GRID_CELLS) return false;
    if (element && !areaInside(area, element)) return false;
    return !nodes.some((n) => n.id !== except && areasOverlap(nodeArea(n), area));
}

/**
 * Where an arrow key (or the inspector's Move button) takes a slot: the next cell that way where it fits inside its group
 * (or anywhere on the grid, a slot in no group), so a slot gets past a neighbour without a drag. With none that way, the
 * one-cell step, and the server answers it in its words; null off the grid (nothing is sent).
 */
export function steppedFree(n: DiagramNodeView, key: string, element: Area | null, nodes: readonly DiagramNodeView[]): { col: number; row: number } | null {
    const d = ARROW_STEP[key];
    if (!d) return null;
    const { cols, rows } = nodeArea(n);
    for (let k = 1; k < GRID_CELLS; k++) {
        const cand = { col: n.col + d[0] * k, row: n.row + d[1] * k, cols, rows };
        if (!isCell(cand.col, cand.row) || (element && !areaInside(cand, element))) break;
        if (fitsAt(cand, element, nodes, n.id)) return { col: cand.col, row: cand.row };
    }
    return stepped(n, key);
}

/** The first cell inside `area` where a slot of `size` covers no other slot, top left first; null when none. */
export function freeCellIn(area: Area, size: HullSize, nodes: readonly DiagramNodeView[], except: string | null = null): { col: number; row: number } | null {
    const fp = footprintOf(size);
    const others = nodes.filter((n) => n.id !== except).map(nodeArea);
    for (let row = area.row; row + fp.rows <= area.row + area.rows; row++) {
        for (let col = area.col; col + fp.cols <= area.col + area.cols; col++) {
            const cand = { col, row, ...fp };
            if (areaInside(cand, area) && !others.some((o) => areasOverlap(o, cand))) return { col, row };
        }
    }
    return null;
}

/** A new group's area: under everything drawn, 8 by 2 at the left edge. */
export function newGroupArea(elements: readonly Area[], nodes: readonly DiagramNodeView[]): Area {
    let bottom = -1;
    for (const a of [...elements, ...nodes.map(nodeArea)]) bottom = Math.max(bottom, a.row + a.rows);
    return { col: 0, row: bottom < 0 ? 0 : bottom + 1, cols: 8, rows: 2 };
}

/**
 * The cell under a point on the wall (a drop), from the wall's top left and the cell size it is drawn at (`--dg-cw`,
 * `--dg-rh`): the wall may be wider than its cells (it fills its card), so never its box divided by the cells. Null outside
 * the wall or the grid, or with no cell size to go by.
 */
export function cellAt(x: number, y: number, box: { left: number; top: number; width: number; height: number }, cell: { w: number; h: number } | null): { col: number; row: number } | null {
    if (!cell || !(cell.w > 0) || !(cell.h > 0)) return null;
    const dx = x - box.left; const dy = y - box.top;
    if (dx < 0 || dy < 0 || dx >= box.width || dy >= box.height) return null;
    const col = Math.floor(dx / cell.w);
    const row = Math.floor(dy / cell.h);
    return isCell(col, row) ? { col, row } : null;
}

/** The cell size a wall is drawn at, from its computed `--dg-cw` and `--dg-rh` (px); null when they cannot be read. */
export function wallCell(wall: Element): { w: number; h: number } | null {
    const css = getComputedStyle(wall);
    const w = parseFloat(css.getPropertyValue('--dg-cw'));
    const h = parseFloat(css.getPropertyValue('--dg-rh'));
    return Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0 ? { w, h } : null;
}

/** The group whose area holds a cell (the first in sort order), or null: where a drop lands. */
export function groupAt(cell: { col: number; row: number }, elements: readonly DiagramElementView[]): DiagramElementView | null {
    return [...elements].sort((a, b) => a.sortOrder - b.sortOrder).find((e) => areaInside({ ...cell, cols: 1, rows: 1 }, e)) ?? null;
}

/** Sort order: the groups by theirs, then their slots by theirs; loose slots last. */
export function inOrder(elements: readonly DiagramElementView[], nodes: readonly DiagramNodeView[]) {
    const bySort = <T extends { sortOrder: number; id: string }>(a: T, b: T) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);
    const groups = [...elements].sort(bySort).map((e) => ({ element: e, nodes: nodes.filter((n) => n.elementId === e.id).sort(bySort) }));
    const known = new Set(elements.map((e) => e.id));
    const loose = nodes.filter((n) => n.elementId === null || !known.has(n.elementId)).sort(bySort);
    return { groups, loose };
}

/** Book all's per-ship result in words: "Booked", "Asked of its owner", or the writer's own refusal. */
export function bookResultWords(r: { outcome: string; words?: string }): string {
    if (r.outcome === 'booked') return 'Booked';
    if (r.outcome === 'asked') return 'Asked of its owner';
    return r.words && r.words.trim() ? r.words : 'This ship could not be booked.';
}

/** Book all's answer, checked: per-ship results and the withheld count; null when the shape is not that. */
export function landBookAll(raw: unknown): { results: Array<{ nodeId: string; outcome: 'booked' | 'asked' | 'refused'; words?: string }>; withheld: number } | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as { results?: unknown; withheld?: unknown };
    if (!Array.isArray(r.results) || typeof r.withheld !== 'number' || !Number.isInteger(r.withheld) || r.withheld < 0) return null;
    const ok = r.results.every((x) => !!x && typeof x === 'object' && typeof (x as { nodeId?: unknown }).nodeId === 'string'
        && ['booked', 'asked', 'refused'].includes((x as { outcome?: unknown }).outcome as string));
    return ok ? (raw as ReturnType<typeof landBookAll>) : null;
}

/** "Book all 4 ships": the ships this reader sees on it. */
export const bookAllLabel = (n: number): string => (n === 1 ? 'Book the ship' : `Book all ${n.toLocaleString('en-GB')} ships`);

/** The relay's detail (the ids alone): this diagram's signal, or one that names no diagram (a hull, a group, a berth). */
export const hearsDiagram = (diagramId: string) => (detail: unknown): boolean => {
    const id = detail && typeof detail === 'object' ? (detail as { diagramId?: unknown }).diagramId : undefined;
    return typeof id !== 'string' || id === diagramId.toLowerCase();
};
