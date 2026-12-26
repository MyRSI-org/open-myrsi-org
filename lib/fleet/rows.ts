/**
 * Pure and import-light (the browser program may read the words beside them): each interface has the generated row's
 * keys exactly, its words narrowed to their vocabularies (tests/fleetPacketSchemaParity holds both to
 * lib/database.types.ts). Every by-id read of these tables is org-scoped by its `organization_id`.
 */
import type { HullCondition } from './condition.js';
import type { CapabilityGroup } from './capability.js';
import type { HullSize } from './sizes.js';
import type { LoanSource, ReturnOutcome } from './loans.js';
import type { RepairState } from './repairs.js';
import type { DiagramKind } from './diagrams.js';

/** fleet_loans: a hull out on loan. */
export interface FleetLoanRow {
    id: string;
    organization_id: string;
    user_ship_id: number;
    source: LoanSource;
    borrower_user_id: number | null;
    borrower_org_id: string | null;
    borrower_guest_user_id: number | null;
    borrower_label: string | null;
    alliance_term_id: string | null;
    issued_by: number | null;
    issued_at: string | null;
    due_at: string | null;
    condition_out: HullCondition | null;
    handover_note: string | null;
    extended_count: number;
    nudged_at: string | null;
    nudge_count: number;
    overdue_told: number;
    returned_at: string | null;
    returned_by: number | null;
    return_outcome: ReturnOutcome | null;
    condition_back: HullCondition | null;
    created_at: string;
}

/** fleet_repairs: a repair job on a hull. */
export interface FleetRepairRow {
    id: string;
    organization_id: string;
    user_ship_id: number;
    loan_id: string | null;
    operation_id: string | null;
    raised_by: number | null;
    raised_at: string;
    report: string;
    names_user_id: number | null;
    state: RepairState;
    assignee_user_id: number | null;
    assigned_by: number | null;
    assigned_at: string | null;
    fault: string | null;
    estimate: number | null;
    cost: number | null;
    ready_by: string | null;
    account_id: number | null;
    parts_request_id: string | null;
    closed_at: string | null;
    closed_by: number | null;
    charge_posted_at: string | null;
    version: number;
}

/** fleet_diagrams: a drawn formation or task, or a template. */
export interface FleetDiagramRow {
    id: string;
    organization_id: string;
    name: string;
    kind: DiagramKind;
    is_template: boolean;
    from_template: string | null;
    operation_id: string | null;
    created_by: number | null;
    updated_by: number | null;
    archived_by: number | null;
    created_at: string;
    updated_at: string;
    archived_at: string | null;
    unachievable_told_at: string | null;
}

/** fleet_diagram_elements: a named area of a diagram, linked to a command group if wanted. */
export interface FleetDiagramElementRow {
    id: string;
    organization_id: string;
    diagram_id: string;
    name: string;
    purpose: string;
    col: number;
    row: number;
    cols: number;
    rows: number;
    sort_order: number;
    fleet_group_id: number | null;
}

/** fleet_diagram_nodes: a slot (a hull, or empty with its want). */
export interface FleetDiagramNodeRow {
    id: string;
    organization_id: string;
    diagram_id: string;
    element_id: string | null;
    user_ship_id: number | null;
    want_capability: CapabilityGroup | null;
    want_size: HullSize;
    col: number;
    row: number;
    sort_order: number;
}

/** fleet_diagram_editors: who has a diagram open (presence; never exported). */
export interface FleetDiagramEditorRow {
    organization_id: string;
    diagram_id: string;
    user_id: number;
    seen_at: string;
}
