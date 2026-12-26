/**
 * A drawn diagram: a formation or a task. Pure.
 *
 * Scaled tiles on a snapping grid: a 48 by 48 grid of cells; an element is a named area of 1 to 24 cells each way,
 * inside the grid; a slot (a node) sits at a cell and covers its size's footprint. The database holds each cell, area
 * and word (039's CHECKs, held here by tests/fleetPacketSchemaParity); the footprint, the caps and a whole layout's fit
 * are checked in code, here, by every writer and by the shipped templates (diagramTemplates.ts).
 */
import { CAPABILITY_GROUPS, type CapabilityGroup } from './capability.js';
import { HULL_SIZES, type HullSize } from './sizes.js';
import type { FleetBlock, FleetHull } from '../../types.js';

/** fleet_diagrams_kind_check. */
export const DIAGRAM_KINDS = ['formation', 'task'] as const;
export type DiagramKind = typeof DIAGRAM_KINDS[number];
export const isDiagramKind = (v: unknown): v is DiagramKind => typeof v === 'string' && (DIAGRAM_KINDS as readonly string[]).includes(v);
export const DIAGRAM_KIND_WORDS: Readonly<Record<DiagramKind, string>> = Object.freeze({ formation: 'Formation', task: 'Task' });

// A slot's want is a CAPABILITY_GROUPS role (or none) and a HULL_SIZES size (fleet_diagram_nodes' two want CHECKs).

// ── The bounds ───────────────────────────────────────────────────────────────────

/** fleet_diagrams_name_check. */
export const DIAGRAM_NAME_MAX = 60;
/** fleet_diagrams_template_key_check: a shipped template's product key. */
export const TEMPLATE_KEY_MAX = 40;
/** fleet_diagram_elements_name_check and _purpose_check (a purpose may be empty). */
export const ELEMENT_NAME_MAX = 40;
export const ELEMENT_PURPOSE_MAX = 40;
/** The grid: cells 0 to 47 each way (the _cell_checks); an element 1 to 24 cells each way (_area_check), inside it. */
export const GRID_CELLS = 48;
export const ELEMENT_SPAN_MIN = 1;
export const ELEMENT_SPAN_MAX = 24;

/** The caps: diagrams an org, elements and tiles (hulls and slots) a diagram. */
export const DIAGRAMS_PER_ORG_MAX = 200;
export const ELEMENTS_PER_DIAGRAM_MAX = 24;
export const TILES_PER_DIAGRAM_MAX = 120;

function lineOf(v: unknown, min: number, max: number): string | null {
    if (typeof v !== 'string' || /[\r\n]/.test(v)) return null;
    const s = v.trim();
    const n = Array.from(s).length;
    // eslint-disable-next-line no-control-regex
    if (n < min || n > max || /[\u0000-\u001f\u007f]/.test(s)) return null;
    return s;
}

/** A diagram's name, 1 to 60. */
export const diagramNameOf = (v: unknown): string | null => lineOf(v, 1, DIAGRAM_NAME_MAX);
/** An element's name, 1 to 40. */
export const elementNameOf = (v: unknown): string | null => lineOf(v, 1, ELEMENT_NAME_MAX);
/** An element's purpose, 0 to 40 (absent is empty). */
export const elementPurposeOf = (v: unknown): string | null => (v === undefined || v === null ? '' : lineOf(v, 0, ELEMENT_PURPOSE_MAX));

// ── Cells, areas and footprints ──────────────────────────────────────────────────

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** A cell on the grid (the _cell_checks). */
export const isCell = (col: unknown, row: unknown): boolean =>
    isInt(col) && isInt(row) && col >= 0 && col < GRID_CELLS && row >= 0 && row < GRID_CELLS;

export interface Area { col: number; row: number; cols: number; rows: number }

/**
 * An element's area against 039's three CHECKs: null when it is a cell (_cell_check), 1 to 24 each way (_area_check)
 * and inside the grid (_inside_check); else the first it breaks.
 */
export function elementAreaProblem(a: Area): 'cell' | 'area' | 'outside' | null {
    if (!isCell(a.col, a.row)) return 'cell';
    if (!isInt(a.cols) || !isInt(a.rows) || a.cols < ELEMENT_SPAN_MIN || a.cols > ELEMENT_SPAN_MAX
        || a.rows < ELEMENT_SPAN_MIN || a.rows > ELEMENT_SPAN_MAX) return 'area';
    if (a.col + a.cols > GRID_CELLS || a.row + a.rows > GRID_CELLS) return 'outside';
    return null;
}

/**
 * The cells a tile of a size covers, wide by high, from its anchor cell (scaled from the catalogue's size class, wider
 * than tall as ScaleTile draws it).
 */
const FOOTPRINTS: Readonly<Record<HullSize, { cols: number; rows: number }>> = Object.freeze({
    vehicle: { cols: 1, rows: 1 },
    snub: { cols: 1, rows: 1 },
    small: { cols: 1, rows: 1 },
    medium: { cols: 2, rows: 1 },
    large: { cols: 3, rows: 2 },
    capital: { cols: 4, rows: 2 },
});

export const footprintOf = (size: HullSize): { cols: number; rows: number } => FOOTPRINTS[size];

/** A tile's whole footprint, from its anchor cell. */
export const tileArea = (t: { col: number; row: number; size: HullSize }): Area => ({ col: t.col, row: t.row, ...footprintOf(t.size) });

/** A tile whose anchor is a cell and whose footprint stays inside the grid. */
export const tileFitsGrid = (t: { col: number; row: number; size: HullSize }): boolean =>
    isCell(t.col, t.row) && t.col + footprintOf(t.size).cols <= GRID_CELLS && t.row + footprintOf(t.size).rows <= GRID_CELLS;

/** Do two areas share a cell? */
export const areasOverlap = (a: Area, b: Area): boolean =>
    a.col < b.col + b.cols && b.col < a.col + a.cols && a.row < b.row + b.rows && b.row < a.row + a.rows;

/** Is `inner` wholly inside `outer`? */
export const areaInside = (inner: Area, outer: Area): boolean =>
    inner.col >= outer.col && inner.row >= outer.row
    && inner.col + inner.cols <= outer.col + outer.cols && inner.row + inner.rows <= outer.row + outer.rows;

// ── A whole layout ───────────────────────────────────────────────────────────────

/** A layout to check: its elements' areas, and its tiles (each by its size, in an element or loose). */
export interface DiagramLayout {
    elements: ReadonlyArray<Area & { key: string; name: string; purpose: string }>;
    tiles: ReadonlyArray<{ col: number; row: number; size: HullSize; capability: CapabilityGroup | null; element: string | null }>;
}

/**
 * Everything wrong with a layout, in words for a reviewer (empty when it holds): the caps, each element's area and words,
 * each tile's footprint inside the grid and inside its element, no two tiles on one cell, and every want a known word.
 */
export function diagramLayoutProblems(l: DiagramLayout): string[] {
    const out: string[] = [];
    if (l.elements.length > ELEMENTS_PER_DIAGRAM_MAX) out.push(`more than ${ELEMENTS_PER_DIAGRAM_MAX} elements`);
    if (l.tiles.length > TILES_PER_DIAGRAM_MAX) out.push(`more than ${TILES_PER_DIAGRAM_MAX} tiles`);
    const keys = new Set<string>();
    for (const e of l.elements) {
        if (keys.has(e.key)) out.push(`element ${e.key} twice`);
        keys.add(e.key);
        if (elementNameOf(e.name) !== e.name) out.push(`element ${e.key}: its name`);
        if (elementPurposeOf(e.purpose) !== e.purpose) out.push(`element ${e.key}: its purpose`);
        const p = elementAreaProblem(e);
        if (p) out.push(`element ${e.key}: ${p}`);
    }
    l.tiles.forEach((t, i) => {
        if (!(HULL_SIZES as readonly string[]).includes(t.size)) { out.push(`tile ${i}: its size`); return; }
        if (t.capability !== null && !(CAPABILITY_GROUPS as readonly string[]).includes(t.capability)) out.push(`tile ${i}: its role`);
        if (!tileFitsGrid(t)) out.push(`tile ${i}: off the grid`);
        if (t.element !== null) {
            const e = l.elements.find((x) => x.key === t.element);
            if (!e) out.push(`tile ${i}: no element ${t.element}`);
            else if (!areaInside(tileArea(t), e)) out.push(`tile ${i}: outside ${t.element}`);
        }
        l.tiles.forEach((u, j) => {
            if (j > i && (HULL_SIZES as readonly string[]).includes(u.size) && areasOverlap(tileArea(t), tileArea(u))) out.push(`tiles ${i} and ${j} overlap`);
        });
    });
    return out;
}

// ── Presence (the wiki's model: a beat every 30 s, a claim live for 90 s) ─────────────────────────────────────────

/** The client beats this often while a diagram's editor is open and visible. */
export const DIAGRAM_PRESENCE_BEAT_MS = 30_000;
/** A claim older than this is not an editor any more. */
export const DIAGRAM_PRESENCE_WINDOW_MS = 90_000;
/** The clock's half 7 deletes claims older than this. */
export const DIAGRAM_PRESENCE_PRUNE_MS = 86_400_000;

// ── Achievable and hollow ──────────────────────────────────────────────────────────

/**
 * Why a ship on a diagram stops it being achievable: in repair, destroyed, retired, on loan over the operation's
 * time, or booked elsewhere then. A ship needing work and an empty slot never count.
 */
export const UNACHIEVABLE_REASONS = ['in_repair', 'destroyed', 'retired', 'on_loan', 'booked_elsewhere'] as const;
export type UnachievableReason = typeof UNACHIEVABLE_REASONS[number];
export const UNACHIEVABLE_WORDS: Readonly<Record<UnachievableReason, string>> = Object.freeze({
    in_repair: 'In repair',
    destroyed: 'Destroyed',
    retired: 'Retired',
    on_loan: 'On loan then',
    booked_elsewhere: 'Booked elsewhere then',
});

/** The operations whose diagrams the clock assesses: starting within this many days. */
export const DIAGRAM_NOTICE_HORIZON_DAYS = 7;
/** A diagram is told at most once in this long. */
export const DIAGRAM_NOTICE_EVERY_MS = 86_400_000;

/** Its own facts, and (only where the window is known) the window's. */
export interface NodeHullFacts {
    condition: 'flyable' | 'needs_work' | 'in_repair' | 'destroyed';
    retired: boolean;
    /** Out on a loan that covers any of the operation's window (null: the window is not known to this reader). */
    onLoanThen: boolean | null;
    /** Held by another booking (not this operation's, not a loan's hold) across any of the window (null: not known). */
    bookedElsewhereThen: boolean | null;
}

/** The reasons a ship stops a diagram being achievable, in UNACHIEVABLE_REASONS order (empty when it does not). */
export function nodeUnachievableReasons(f: NodeHullFacts): UnachievableReason[] {
    const out: UnachievableReason[] = [];
    if (f.condition === 'in_repair') out.push('in_repair');
    if (f.condition === 'destroyed') out.push('destroyed');
    if (f.retired) out.push('retired');
    if (f.onLoanThen === true) out.push('on_loan');
    if (f.bookedElsewhereThen === true) out.push('booked_elsewhere');
    return out;
}

/**
 * An empty slot (`empty`), a ship with its reasons, or a ship the reader may not see (`withheld`). False when any
 * ship has a reason; true when none has and every ship was judged; null (could not tell) when no visible ship has a
 * reason but a withheld one might (never a confident answer drawn over a tile the reader cannot see).
 */
export function diagramAchievable(tiles: ReadonlyArray<'empty' | 'withheld' | readonly UnachievableReason[]>): boolean | null {
    let unknown = false;
    for (const t of tiles) {
        if (t === 'empty') continue;
        if (t === 'withheld') { unknown = true; continue; }
        if (t.length > 0) return false;
    }
    return unknown ? null : true;
}

/**
 * Reading 21: a group with slots but no flyable ship is hollow. Each tile: an empty slot, a ship (flyable or not, and
 * not retired), or one the reader may not see. False for a group with a flyable ship or no slots at all; true when
 * every tile was judged and none is a flyable ship; null (could not tell) when only a withheld ship might be one.
 */
export function elementHollow(tiles: ReadonlyArray<'empty' | 'withheld' | { flyable: boolean }>): boolean | null {
    if (tiles.length === 0) return false;
    let unknown = false;
    for (const t of tiles) {
        if (t === 'empty') continue;
        if (t === 'withheld') { unknown = true; continue; }
        if (t.flyable) return false;
    }
    return unknown ? null : true;
}

export const tileFlyable = (f: Pick<NodeHullFacts, 'condition' | 'retired'>): boolean => f.condition === 'flyable' && !f.retired;

/** Two half-open windows in epoch ms share an instant. An open end (null) runs for ever. */
export const windowsOverlap = (a: { start: number; end: number | null }, b: { start: number; end: number | null }): boolean =>
    (a.end === null || b.start < a.end) && (b.end === null || a.start < b.end);

// ── The reads' shapes (lib/db/fleetDiagramReads.ts; the browser reads them) ──────────────────────────────────────

/** The attached operation, only where THIS reader's projection admits it in full (else the key is absent). */
export interface DiagramOperationView { id: string; name: string; status: string; scheduledStart: string | null; scheduledEnd: string | null }

/** A tile: an empty slot (its want), a ship as the reader may see it, or a withheld ship (counted, never described). */
export type DiagramTileView =
    | { kind: 'empty'; wantSize: HullSize; wantCapability: CapabilityGroup | null }
    | {
        kind: 'hull';
        hull: FleetHull;
        /** Reading 20's reasons this reader may know (the window's only with the operation). */
        reasons: UnachievableReason[];
        /** The operation's crew on this ship (with the operation only): members by id, an ally's by count (the guest label). */
        crew?: { memberIds: number[]; guests: number };
    }
    | { kind: 'withheld' };

export interface DiagramNodeView { id: string; elementId: string | null; col: number; row: number; sortOrder: number; tile: DiagramTileView }

export interface DiagramElementView {
    id: string; name: string; purpose: string; col: number; row: number; cols: number; rows: number; sortOrder: number;
    group: { id: number; name: string; commanderId: number | null } | null;
    /** Reading 21 (null: could not tell, a withheld ship decides it). */
    hollow: boolean | null;
}

export interface DiagramView {
    id: string; name: string; kind: DiagramKind; isTemplate: boolean; fromTemplate: string | null; updatedAt: string | null;
    layout: FleetBlock<{ elements: DiagramElementView[]; nodes: DiagramNodeView[]; withheld: number }>;
    operation?: DiagramOperationView;
    /** Reading 20, with the operation only (null: could not tell). */
    achievable?: boolean | null;
    /** Who else has it open (fleet:manage readers only). */
    editors?: FleetBlock<{ ids: number[] }>;
}

export interface DiagramCardView {
    id: string; name: string; kind: DiagramKind; isTemplate: boolean; fromTemplate: string | null; updatedAt: string | null;
    /** Ships the reader may see, empty slots, and ships withheld from them (counted, never named). */
    ships: number; slots: number; withheld: number;
    operation?: { id: string; name: string };
}

export interface DiagramLibraryView {
    diagrams: FleetBlock<{ rows: DiagramCardView[]; next: string | null }>;
    /** The product templates (fleet:manage readers only). */
    templates?: Array<{ key: string; name: string; kind: DiagramKind; groups: number; slots: number }>;
    /** The chain of command and the berth maps, read live (page one only). */
    live?: DiagramLiveCards;
}


/** Read it as: the stored layout (Formation), the chain of command, or by berth. Formation is the stored diagram itself. */
export const DIAGRAM_READINGS = ['formation', 'command', 'berth'] as const;
export type DiagramReadingAs = typeof DIAGRAM_READINGS[number];
export const isDiagramReading = (v: unknown): v is DiagramReadingAs => typeof v === 'string' && (DIAGRAM_READINGS as readonly string[]).includes(v);
export const DIAGRAM_READING_WORDS: Readonly<Record<DiagramReadingAs, string>> = Object.freeze({
    formation: 'Formation', command: 'Chain of command', berth: 'By berth',
});

/**
 * One place a reading lays tiles under: a command group of the live chain (its parent, type and commander, and reading
 * 21's hollow over the tiles under it) or a berth (its catalogue site). `nodeIds` are the diagram's slots under it, in
 * their order; a ship kept private is never under anything (it would place it), only counted.
 */
export interface DiagramReadingPlace {
    key: string;
    kind: 'group' | 'berth';
    id: number;
    name: string;
    /** A group's type word (Wing, Squadron, Flight); null on a berth. */
    type: string | null;
    /** A group's parent in the chain (another place's key), or null. */
    parentKey: string | null;
    commanderId: number | null;
    site: { name: string; path: string | null } | null;
    nodeIds: string[];
    /** Reading 21 on a group (null: could not tell, a ship kept private might decide it); null on a berth. */
    hollow: boolean | null;
}

/** `fleet_diagram_reading?id=&as=command|berth`: the same diagram (the same projections), its tiles re-laid. */
export interface DiagramReadingView {
    as: 'command' | 'berth';
    diagram: DiagramView;
    /** The places, parents before children; `outside` the slots in none ("Not in this structure"); `withheld` counted. */
    places: FleetBlock<{ rows: DiagramReadingPlace[]; outside: string[]; withheld: number }>;
}

/** `fleet_berth_diagram?site=`: one catalogue site's berths, each with the hulls on it this reader may see (live). */
export interface BerthMapView {
    site: { id: number; name: string; path: string | null };
    berths: FleetBlock<{ rows: Array<{ id: number; name: string; maxSize: HullSize; capacity: number; storageOnly: boolean; hulls: FleetHull[] }> }>;
}

/** The library's live cards (page one only): the chain of command and a berth map per site, counted from Setup live. */
export interface DiagramLiveCards {
    command: FleetBlock<{ groups: number; hulls: number; withheld: number }>;
    berthMaps: FleetBlock<{ rows: Array<{ siteId: number; name: string; berths: number; hulls: number }> }>;
}
