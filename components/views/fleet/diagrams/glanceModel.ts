import { CAPABILITY_WORDS, type CapabilityGroup } from '../../../../lib/fleet/capability';
import { HULL_SIZES, SIZE_WORDS, type HullSize } from '../../../../lib/fleet/sizes';
import { UNACHIEVABLE_WORDS, type DiagramTileView, type DiagramView } from '../../../../lib/fleet/diagrams';
import { CONDITION_WORDS } from '../../../../lib/fleet/condition';
import { hullName } from './canvasModel';
import type { ReadingPlace } from './readingModel';

/**
 * v16 Fleet at a glance — the structure tree's pure part: the same reads the tiles draw (`fleet_diagram`,
 * `fleet_diagram_reading`, `fleet_command_diagram`), counted in the browser, no new read and no act. Each group is a node
 * with its subtree's counts; its own hulls aggregate by MODEL ("Cutlass Red ×3", opening to the named hulls); its empty
 * slots by size and role. A ship kept private is counted where its tile stands and never described: no model, size, role
 * or state of it reaches a count.
 *
 * Depth and size (the owner's note): groups at chain depth GLANCE_OPEN_DEPTH and below start closed, so does any node with
 * more than GLANCE_WIDE rows, and the first draw opens groups only while the rows they add fit GLANCE_FIRST_ROWS; an open
 * node draws GLANCE_PAGE rows at a time, and each press of Expand all opens only what GLANCE_EXPAND_ROWS holds. A fleet of thousands draws a
 * few hundred elements, never all of them.
 */
export const GLANCE_OPEN_DEPTH = 2;
export const GLANCE_WIDE = 12;
export const GLANCE_PAGE = 12;
export const GLANCE_FIRST_ROWS = 12;
/** The rows one press of Expand all may add (the next press adds the next). */
export const GLANCE_EXPAND_ROWS = 60;

export type GlanceState = 'ready' | 'needs_work' | 'repair' | 'loan' | 'down';
/** Worst first: the order a group's note picks from and the bar lays out from the right. */
export const GLANCE_STATES: readonly GlanceState[] = ['ready', 'needs_work', 'repair', 'loan', 'down'];
export const GLANCE_STATE_WORDS: Readonly<Record<GlanceState, string>> = Object.freeze({
    ready: 'Ready', needs_work: 'Needs work', repair: 'In repair', loan: 'On loan', down: 'Unavailable',
});
export const GLANCE_STATE_TONE: Readonly<Record<GlanceState, 'ok' | 'warn' | 'risk' | 'info'>> = Object.freeze({
    ready: 'ok', needs_work: 'warn', repair: 'risk', loan: 'info', down: 'risk',
});

type HullTile = Extract<DiagramTileView, { kind: 'hull' }>;

/**
 * A ship's state on the glance, with the words its row says. A reason the operation cannot have the ship is a blocker in
 * risk, as the tile draws it: "On loan then" included, so it is never filed as the mild On loan, which is a ship only lent
 * out.
 */
export function glanceStateOf(t: HullTile): { state: GlanceState; word: string } {
    const r = t.reasons[0];
    if (r) return { state: r === 'in_repair' ? 'repair' : 'down', word: UNACHIEVABLE_WORDS[r] };
    const c = t.hull.condition;
    if (c === 'needs_work') return { state: 'needs_work', word: CONDITION_WORDS.needs_work };
    if (c === 'in_repair') return { state: 'repair', word: CONDITION_WORDS.in_repair };
    if (c !== 'flyable') return { state: 'down', word: CONDITION_WORDS[c] };
    if (t.hull.lentOut) return { state: 'loan', word: 'On loan' };
    return { state: 'ready', word: 'Ready' };
}

export type GlanceSize = HullSize | 'unknown';

export interface GlanceCounts {
    groups: number;
    hulls: number;
    slots: number;
    withheld: number;
    states: Record<GlanceState, number>;
    sizes: Record<GlanceSize, number>;
    roles: Partial<Record<CapabilityGroup, number>>;
}

export interface GlanceHull { key: string; id: number; name: string; ownerId: number | null; mine: boolean; orgOwned: boolean; state: GlanceState; word: string }

export type GlanceRow =
    | { kind: 'group'; key: string; group: GlanceGroup }
    | { kind: 'model'; key: string; name: string; size: HullSize | null; hulls: GlanceHull[]; states: Record<GlanceState, number> }
    | { kind: 'empty'; key: string; size: HullSize; capability: CapabilityGroup | null; count: number };

export interface GlanceGroup {
    key: string;
    name: string;
    type: string | null;
    /** The commander (null: "No commander set"); undefined: a group that is no command group says nothing of one. */
    commander?: number | null;
    hollow: boolean | null;
    /** 0 for a top group. */
    depth: number;
    rows: GlanceRow[];
    /** The subtree's counts (its own and every group under it). */
    counts: GlanceCounts;
}

export interface GlanceTree {
    rows: GlanceRow[];
    counts: GlanceCounts;
}

/** One place the tree hangs things on: a diagram's group, a reading's place, a live command group. */
export interface GlanceSource {
    key: string;
    parentKey: string | null;
    name: string;
    type: string | null;
    commander?: number | null;
    hollow: boolean | null;
    tiles: readonly DiagramTileView[];
    /** Placements under it this reader may not see beyond its withheld tiles (the live chain's rule): counted. */
    withheld?: number;
}

const zeroStates = (): Record<GlanceState, number> => ({ ready: 0, needs_work: 0, repair: 0, loan: 0, down: 0 });
const zeroSizes = (): Record<GlanceSize, number> => ({ vehicle: 0, snub: 0, small: 0, medium: 0, large: 0, capital: 0, unknown: 0 });
const zeroCounts = (): GlanceCounts => ({ groups: 0, hulls: 0, slots: 0, withheld: 0, states: zeroStates(), sizes: zeroSizes(), roles: {} });

/** What a hull adds to a count: one hull, its state, size and role, however many places it sits in. */
interface HullFact { state: GlanceState; size: GlanceSize; capability: CapabilityGroup }

/** The places' own sums (groups, empty slots, ships kept private: each a place's own, so they add). */
function addPlaceCounts(into: GlanceCounts, from: GlanceCounts): void {
    into.groups += from.groups; into.slots += from.slots; into.withheld += from.withheld;
}

/**
 * The hull figures from the distinct hulls under a node: a hull that sits in two groups of the live chain counts once in the
 * band, the root and any group above both, never once per group.
 */
function setHullCounts(into: GlanceCounts, hulls: ReadonlyMap<number, HullFact>): void {
    into.hulls = hulls.size; into.states = zeroStates(); into.sizes = zeroSizes(); into.roles = {};
    for (const f of hulls.values()) {
        into.states[f.state] += 1;
        into.sizes[f.size] += 1;
        into.roles[f.capability] = (into.roles[f.capability] ?? 0) + 1;
    }
}

const sizeRank = (s: HullSize | null): number => (s === null ? -1 : HULL_SIZES.indexOf(s));

/** A place's own tiles as rows (models by size, largest first, then count, then name; empty slots after) and its own counts. */
function ownRows(key: string, tiles: readonly DiagramTileView[], extraWithheld: number): { rows: GlanceRow[]; counts: GlanceCounts; hulls: Map<number, HullFact> } {
    const counts = zeroCounts();
    const hulls = new Map<number, HullFact>();
    counts.withheld += extraWithheld;
    const models = new Map<string, Extract<GlanceRow, { kind: 'model' }>>();
    const empties = new Map<string, Extract<GlanceRow, { kind: 'empty' }>>();
    for (const t of tiles) {
        if (t.kind === 'withheld') { counts.withheld += 1; continue; }
        if (t.kind === 'empty') {
            counts.slots += 1;
            const k = `${key}|e|${t.wantSize}|${t.wantCapability ?? ''}`;
            const row = empties.get(k);
            if (row) row.count += 1;
            else empties.set(k, { kind: 'empty', key: k, size: t.wantSize, capability: t.wantCapability, count: 1 });
            continue;
        }
        const { state, word } = glanceStateOf(t);
        if (!hulls.has(t.hull.id)) hulls.set(t.hull.id, { state, size: t.hull.size ?? 'unknown', capability: t.hull.capability });
        const name = t.hull.ship?.name ?? 'Model not known';
        const k = `${key}|m|${t.hull.ship ? `s${t.hull.ship.id}` : 'x'}|${t.hull.size ?? ''}`;
        let row = models.get(k);
        if (!row) { row = { kind: 'model', key: k, name, size: t.hull.size, hulls: [], states: zeroStates() }; models.set(k, row); }
        row.states[state] += 1;
        row.hulls.push({ key: `${k}|h${t.hull.id}`, id: t.hull.id, name: hullName(t), ownerId: t.hull.ownerId, mine: t.hull.mine, orgOwned: t.hull.orgOwned, state, word });
    }
    const modelRows = [...models.values()].sort((a, b) => sizeRank(b.size) - sizeRank(a.size) || b.hulls.length - a.hulls.length || a.name.localeCompare(b.name));
    const emptyRows = [...empties.values()].sort((a, b) => sizeRank(b.size) - sizeRank(a.size) || b.count - a.count);
    setHullCounts(counts, hulls);
    return { rows: [...modelRows, ...emptyRows], counts, hulls };
}

/**
 * The tree from its places, parents before children where the read orders them (a place whose parent is not drawn is a
 * top group; one reached only through a cycle is drawn at the top, once). `loose`: what no place holds, a node of its own
 * at the end ("Not in a group"), drawn only when it holds something.
 */
export function buildGlance(sources: readonly GlanceSource[], loose: { key: string; name: string; tiles: readonly DiagramTileView[] } | null = null): GlanceTree {
    const byKey = new Map(sources.map((s) => [s.key, s] as const));
    const under = new Map<string, GlanceSource[]>();
    const tops: GlanceSource[] = [];
    for (const s of sources) {
        if (s.parentKey !== null && s.parentKey !== s.key && byKey.has(s.parentKey)) {
            const list = under.get(s.parentKey);
            if (list) list.push(s); else under.set(s.parentKey, [s]);
        } else tops.push(s);
    }
    const seen = new Set<string>();
    const make = (s: GlanceSource, depth: number): { group: GlanceGroup; hulls: Map<number, HullFact> } => {
        seen.add(s.key);
        const own = ownRows(s.key, s.tiles, s.withheld ?? 0);
        const counts = own.counts;
        const hulls = new Map(own.hulls);
        const kids: GlanceRow[] = [];
        for (const c of under.get(s.key) ?? []) {
            if (seen.has(c.key)) continue;
            const g = make(c, depth + 1);
            addPlaceCounts(counts, g.group.counts);
            counts.groups += 1;
            for (const [id, f] of g.hulls) if (!hulls.has(id)) hulls.set(id, f);
            kids.push({ kind: 'group', key: g.group.key, group: g.group });
        }
        setHullCounts(counts, hulls);
        return { group: { key: s.key, name: s.name, type: s.type, ...(s.commander !== undefined ? { commander: s.commander } : {}), hollow: s.hollow, depth, rows: [...kids, ...own.rows], counts }, hulls };
    };
    const rows: GlanceRow[] = [];
    const total = zeroCounts();
    const all = new Map<number, HullFact>();
    const top = (s: GlanceSource) => {
        if (seen.has(s.key)) return;
        const g = make(s, 0);
        addPlaceCounts(total, g.group.counts);
        total.groups += 1;
        for (const [id, f] of g.hulls) if (!all.has(id)) all.set(id, f);
        rows.push({ kind: 'group', key: g.group.key, group: g.group });
    };
    tops.forEach(top);
    sources.forEach(top);
    if (loose && loose.tiles.length > 0) {
        const own = ownRows(loose.key, loose.tiles, 0);
        addPlaceCounts(total, own.counts);
        for (const [id, f] of own.hulls) if (!all.has(id)) all.set(id, f);
        rows.push({ kind: 'group', key: loose.key, group: { key: loose.key, name: loose.name, type: null, hollow: null, depth: 0, rows: own.rows, counts: own.counts } });
    }
    setHullCounts(total, all);
    return { rows, counts: total };
}

/** A stored diagram as drawn (Formation): its groups in their order, each with its slots; a command group's commander. */
export function glanceOfFormation(view: DiagramView): GlanceTree | null {
    if (view.layout.status !== 'ok') return null;
    const { elements, nodes } = view.layout;
    const bySort = <T extends { sortOrder: number; id: string }>(a: T, b: T) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);
    const known = new Set(elements.map((e) => e.id));
    const sources: GlanceSource[] = [...elements].sort(bySort).map((e) => ({
        key: `e:${e.id}`, parentKey: null, name: e.name, type: e.purpose.trim() || null, hollow: e.hollow,
        ...(e.group ? { commander: e.group.commanderId } : {}),
        tiles: nodes.filter((n) => n.elementId === e.id).sort(bySort).map((n) => n.tile),
    }));
    const loose = nodes.filter((n) => n.elementId === null || !known.has(n.elementId)).sort(bySort).map((n) => n.tile);
    return buildGlance(sources, { key: 'loose', name: 'Not in a group', tiles: loose });
}

/** A reading's places (a stored diagram's, or the live chain's): its parents, commanders, tiles, the slots outside and the ships kept private. */
export function glanceOfPlaces(places: readonly ReadingPlace[], outside: readonly DiagramTileView[], withheld = 0): GlanceTree {
    const sources: GlanceSource[] = places.map((p) => ({
        key: p.key, parentKey: p.parentKey, name: p.kind === 'berth' && p.site ? `${p.name} · ${p.site.name}` : p.name, type: p.type, hollow: p.hollow,
        ...(p.kind === 'group' ? { commander: p.commanderId } : {}),
        tiles: p.tiles.map((t) => t.tile), withheld: p.withheld ?? 0,
    }));
    const tree = buildGlance(sources, { key: 'outside', name: 'Not in this structure', tiles: outside });
    // A reading's ships kept private are under nothing (it would place them): counted at the root alone.
    tree.counts.withheld += withheld;
    return tree;
}

/**
 * The first draw's open groups: breadth first over the top page, a group opens while it is above GLANCE_OPEN_DEPTH, holds
 * no more than GLANCE_WIDE rows, and the rows it adds still fit GLANCE_FIRST_ROWS. Every other group starts closed.
 */
export function initialOpen(tree: GlanceTree, firstRows = GLANCE_FIRST_ROWS): Set<string> {
    const open = new Set<string>();
    let budget = firstRows;
    const queue: GlanceGroup[] = [];
    for (const r of tree.rows.slice(0, GLANCE_PAGE)) if (r.kind === 'group') queue.push(r.group);
    for (let i = 0; i < queue.length; i++) {
        const g = queue[i];
        if (g.depth >= GLANCE_OPEN_DEPTH || g.rows.length === 0 || g.rows.length > GLANCE_WIDE || g.rows.length > budget) continue;
        open.add(g.key);
        budget -= g.rows.length;
        for (const r of g.rows) if (r.kind === 'group') queue.push(r.group);
    }
    return open;
}

/**
 * Expand all, from what is open now: breadth first over what is drawn, a group already open is walked through and a closed one
 * with rows opens while the rows it adds (its page, and its Show more) still fit this press's GLANCE_EXPAND_ROWS. A model's
 * named hulls stay as they are. So a press never draws thousands of elements, and the next press opens what this one left.
 */
export function expandOpen(tree: GlanceTree, open: ReadonlySet<string> = new Set(), budget = GLANCE_EXPAND_ROWS, pageOf: (key: string) => number = () => GLANCE_PAGE): Set<string> {
    const next = new Set(open);
    let left = budget;
    const queue: GlanceGroup[] = [];
    for (const r of tree.rows.slice(0, pageOf('root'))) if (r.kind === 'group') queue.push(r.group);
    for (let i = 0; i < queue.length; i++) {
        const g = queue[i];
        if (g.rows.length === 0) continue;
        const page = pageOf(g.key);
        if (!next.has(g.key)) {
            const adds = Math.min(g.rows.length, page) + (g.rows.length > page ? 1 : 0);
            if (adds > left) continue;
            next.add(g.key);
            left -= adds;
        }
        for (const r of g.rows.slice(0, page)) if (r.kind === 'group') queue.push(r.group);
    }
    return next;
}

/** What a tree had open, paged and focused, kept by its page so a switch away and back (Edit layout) returns to it. */
export interface GlanceMemory {
    open: ReadonlySet<string>;
    pages: ReadonlyMap<string, number>;
    active: string | null;
    /** Every group the tree held when it was kept: a group added since opens as the first draw would open it. */
    seen: ReadonlySet<string>;
}

/** The open groups a tree starts from: what was kept, and for a group it did not know, the first draw's choice. */
export function openFrom(tree: GlanceTree, kept: GlanceMemory | undefined): Set<string> {
    const fresh = initialOpen(tree);
    if (!kept) return fresh;
    const out = new Set(kept.open);
    for (const k of fresh) if (!kept.seen.has(k)) out.add(k);
    return out;
}

/** Every group's key (whether the tree has a group to open at all). */
export function allGroupKeys(rows: readonly GlanceRow[], out: Set<string> = new Set()): Set<string> {
    for (const r of rows) if (r.kind === 'group') { out.add(r.key); allGroupKeys(r.group.rows, out); }
    return out;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

/** The roles most of a place's ships hold, most first (two at most): "Transport & salvage, Industrial". */
export function topRoles(counts: GlanceCounts, max = 2): string[] {
    return (Object.entries(counts.roles) as Array<[CapabilityGroup, number]>).filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([k]) => CAPABILITY_WORDS[k]);
}

/** A group's line: "2 groups · 11 hulls · 2 empty slots", or for one with no group under it "6 hulls · Escort". */
export function groupLine(g: GlanceGroup): string {
    const c = g.counts;
    const parts: string[] = [];
    if (c.groups > 0) parts.push(plural(c.groups, 'group', 'groups'));
    if (c.hulls > 0) parts.push(plural(c.hulls, 'hull', 'hulls'));
    if (c.slots > 0) parts.push(plural(c.slots, 'empty slot', 'empty slots'));
    if (c.withheld > 0) parts.push(`${c.withheld.toLocaleString('en-GB')} kept private`);
    if (parts.length === 0) parts.push('No hulls');
    if (c.groups === 0) { const roles = topRoles(c); if (roles.length > 0) parts.push(roles.join(', ')); }
    return parts.join(' · ');
}

const NOTE_WORDS: Readonly<Record<Exclude<GlanceState, 'ready'>, [string, string]>> = Object.freeze({
    down: ['unavailable', 'unavailable'], repair: ['in repair', 'in repair'], needs_work: ['needs work', 'need work'], loan: ['on loan', 'on loan'],
});
const NOTE_ORDER: ReadonlyArray<Exclude<GlanceState, 'ready'>> = ['down', 'repair', 'needs_work', 'loan'];

/** The one state a node says beside its line: the worst it holds ("1 in repair"), "All ready", or null with no ships. */
export function stateNote(states: Record<GlanceState, number>): { word: string; state: GlanceState } | null {
    const total = GLANCE_STATES.reduce((s, k) => s + states[k], 0);
    if (total === 0) return null;
    for (const k of NOTE_ORDER) if (states[k] > 0) return { word: `${states[k].toLocaleString('en-GB')} ${NOTE_WORDS[k][states[k] === 1 ? 0 : 1]}`, state: k };
    return { word: 'All ready', state: 'ready' };
}

/** The state bar's words: "21 ready, 2 need work, 1 in repair, 1 on loan". */
export function stateBarWords(states: Record<GlanceState, number>): string {
    const parts: string[] = [];
    if (states.ready > 0) parts.push(`${states.ready.toLocaleString('en-GB')} ready`);
    for (const k of NOTE_ORDER.slice().reverse()) if (states[k] > 0) parts.push(`${states[k].toLocaleString('en-GB')} ${NOTE_WORDS[k][states[k] === 1 ? 0 : 1]}`);
    return parts.join(', ');
}

/** An empty slot's row: "Empty · Medical · Medium". */
export const emptyWords = (size: HullSize, capability: CapabilityGroup | null): string =>
    capability ? `Empty · ${CAPABILITY_WORDS[capability]} · ${SIZE_WORDS[size]}` : `Empty · ${SIZE_WORDS[size]}`;
