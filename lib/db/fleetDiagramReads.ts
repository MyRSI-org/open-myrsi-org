/**
 * The diagram reads.
 *
 * Strict, never safeFetch: a block is `ok` or `unavailable`, and a block that could not be read is never a zero or an
 * empty list. No embed; every key read is this org's, by the row's own `organization_id`, and a child table with none
 * (operation_participants, operation_limiting_markers) is read only for an operation of this org.
 *
 *   A hull on a diagram is drawn only through projectHull for THIS reader; a member's Private hull is a withheld tile for
 *   EVERY reader, its owner too (the groups' rule, fleetReads.ts readGroups), counted and never named or described (no
 *   model, size, role or condition), as is a hull the projection refuses (a gone owner's, a Client's).
 *   Every operation field (its name, status and window, the crew on its ships, the window's reasons and whether the
 *   diagram is achievable for it) goes through projectOperationForViewer for THIS reader: only a FULL projection admits
 *   any of it; a diagram attached to an operation the reader does not read in full (a draft or a hidden operation, a
 *   PIN operation's stub, no operations:view) is not theirs to see at all, the ONE 404 and no card, so nothing says it
 *   is attached (with Operations off the attachment is dormant and the diagram reads as loose).
 *   An ally's member in a joint operation's crew is counted under the guest label, never named.
 *
 *   readDiagramLibrary  fleet_diagrams: the org's live diagrams and org templates, newest change first, keyset pages of
 *                       ships, empty slots and withheld counted; the operation's name where the projection admits it;
 *                       the product templates for fleet staff. readDiagram fleet_diagram?id=; the ONE null (404) for
 *                       missing, archived, another org's and hidden by its operation; its groups, its slots,
 *                       `editorIds` for fleet staff. assessDiagram the clock's half 7 (sweeps/fleet.ts); a ship
 *                       withheld for every reader is judged by nobody (could not tell), never told of.
 *
 * Every one reads Setup live, never a copy, and none is stored: readDiagramReading
 * fleet_diagram_reading?id=&as=command|berth: readDiagram's answer (the same ONE 404, the same
 *                       projections), its tiles re-laid under the live chain (a hull by its fleet_groups placement, a
 *                       slot by its element's group) or by berth; a ship kept private is under nothing (it would place
 *                       it), only counted; the rest are "Not in this structure". readCommandDiagram
 *                       fleet_command_diagram: the chain itself, readGroups (fleet_groups' withheld rule).
 *                       readBerthDiagram fleet_berth_diagram?site=: one catalogue site's berths and the hulls on each;
 *                       null (404) for a site where this org has no berth. readOperationOrbat fleet_op_orbat?op=: the
 *                       live diagram attached to an operation the reader reads in FULL, or null.
 */
import { supabase, isModuleOn } from './common.js';
import { chunksOf, readExactly } from './exactReads.js';
import { log as baseLog } from '../log.js';
import { permissionSatisfied } from '../permissionImplications.js';
import {
    projectHull, fleetManages, requireClientRoleId, readHullsByIds, readOpenLoansOf, hullFactsOf, ownerExcluded, readHullsAtBerths, countsAsBerthOccupant,
    type HullRow, type FleetOpViewer, type LoanRow,
} from './fleetFilters.js';
import { readBookings, readGroups } from './fleetReads.js';
import { readBerths } from './fleetBerths.js';
import { isOnRoster } from './opPhase.js';
import { hasLiveRunGrant } from './opGrants.js';
import { DIAGRAM_COLS, ELEMENT_COLS, NODE_COLS, readDiagramEditors, type DiagramHead, type ElementLite, type NodeLite } from './fleetDiagrams.js';
import { isOperationStub, operationViewerFlags, projectOperationForViewer, type OperationReader } from '../operations/projection.js';
import { claimOf } from '../fleet/claim.js';
import { conditionOf } from '../fleet/condition.js';
import {
    ELEMENTS_PER_DIAGRAM_MAX, TILES_PER_DIAGRAM_MAX, diagramAchievable, elementHollow, nodeUnachievableReasons, tileFlyable, windowsOverlap,
    type DiagramCardView, type DiagramElementView, type DiagramLibraryView, type DiagramNodeView, type DiagramOperationView, type DiagramTileView,
    type DiagramView, type NodeHullFacts, type UnachievableReason,
    type BerthMapView, type DiagramLiveCards, type DiagramReadingPlace, type DiagramReadingView,
} from '../fleet/diagrams.js';
import { BERTHS_PER_ORG_MAX, isHullSize } from '../fleet/sizes.js';
import { DIAGRAM_TEMPLATES } from '../fleet/diagramTemplates.js';
import type { FleetGroupsView, HydratedOperation } from '../../types.js';

const log = baseLog.child({ module: 'db.fleetDiagramReads' });

/** The reader: the dispatcher's user (never a payload value). */
export type DiagramReader = FleetOpViewer;

/** The library's and the record's columns (read-parity: one const for both). */
export const DIAGRAM_READ_COLS = `${DIAGRAM_COLS}, updated_at`;
type DiagramReadRow = DiagramHead & { updated_at: string | null };

/** The library's page. */
export const DIAGRAM_PAGE = 25;
/** Markers read for a chunk of operations; a chunk that reaches it is read as incomplete (each of its operations hidden). */
const OP_MARKER_READ = 1000;
/** Crew rows read for one diagram's ships; past it the read is refused (never a part drawn as the whole). */
const CREW_READ_MAX = 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOf = (v: unknown): string | null => (typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : null);

// ── The operation, through its projection ────────────────────────────────────────────────────────────────────────

interface OpRow {
    id: string; name: string; status: string; type: string; owner_id: number | null; clearance_level: number | null;
    is_special: boolean | null; scheduled_start: string | null; scheduled_end: string | null;
}
const OP_COLS = 'id, name, status, type, owner_id, clearance_level, is_special, scheduled_start, scheduled_end';

/**
 * The operations of THIS org this reader's projection admits in FULL, by id (projectOperationForViewer: clearance and
 * markers with the host-org manage bypass, a draft only to its staff, deputies and roster, a PIN operation a stub to
 * anyone else, which admits nothing here). Behind the read's own gates: Operations on, operations:view or manage. An
 * absent id is withheld. A read error throws.
 */
export async function projectedOperations(organizationId: string, reader: DiagramReader, ids: readonly string[]): Promise<Map<string, DiagramOperationView>> {
    if (!organizationId) throw new Error('projectedOperations: organizationId is required');
    const out = new Map<string, DiagramOperationView>();
    const distinct = [...new Set(ids.map((i) => uuidOf(i)).filter((i): i is string => i !== null))];
    if (distinct.length === 0) return out;
    const perms = [...(reader.permissions ?? [])];
    if (!permissionSatisfied(perms, 'operations:view') && !permissionSatisfied(perms, 'operations:manage')) return out;
    if (!(await isModuleOn(organizationId, 'operations'))) return out;
    const viewer: OperationReader = {
        id: reader.id, organizationId, permissions: perms, clearanceLevel: reader.clearanceLevel ?? null, limitingMarkers: reader.limitingMarkers ?? null,
    };
    for (const chunk of chunksOf(distinct)) {
        const [ops, marks] = await Promise.all([
            supabase.from('operations').select(OP_COLS).eq('organization_id', organizationId).in('id', chunk)
                .order('id', { ascending: true }).limit(chunk.length),
            supabase.from('operation_limiting_markers').select('operation_id, marker_id').in('operation_id', chunk)
                .order('operation_id', { ascending: true }).order('marker_id', { ascending: true }).limit(OP_MARKER_READ),
        ]);
        if (ops.error) throw ops.error;
        if (marks.error) throw marks.error;
        const markRows = (marks.data ?? []) as Array<{ operation_id: string; marker_id: number }>;
        if (markRows.length >= OP_MARKER_READ) continue;
        for (const row of (ops.data ?? []) as OpRow[]) {
            const op = {
                id: row.id, name: row.name, status: row.status, type: row.type, organizationId, ownerId: row.owner_id ?? undefined,
                isSpecial: row.is_special === true, clearanceLevel: row.clearance_level ?? 0,
                limitingMarkers: markRows.filter((m) => String(m.operation_id).toLowerCase() === row.id.toLowerCase()).map((m) => ({ id: m.marker_id })),
                scheduledStart: row.scheduled_start ?? undefined, scheduledEnd: row.scheduled_end ?? undefined,
            } as unknown as HydratedOperation;
            let projected = projectOperationForViewer(op, viewer, operationViewerFlags(op, viewer, { onRoster: false, liveRunGrant: false }));
            if (projected === null || isOperationStub(projected)) {
                // The roster and a run grant only ever widen the verdict: read them only when it is not already full.
                const [onRoster, liveRunGrant] = await Promise.all([isOnRoster(row.id, reader.id), hasLiveRunGrant(organizationId, row.id, reader.id)]);
                if (onRoster || liveRunGrant) projected = projectOperationForViewer(op, viewer, operationViewerFlags(op, viewer, { onRoster, liveRunGrant }));
            }
            if (projected === null || isOperationStub(projected)) continue;
            out.set(row.id.toLowerCase(), {
                id: projected.id, name: projected.name, status: projected.status,
                scheduledStart: projected.scheduledStart ?? null, scheduledEnd: projected.scheduledEnd ?? null,
            });
        }
    }
    return out;
}

/**
 * A diagram attached to an operation the reader's projection does not admit in FULL, with Operations on, is not theirs
 * to see at all: the ONE 404 and no card, as every writer's ONE not found (fleetDiagrams.ts attachmentHidden), so nothing
 * says it is attached. With Operations off the attachment is dormant and the diagram reads as loose.
 */
function hiddenByOperation(d: { operation_id: string | null }, admitted: ReadonlyMap<string, DiagramOperationView>, opsOn: boolean): boolean {
    return d.operation_id !== null && opsOn && !admitted.has(d.operation_id.toLowerCase());
}

// ── The window's facts ──────────────────────────────────────────────────────────────────────────────

export interface OpWindow { start: number; end: number }

/** The operation's window in epoch ms, or null when it has none (or none that reads). */
export function windowOf(op: { scheduledStart: string | null; scheduledEnd: string | null }): OpWindow | null {
    const start = op.scheduledStart ? Date.parse(op.scheduledStart) : NaN;
    const end = op.scheduledEnd ? Date.parse(op.scheduledEnd) : NaN;
    return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null;
}

/** A loan is out from its issue (or its record) until its due date, or past it until it comes back; with none, for ever. */
function loanCovers(loan: LoanRow, w: OpWindow, nowMs: number): boolean {
    const from = Date.parse(loan.issued_at ?? loan.created_at ?? '');
    const due = loan.due_at ? Date.parse(loan.due_at) : NaN;
    const until = Number.isFinite(due) ? Math.max(due, nowMs) : null;
    return windowsOverlap({ start: Number.isFinite(from) ? from : 0, end: until }, { start: w.start, end: w.end });
}

/** Which of these hulls are on loan, or held by another booking (not this operation's, not a loan's hold), in the window. */
async function windowFacts(organizationId: string, hullIds: readonly number[], operationId: string, w: OpWindow, nowMs: number): Promise<{ loanThen: Set<number>; bookedThen: Set<number> }> {
    const loanThen = new Set<number>();
    const bookedThen = new Set<number>();
    if (hullIds.length === 0) return { loanThen, bookedThen };
    const [loans, bookings] = await Promise.all([
        readOpenLoansOf(organizationId, hullIds),
        readBookings(organizationId, { hullIds, states: ['held'], endsAfter: new Date(w.start).toISOString(), startsBefore: new Date(w.end).toISOString() }),
    ]);
    for (const [hullId, loan] of loans) if (loanCovers(loan, w, nowMs)) loanThen.add(hullId);
    for (const b of bookings) {
        if (b.user_ship_id === null || b.holder_kind === 'loan') continue;
        if (b.holder_kind === 'operation' && String(b.holder_id).toLowerCase() === operationId.toLowerCase()) continue;
        bookedThen.add(b.user_ship_id);
    }
    return { loanThen, bookedThen };
}

/** Reading 20's facts of one hull; the window's are null when it is not known to this reader. */
function hullFacts(row: HullRow, w: { loanThen: Set<number>; bookedThen: Set<number> } | null): NodeHullFacts {
    return {
        condition: conditionOf(row),
        retired: hullFactsOf(row).archived,
        onLoanThen: w ? w.loanThen.has(row.id) : null,
        bookedElsewhereThen: w ? w.bookedThen.has(row.id) : null,
    };
}

// ── The rows ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function readLayout(organizationId: string, diagramId: string): Promise<{ elements: ElementLite[]; nodes: NodeLite[] }> {
    const [els, nodes] = await Promise.all([
        supabase.from('fleet_diagram_elements').select(ELEMENT_COLS).eq('organization_id', organizationId).eq('diagram_id', diagramId)
            .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(ELEMENTS_PER_DIAGRAM_MAX + 1),
        supabase.from('fleet_diagram_nodes').select(NODE_COLS).eq('organization_id', organizationId).eq('diagram_id', diagramId)
            .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(TILES_PER_DIAGRAM_MAX + 1),
    ]);
    if (els.error) throw els.error;
    if (nodes.error) throw nodes.error;
    const elements = (els.data ?? []) as unknown as ElementLite[];
    const nodeRows = (nodes.data ?? []) as unknown as NodeLite[];
    // Past the caps the drawing is not whole: never drawn as if it were.
    if (elements.length > ELEMENTS_PER_DIAGRAM_MAX || nodeRows.length > TILES_PER_DIAGRAM_MAX) throw new Error('a diagram past its caps');
    return { elements, nodes: nodeRows };
}

/** Is this hull drawn for this reader (else a withheld tile)? A member's Private hull never is, for anyone. */
function drawnHull(row: HullRow | undefined, reader: DiagramReader, manage: boolean, clientRoleId: number) {
    if (!row) return null;
    if (!row.org_owned && claimOf(row.claim_level) === 'private') return null;
    return projectHull(row, reader, { manage, clientRoleId });
}

// ── fleet_diagrams: the library ──────────────────────────────────────────────────────────────────────────────────

/** A library cursor: `<updated_at>|<id>` of the last card read. Null when it does not read. */
export function diagramCursorOf(raw: unknown): { updatedAt: string; id: string } | null {
    if (typeof raw !== 'string' || raw.length > 80) return null;
    const bar = raw.lastIndexOf('|');
    if (bar < 0) return null;
    const updatedAt = raw.slice(0, bar);
    const id = uuidOf(raw.slice(bar + 1));
    if (!id || !/^\d{4}-\d{2}-\d{2}T[0-9:.]+(Z|[+-]\d{2}:\d{2})$/.test(updatedAt) || !Number.isFinite(Date.parse(updatedAt))) return null;
    return { updatedAt, id };
}

/**
 * fleet_diagrams (fleet:view): the org's live diagrams and org templates, newest change first, 25 a page (keyset on
 * `updated_at`, `id`); each card's ships the reader may see, its empty slots and its withheld ships counted; the
 * operation's name only where the reader's projection admits it in full. The product templates for fleet staff.
 */
export async function readDiagramLibrary(organizationId: string, reader: DiagramReader, cursor: { updatedAt: string; id: string } | null = null): Promise<DiagramLibraryView> {
    if (!organizationId) throw new Error('readDiagramLibrary: organizationId is required');
    const manage = fleetManages(reader);
    const out: DiagramLibraryView = { diagrams: { status: 'unavailable' } };
    if (manage) {
        out.templates = DIAGRAM_TEMPLATES.map((t) => ({
            key: t.key, name: t.name, kind: t.kind, groups: t.elements.length, slots: t.elements.reduce((n, e) => n + e.slots.length, 0),
        }));
    }
    // The chain of command and the berth maps, counted from Setup live, on page one only.
    const live = cursor === null
        ? readLiveCards(organizationId, reader).catch((): DiagramLiveCards => ({ command: { status: 'unavailable' }, berthMaps: { status: 'unavailable' } }))
        : null;
    try {
        let q = supabase.from('fleet_diagrams').select(DIAGRAM_READ_COLS).eq('organization_id', organizationId).is('archived_at', null);
        if (cursor) q = q.or(`updated_at.lt.${cursor.updatedAt},and(updated_at.eq.${cursor.updatedAt},id.lt.${cursor.id})`);
        const { data, error } = await q.order('updated_at', { ascending: false }).order('id', { ascending: false }).limit(DIAGRAM_PAGE + 1);
        if (error) throw error;
        const all = (data ?? []) as unknown as DiagramReadRow[];
        const read = all.slice(0, DIAGRAM_PAGE);
        // A diagram attached to an operation this reader does not read in full is no card at all (attachmentHidden in
        // fleetDiagrams.ts); the page keeps its cursor, so a short page still says whether more follow.
        const [ops, opsOn] = await Promise.all([
            projectedOperations(organizationId, reader, read.flatMap((d) => (d.operation_id ? [d.operation_id] : []))),
            isModuleOn(organizationId, 'operations'),
        ]);
        const page = read.filter((d) => !hiddenByOperation(d, ops, opsOn));
        const ids = page.map((d) => d.id);
        const nodes: Array<{ id: string; diagram_id: string; user_ship_id: number | null }> = [];
        for (const chunk of chunksOf(ids)) {
            if (chunk.length === 0) continue;
            nodes.push(...await readExactly<{ id: string; diagram_id: string; user_ship_id: number | null }>('the diagrams\' slots', DIAGRAM_PAGE * (TILES_PER_DIAGRAM_MAX + 1),
                () => supabase.from('fleet_diagram_nodes').select('id', { count: 'exact', head: true }).eq('organization_id', organizationId).in('diagram_id', chunk),
                (from, to) => supabase.from('fleet_diagram_nodes').select('id, diagram_id, user_ship_id').eq('organization_id', organizationId).in('diagram_id', chunk)
                    .order('id', { ascending: true }).range(from, to)));
        }
        const [hulls, clientRoleId] = await Promise.all([
            readHullsByIds(organizationId, nodes.flatMap((n) => (typeof n.user_ship_id === 'number' ? [n.user_ship_id] : []))),
            requireClientRoleId(organizationId),
        ]);
        const rows: DiagramCardView[] = page.map((d) => {
            let ships = 0; let slots = 0; let withheld = 0;
            for (const n of nodes) {
                if (n.diagram_id !== d.id) continue;
                if (n.user_ship_id === null) { slots++; continue; }
                if (drawnHull(hulls.get(n.user_ship_id), reader, manage, clientRoleId)) ships++; else withheld++;
            }
            const op = d.operation_id ? ops.get(d.operation_id.toLowerCase()) : undefined;
            return {
                id: d.id, name: d.name, kind: d.kind, isTemplate: d.is_template, fromTemplate: d.from_template, updatedAt: d.updated_at ?? null,
                ships, slots, withheld, ...(op ? { operation: { id: op.id, name: op.name } } : {}),
            };
        });
        const last = read[read.length - 1];
        out.diagrams = { status: 'ok', rows, next: all.length > DIAGRAM_PAGE && last?.updated_at ? `${last.updated_at}|${last.id}` : null };
    } catch (e) {
        log.warn('diagram library not read', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
    if (live) out.live = await live;
    return out;
}

/** The library's live cards: each block ok or unavailable on its own. */
async function readLiveCards(organizationId: string, reader: DiagramReader): Promise<DiagramLiveCards> {
    const [chain, berths] = await Promise.all([readGroups(organizationId, reader), readBerths(organizationId)]);
    const out: DiagramLiveCards = { command: { status: 'unavailable' }, berthMaps: { status: 'unavailable' } };
    if (chain.groups.status === 'ok') {
        const rows = chain.groups.rows;
        out.command = { status: 'ok', groups: rows.length, hulls: rows.reduce((n, g) => n + g.hulls.length, 0), withheld: rows.reduce((n, g) => n + g.withheld, 0) };
    }
    if (berths.berths.status === 'ok') {
        const sites = new Map<number, { siteId: number; name: string; berths: number; hulls: number }>();
        for (const b of berths.berths.rows) {
            // A berth that names no site is in no map (a map is a site's).
            if (b.platformLocationId === null || !b.site) continue;
            const s = sites.get(b.platformLocationId) ?? { siteId: b.platformLocationId, name: b.site.name, berths: 0, hulls: 0 };
            s.berths++; s.hulls += b.occupants;
            sites.set(b.platformLocationId, s);
        }
        out.berthMaps = { status: 'ok', rows: [...sites.values()] };
    }
    return out;
}

// ── fleet_diagram?id=: one diagram ───────────────────────────────────────────────────────────────────────────────

/**
 * fleet_diagram (fleet:view): one live diagram of this org, or null (the ONE 404: missing, archived, another org's).
 * See the file comment for what each reader is shown.
 */
export async function readDiagram(organizationId: string, reader: DiagramReader, rawId: unknown, nowMs = Date.now()): Promise<DiagramView | null> {
    if (!organizationId) throw new Error('readDiagram: organizationId is required');
    const id = uuidOf(rawId);
    if (!id) return null;
    const { data, error } = await supabase.from('fleet_diagrams').select(DIAGRAM_READ_COLS)
        .eq('id', id).eq('organization_id', organizationId).is('archived_at', null).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const d = data as unknown as DiagramReadRow;
    // Read before anything is shown: a read error here throws (fail closed), never a diagram drawn as loose.
    const [ops, opsOn] = d.operation_id
        ? await Promise.all([projectedOperations(organizationId, reader, [d.operation_id]), isModuleOn(organizationId, 'operations')])
        : [new Map<string, DiagramOperationView>(), false];
    if (hiddenByOperation(d, ops, opsOn)) return null;
    const view: DiagramView = {
        id: d.id, name: d.name, kind: d.kind, isTemplate: d.is_template, fromTemplate: d.from_template, updatedAt: d.updated_at ?? null,
        layout: { status: 'unavailable' },
    };
    const manage = fleetManages(reader);
    if (manage) {
        try { view.editors = { status: 'ok', ids: await readDiagramEditors(organizationId, d.id, reader.id, nowMs) }; } catch { view.editors = { status: 'unavailable' }; }
    }
    try {
        const { elements, nodes } = await readLayout(organizationId, d.id);
        const groupIds = [...new Set(elements.flatMap((e) => (e.fleet_group_id === null ? [] : [e.fleet_group_id])))];
        const [groups, hulls, clientRoleId] = await Promise.all([
            readGroupsOf(organizationId, groupIds),
            readHullsByIds(organizationId, nodes.flatMap((n) => (n.user_ship_id === null ? [] : [n.user_ship_id]))),
            requireClientRoleId(organizationId),
        ]);
        const op = d.operation_id ? ops.get(d.operation_id.toLowerCase()) : undefined;
        const drawn = new Map<string, NonNullable<ReturnType<typeof drawnHull>>>();
        for (const n of nodes) {
            if (n.user_ship_id === null) continue;
            const h = drawnHull(hulls.get(n.user_ship_id), reader, manage, clientRoleId);
            if (h) drawn.set(n.id, h);
        }
        const shownIds = [...new Set([...drawn.values()].map((h) => h.id))];
        const window = op ? windowOf(op) : null;
        const wf = op && window ? await windowFacts(organizationId, shownIds, op.id, window, nowMs) : null;
        const crew = op ? await crewOf(organizationId, op.id, shownIds) : null;
        let withheld = 0;
        const tiles = new Map<string, 'empty' | 'withheld' | { facts: NodeHullFacts; reasons: UnachievableReason[] }>();
        const nodeViews: DiagramNodeView[] = nodes.map((n) => {
            let tile: DiagramTileView;
            if (n.user_ship_id === null) {
                tile = { kind: 'empty', wantSize: n.want_size, wantCapability: n.want_capability };
                tiles.set(n.id, 'empty');
            } else {
                const hull = drawn.get(n.id);
                const row = hull ? hulls.get(hull.id) : undefined;
                if (!hull || !row) {
                    withheld++;
                    tile = { kind: 'withheld' };
                    tiles.set(n.id, 'withheld');
                } else {
                    const facts = hullFacts(row, wf);
                    const reasons = nodeUnachievableReasons(facts);
                    tiles.set(n.id, { facts, reasons });
                    tile = { kind: 'hull', hull, reasons, ...(crew ? { crew: crew.get(hull.id) ?? { memberIds: [], guests: 0 } } : {}) };
                }
            }
            return { id: n.id, elementId: n.element_id, col: n.col, row: n.row, sortOrder: n.sort_order, tile };
        });
        const elementViews: DiagramElementView[] = elements.map((e) => {
            const g = e.fleet_group_id === null ? undefined : groups.get(e.fleet_group_id);
            const mine = nodes.filter((n) => n.element_id === e.id).map((n) => {
                const t = tiles.get(n.id);
                return t === 'empty' || t === 'withheld' || t === undefined ? (t ?? 'withheld') : { flyable: tileFlyable(t.facts) };
            });
            return {
                id: e.id, name: e.name, purpose: e.purpose, col: e.col, row: e.row, cols: e.cols, rows: e.rows, sortOrder: e.sort_order,
                group: g ? { id: g.id, name: g.name, commanderId: g.commander_id } : null,
                hollow: elementHollow(mine),
            };
        });
        view.layout = { status: 'ok', elements: elementViews, nodes: nodeViews, withheld };
        if (op) {
            view.operation = op;
            const judged = [...tiles.values()].map((t) => (t === 'empty' || t === 'withheld' ? t : t.reasons));
            const verdict = diagramAchievable(judged);
            // Without a window the loan and booking reasons cannot be known: a confident "achievable" is never drawn.
            view.achievable = !window && verdict === true ? null : verdict;
        }
    } catch (e) {
        log.warn('diagram not read', { organizationId, kind: e instanceof Error ? e.name : typeof e });
        view.layout = { status: 'unavailable' };
        delete view.operation;
        delete view.achievable;
    }
    return view;
}

/** The command groups these elements name (this org's), by id. Throws on a failed read. */
async function readGroupsOf(organizationId: string, ids: readonly number[]): Promise<Map<number, { id: number; name: string; commander_id: number | null }>> {
    const out = new Map<number, { id: number; name: string; commander_id: number | null }>();
    for (const chunk of chunksOf([...ids])) {
        if (chunk.length === 0) continue;
        const { data, error } = await supabase.from('fleet_groups').select('id, name, commander_id').eq('organization_id', organizationId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length);
        if (error) throw error;
        for (const g of (data ?? []) as Array<{ id: number; name: string; commander_id: number | null }>) out.set(g.id, g);
    }
    return out;
}

/**
 * The operation's crew on these hulls (its roster rows that bring them): this org's live members by id, anyone else (an
 * ally's member in a joint operation) counted under the guest label. Only ever called for a FULL projection.
 */
async function crewOf(organizationId: string, operationId: string, hullIds: readonly number[]): Promise<Map<number, { memberIds: number[]; guests: number }>> {
    const out = new Map<number, { memberIds: number[]; guests: number }>();
    const rows: Array<{ user_id: number; user_ship_id: number | null }> = [];
    for (const chunk of chunksOf([...hullIds])) {
        if (chunk.length === 0) continue;
        // operation_participants has no org of its own: read only for an operation of this org (its projection, above).
        const { data, error } = await supabase.from('operation_participants').select('user_id, user_ship_id').eq('operation_id', operationId).in('user_ship_id', chunk)
            .order('user_id', { ascending: true }).limit(CREW_READ_MAX);
        if (error) throw error;
        const got = (data ?? []) as Array<{ user_id: number; user_ship_id: number | null }>;
        if (got.length >= CREW_READ_MAX) throw new Error('more crew than one read holds');
        rows.push(...got);
    }
    const members = new Set<number>();
    for (const chunk of chunksOf([...new Set(rows.map((r) => r.user_id))])) {
        if (chunk.length === 0) continue;
        const { data, error } = await supabase.from('users').select('id').eq('organization_id', organizationId).in('id', chunk).is('deleted_at', null)
            .order('id', { ascending: true }).limit(chunk.length);
        if (error) throw error;
        for (const u of (data ?? []) as Array<{ id: number }>) members.add(u.id);
    }
    for (const r of rows) {
        if (r.user_ship_id === null) continue;
        const c = out.get(r.user_ship_id) ?? { memberIds: [], guests: 0 };
        if (members.has(r.user_id)) c.memberIds.push(r.user_id); else c.guests++;
        out.set(r.user_ship_id, c);
    }
    return out;
}

// ── The readings, the live chain and berth maps, an operation's ORBAT ─────────────────────

/**
 * fleet_diagram_reading (fleet:view): one diagram's tiles re-laid, or null (readDiagram's ONE 404). The diagram is
 * readDiagram's own answer for THIS reader, so every hull and operation field is already through its projection; the
 * places are read live from Setup (the chain from fleet_groups, the berths from fleet_berths), never a copy.
 */
export async function readDiagramReading(organizationId: string, reader: DiagramReader, rawId: unknown, as: 'command' | 'berth', nowMs = Date.now()): Promise<DiagramReadingView | null> {
    if (!organizationId) throw new Error('readDiagramReading: organizationId is required');
    const diagram = await readDiagram(organizationId, reader, rawId, nowMs);
    if (!diagram) return null;
    const out: DiagramReadingView = { as, diagram, places: { status: 'unavailable' } };
    if (diagram.layout.status !== 'ok') return out;
    const { nodes, elements, withheld } = diagram.layout;
    try {
        const laid = as === 'command' ? await commandPlaces(organizationId, reader, nodes, elements, withheld) : await berthPlaces(organizationId, nodes);
        out.places = { status: 'ok', ...laid, withheld };
    } catch (e) {
        log.warn('diagram reading not read', { organizationId, as, kind: e instanceof Error ? e.name : typeof e });
    }
    return out;
}

const byPlaceOrder = <T extends { sortOrder: number; id: number }>(a: T, b: T) => a.sortOrder - b.sortOrder || a.id - b.id;

/**
 * Chain of command: a ship under the group the live chain places it in (the first in the chain's order), an empty slot
 * under its element's command group; the groups that hold one, with every group above them so the chain reads, parents
 * before children. Reading 21 per group over the tiles under it; where only a ship kept private might be the flyable
 * one, null (could not tell), never a confident "hollow".
 */
async function commandPlaces(organizationId: string, reader: DiagramReader, nodes: readonly DiagramNodeView[], elements: readonly DiagramElementView[], withheld: number) {
    const chain: FleetGroupsView = await readGroups(organizationId, reader);
    if (chain.groups.status !== 'ok') throw new Error('the chain of command was not read');
    const groups = chain.groups.rows;
    const byId = new Map(groups.map((g) => [g.id, g] as const));
    const hullGroup = new Map<number, number>();
    for (const g of [...groups].sort(byPlaceOrder)) for (const p of g.hulls) if (!hullGroup.has(p.hull.id)) hullGroup.set(p.hull.id, g.id);
    const elementGroup = new Map(elements.map((e) => [e.id, e.group?.id ?? null] as const));
    const under = new Map<number, DiagramNodeView[]>();
    const outside: string[] = [];
    for (const n of nodes) {
        if (n.tile.kind === 'withheld') continue;
        const gid = n.tile.kind === 'hull' ? hullGroup.get(n.tile.hull.id) : (n.elementId === null ? null : elementGroup.get(n.elementId));
        if (typeof gid === 'number' && byId.has(gid)) under.set(gid, [...(under.get(gid) ?? []), n]);
        else outside.push(n.id);
    }
    // The groups that hold a tile, and every group above each (a cycle stops at the first group seen twice).
    const kept = new Set<number>();
    for (const gid of under.keys()) {
        let at: number | null = gid;
        while (at !== null && byId.has(at) && !kept.has(at)) { kept.add(at); at = byId.get(at)?.parentId ?? null; }
    }
    const rows: DiagramReadingPlace[] = [];
    const placed = new Set<number>();
    const visit = (gid: number) => {
        if (placed.has(gid)) return;
        placed.add(gid);
        const g = byId.get(gid);
        if (!g) return;
        const mine = under.get(gid) ?? [];
        let hollow = elementHollow(mine.map((n) => (n.tile.kind === 'hull' ? { flyable: n.tile.hull.condition === 'flyable' && !n.tile.hull.archived } : 'empty' as const)));
        if (hollow === true && withheld > 0) hollow = null;
        const parentKey = g.parentId !== null && kept.has(g.parentId) ? `g:${g.parentId}` : null;
        rows.push({ key: `g:${g.id}`, kind: 'group', id: g.id, name: g.name, type: g.type, parentKey, commanderId: g.commanderId, site: null, nodeIds: mine.map((n) => n.id), hollow });
        for (const c of groups.filter((x) => x.parentId === gid && kept.has(x.id)).sort(byPlaceOrder)) visit(c.id);
    };
    for (const g of groups.filter((x) => kept.has(x.id) && (x.parentId === null || !kept.has(x.parentId))).sort(byPlaceOrder)) visit(g.id);
    // A group kept only through a cycle (no root above it) is still drawn, at the end.
    for (const gid of [...kept].sort((a, b) => a - b)) visit(gid);
    return { rows, outside };
}

const BERTH_PLACE_COLS = 'id, name, platform_location_id, sort_order';

/** The sites (catalogue places: reference data) by id, their name and path. Throws on a failed read. */
async function readSites(ids: readonly number[]): Promise<Map<number, { name: string; path: string | null }>> {
    const out = new Map<number, { name: string; path: string | null }>();
    for (const chunk of chunksOf([...new Set(ids)])) {
        if (chunk.length === 0) continue;
        const { data, error } = await supabase.from('platform_locations').select('id, name, path').in('id', chunk).order('id', { ascending: true }).limit(chunk.length);
        if (error) throw error;
        for (const s of (data ?? []) as Array<{ id: number; name: string | null; path: string | null }>) {
            if (typeof s.name === 'string' && s.name) out.set(s.id, { name: s.name, path: typeof s.path === 'string' && s.path ? s.path : null });
        }
    }
    return out;
}

/** By berth: a ship under the berth its record names (this org's), in Setup's order; an empty slot or a ship at no berth is outside. */
async function berthPlaces(organizationId: string, nodes: readonly DiagramNodeView[]) {
    const berthIds = [...new Set(nodes.flatMap((n) => (n.tile.kind === 'hull' && typeof n.tile.hull.berthId === 'number' ? [n.tile.hull.berthId] : [])))];
    const berths = new Map<number, { id: number; name: string; platform_location_id: number | null; sort_order: number | null }>();
    for (const chunk of chunksOf(berthIds)) {
        if (chunk.length === 0) continue;
        const { data, error } = await supabase.from('fleet_berths').select(BERTH_PLACE_COLS).eq('organization_id', organizationId).in('id', chunk)
            .order('id', { ascending: true }).limit(chunk.length);
        if (error) throw error;
        for (const b of (data ?? []) as Array<{ id: number; name: string; platform_location_id: number | null; sort_order: number | null }>) berths.set(b.id, b);
    }
    const sites = await readSites([...berths.values()].flatMap((b) => (typeof b.platform_location_id === 'number' ? [b.platform_location_id] : [])));
    const under = new Map<number, string[]>();
    const outside: string[] = [];
    for (const n of nodes) {
        if (n.tile.kind === 'withheld') continue;
        const bid = n.tile.kind === 'hull' ? n.tile.hull.berthId : null;
        if (typeof bid === 'number' && berths.has(bid)) under.set(bid, [...(under.get(bid) ?? []), n.id]);
        else outside.push(n.id);
    }
    const rows: DiagramReadingPlace[] = [...under.keys()].map((bid) => berths.get(bid)!)
        .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.id - b.id)
        .map((b) => ({
            key: `b:${b.id}`, kind: 'berth' as const, id: b.id, name: b.name, type: null, parentKey: null, commanderId: null,
            site: typeof b.platform_location_id === 'number' ? sites.get(b.platform_location_id) ?? null : null, nodeIds: under.get(b.id) ?? [], hollow: null,
        }));
    return { rows, outside };
}

/** fleet_command_diagram (fleet:view): the chain of command itself, live (readGroups: fleet_groups' withheld rule). */
export async function readCommandDiagram(organizationId: string, reader: DiagramReader): Promise<FleetGroupsView> {
    if (!organizationId) throw new Error('readCommandDiagram: organizationId is required');
    return readGroups(organizationId, reader);
}

/** A berth map's site: a catalogue place id, a positive integer; anything else is no site. */
export const siteIdOf = (raw: unknown): number | null => (typeof raw === 'string' && /^[1-9][0-9]{0,9}$/.test(raw) ? Number(raw) : null);

/**
 * fleet_berth_diagram (fleet:view): one catalogue site's berths of this org, Setup's order, each with the hulls on it
 * this reader may see; null (the ONE 404) for a site where this org has no berth. A private hull is never at a berth
 * (countsAsBerthOccupant: it would place it), nor a gone member's or a Client's.
 */
export async function readBerthDiagram(organizationId: string, reader: DiagramReader, siteId: number): Promise<BerthMapView | null> {
    if (!organizationId) throw new Error('readBerthDiagram: organizationId is required');
    const { data, error } = await supabase.from('fleet_berths').select('id, name, max_size, capacity, storage_only, sort_order').eq('organization_id', organizationId)
        .eq('platform_location_id', siteId).order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(BERTHS_PER_ORG_MAX);
    if (error) throw error;
    const rows = (data ?? []) as Array<{ id: number; name: string; max_size: string; capacity: number; storage_only: boolean | null }>;
    if (rows.length === 0) return null;
    const site = (await readSites([siteId])).get(siteId);
    if (!site) return null;
    const view: BerthMapView = { site: { id: siteId, ...site }, berths: { status: 'unavailable' } };
    try {
        const [byBerth, clientRoleId] = await Promise.all([readHullsAtBerths(organizationId, rows.map((b) => b.id)), requireClientRoleId(organizationId)]);
        const manage = fleetManages(reader);
        view.berths = {
            status: 'ok',
            rows: rows.map((b) => ({
                id: b.id, name: b.name, maxSize: isHullSize(b.max_size) ? b.max_size : 'capital', capacity: b.capacity, storageOnly: !!b.storage_only,
                hulls: (byBerth.get(b.id) ?? []).filter((r) => countsAsBerthOccupant(r, clientRoleId)).flatMap((r) => { const h = projectHull(r, reader, { manage, clientRoleId }); return h ? [h] : []; }),
            })),
        };
    } catch (e) {
        log.warn('berth map not read', { organizationId, kind: e instanceof Error ? e.name : typeof e });
    }
    return view;
}

/**
 * fleet_op_orbat (fleet:view): the live diagram attached to this operation, read as readDiagram reads it, only where
 * the reader's projection admits the operation in FULL (with Operations on); null otherwise and when none is attached,
 * the same answer, so nothing says an operation the reader may not read has an ORBAT.
 */
export async function readOperationOrbat(organizationId: string, reader: DiagramReader, rawOperationId: unknown, nowMs = Date.now()): Promise<DiagramView | null> {
    if (!organizationId) throw new Error('readOperationOrbat: organizationId is required');
    const opId = uuidOf(rawOperationId);
    if (!opId) return null;
    const admitted = await projectedOperations(organizationId, reader, [opId]);
    if (!admitted.has(opId)) return null;
    const { data, error } = await supabase.from('fleet_diagrams').select('id').eq('organization_id', organizationId).eq('operation_id', opId)
        .is('archived_at', null).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const view = await readDiagram(organizationId, reader, (data as { id: string }).id, nowMs);
    return view && view.operation?.id.toLowerCase() === opId ? view : null;
}

// ── The clock's assessment (half 7) ──────────────────────────────────────────────────────────────────────────────

/**
 * Reading 20 on the TRUE facts (no reader: the notice that follows is generic): is the diagram achievable for the
 * operation's window, and which command groups it affects, each with its commander. A ship withheld on the diagram for
 * EVERY reader (a member's Private hull, a gone owner's or a Client's, one not read) is 'withheld' here as on the read:
 * it never decides the verdict or a group, so the notice never tells of its condition. Throws on a failed read (the
 * clock then claims nothing).
 */
export async function assessDiagram(organizationId: string, diagramId: string, operationId: string, w: OpWindow, nowMs: number): Promise<{ achievable: boolean; commanderIds: number[] }> {
    if (!organizationId) throw new Error('assessDiagram: organizationId is required');
    const { elements, nodes } = await readLayout(organizationId, diagramId);
    const hullIds = [...new Set(nodes.flatMap((n) => (n.user_ship_id === null ? [] : [n.user_ship_id])))];
    if (hullIds.length === 0) return { achievable: true, commanderIds: [] };
    const [hulls, wf, clientRoleId] = await Promise.all([
        readHullsByIds(organizationId, hullIds), windowFacts(organizationId, hullIds, operationId, w, nowMs), requireClientRoleId(organizationId),
    ]);
    const tiles = new Map<string, 'empty' | 'withheld' | NodeHullFacts>();
    for (const n of nodes) {
        const row = n.user_ship_id === null ? undefined : hulls.get(n.user_ship_id);
        const hidden = !row || (!row.org_owned && claimOf(row.claim_level) === 'private') || ownerExcluded(row, clientRoleId);
        tiles.set(n.id, n.user_ship_id === null ? 'empty' : (hidden || !row ? 'withheld' : hullFacts(row, wf)));
    }
    const tileOf = (n: NodeLite) => tiles.get(n.id) ?? 'withheld';
    const judged = (n: NodeLite) => { const t = tileOf(n); return t === 'empty' || t === 'withheld' ? t : nodeUnachievableReasons(t); };
    const achievable = diagramAchievable(nodes.map(judged)) !== false;
    if (achievable) return { achievable, commanderIds: [] };
    const affected = elements.filter((e) => {
        if (e.fleet_group_id === null) return false;
        const mine = nodes.filter((n) => n.element_id === e.id);
        return mine.some((n) => { const r = judged(n); return r !== 'empty' && r !== 'withheld' && r.length > 0; })
            || elementHollow(mine.map((n) => { const t = tileOf(n); return t === 'empty' || t === 'withheld' ? t : { flyable: tileFlyable(t) }; })) === true;
    }).map((e) => e.fleet_group_id as number);
    const groups = await readGroupsOf(organizationId, [...new Set(affected)]);
    const commanderIds = [...new Set([...groups.values()].flatMap((g) => (typeof g.commander_id === 'number' ? [g.commander_id] : [])))];
    return { achievable, commanderIds };
}
