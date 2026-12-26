/**
 * The diagram writers. The reads are lib/db/fleetDiagramReads.ts.
 *
 * Every writer is fleet staff's (`fleet:manage`, asked again here behind the dispatcher's map), org-scoped and fail
 * closed on a missing org. A missing, archived or another org's diagram, element or slot is the ONE "Diagram not found."
 * (a SecurityDenial, no oracle), an element of another diagram included, and so is a diagram attached to an operation the
 * actor does not read in FULL (Operations on): no writer's answer tells them it is attached. A command group another
 * org's is refused before it is written; a hull is the ONE "Ship not found." when the actor's `hullAccess` is `none` (or
 * its owner left), and an operation the actor does not read in FULL through its projection is its own not found. Every other refusal is a word
 * (lib/fleet/refusals.ts). The grid's rules are lib/fleet/diagrams.ts's (footprints, cells, the caps 200 / 24 / 120).
 *
 *   createDiagram   blank, from a shipped template (its groups and empty slots), from a diagram (a slot whose hull is
 *                   withheld on the diagram left out and counted, never described by its want) or from an operation the
 *                   actor reads in full (its ships' models as empty slots, by size and role; a ship with no model or no
 *                   known size left out, counted). renameDiagram, archiveDiagram (one on a live operation by its staff;
 *                   once it has closed, or with Operations off, by any fleet officer; its operation kept as the record),
 *                   saveTemplate (a copy that carries wants, never a hull, a withheld hull's slot left out). addElement,
 *                   updateElement (its slots travel with it; a slot that would leave it is refused), removeElement (its
 *                   slots stay, loose). placeNode a hull (its want taken from it at placement; a member's Private hull
 *                   never, its owner's own included, DIAGRAM_PRIVATE) or an empty slot (a size and a role), at a cell:
 *                   the footprint inside the grid and its group, no other tile under it, 120 at most; or a hull into an
 *                   empty slot (`nodeId`), the slot's want becoming the hull's. moveNode per-slot compare-and-set on the
 *                   cell the mover saw (`expectedAt`), STALE in words otherwise. clearNode the hull off (the slot keeps
 *                   its want: an honest empty slot), or `remove` the slot; a slot whose hull is withheld on the diagram
 *                   is removed, never left describing it. setNodeWant an empty slot's size and role.
 *                   clearHullFromDiagrams retireHull's (fleetRegister.ts): the hull off every slot, each keeping its
 *                   want. attachDiagram the operation's ORBAT, by someone who runs it (isOperationStaff, not the read's
 *                   visibility), before it closes (OP_CLOSED); taking it off needs the same of the operation it is on;
 *                   one diagram an operation; nothing at all with Operations off. bookDiagram Book all, for an operation
 *                   the actor reads in full (else NOT_ATTACHED, as for none): each ship through requestBooking (an
 *                   org-owned ship booked, a member's ASKED, never booked unasked); a ship the actor may not see counted,
 *                   never named; results per ship. diagramHeartbeat, endDiagramEdit, readDiagramEditors presence (the
 *                   wiki's 30 s beat and 90 s window).
 *
 * Each write touches the diagram's `updated_at` / `updated_by` (best-effort) and emits `fleet_update { diagramId }`.
 */
import { supabase, handleSupabaseError, broadcastToOrg, isModuleOn } from './common.js';
import { SecurityDenial, RenderableDenial, isOpaqueServerError } from '../errors.js';
import { log as baseLog } from '../log.js';
import { permissionSatisfied } from '../permissionImplications.js';
import { clientRoleIdOf, fleetManages, fleetRefusal, hullFactsOf, hullIdOf, hullNotFound, ownerExcluded, readHull, readHullsByIds, requireClientRoleId, type HullRow } from './fleetFilters.js';
import type { FleetBookingActor } from './fleetBookings.js';
import { requestBooking } from './fleetRequests.js';
import { userHoldsPermission } from './permissionHolders.js';
import { isOnRoster } from './opPhase.js';
import { hasLiveRunGrant } from './opGrants.js';
import { isOperationStaff, operationVerdict, operationViewerFlags, type OperationReader } from '../operations/projection.js';
import { hullAccess, type FleetViewer } from '../fleet/claim.js';
import { capabilityOf, isCapabilityGroup, type CapabilityGroup } from '../fleet/capability.js';
import { isHullSize, sizeOf, type HullSize } from '../fleet/sizes.js';
import {
    DIAGRAMS_PER_ORG_MAX, ELEMENTS_PER_DIAGRAM_MAX, TILES_PER_DIAGRAM_MAX, GRID_CELLS,
    areaInside, areasOverlap, diagramNameOf, elementAreaProblem, elementNameOf, elementPurposeOf, footprintOf, isCell, isDiagramKind,
    tileArea, tileFitsGrid, DIAGRAM_PRESENCE_WINDOW_MS, type Area, type DiagramKind,
} from '../fleet/diagrams.js';
import { diagramTemplateOf } from '../fleet/diagramTemplates.js';
import { OperationStatus, type HydratedOperation } from '../../types.js';

const log = baseLog.child({ module: 'db.fleetDiagrams' });

/** The actor: the dispatcher's user (id, permissions, clearance and markers for an operation's projection). */
export interface DiagramActor extends FleetViewer {
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
}

export const DIAGRAM_NOT_FOUND = 'Diagram not found.';
export const DIAGRAM_GROUP_NOT_FOUND = 'Command group not found.';
export const DIAGRAM_OPERATION_NOT_FOUND = 'Operation not found.';
const STAFF_ONLY = 'Only fleet staff can draw diagrams.';

/** The columns each writer reads (and builder 2's readers reuse: read-parity). */
export const DIAGRAM_COLS = 'id, name, kind, is_template, from_template, operation_id, archived_at';
export const ELEMENT_COLS = 'id, diagram_id, name, purpose, col, row, cols, rows, sort_order, fleet_group_id';
export const NODE_COLS = 'id, diagram_id, element_id, user_ship_id, want_capability, want_size, col, row, sort_order';

export interface DiagramHead { id: string; name: string; kind: DiagramKind; is_template: boolean; from_template: string | null; operation_id: string | null; archived_at: string | null }
export interface ElementLite { id: string; diagram_id: string; name: string; purpose: string; col: number; row: number; cols: number; rows: number; sort_order: number; fleet_group_id: number | null }
export interface NodeLite { id: string; diagram_id: string; element_id: string | null; user_ship_id: number | null; want_capability: CapabilityGroup | null; want_size: HullSize; col: number; row: number; sort_order: number }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuidOf = (v: unknown): string | null => (typeof v === 'string' && UUID_RE.test(v) ? v.toLowerCase() : null);
const INT4_MAX = 2_147_483_647;
const groupIdOf = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= INT4_MAX ? v : null);
/** A marker list read past this is incomplete: the operation is then read as hidden (fail closed). */
const OP_MARKER_CAP = 200;

const refuse = fleetRefusal;

function requireOrg(organizationId: string, fn: string): void {
    if (!organizationId) throw new Error(`${fn}: organizationId is required`);
}

/** fleet:manage, through the ladder (the dispatcher's map asks first; a direct caller is held here too). */
function requireManage(organizationId: string, actor: DiagramActor): void {
    if (!fleetManages(actor)) {
        throw new SecurityDenial(STAFF_ONLY, { auditEvent: 'authz.permission_denied', fields: { organizationId, userId: actor.id } });
    }
}

function diagramNotFound(organizationId: string, actor: { id: number }, fields: Record<string, unknown>): SecurityDenial {
    return new SecurityDenial(DIAGRAM_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actor.id, ...fields } });
}

const emit = (organizationId: string, diagramId: string): void => { void broadcastToOrg(organizationId, 'fleet_update', { diagramId }); };

/** The diagram's stamp for the library's order (best-effort: the write it follows has landed). */
async function touch(organizationId: string, diagramId: string, actorId: number): Promise<void> {
    const { error } = await supabase.from('fleet_diagrams').update({ updated_at: new Date().toISOString(), updated_by: actorId })
        .eq('id', diagramId).eq('organization_id', organizationId);
    if (error) log.warn('diagram stamp not written', { organizationId, diagramId, code: (error as { code?: string }).code });
}

async function after(organizationId: string, diagramId: string, actorId: number): Promise<void> {
    await touch(organizationId, diagramId, actorId);
    emit(organizationId, diagramId);
}

// ── The by-id asserts ────────────────────────────────

/**
 * A LIVE diagram of this org (a template is one) the actor may see, or the ONE "Diagram not found.". One attached to an
 * operation the actor does not read in FULL (`attachmentHidden`) is not theirs at all, as on the reads: no writer's
 * answer (archive's and attach's staff rule included) tells them it is attached.
 */
export async function assertDiagramInOrg(organizationId: string, actor: DiagramActor, rawId: unknown): Promise<DiagramHead> {
    requireOrg(organizationId, 'assertDiagramInOrg');
    const id = uuidOf(rawId);
    if (!id) throw diagramNotFound(organizationId, actor, { diagramId: null });
    const { data, error } = await supabase.from('fleet_diagrams').select(DIAGRAM_COLS)
        .eq('id', id).eq('organization_id', organizationId).is('archived_at', null).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the diagram' });
    if (!data) throw diagramNotFound(organizationId, actor, { diagramId: id });
    const d = data as unknown as DiagramHead;
    if (await attachmentHidden(organizationId, actor, d)) {
        throw new SecurityDenial(DIAGRAM_NOT_FOUND, { auditEvent: 'authz.operation_hidden.denied', fields: { organizationId, userId: actor.id, diagramId: id } });
    }
    return d;
}

/**
 * Is this diagram attached to an operation the actor does not read in FULL (operationReadInFull: a draft, a PIN stub,
 * over their clearance, no operations:view)? With Operations off the attachment is dormant: the diagram is every fleet
 * reader's loose one (nothing shows an operation then), so it is never hidden for it.
 */
async function attachmentHidden(organizationId: string, actor: DiagramActor, d: DiagramHead): Promise<boolean> {
    if (d.operation_id === null) return false;
    if (!(await isModuleOn(organizationId, 'operations'))) return false;
    return (await operationReadInFull(organizationId, actor, d.operation_id)) === null;
}

/** An element of THIS diagram of this org (an element of another diagram is never named), or the ONE not found. */
export async function assertElementInDiagram(organizationId: string, actor: { id: number }, diagramId: string, rawId: unknown): Promise<ElementLite> {
    requireOrg(organizationId, 'assertElementInDiagram');
    const id = uuidOf(rawId);
    if (!id) throw diagramNotFound(organizationId, actor, { diagramId, elementId: null });
    const { data, error } = await supabase.from('fleet_diagram_elements').select(ELEMENT_COLS)
        .eq('id', id).eq('organization_id', organizationId).eq('diagram_id', diagramId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the group' });
    if (!data) throw diagramNotFound(organizationId, actor, { diagramId, elementId: id });
    return data as unknown as ElementLite;
}

/** A command group (`fleet_groups`) of this org, or a SecurityDenial before anything is written. */
export async function assertDiagramGroupInOrg(organizationId: string, actorId: number, rawId: unknown): Promise<number> {
    requireOrg(organizationId, 'assertDiagramGroupInOrg');
    const id = groupIdOf(rawId);
    const { data, error } = id === null ? { data: null, error: null } : await supabase.from('fleet_groups').select('id')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the command group' });
    if (!data) throw new SecurityDenial(DIAGRAM_GROUP_NOT_FOUND, { auditEvent: 'authz.cross_org.denied', fields: { organizationId, userId: actorId, fleetGroupId: id } });
    return id as number;
}

/** An element by id, its diagram live and this org's, or the ONE not found. */
async function loadElement(organizationId: string, actor: DiagramActor, rawId: unknown): Promise<{ element: ElementLite; diagram: DiagramHead }> {
    const id = uuidOf(rawId);
    if (!id) throw diagramNotFound(organizationId, actor, { elementId: null });
    const { data, error } = await supabase.from('fleet_diagram_elements').select(ELEMENT_COLS)
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the group' });
    if (!data) throw diagramNotFound(organizationId, actor, { elementId: id });
    const element = data as unknown as ElementLite;
    return { element, diagram: await assertDiagramInOrg(organizationId, actor, element.diagram_id) };
}

/** A slot by id, its diagram live and this org's, or the ONE not found. */
export async function assertNodeInOrg(organizationId: string, actor: DiagramActor, rawId: unknown): Promise<{ node: NodeLite; diagram: DiagramHead }> {
    requireOrg(organizationId, 'assertNodeInOrg');
    const id = uuidOf(rawId);
    if (!id) throw diagramNotFound(organizationId, actor, { nodeId: null });
    const { data, error } = await supabase.from('fleet_diagram_nodes').select(NODE_COLS)
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the slot' });
    if (!data) throw diagramNotFound(organizationId, actor, { nodeId: id });
    const node = data as unknown as NodeLite;
    return { node, diagram: await assertDiagramInOrg(organizationId, actor, node.diagram_id) };
}

// ── Reads the writers check against ──────────────────────────────────────────────────────────────────────────────

async function readNodes(organizationId: string, diagramId: string): Promise<NodeLite[]> {
    const { data, error } = await supabase.from('fleet_diagram_nodes').select(NODE_COLS)
        .eq('organization_id', organizationId).eq('diagram_id', diagramId)
        .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(TILES_PER_DIAGRAM_MAX + 1);
    handleSupabaseError({ error, message: 'Failed to read the diagram' });
    return (data ?? []) as unknown as NodeLite[];
}

async function readElements(organizationId: string, diagramId: string): Promise<ElementLite[]> {
    const { data, error } = await supabase.from('fleet_diagram_elements').select(ELEMENT_COLS)
        .eq('organization_id', organizationId).eq('diagram_id', diagramId)
        .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(ELEMENTS_PER_DIAGRAM_MAX + 1);
    handleSupabaseError({ error, message: 'Failed to read the diagram' });
    return (data ?? []) as unknown as ElementLite[];
}

const nodeArea = (n: Pick<NodeLite, 'col' | 'row' | 'want_size'>): Area => tileArea({ col: n.col, row: n.row, size: n.want_size });
const nextOrder = (rows: ReadonlyArray<{ sort_order: number }>): number => rows.reduce((m, r) => Math.max(m, r.sort_order), -1) + 1;

/** A slot as the actor sees it: its footprint, or the one cell a withheld ship is drawn as (its size never told). */
interface SeenTile { id: string; area: Area; withheld: boolean }

/**
 * The diagram's slots as THIS actor sees them (the read's rule, `drawnFor`): a slot whose ship is withheld (a member's Private
 * hull, a gone owner's or a Client's) is the one cell the canvas draws, never its ship's footprint, so no fit judged against it
 * tells its size. A read error throws (fail closed).
 */
async function seenTiles(organizationId: string, actor: DiagramActor, nodes: readonly NodeLite[]): Promise<SeenTile[]> {
    const hullIds = nodes.flatMap((n) => (n.user_ship_id === null ? [] : [n.user_ship_id]));
    if (hullIds.length === 0) return nodes.map((n) => ({ id: n.id, area: nodeArea(n), withheld: false }));
    const [hulls, clientRoleId] = await Promise.all([readHullsByIds(organizationId, hullIds), requireClientRoleId(organizationId)]);
    return nodes.map((n) => {
        const withheld = n.user_ship_id !== null && !drawnFor(hulls.get(n.user_ship_id), actor, clientRoleId);
        return { id: n.id, area: withheld ? { col: n.col, row: n.row, cols: 1, rows: 1 } : nodeArea(n), withheld };
    });
}

/** A tile at a cell: on the grid, inside its group, over no other tile as the actor sees it (`self` excepted). Throws the word. */
function assertTileFits(
    organizationId: string, actorId: number,
    tile: { col: number; row: number; size: HullSize }, element: Area | null, seen: readonly SeenTile[], self: string | null,
): void {
    const fields = { userId: actorId };
    if (!isCell(tile.col, tile.row) || !tileFitsGrid(tile)) throw refuse(organizationId, 'OFF_GRID', fields);
    if (element && !areaInside(tileArea(tile), element)) throw refuse(organizationId, 'NOT_INSIDE', fields);
    const area = tileArea(tile);
    if (seen.some((n) => n.id !== self && areasOverlap(n.area, area))) throw refuse(organizationId, 'CELL_TAKEN', fields);
}

/** A unique violation on a slot write, in words: the one-hull index, else the cell. */
function slotUniqueRefusal(organizationId: string, actorId: number, error: unknown): never {
    const e = error as { code?: string; message?: string } | null;
    if (e?.code === '23505') {
        throw refuse(organizationId, /one_hull/.test(e.message ?? '') ? 'ON_DIAGRAM' : 'CELL_TAKEN', { userId: actorId });
    }
    handleSupabaseError({ error, message: 'Failed to write the slot' });
    throw new Error('Failed to write the slot');
}

// ── Hulls on a diagram ───────────────────────────────────────────────────────────────────────────────────────────

/** What placing a hull takes from it: its size and role (the want), once the actor is shown to see it. */
interface PlaceableHull { id: number; size: HullSize; capability: CapabilityGroup }

/**
 * A hull the actor may put on a diagram: this org's, its `hullAccess` for the actor not `none`, its owner not gone (a
 * departed member's or a Client's hull is out of every list) — else the ONE "Ship not found."; retired, or of no known
 * size, in words.
 */
async function placeableHull(organizationId: string, actor: DiagramActor, rawId: unknown): Promise<PlaceableHull> {
    const id = hullIdOf(rawId);
    const row = id === null ? null : await readHull(organizationId, id);
    if (!row) throw hullNotFound(organizationId, actor, rawId);
    const facts = hullFactsOf(row);
    if (hullAccess(facts, actor, fleetManages(actor)) === 'none') throw hullNotFound(organizationId, actor, rawId);
    if (ownerExcluded(row, await requireClientRoleId(organizationId))) throw hullNotFound(organizationId, actor, rawId);
    // Withheld on a diagram for every reader, its owner too: never drawn, so its size and role are never stored as a want.
    if (!facts.orgOwned && facts.claimLevel === 'private') throw refuse(organizationId, 'DIAGRAM_PRIVATE', { userId: actor.id, userShipId: row.id });
    if (facts.archived) throw refuse(organizationId, 'HULL_RETIRED', { userId: actor.id, userShipId: row.id });
    const size = sizeOf(row.ship?.size);
    if (!size) throw refuse(organizationId, 'SIZE_UNKNOWN', { userId: actor.id, userShipId: row.id });
    return { id: row.id, size, capability: capabilityOf(row.ship) };
}

/**
 * A hull placed a moment ago is read again: retired meanwhile (its retire cleared the slots before this one was
 * written), the slot gives it up and the write is refused. Unreadable counts as retired (fail closed).
 */
async function releaseIfRetired(organizationId: string, actorId: number, nodeId: string, userShipId: number): Promise<void> {
    const row = await readHull(organizationId, userShipId).catch(() => null);
    if (row && !hullFactsOf(row).archived) return;
    const { error } = await supabase.from('fleet_diagram_nodes').update({ user_ship_id: null })
        .eq('id', nodeId).eq('organization_id', organizationId).eq('user_ship_id', userShipId);
    handleSupabaseError({ error, message: 'Failed to write the slot' });
    throw refuse(organizationId, 'HULL_RETIRED', { userId: actorId, userShipId });
}

/**
 * Is this hull drawn on a diagram for this actor (the read's rule, fleetDiagramReads.ts drawnHull)? This org's and read,
 * not a member's Private hull (withheld for every reader, its owner too), its owner not gone, `hullAccess` not `none`.
 * A slot whose hull is not is never described: its want is that hull's own size and role.
 */
function drawnFor(row: HullRow | undefined, actor: DiagramActor, clientRoleId: number): row is HullRow {
    if (!row) return false;
    const facts = hullFactsOf(row);
    if (!facts.orgOwned && facts.claimLevel === 'private') return false;
    if (ownerExcluded(row, clientRoleId)) return false;
    return hullAccess(facts, actor, fleetManages(actor)) !== 'none';
}

/** Reading 23 (retireHull, fleetRegister.ts): its own light module (fleetDiagramClear.ts), re-exported here. */
export { clearHullFromDiagrams } from './fleetDiagramClear.js';

// ── An operation, through its projection ───────────────────────────────────────────────────────────

/**
 * An operation of THIS org the actor reads in FULL, as its projection decides (projectOperationForViewer's verdict:
 * clearance and markers with the host-org manage bypass, a draft only to its staff, deputies and roster, a PIN operation
 * a stub to anyone else), behind the read's own gates (Operations on, operations:view or manage). Null otherwise: another
 * org's, hidden, a stub, or a marker list past its cap. A read error throws (fail closed).
 */
export async function operationReadInFull(organizationId: string, actor: DiagramActor, rawId: unknown): Promise<{ id: string; name: string; status: string } | null> {
    requireOrg(organizationId, 'operationReadInFull');
    const id = uuidOf(rawId);
    if (!id) return null;
    const perms = [...(actor.permissions ?? [])];
    if (!permissionSatisfied(perms, 'operations:view') && !permissionSatisfied(perms, 'operations:manage')) return null;
    if (!(await isModuleOn(organizationId, 'operations'))) return null;
    const { data, error } = await supabase.from('operations').select('id, name, status, type, owner_id, clearance_level, is_special')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the operation' });
    if (!data) return null;
    const op = data as { id: string; name: string; status: string; type: string; owner_id: number | null; clearance_level: number | null; is_special: boolean | null };
    const { data: marks, error: markErr } = await supabase.from('operation_limiting_markers').select('marker_id')
        .eq('operation_id', op.id).order('marker_id', { ascending: true }).limit(OP_MARKER_CAP + 1);
    handleSupabaseError({ error: markErr, message: 'Failed to read the operation' });
    const markRows = (marks ?? []) as Array<{ marker_id: number }>;
    if (markRows.length > OP_MARKER_CAP) return null;
    const viewer: OperationReader = { id: actor.id, organizationId, permissions: perms, clearanceLevel: actor.clearanceLevel ?? null, limitingMarkers: actor.limitingMarkers ?? null };
    const [onRoster, liveRunGrant] = await Promise.all([isOnRoster(op.id, actor.id), hasLiveRunGrant(organizationId, op.id, actor.id)]);
    const source = {
        id: op.id, status: op.status, type: op.type as HydratedOperation['type'], organizationId,
        ownerId: op.owner_id ?? undefined, isSpecial: op.is_special === true, clearanceLevel: op.clearance_level ?? 0,
        limitingMarkers: markRows.map((m) => ({ id: m.marker_id })),
    };
    const flags = operationViewerFlags(source, viewer, { onRoster, liveRunGrant });
    return operationVerdict(source, viewer, flags) === 'full' ? { id: op.id, name: op.name, status: op.status } : null;
}

// ── Creating a diagram ───────────────────────────────────────────────────────────────────────────────────────────

/** What a new diagram starts with: its groups, and its slots (an element by its index in `elements`). */
interface Seed {
    kind: DiagramKind | null;
    fromTemplate: string | null;
    elements: Array<{ name: string; purpose: string; col: number; row: number; cols: number; rows: number; fleet_group_id: number | null }>;
    nodes: Array<{ element: number | null; user_ship_id: number | null; want_capability: CapabilityGroup | null; want_size: HullSize; col: number; row: number }>;
    /** An operation's ships left out (no model, or no known size). */
    leftOut: number;
}

/**
 * Lay tiles out row by row from the top left, each on its footprint, never overlapping; null when they do not fit the
 * grid. Pure (an operation's ships have no drawn places of their own).
 */
export function packTiles(sizes: readonly HullSize[]): Array<{ col: number; row: number }> | null {
    const out: Array<{ col: number; row: number }> = [];
    let col = 0; let row = 0; let shelf = 0;
    for (const size of sizes) {
        const f = footprintOf(size);
        if (col + f.cols > GRID_CELLS) { row += shelf; col = 0; shelf = 0; }
        if (row + f.rows > GRID_CELLS) return null;
        out.push({ col, row });
        col += f.cols;
        shelf = Math.max(shelf, f.rows);
    }
    return out;
}

/**
 * A diagram's groups and slots as a seed. A hull drawn for the actor comes across (`keepHulls`) while live, else as its
 * want; a slot whose hull is withheld on the diagram (`drawnFor`: a member's Private hull, a gone owner's or a Client's,
 * one `hullAccess` hides) is left out and counted in `leftOut`, never copied as an empty slot of that hull's size and role.
 */
async function seedFromDiagram(organizationId: string, actor: DiagramActor, source: DiagramHead, keepHulls: boolean): Promise<Seed> {
    const [elements, nodes] = await Promise.all([readElements(organizationId, source.id), readNodes(organizationId, source.id)]);
    if (elements.length > ELEMENTS_PER_DIAGRAM_MAX) throw refuse(organizationId, 'ELEMENTS_FULL', { userId: actor.id });
    if (nodes.length > TILES_PER_DIAGRAM_MAX) throw refuse(organizationId, 'DIAGRAM_FULL', { userId: actor.id });
    const index = new Map(elements.map((e, i) => [e.id, i]));
    const ids = nodes.map((n) => n.user_ship_id).filter((v): v is number => typeof v === 'number');
    let hulls = new Map<number, HullRow>();
    let clientRoleId = 0;
    if (ids.length > 0) [hulls, clientRoleId] = await Promise.all([readHullsByIds(organizationId, ids), requireClientRoleId(organizationId)]);
    let leftOut = 0;
    const seeded: Seed['nodes'] = [];
    for (const n of nodes) {
        let userShipId: number | null = null;
        if (n.user_ship_id !== null) {
            const row = hulls.get(n.user_ship_id);
            if (!drawnFor(row, actor, clientRoleId)) { leftOut += 1; continue; }
            if (keepHulls && !hullFactsOf(row).archived) userShipId = row.id;
        }
        seeded.push({
            element: n.element_id === null ? null : (index.get(n.element_id) ?? null),
            user_ship_id: userShipId, want_capability: n.want_capability, want_size: n.want_size, col: n.col, row: n.row,
        });
    }
    return {
        kind: source.kind, fromTemplate: source.from_template, leftOut,
        elements: elements.map((e) => ({ name: e.name, purpose: e.purpose, col: e.col, row: e.row, cols: e.cols, rows: e.rows, fleet_group_id: e.fleet_group_id })),
        nodes: seeded,
    };
}

/** An operation's ships (its top-level slots with a model) as empty slots by size and role, packed from the top left. */
async function seedFromOperation(organizationId: string, actor: DiagramActor, rawId: unknown): Promise<Seed> {
    const op = await operationReadInFull(organizationId, actor, rawId);
    if (!op) {
        throw new SecurityDenial(DIAGRAM_OPERATION_NOT_FOUND, { auditEvent: 'authz.operation_hidden.denied', fields: { organizationId, userId: actor.id, operationId: uuidOf(rawId) } });
    }
    // operation_ship_slots has no org of its own: guarded through its operation, asserted in this org just above.
    const { data, error } = await supabase.from('operation_ship_slots').select('id, ship_id, sort_order')
        .eq('operation_id', op.id).is('parent_slot_id', null)
        .order('sort_order', { ascending: true }).order('id', { ascending: true }).limit(TILES_PER_DIAGRAM_MAX + 1);
    handleSupabaseError({ error, message: 'Failed to read the operation\'s ships' });
    const slots = (data ?? []) as Array<{ id: number; ship_id: number | null }>;
    if (slots.length > TILES_PER_DIAGRAM_MAX) throw refuse(organizationId, 'DIAGRAM_FULL', { userId: actor.id });
    const modelIds = [...new Set(slots.map((s) => s.ship_id).filter((v): v is number => typeof v === 'number'))];
    const models = new Map<number, { size: string | null; role: string | null; career: string | null }>();
    if (modelIds.length > 0) {
        const { data: ships, error: shipErr } = await supabase.from('platform_ships').select('id, size, role, career').in('id', modelIds).limit(modelIds.length);
        handleSupabaseError({ error: shipErr, message: 'Failed to read the operation\'s ships' });
        for (const s of (ships ?? []) as Array<{ id: number; size: string | null; role: string | null; career: string | null }>) models.set(s.id, s);
    }
    const wants: Array<{ size: HullSize; capability: CapabilityGroup }> = [];
    let leftOut = 0;
    for (const s of slots) {
        const m = s.ship_id === null ? undefined : models.get(s.ship_id);
        const size = m ? sizeOf(m.size) : null;
        if (!m || !size) { leftOut += 1; continue; }
        wants.push({ size, capability: capabilityOf(m) });
    }
    const places = packTiles(wants.map((w) => w.size));
    if (!places) throw refuse(organizationId, 'DIAGRAM_FULL', { userId: actor.id });
    return {
        kind: null, fromTemplate: null, leftOut, elements: [],
        nodes: wants.map((w, i) => ({ element: null, user_ship_id: null, want_capability: w.capability, want_size: w.size, col: places[i].col, row: places[i].row })),
    };
}

function seedFromTemplate(organizationId: string, actorId: number, key: string): Seed {
    const t = diagramTemplateOf(key);
    if (!t) throw refuse(organizationId, 'TEMPLATE_UNKNOWN', { userId: actorId });
    return {
        kind: t.kind, fromTemplate: t.key, leftOut: 0,
        elements: t.elements.map((e) => ({ name: e.name, purpose: e.purpose, col: e.col, row: e.row, cols: e.cols, rows: e.rows, fleet_group_id: null })),
        nodes: t.elements.flatMap((e, i) => e.slots.map((s) => ({ element: i, user_ship_id: null, want_capability: s.capability, want_size: s.size, col: s.col, row: s.row }))),
    };
}

async function assertDiagramHeadroom(organizationId: string, actorId: number): Promise<void> {
    const { count, error } = await supabase.from('fleet_diagrams').select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId).is('archived_at', null);
    handleSupabaseError({ error, message: 'Failed to count the diagrams' });
    if (count === null || count === undefined || count >= DIAGRAMS_PER_ORG_MAX) throw refuse(organizationId, 'DIAGRAMS_FULL', { userId: actorId });
}

/** Write a diagram with its seed; a failed group or slot write takes the diagram away again (nothing half-made). */
async function writeDiagram(
    organizationId: string, actorId: number, head: { name: string; kind: DiagramKind; isTemplate: boolean; fromTemplate: string | null }, seed: Seed,
): Promise<string> {
    const { data, error } = await supabase.from('fleet_diagrams').insert({
        organization_id: organizationId, name: head.name, kind: head.kind, is_template: head.isTemplate,
        from_template: head.fromTemplate, created_by: actorId, updated_by: actorId,
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to create the diagram' });
    const diagramId = String((data as { id: string }).id);
    try {
        const elementIds: string[] = [];
        if (seed.elements.length > 0) {
            const { data: els, error: elErr } = await supabase.from('fleet_diagram_elements')
                .insert(seed.elements.map((e, i) => ({ organization_id: organizationId, diagram_id: diagramId, ...e, sort_order: i })))
                .select('id, sort_order');
            handleSupabaseError({ error: elErr, message: 'Failed to create the diagram' });
            for (const e of (els ?? []) as Array<{ id: string; sort_order: number }>) elementIds[e.sort_order] = e.id;
        }
        if (seed.nodes.length > 0) {
            const { error: nodeErr } = await supabase.from('fleet_diagram_nodes').insert(seed.nodes.map((n, i) => ({
                organization_id: organizationId, diagram_id: diagramId,
                element_id: n.element === null ? null : (elementIds[n.element] ?? null),
                user_ship_id: n.user_ship_id, want_capability: n.want_capability, want_size: n.want_size, col: n.col, row: n.row, sort_order: i,
            })));
            handleSupabaseError({ error: nodeErr, message: 'Failed to create the diagram' });
        }
    } catch (e) {
        const { error: undoErr } = await supabase.from('fleet_diagrams').delete().eq('id', diagramId).eq('organization_id', organizationId);
        if (undoErr) log.warn('a half-made diagram was not taken away', { organizationId, diagramId });
        throw e;
    }
    return diagramId;
}

/**
 * fleet:create_diagram { name, kind, from }: `blank`, `template:<key>`, `diagram:<id>` or `operation:<uuid>`. The source
 * is read (and refused) before anything is written; `kind` defaults to a template's or a diagram's own.
 */
export async function createDiagram(input: { organizationId: string; actor: DiagramActor; name: unknown; kind?: unknown; from: unknown }): Promise<{ diagramId: string; leftOut: number }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'createDiagram');
    requireManage(organizationId, actor);
    const name = diagramNameOf(input.name);
    if (!name) throw refuse(organizationId, 'DIAGRAM_NAME', { userId: actor.id });
    const from = typeof input.from === 'string' ? input.from : '';
    const sep = from.indexOf(':');
    const [source, ref] = sep < 0 ? [from, ''] : [from.slice(0, sep), from.slice(sep + 1)];
    let seed: Seed;
    if (from === 'blank') seed = { kind: null, fromTemplate: null, elements: [], nodes: [], leftOut: 0 };
    else if (source === 'template') seed = seedFromTemplate(organizationId, actor.id, ref);
    else if (source === 'diagram') seed = await seedFromDiagram(organizationId, actor, await assertDiagramInOrg(organizationId, actor, ref), true);
    else if (source === 'operation') seed = await seedFromOperation(organizationId, actor, ref);
    else throw refuse(organizationId, 'DIAGRAM_FROM', { userId: actor.id });
    const kind = input.kind === undefined || input.kind === null ? seed.kind : input.kind;
    if (!isDiagramKind(kind)) throw refuse(organizationId, 'DIAGRAM_KIND', { userId: actor.id });
    await assertDiagramHeadroom(organizationId, actor.id);
    const diagramId = await writeDiagram(organizationId, actor.id, { name, kind, isTemplate: false, fromTemplate: seed.fromTemplate }, seed);
    emit(organizationId, diagramId);
    return { diagramId, leftOut: seed.leftOut };
}

/** fleet:save_template { diagramId, name? }: a copy as an org template, carrying wants and never a hull (a withheld hull's slot left out, counted). */
export async function saveTemplate(input: { organizationId: string; actor: DiagramActor; diagramId: unknown; name?: unknown }): Promise<{ diagramId: string; leftOut: number }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'saveTemplate');
    requireManage(organizationId, actor);
    const source = await assertDiagramInOrg(organizationId, actor, input.diagramId);
    const name = input.name === undefined || input.name === null ? source.name : diagramNameOf(input.name);
    if (!name) throw refuse(organizationId, 'DIAGRAM_NAME', { userId: actor.id });
    const seed = await seedFromDiagram(organizationId, actor, source, false);
    await assertDiagramHeadroom(organizationId, actor.id);
    const diagramId = await writeDiagram(organizationId, actor.id, { name, kind: source.kind, isTemplate: true, fromTemplate: source.from_template }, seed);
    emit(organizationId, diagramId);
    return { diagramId, leftOut: seed.leftOut };
}

/** fleet:rename_diagram { diagramId, name }. */
export async function renameDiagram(input: { organizationId: string; actor: DiagramActor; diagramId: unknown; name: unknown }): Promise<{ diagramId: string; name: string }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'renameDiagram');
    requireManage(organizationId, actor);
    const d = await assertDiagramInOrg(organizationId, actor, input.diagramId);
    const name = diagramNameOf(input.name);
    if (!name) throw refuse(organizationId, 'DIAGRAM_NAME', { userId: actor.id });
    const { data, error } = await supabase.from('fleet_diagrams').update({ name, updated_at: new Date().toISOString(), updated_by: actor.id })
        .eq('id', d.id).eq('organization_id', organizationId).is('archived_at', null).select('id');
    handleSupabaseError({ error, message: 'Failed to rename the diagram' });
    if (!Array.isArray(data) || data.length === 0) throw diagramNotFound(organizationId, actor, { diagramId: d.id });
    emit(organizationId, d.id);
    return { diagramId: d.id, name };
}

/** Archive's own words for an operation's diagram the actor reads but does not run. */
export const DIAGRAM_ARCHIVE_NOT_RUN = 'Only someone who runs that operation can archive its diagram.';

/**
 * May the actor archive the diagram on this operation (one they read in full: assertDiagramInOrg hides the rest)? A
 * live operation's ORBAT only by its staff (isOperationStaff). Once it has closed, or with Operations off, any fleet
 * officer: the drawing stays, its `operation_id` kept as the record, and an archived diagram leaves the 200.
 */
async function assertMayArchiveOn(organizationId: string, actor: DiagramActor, operationId: string): Promise<void> {
    if (!(await isModuleOn(organizationId, 'operations'))) return;
    const { data, error } = await supabase.from('operations').select('id, status, owner_id')
        .eq('id', operationId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the operation' });
    const op = data as { id: string; status: string; owner_id: number | null } | null;
    // Gone meanwhile (its delete sets the link null): the compare-and-set below answers for it.
    if (!op || op.status === OperationStatus.Concluded) return;
    const reader: OperationReader = { id: actor.id, organizationId, permissions: [...(actor.permissions ?? [])] };
    if (isOperationStaff({ organizationId, ownerId: op.owner_id ?? undefined }, reader)) return;
    throw new SecurityDenial(DIAGRAM_ARCHIVE_NOT_RUN, { auditEvent: 'authz.operation_staff.denied', fields: { organizationId, userId: actor.id, operationId: op.id } });
}

/**
 * fleet:archive_diagram { diagramId }: out of the library for good (its drawing kept; nothing restores it here), its
 * `operation_id` left as the record (the one-an-operation index holds live rows only, so its operation is free again).
 * One on a live operation takes that ORBAT away, so it needs the operation's staff (`DIAGRAM_ARCHIVE_NOT_RUN`); once it
 * has closed, or with Operations off, any fleet officer. A compare-and-set on the operation it was on.
 */
export async function archiveDiagram(input: { organizationId: string; actor: DiagramActor; diagramId: unknown }): Promise<{ archived: true }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'archiveDiagram');
    requireManage(organizationId, actor);
    const d = await assertDiagramInOrg(organizationId, actor, input.diagramId);
    const current = d.operation_id === null ? null : d.operation_id.toLowerCase();
    if (current !== null) await assertMayArchiveOn(organizationId, actor, current);
    const nowIso = new Date().toISOString();
    let q = supabase.from('fleet_diagrams').update({ archived_at: nowIso, archived_by: actor.id, updated_at: nowIso, updated_by: actor.id })
        .eq('id', d.id).eq('organization_id', organizationId).is('archived_at', null);
    q = current === null ? q.is('operation_id', null) : q.eq('operation_id', current);
    const { data, error } = await q.select('id');
    handleSupabaseError({ error, message: 'Failed to archive the diagram' });
    if (!Array.isArray(data) || data.length === 0) {
        // Archived meanwhile is the ONE not found; attached or moved meanwhile, STALE.
        await assertDiagramInOrg(organizationId, actor, d.id);
        throw refuse(organizationId, 'STALE', { userId: actor.id, diagramId: d.id });
    }
    emit(organizationId, d.id);
    return { archived: true };
}

// ── Elements (a diagram's framed groups) ────────────────────────────────────────────────────────────────────────

function elementArea(organizationId: string, actorId: number, raw: { col: unknown; row: unknown; cols: unknown; rows: unknown }): Area {
    const a = raw as Area;
    if (elementAreaProblem(a) !== null) throw refuse(organizationId, 'ELEMENT_AREA', { userId: actorId });
    return { col: a.col, row: a.row, cols: a.cols, rows: a.rows };
}

/** fleet:add_element { diagramId, name, purpose?, col, row, cols, rows, fleetGroupId? }. */
export async function addElement(input: {
    organizationId: string; actor: DiagramActor; diagramId: unknown; name: unknown; purpose?: unknown;
    col: unknown; row: unknown; cols: unknown; rows: unknown; fleetGroupId?: unknown;
}): Promise<{ elementId: string }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'addElement');
    requireManage(organizationId, actor);
    const d = await assertDiagramInOrg(organizationId, actor, input.diagramId);
    const name = elementNameOf(input.name);
    if (!name) throw refuse(organizationId, 'ELEMENT_NAME', { userId: actor.id });
    const purpose = elementPurposeOf(input.purpose);
    if (purpose === null) throw refuse(organizationId, 'ELEMENT_PURPOSE', { userId: actor.id });
    const area = elementArea(organizationId, actor.id, input);
    const groupId = input.fleetGroupId === undefined || input.fleetGroupId === null ? null : await assertDiagramGroupInOrg(organizationId, actor.id, input.fleetGroupId);
    const elements = await readElements(organizationId, d.id);
    if (elements.length >= ELEMENTS_PER_DIAGRAM_MAX) throw refuse(organizationId, 'ELEMENTS_FULL', { userId: actor.id });
    const { data, error } = await supabase.from('fleet_diagram_elements').insert({
        organization_id: organizationId, diagram_id: d.id, name, purpose, ...area, sort_order: nextOrder(elements), fleet_group_id: groupId,
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to add the group' });
    await after(organizationId, d.id, actor.id);
    return { elementId: String((data as { id: string }).id) };
}

/**
 * fleet:update_element { elementId, name?, purpose?, col?, row?, cols?, rows?, fleetGroupId? (null unlinks) }. Its slots
 * travel with it (each by the frame's move); one that would leave the frame or the grid is refused (ELEMENT_TOO_SMALL),
 * one landing on another tile CELL_TAKEN. Each slot's move is a compare-and-set on its cell.
 */
export async function updateElement(input: {
    organizationId: string; actor: DiagramActor; elementId: unknown; name?: unknown; purpose?: unknown;
    col?: unknown; row?: unknown; cols?: unknown; rows?: unknown; fleetGroupId?: unknown;
}): Promise<{ elementId: string; moved: number }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'updateElement');
    requireManage(organizationId, actor);
    const { element, diagram } = await loadElement(organizationId, actor, input.elementId);
    const patch: Record<string, unknown> = {};
    if (input.name !== undefined) {
        const name = elementNameOf(input.name);
        if (!name) throw refuse(organizationId, 'ELEMENT_NAME', { userId: actor.id });
        patch.name = name;
    }
    if (input.purpose !== undefined) {
        const purpose = elementPurposeOf(input.purpose);
        if (purpose === null) throw refuse(organizationId, 'ELEMENT_PURPOSE', { userId: actor.id });
        patch.purpose = purpose;
    }
    if (input.fleetGroupId !== undefined) {
        patch.fleet_group_id = input.fleetGroupId === null ? null : await assertDiagramGroupInOrg(organizationId, actor.id, input.fleetGroupId);
    }
    const next = elementArea(organizationId, actor.id, {
        col: input.col ?? element.col, row: input.row ?? element.row, cols: input.cols ?? element.cols, rows: input.rows ?? element.rows,
    });
    // The slots moved so far, put back (each by a compare-and-set on the cell it was moved to) when a later slot or the
    // frame's own write fails: never a frame left behind with part of its slots outside it.
    const movedSlots: NodeLite[] = [];
    let dc = 0; let dr = 0;
    const putBack = async (): Promise<void> => {
        // The reverse of the moves' order: each step restores a layout that held a moment before.
        for (const n of [...movedSlots].reverse()) {
            const { data, error } = await supabase.from('fleet_diagram_nodes').update({ col: n.col, row: n.row })
                .eq('id', n.id).eq('organization_id', organizationId).eq('col', n.col + dc).eq('row', n.row + dr).select('id');
            if (error || !Array.isArray(data) || data.length === 0) log.warn('a group move was not put back whole', { organizationId, diagramId: diagram.id, nodeId: n.id });
        }
        emit(organizationId, diagram.id);
    };
    try {
        if (next.col !== element.col || next.row !== element.row || next.cols !== element.cols || next.rows !== element.rows) {
            Object.assign(patch, next);
            dc = next.col - element.col; dr = next.row - element.row;
            const nodes = await readNodes(organizationId, diagram.id);
            const seen = await seenTiles(organizationId, actor, nodes);
            const mine = nodes.filter((n) => n.element_id === element.id);
            const others = seen.filter((s, i) => nodes[i].element_id !== element.id);
            // A withheld ship's own footprint is not the actor's to know, so its group is neither moved nor resized.
            if (seen.some((s, i) => s.withheld && nodes[i].element_id === element.id)) throw refuse(organizationId, 'KEPT_PRIVATE_GROUP', { userId: actor.id });
            for (const n of mine) {
                const t = { col: n.col + dc, row: n.row + dr, size: n.want_size };
                if (!isCell(t.col, t.row) || !tileFitsGrid(t) || !areaInside(tileArea(t), next)) throw refuse(organizationId, 'ELEMENT_TOO_SMALL', { userId: actor.id });
                if (others.some((o) => areasOverlap(o.area, tileArea(t)))) throw refuse(organizationId, 'CELL_TAKEN', { userId: actor.id });
            }
            if (dc !== 0 || dr !== 0) {
                // Furthest along the move first, so no slot lands on a cell another of its own still holds.
                const order = [...mine].sort((a, b) => (b.col * dc + b.row * dr) - (a.col * dc + a.row * dr));
                for (const n of order) {
                    const { data, error } = await supabase.from('fleet_diagram_nodes').update({ col: n.col + dc, row: n.row + dr })
                        .eq('id', n.id).eq('organization_id', organizationId).eq('col', n.col).eq('row', n.row).select('id');
                    if (error) slotUniqueRefusal(organizationId, actor.id, error);
                    if (!Array.isArray(data) || data.length === 0) throw refuse(organizationId, 'STALE', { userId: actor.id });
                    movedSlots.push(n);
                }
            }
        }
        if (Object.keys(patch).length > 0) {
            const { data, error } = await supabase.from('fleet_diagram_elements').update(patch)
                .eq('id', element.id).eq('organization_id', organizationId).eq('diagram_id', diagram.id).select('id');
            handleSupabaseError({ error, message: 'Failed to change the group' });
            if (!Array.isArray(data) || data.length === 0) throw diagramNotFound(organizationId, actor, { elementId: element.id });
        }
    } catch (e) {
        if (movedSlots.length > 0) await putBack();
        throw e;
    }
    if (Object.keys(patch).length > 0) await after(organizationId, diagram.id, actor.id);
    return { elementId: element.id, moved: movedSlots.length };
}

/** fleet:remove_element { elementId }: the frame goes; its slots stay where they are, loose (039's SET NULL, written first). */
export async function removeElement(input: { organizationId: string; actor: DiagramActor; elementId: unknown }): Promise<{ removed: true }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'removeElement');
    requireManage(organizationId, actor);
    const { element, diagram } = await loadElement(organizationId, actor, input.elementId);
    const { error: looseErr } = await supabase.from('fleet_diagram_nodes').update({ element_id: null })
        .eq('organization_id', organizationId).eq('diagram_id', diagram.id).eq('element_id', element.id);
    handleSupabaseError({ error: looseErr, message: 'Failed to remove the group' });
    const { error } = await supabase.from('fleet_diagram_elements').delete()
        .eq('id', element.id).eq('organization_id', organizationId).eq('diagram_id', diagram.id);
    handleSupabaseError({ error, message: 'Failed to remove the group' });
    await after(organizationId, diagram.id, actor.id);
    return { removed: true };
}

// ── Slots (nodes) ─────────────────────────────────────────────────────────────────────────────────────────────────

/** An empty slot's want from the wire: a size, and a role or none. */
function wantOf(organizationId: string, actorId: number, size: unknown, capability: unknown): { size: HullSize; capability: CapabilityGroup | null } {
    if (!isHullSize(size)) throw refuse(organizationId, 'WANT_SIZE', { userId: actorId });
    if (capability !== undefined && capability !== null && !isCapabilityGroup(capability)) throw refuse(organizationId, 'WANT_ROLE', { userId: actorId });
    return { size, capability: (capability ?? null) as CapabilityGroup | null };
}

/**
 * fleet:place_node. A new slot { diagramId, col, row, elementId?, userShipId? | wantSize, wantCapability? }: a hull
 * (its size and role taken as the slot's want, so it leaves an honest empty slot if it goes) or an empty slot. Or a hull
 * into an empty slot { nodeId, userShipId }: the slot's want becomes the hull's, its footprint checked again; a slot
 * filled, moved or regrouped meanwhile is STALE. A template holds no hull.
 */
export async function placeNode(input: {
    organizationId: string; actor: DiagramActor; diagramId?: unknown; nodeId?: unknown; userShipId?: unknown;
    col?: unknown; row?: unknown; elementId?: unknown; wantSize?: unknown; wantCapability?: unknown;
}): Promise<{ nodeId: string }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'placeNode');
    requireManage(organizationId, actor);
    const fields = { userId: actor.id };
    const withHull = input.userShipId !== undefined && input.userShipId !== null;

    if (input.nodeId !== undefined && input.nodeId !== null) {
        const { node, diagram } = await assertNodeInOrg(organizationId, actor, input.nodeId);
        if (!withHull) throw refuse(organizationId, 'WANT_OF_HULL', fields);
        if (diagram.is_template) throw refuse(organizationId, 'TEMPLATE_HULL', fields);
        if (node.user_ship_id !== null) throw refuse(organizationId, 'CELL_TAKEN', fields);
        const hull = await placeableHull(organizationId, actor, input.userShipId);
        const nodes = await readNodes(organizationId, diagram.id);
        if (nodes.some((n) => n.user_ship_id === hull.id)) throw refuse(organizationId, 'ON_DIAGRAM', fields);
        const element = node.element_id === null ? null : await assertElementInDiagram(organizationId, actor, diagram.id, node.element_id);
        assertTileFits(organizationId, actor.id, { col: node.col, row: node.row, size: hull.size }, element, await seenTiles(organizationId, actor, nodes), node.id);
        // The fit holds at the cell and in the group it was checked against: moved meanwhile is STALE.
        let q = supabase.from('fleet_diagram_nodes')
            .update({ user_ship_id: hull.id, want_size: hull.size, want_capability: hull.capability })
            .eq('id', node.id).eq('organization_id', organizationId).is('user_ship_id', null).eq('col', node.col).eq('row', node.row);
        q = node.element_id === null ? q.is('element_id', null) : q.eq('element_id', node.element_id);
        const { data, error } = await q.select('id');
        if (error) slotUniqueRefusal(organizationId, actor.id, error);
        if (!Array.isArray(data) || data.length === 0) throw refuse(organizationId, 'STALE', fields);
        await releaseIfRetired(organizationId, actor.id, node.id, hull.id);
        await after(organizationId, diagram.id, actor.id);
        return { nodeId: node.id };
    }

    const diagram = await assertDiagramInOrg(organizationId, actor, input.diagramId);
    const element = input.elementId === undefined || input.elementId === null ? null : await assertElementInDiagram(organizationId, actor, diagram.id, input.elementId);
    if (!isCell(input.col, input.row)) throw refuse(organizationId, 'OFF_GRID', fields);
    const col = input.col as number; const row = input.row as number;
    let want: { size: HullSize; capability: CapabilityGroup | null };
    let hullId: number | null = null;
    if (withHull) {
        if (diagram.is_template) throw refuse(organizationId, 'TEMPLATE_HULL', fields);
        const hull = await placeableHull(organizationId, actor, input.userShipId);
        want = { size: hull.size, capability: hull.capability };
        hullId = hull.id;
    } else {
        want = wantOf(organizationId, actor.id, input.wantSize, input.wantCapability);
    }
    const nodes = await readNodes(organizationId, diagram.id);
    if (nodes.length >= TILES_PER_DIAGRAM_MAX) throw refuse(organizationId, 'DIAGRAM_FULL', fields);
    if (hullId !== null && nodes.some((n) => n.user_ship_id === hullId)) throw refuse(organizationId, 'ON_DIAGRAM', fields);
    assertTileFits(organizationId, actor.id, { col, row, size: want.size }, element, await seenTiles(organizationId, actor, nodes), null);
    const { data, error } = await supabase.from('fleet_diagram_nodes').insert({
        organization_id: organizationId, diagram_id: diagram.id, element_id: element?.id ?? null, user_ship_id: hullId,
        want_capability: want.capability, want_size: want.size, col, row, sort_order: nextOrder(nodes),
    }).select('id').single();
    if (error) slotUniqueRefusal(organizationId, actor.id, error);
    const nodeId = String((data as { id: string }).id);
    if (hullId !== null) await releaseIfRetired(organizationId, actor.id, nodeId, hullId);
    await after(organizationId, diagram.id, actor.id);
    return { nodeId };
}

/**
 * fleet:move_node { nodeId, col, row, elementId?, expectedAt: { col, row } }. Per-slot compare-and-set: it moves only
 * while it still sits at `expectedAt`, the cell the mover saw, in the group the read found (else STALE). `elementId` absent keeps its group, null
 * takes it out of any, an id puts it in that group of this diagram.
 */
export async function moveNode(input: {
    organizationId: string; actor: DiagramActor; nodeId: unknown; col: unknown; row: unknown; elementId?: unknown; expectedAt: unknown;
}): Promise<{ nodeId: string; col: number; row: number }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'moveNode');
    requireManage(organizationId, actor);
    const fields = { userId: actor.id };
    const { node, diagram } = await assertNodeInOrg(organizationId, actor, input.nodeId);
    const at = (input.expectedAt ?? null) as { col?: unknown; row?: unknown } | null;
    if (!at || typeof at !== 'object' || !isCell(at.col, at.row)) throw refuse(organizationId, 'MOVE_FROM', fields);
    if (node.col !== at.col || node.row !== at.row) throw refuse(organizationId, 'STALE', fields);
    const elementId = input.elementId === undefined ? node.element_id : input.elementId;
    const element = elementId === null ? null : await assertElementInDiagram(organizationId, actor, diagram.id, elementId);
    if (!isCell(input.col, input.row)) throw refuse(organizationId, 'OFF_GRID', fields);
    const col = input.col as number; const row = input.row as number;
    const nodes = await readNodes(organizationId, diagram.id);
    const seen = await seenTiles(organizationId, actor, nodes);
    // A withheld ship is one cell to the mover: its own footprint, judged at a new cell, would tell its size.
    if (seen.some((s) => s.id === node.id && s.withheld)) throw refuse(organizationId, 'KEPT_PRIVATE_MOVE', fields);
    assertTileFits(organizationId, actor.id, { col, row, size: node.want_size }, element, seen, node.id);
    // The cell the mover saw, and the group this read found: a group change made meanwhile is never written over.
    let q = supabase.from('fleet_diagram_nodes').update({ col, row, element_id: element?.id ?? null })
        .eq('id', node.id).eq('organization_id', organizationId).eq('col', at.col as number).eq('row', at.row as number);
    q = node.element_id === null ? q.is('element_id', null) : q.eq('element_id', node.element_id);
    const { data, error } = await q.select('id');
    if (error) slotUniqueRefusal(organizationId, actor.id, error);
    if (!Array.isArray(data) || data.length === 0) throw refuse(organizationId, 'STALE', fields);
    await after(organizationId, diagram.id, actor.id);
    return { nodeId: node.id, col, row };
}

/**
 * fleet:clear_node { nodeId, remove? }: the hull off (the slot keeps its want), or `remove: true` takes the slot away. A
 * slot whose hull is withheld on the diagram (`drawnFor`) is taken away: its want is that hull's, never shown as an empty slot.
 */
export async function clearNode(input: { organizationId: string; actor: DiagramActor; nodeId: unknown; remove?: unknown }): Promise<{ nodeId: string; removed: boolean }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'clearNode');
    requireManage(organizationId, actor);
    const { node, diagram } = await assertNodeInOrg(organizationId, actor, input.nodeId);
    let removed = input.remove === true;
    if (!removed && node.user_ship_id !== null) {
        const [row, clientRoleId] = await Promise.all([readHull(organizationId, node.user_ship_id), requireClientRoleId(organizationId)]);
        if (!drawnFor(row ?? undefined, actor, clientRoleId)) removed = true;
    }
    const q = removed
        ? supabase.from('fleet_diagram_nodes').delete().eq('id', node.id).eq('organization_id', organizationId).eq('diagram_id', diagram.id)
        : supabase.from('fleet_diagram_nodes').update({ user_ship_id: null }).eq('id', node.id).eq('organization_id', organizationId).eq('diagram_id', diagram.id);
    const { error } = await q;
    handleSupabaseError({ error, message: 'Failed to clear the slot' });
    await after(organizationId, diagram.id, actor.id);
    return { nodeId: node.id, removed };
}

/** fleet:set_node_want { nodeId, wantSize, wantCapability }: an EMPTY slot's size and role (a filled slot's are its hull's). */
export async function setNodeWant(input: { organizationId: string; actor: DiagramActor; nodeId: unknown; wantSize: unknown; wantCapability?: unknown }): Promise<{ nodeId: string }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'setNodeWant');
    requireManage(organizationId, actor);
    const fields = { userId: actor.id };
    const { node, diagram } = await assertNodeInOrg(organizationId, actor, input.nodeId);
    if (node.user_ship_id !== null) throw refuse(organizationId, 'WANT_OF_HULL', fields);
    const want = wantOf(organizationId, actor.id, input.wantSize, input.wantCapability);
    const element = node.element_id === null ? null : await assertElementInDiagram(organizationId, actor, diagram.id, node.element_id);
    const nodes = await readNodes(organizationId, diagram.id);
    assertTileFits(organizationId, actor.id, { col: node.col, row: node.row, size: want.size }, element, await seenTiles(organizationId, actor, nodes), node.id);
    // The fit holds at the cell and in the group it was checked against: moved meanwhile is STALE.
    let q = supabase.from('fleet_diagram_nodes').update({ want_size: want.size, want_capability: want.capability })
        .eq('id', node.id).eq('organization_id', organizationId).is('user_ship_id', null).eq('col', node.col).eq('row', node.row);
    q = node.element_id === null ? q.is('element_id', null) : q.eq('element_id', node.element_id);
    const { data, error } = await q.select('id');
    handleSupabaseError({ error, message: 'Failed to change the slot' });
    if (!Array.isArray(data) || data.length === 0) throw refuse(organizationId, 'STALE', fields);
    await after(organizationId, diagram.id, actor.id);
    return { nodeId: node.id };
}

// ── Attach ──────────────

/** One answer for an operation the actor does not run: missing, another org's, or not theirs to run (no oracle). */
export const DIAGRAM_OP_NOT_RUN = 'Only someone who runs that operation can attach a diagram to it.';

/**
 * An operation of THIS org the actor RUNS (`isOperationStaff`: operations:manage in the host org, or its owner; never
 * the read's visibility), Operations on; else the ONE refusal. Concluded answers OP_CLOSED (the staff may know it).
 */
async function operationTheActorRuns(organizationId: string, actor: DiagramActor, rawId: unknown): Promise<string> {
    const id = uuidOf(rawId);
    const notRun = () => new SecurityDenial(DIAGRAM_OP_NOT_RUN, { auditEvent: 'authz.operation_staff.denied', fields: { organizationId, userId: actor.id, operationId: id } });
    if (!id || !(await isModuleOn(organizationId, 'operations'))) throw notRun();
    const { data, error } = await supabase.from('operations').select('id, status, owner_id')
        .eq('id', id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the operation' });
    const op = data as { id: string; status: string; owner_id: number | null } | null;
    if (!op) throw notRun();
    const reader: OperationReader = { id: actor.id, organizationId, permissions: [...(actor.permissions ?? [])] };
    if (!isOperationStaff({ organizationId, ownerId: op.owner_id ?? undefined }, reader)) throw notRun();
    if (op.status === OperationStatus.Concluded) throw refuse(organizationId, 'OP_CLOSED', { userId: actor.id, operationId: op.id });
    return op.id;
}

/**
 * fleet:attach_diagram { diagramId, operationId | null } (fleet:manage, and the operation's staff): the diagram becomes
 * the operation's ORBAT, or is taken off it. Taking it off (or moving it) needs the staff of the operation it is on,
 * before that one closes; a template is never attached; one live diagram an operation (a race is the unique index's,
 * read in words). A compare-and-set on the operation the actor saw, so two attaches never both land. With Operations
 * off nothing is attached or taken off, a loose diagram's "take it off" included (the one refusal for all, since every
 * diagram then reads as loose): the answer never tells which are attached.
 */
export async function attachDiagram(input: { organizationId: string; actor: DiagramActor; diagramId: unknown; operationId: unknown }): Promise<{ diagramId: string; operationId: string | null }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'attachDiagram');
    requireManage(organizationId, actor);
    const d = await assertDiagramInOrg(organizationId, actor, input.diagramId);
    if (d.is_template) throw refuse(organizationId, 'TEMPLATE_ATTACH', { userId: actor.id, diagramId: d.id });
    if (!(await isModuleOn(organizationId, 'operations'))) {
        throw new SecurityDenial(DIAGRAM_OP_NOT_RUN, { auditEvent: 'authz.operation_staff.denied', fields: { organizationId, userId: actor.id, diagramId: d.id } });
    }
    const target = input.operationId === null ? null : await operationTheActorRuns(organizationId, actor, input.operationId);
    const current = d.operation_id === null ? null : d.operation_id.toLowerCase();
    if (current === target) return { diagramId: d.id, operationId: target };
    if (current !== null) await operationTheActorRuns(organizationId, actor, current);
    if (target !== null) {
        const { data: taken, error: takenErr } = await supabase.from('fleet_diagrams').select('id')
            .eq('organization_id', organizationId).eq('operation_id', target).is('archived_at', null).neq('id', d.id).limit(1);
        handleSupabaseError({ error: takenErr, message: "Failed to read the operation's diagram" });
        if (((taken ?? []) as unknown[]).length > 0) throw refuse(organizationId, 'OP_HAS_DIAGRAM', { userId: actor.id, operationId: target });
    }
    let q = supabase.from('fleet_diagrams').update({ operation_id: target, unachievable_told_at: null, updated_at: new Date().toISOString(), updated_by: actor.id })
        .eq('id', d.id).eq('organization_id', organizationId).is('archived_at', null);
    q = current === null ? q.is('operation_id', null) : q.eq('operation_id', current);
    const { data, error } = await q.select('id');
    if ((error as { code?: string } | null)?.code === '23505') throw refuse(organizationId, 'OP_HAS_DIAGRAM', { userId: actor.id, operationId: target });
    handleSupabaseError({ error, message: 'Failed to attach the diagram' });
    if (!Array.isArray(data) || data.length === 0) throw refuse(organizationId, 'STALE', { userId: actor.id, diagramId: d.id });
    emit(organizationId, d.id);
    return { diagramId: d.id, operationId: target };
}

// ── Book all ─────────────────────────

export type BookAllOutcome = 'booked' | 'asked' | 'refused';
export interface BookAllResult { nodeId: string; userShipId: number; outcome: BookAllOutcome; words?: string; code?: string }

/** The actor as the booking writers read them (the dispatcher's user). */
export type BookAllActor = DiagramActor & FleetBookingActor;

/** A per-ship refusal in words the actor may read (an opaque server error never is). */
function bookAllRefusal(e: unknown): { words: string; code?: string } {
    if (e instanceof RenderableDenial) return { words: e.message, code: e.clientCode };
    if (e instanceof Error && !isOpaqueServerError(e) && !(e.cause !== undefined && isOpaqueServerError(e.cause))) return { words: e.message };
    return { words: 'This ship could not be booked.' };
}

/**
 * fleet:book_diagram { diagramId } (fleet:manage): every ship on the attached operation's diagram, one at a time, through
 * the existing writer (`requestBooking`): an org-owned ship (or the actor's own) is booked for the operation's window
 * (`createFleetBooking`, a clash naming the other operation only when the actor could read it); a member's ship is ASKED
 * of its owner, never booked unasked. A ship the actor may not see is counted in `withheld`, never named. Results per
 * ship, in the diagram's order; one ship's refusal never stops the rest. An operation the actor does not read in FULL
 * (operationReadInFull: Operations off, a draft or a PIN stub they are not admitted to, over their clearance) answers as no
 * operation at all (NOT_ATTACHED): the answer never tells them it is attached.
 */
export async function bookDiagram(input: { organizationId: string; actor: BookAllActor; diagramId: unknown }): Promise<{ results: BookAllResult[]; withheld: number }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'bookDiagram');
    requireManage(organizationId, actor);
    const d = await assertDiagramInOrg(organizationId, actor, input.diagramId);
    const op = d.operation_id ? await operationReadInFull(organizationId, actor, d.operation_id) : null;
    if (!op) throw refuse(organizationId, 'NOT_ATTACHED', { userId: actor.id, diagramId: d.id });
    if (op.status === OperationStatus.Concluded) throw refuse(organizationId, 'OP_CLOSED', { userId: actor.id, operationId: op.id });
    const nodes = (await readNodes(organizationId, d.id)).filter((n): n is NodeLite & { user_ship_id: number } => typeof n.user_ship_id === 'number');
    const [hulls, clientRoleId] = await Promise.all([readHullsByIds(organizationId, nodes.map((n) => n.user_ship_id)), requireClientRoleId(organizationId)]);
    const results: BookAllResult[] = [];
    let withheld = 0;
    for (const n of nodes) {
        const row = hulls.get(n.user_ship_id);
        if (!drawnFor(row, actor, clientRoleId)) { withheld++; continue; }
        try {
            const booking = await requestBooking({ organizationId, userShipId: row.id, operationId: op.id, actor });
            results.push({ nodeId: n.id, userShipId: row.id, outcome: booking.state === 'requested' ? 'asked' : 'booked' });
        } catch (e) {
            // A hull that became unseeable between the read and its booking is withheld, never named.
            if (e instanceof SecurityDenial && !(e instanceof RenderableDenial)) { withheld++; continue; }
            results.push({ nodeId: n.id, userShipId: row.id, outcome: 'refused', ...bookAllRefusal(e) });
        }
    }
    return { results, withheld };
}

// ── Presence (the wiki's model: diagram_heartbeat every 30 s, a claim live for 90 s; nothing is broadcast) ────────

/** Claims read for one diagram's editors (a diagram is drawn by a handful; past this the answer is logged as cut). */
const EDITOR_CLAIMS_READ = 200;

/**
 * Who else has this diagram open: claims within DIAGRAM_PRESENCE_WINDOW_MS of live members, never on the system Client
 * ROLE ID, holding fleet:manage (each read through the ladder; one that cannot be checked is not shown). The Client role
 * unplaced shows nobody (fail closed). Member ids, ascending; `self` left out.
 */
export async function readDiagramEditors(organizationId: string, diagramId: string, self: number | null, nowMs = Date.now()): Promise<number[]> {
    requireOrg(organizationId, 'readDiagramEditors');
    const since = new Date(nowMs - DIAGRAM_PRESENCE_WINDOW_MS).toISOString();
    const { data, error } = await supabase.from('fleet_diagram_editors').select('user_id')
        .eq('organization_id', organizationId).eq('diagram_id', diagramId).gte('seen_at', since)
        .order('user_id', { ascending: true }).limit(EDITOR_CLAIMS_READ);
    handleSupabaseError({ error, message: 'Failed to read who has the diagram open' });
    const claims = (data ?? []) as Array<{ user_id: number }>;
    if (claims.length >= EDITOR_CLAIMS_READ) log.warn('diagram presence: the claims read reached its ceiling', { organizationId });
    const want = [...new Set(claims.map((c) => c.user_id))].filter((id) => Number.isInteger(id) && id > 0 && id !== self);
    if (want.length === 0) return [];
    const clientRoleId = await clientRoleIdOf(organizationId).catch(() => null);
    if (clientRoleId === null) {
        log.warn('diagram presence: the Client role could not be placed; no editor shown', { organizationId });
        return [];
    }
    const { data: users, error: userErr } = await supabase.from('users').select('id, role_id')
        .eq('organization_id', organizationId).in('id', want).is('deleted_at', null).order('id', { ascending: true }).limit(want.length);
    handleSupabaseError({ error: userErr, message: 'Failed to read who has the diagram open' });
    const out: number[] = [];
    for (const u of (users ?? []) as Array<{ id: number; role_id: number | null }>) {
        if (u.role_id === clientRoleId) continue;
        try {
            if (await userHoldsPermission(organizationId, u.id, 'fleet:manage')) out.push(u.id);
        } catch {
            log.warn('diagram presence: an editor could not be checked; not shown', { organizationId });
        }
    }
    return out.sort((a, b) => a - b);
}

/** fleet:diagram_heartbeat { diagramId } (fleet:manage): the actor's own claim stamped now; answers the other editors. */
export async function diagramHeartbeat(input: { organizationId: string; actor: DiagramActor; diagramId: unknown; nowMs?: number }): Promise<{ editorIds: number[] }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'diagramHeartbeat');
    requireManage(organizationId, actor);
    const d = await assertDiagramInOrg(organizationId, actor, input.diagramId);
    const nowMs = input.nowMs ?? Date.now();
    const { error } = await supabase.from('fleet_diagram_editors')
        .upsert({ organization_id: organizationId, diagram_id: d.id, user_id: actor.id, seen_at: new Date(nowMs).toISOString() }, { onConflict: 'organization_id,diagram_id,user_id' });
    handleSupabaseError({ error, message: 'Failed to keep the diagram open' });
    return { editorIds: await readDiagramEditors(organizationId, d.id, actor.id, nowMs) };
}

/** fleet:diagram_end_edit { diagramId } (fleet:manage): the actor's own claim removed. */
export async function endDiagramEdit(input: { organizationId: string; actor: DiagramActor; diagramId: unknown }): Promise<{ ended: true }> {
    const { organizationId, actor } = input;
    requireOrg(organizationId, 'endDiagramEdit');
    requireManage(organizationId, actor);
    const d = await assertDiagramInOrg(organizationId, actor, input.diagramId);
    const { error } = await supabase.from('fleet_diagram_editors').delete()
        .eq('organization_id', organizationId).eq('diagram_id', d.id).eq('user_id', actor.id);
    handleSupabaseError({ error, message: 'Failed to close the diagram' });
    return { ended: true };
}
