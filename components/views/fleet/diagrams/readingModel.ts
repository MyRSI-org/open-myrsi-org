import type { FleetHull } from '../../../../types';
import { footprintOf, isDiagramReading, type BerthMapView, type DiagramNodeView, type DiagramReadingAs, type DiagramReadingView, type DiagramTileView } from '../../../../lib/fleet/diagrams';
import type { DiagramArea, DiagramTone } from '../../../shared/ui/surface/DiagramGrid';
import { crewOf, hullModel, hullName, hullState, nodeArea, rungWord, wantWords } from './canvasModel';
import { landDiagram } from './diagramModel';

/**
 * What the readings accept from their reads (`fleet_diagram_reading`, `fleet_berth_diagram`) and the words they draw. A
 * body that is not the shape is refused whole (null: "Couldn't read"), never patched.
 */
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

const isPlace = (p: unknown): boolean => obj(p) && typeof p.key === 'string' && (p.kind === 'group' || p.kind === 'berth') && typeof p.id === 'number'
    && typeof p.name === 'string' && ids(p.nodeIds) && (p.parentKey === null || typeof p.parentKey === 'string')
    && (p.hollow === null || typeof p.hollow === 'boolean') && (p.commanderId === null || typeof p.commanderId === 'number');

/** `fleet_diagram_reading`: the diagram (landDiagram's shape) and its places block, ok or unavailable. */
export function landReading(raw: unknown): DiagramReadingView | null {
    if (!obj(raw) || (raw.as !== 'command' && raw.as !== 'berth') || !landDiagram(raw.diagram)) return null;
    if (!obj(raw.places) || typeof raw.places.status !== 'string') return null;
    const p = raw.places;
    if (p.status === 'ok' && (!Array.isArray(p.rows) || !p.rows.every(isPlace) || !ids(p.outside) || !count(p.withheld))) return null;
    return raw as unknown as DiagramReadingView;
}

/** `fleet_berth_diagram`: the site and its berths block. */
export function landBerthMap(raw: unknown): BerthMapView | null {
    if (!obj(raw) || !obj(raw.site) || typeof raw.site.id !== 'number' || typeof raw.site.name !== 'string') return null;
    if (!obj(raw.berths) || typeof raw.berths.status !== 'string') return null;
    const b = raw.berths;
    if (b.status === 'ok' && (!Array.isArray(b.rows) || !b.rows.every((r) => obj(r) && typeof r.id === 'number' && typeof r.name === 'string' && Array.isArray(r.hulls)))) return null;
    return raw as unknown as BerthMapView;
}

/** The reading the address names (formation when it names none it may draw: a template has no other reading). */
export const readingOf = (as: unknown, isTemplate: boolean): DiagramReadingAs => (!isTemplate && isDiagramReading(as) ? as : 'formation');

/** A tile's face as the kit DiagramTile draws it (the canvas's own words). */
export type TileFace =
    | { kind: 'hull'; name: string; model: string; rung: string; state: { word: string; tone: DiagramTone }; crew?: { have: number; of: number | null } | null }
    | { kind: 'empty'; want: string; hint?: string }
    | { kind: 'withheld' };

export function faceOf(tile: DiagramTileView, hint?: string): TileFace {
    if (tile.kind === 'hull') return { kind: 'hull', name: hullName(tile), model: hullModel(tile), rung: rungWord(tile), state: hullState(tile), crew: crewOf(tile) };
    if (tile.kind === 'empty') return { kind: 'empty', want: wantWords(tile.wantSize, tile.wantCapability), ...(hint ? { hint } : {}) };
    return { kind: 'withheld' };
}

/** A live hull (the chain, a berth map) as a tile: no operation, so no window's reason and no crew. */
export const liveTile = (hull: FleetHull): DiagramTileView => ({ kind: 'hull', hull, reasons: [] });

/** A tile's footprint in a reading (a ship kept private, or one of no known size, is one cell). */
export const readingArea = (n: Pick<DiagramNodeView, 'tile'>): DiagramArea => {
    if (n.tile.kind === 'hull' && n.tile.hull.size) return { col: 0, row: 0, ...footprintOf(n.tile.hull.size) };
    return { ...nodeArea({ col: 0, row: 0, tile: n.tile }) };
};

/** The view-transition name a slot keeps across the readings (its id), so the same tile flies to its new place. */
export const flyName = (nodeId: string): string => `dt-${nodeId.toLowerCase().replace(/[^a-z0-9-]/g, '')}`;

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** A place's line: "3 hulls · 2 empty slots", or "No hulls". */
export function placeLine(tiles: readonly DiagramTileView[]): string {
    const ships = tiles.filter((t) => t.kind === 'hull').length;
    const slots = tiles.filter((t) => t.kind === 'empty').length;
    const parts = [ships > 0 ? plural(ships, 'hull', 'hulls') : null, slots > 0 ? plural(slots, 'empty slot', 'empty slots') : null].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : 'No hulls';
}

/**
 * Each place's line over what is under it: a place with places under it counts them and every tile in its subtree
 * ("3 groups · 9 hulls · 2 empty slots"), never its own tiles alone (a wing's ships sit in its squadrons); a place with
 * none under it says its own (placeLine). The kept-private count is the subtree's too.
 */
export function subtreeLines(places: readonly ReadingPlace[]): Map<string, { line: string; withheld: number }> {
    const under = new Map<string, ReadingPlace[]>();
    for (const p of places) if (p.parentKey !== null) under.set(p.parentKey, [...(under.get(p.parentKey) ?? []), p]);
    const out = new Map<string, { line: string; withheld: number }>();
    for (const p of places) {
        const tiles: DiagramTileView[] = [];
        let below = 0; let withheld = 0;
        const seen = new Set<string>();
        const walk = (q: ReadingPlace, top: boolean) => {
            if (seen.has(q.key)) return;
            seen.add(q.key);
            if (!top) below += 1;
            tiles.push(...q.tiles.map((t) => t.tile));
            withheld += q.withheld ?? 0;
            for (const c of under.get(q.key) ?? []) walk(c, false);
        };
        walk(p, true);
        const own = placeLine(tiles);
        const line = below === 0 ? own
            : `${plural(below, p.kind === 'berth' ? 'berth' : 'group', p.kind === 'berth' ? 'berths' : 'groups')} · ${own === 'No hulls' ? 'no hulls' : own}`;
        out.set(p.key, { line, withheld });
    }
    return out;
}

/** "Not in this structure · 6 hulls" (what a reading or the live chain places nowhere). */
export const outsideWords = (n: number, noun: 'hull' | 'slot' = 'slot'): string =>
    `Not in this structure · ${plural(n, noun === 'hull' ? 'hull' : 'slot', noun === 'hull' ? 'hulls' : 'slots')}`;

/** "1 kept private" (counted, never placed). */
export const keptPrivateWords = (n: number): string => `${n.toLocaleString('en-GB')} kept private`;

/** Each place's depth in the chain (a parent before its children: the read's order). */
export function depthsOf(rows: ReadonlyArray<{ key: string; parentKey: string | null }>): Map<string, number> {
    const out = new Map<string, number>();
    for (const r of rows) out.set(r.key, r.parentKey !== null && out.has(r.parentKey) ? (out.get(r.parentKey) ?? 0) + 1 : 0);
    return out;
}

/** The live chain's groups in the chain's order (each parent before its children, siblings by their order). */
export function chainOrder<G extends { id: number; parentId: number | null; sortOrder: number }>(groups: readonly G[]): G[] {
    const byId = new Map(groups.map((g) => [g.id, g] as const));
    const bySort = (a: G, b: G) => a.sortOrder - b.sortOrder || a.id - b.id;
    const out: G[] = [];
    const seen = new Set<number>();
    const visit = (g: G) => {
        if (seen.has(g.id)) return;
        seen.add(g.id);
        out.push(g);
        for (const c of groups.filter((x) => x.parentId === g.id).sort(bySort)) visit(c);
    };
    for (const g of groups.filter((x) => x.parentId === null || !byId.has(x.parentId)).sort(bySort)) visit(g);
    // A group reached only through a cycle is still drawn, last.
    for (const g of [...groups].sort(bySort)) visit(g);
    return out;
}

/** What a reading draws: its places (a group or a berth) and their tiles, the slots outside, and the ones kept private. */
export interface ReadingTile { id: string; tile: DiagramTileView; area: DiagramArea; fly?: string }
export interface ReadingPlace {
    key: string;
    parentKey: string | null;
    kind: 'group' | 'berth';
    name: string;
    type: string | null;
    commanderId: number | null;
    site: { name: string; path: string | null } | null;
    hollow: boolean | null;
    tiles: ReadingTile[];
    /** Placements on it the reader may not see (the live chain's withheld rule), counted. */
    withheld?: number;
}

/** A stored diagram's reading (fleet_diagram_reading) as places and tiles: the same slots, re-laid. */
export function readingPlaces(view: DiagramReadingView): { places: ReadingPlace[]; outside: ReadingTile[]; withheld: number } | null {
    if (view.places.status !== 'ok' || view.diagram.layout.status !== 'ok') return null;
    const nodes = new Map(view.diagram.layout.nodes.map((n) => [n.id, n] as const));
    const tile = (id: string): ReadingTile[] => {
        const n = nodes.get(id);
        return n ? [{ id: n.id, tile: n.tile, area: readingArea(n), fly: flyName(n.id) }] : [];
    };
    return {
        places: view.places.rows.map((p) => ({
            key: p.key, parentKey: p.parentKey, kind: p.kind, name: p.name, type: p.type, commanderId: p.commanderId, site: p.site, hollow: p.hollow,
            tiles: p.nodeIds.flatMap(tile),
        })),
        outside: view.places.outside.flatMap(tile),
        withheld: view.places.withheld,
    };
}
