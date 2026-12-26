// An operation's ships (operation_ship_slots with their order), the roster and run grants the projection reads, a
// command group in each org, and a diagram of the OTHER org with a group and a slot. 039's diagram tables (their CHECKs,
// org-pair keys and uniques) are the fleet fake's own (tests/fixtures/fleetDb.ts).
//
// `diagramExt(hook)` is the fake's extension; `hook.staleNode`, when set to a slot id, answers the NEXT by-id read of
// that slot with the cell it held before (`hook.staleAt`): a concurrent move between a writer's read and its write.
import type { FakeDbExtension, FakeFleetDb, Row } from './fleetDb';
import { seedWorld, OTHER, OP, OP_OTHER, M } from './fleetWorld';

export * from './fleetWorld';

export const DGM = {
    other: 'd0000000-0000-4000-8000-0000000000a1',
    otherElement: 'd0000000-0000-4000-8000-0000000000a2',
    otherNode: 'd0000000-0000-4000-8000-0000000000a3',
} as const;
export const OTHER_GROUP = 60;

export interface StaleHook { staleNode: string | null; staleAt: { col: number; row: number } | null }

export function diagramExt(hook: StaleHook): FakeDbExtension {
    return {
        columns: {
            operation_ship_slots: ['sort_order', 'label'],
            operation_participants: ['operation_id', 'user_id', 'user_ship_id'],
            operation_grants: ['id', 'organization_id', 'operation_id', 'user_id', 'scope'],
        },
        uuidCols: ['operation_participants.operation_id', 'operation_grants.operation_id', 'operation_ship_slots.operation_id'],
        intercept: (call) => {
            // operationIdsReaderMaySee reads operations with their markers, a to-many embed this fake does not model: answer it here.
            if (call.table === 'operations' && call.verb === 'select' && (call.columns ?? '').includes('operation_limiting_markers(')) {
                const tables = STALE_ROWS.db?.tables ?? {};
                const hit = (o: Row) => call.filters.every(([op, col, v]) =>
                    op === 'eq' ? String(o[col]) === String(v) : op === 'in' ? (v as unknown[]).map(String).includes(String(o[col])) : true);
                const markers = tables.operation_limiting_markers ?? [];
                const data = (tables.operations ?? []).filter(hit).map((o) => ({
                    id: o.id, status: o.status, owner_id: o.owner_id, is_special: o.is_special, clearance_level: o.clearance_level,
                    limiting_markers: markers.filter((m) => m.operation_id === o.id).map((m) => ({ marker_id: m.marker_id })),
                }));
                return { data, error: null };
            }
            if (call.table !== 'fleet_diagram_nodes' || call.verb !== 'select' || !hook.staleNode || !hook.staleAt) return null;
            const byId = call.filters.find(([op, col, v]) => op === 'eq' && col === 'id' && v === hook.staleNode);
            if (!byId) return null;
            const at = hook.staleAt;
            hook.staleNode = null; hook.staleAt = null;
            const row = STALE_ROWS.read(byId[2] as string, at);
            return { data: row ? [row] : [], error: null };
        },
    };
}

// The stale read is built from the live row, so a by-id read sees everything as it was but the cell.
const STALE_ROWS = {
    db: null as FakeFleetDb | null,
    read(id: string, at: { col: number; row: number }): Row | null {
        const live = (this.db?.tables.fleet_diagram_nodes ?? []).find((n) => n.id === id);
        if (!live) return null;
        const { id: nid, diagram_id, element_id, user_ship_id, want_capability, want_size, sort_order } = live;
        return { id: nid, diagram_id, element_id, user_ship_id, want_capability, want_size, col: at.col, row: at.row, sort_order };
    },
};

export function seedDiagramWorld(db: FakeFleetDb): void {
    seedWorld(db);
    STALE_ROWS.db = db;
    db.tables.fleet_loans = [];
    db.tables.fleet_repairs = [];
    db.tables.settings = [];
    db.tables.fleet_groups.push({ id: OTHER_GROUP, organization_id: OTHER, name: 'Theirs', type: 'Wing', parent_id: null, commander_id: M.other, description: null, icon: null, sort_order: 10, updated_at: null, created_at: null });
    db.tables.operation_participants = [];
    db.tables.operation_grants = [];
    db.tables.operation_ship_slots = [
        // OP's ships: a Carrack (large), an Idris (capital), a slot with no model, and one crew seat under the Carrack.
        { id: 701, operation_id: OP, parent_slot_id: null, ship_id: 1, fleet_booking_id: null, updated_at: null, sort_order: 1, label: 'Lead' },
        { id: 702, operation_id: OP, parent_slot_id: null, ship_id: 4, fleet_booking_id: null, updated_at: null, sort_order: 2, label: 'Command' },
        { id: 703, operation_id: OP, parent_slot_id: null, ship_id: null, fleet_booking_id: null, updated_at: null, sort_order: 3, label: 'Spare' },
        { id: 704, operation_id: OP, parent_slot_id: 701, ship_id: null, fleet_booking_id: null, updated_at: null, sort_order: 4, label: 'Pilot' },
        { id: 705, operation_id: OP_OTHER, parent_slot_id: null, ship_id: 2, fleet_booking_id: null, updated_at: null, sort_order: 1, label: 'Theirs' },
    ];
    db.tables.fleet_diagrams = [
        { id: DGM.other, organization_id: OTHER, name: 'Their plan', kind: 'task', is_template: false, from_template: null, operation_id: null,
            created_by: M.other, updated_by: M.other, archived_by: null, created_at: null, updated_at: null, archived_at: null, unachievable_told_at: null },
    ];
    db.tables.fleet_diagram_elements = [
        { id: DGM.otherElement, organization_id: OTHER, diagram_id: DGM.other, name: 'Theirs', purpose: '', col: 0, row: 0, cols: 10, rows: 10, sort_order: 0, fleet_group_id: OTHER_GROUP },
    ];
    db.tables.fleet_diagram_nodes = [
        { id: DGM.otherNode, organization_id: OTHER, diagram_id: DGM.other, element_id: DGM.otherElement, user_ship_id: 9, want_capability: 'search_recovery', want_size: 'large', col: 0, row: 0, sort_order: 0 },
    ];
    db.tables.fleet_diagram_editors = [];
}
