/**
 * What reads a unit, a rank, a position, a certification or a specialisation — and what deleting one does to each
 * reader.
 *
 * The list is GENERATED, never authored. "Anything that starts reading unit membership appears in the read-by list
 * without somebody writing it down — which is also the only honest version of the delete warning." So this table is
 * pinned to the database's own foreign keys: tests/structureReaders.test.ts walks lib/database.types.ts (generated
 * from the schema) and fails when a foreign key into one of these tables is missing here, or a row here names a key
 * that does not exist. A new feature that keys onto a unit cannot ship without saying what a unit delete does to it.
 *
 * `effect` is the key's ON DELETE, which the generated types do not carry, so it is written here beside the migration
 * that set it: `cascade` (the reader's rows are deleted with it), `unlink` (SET NULL — the rows stay, unlinked) and
 * `blocks` (NO ACTION / RESTRICT — the delete is refused while a row points at it). `words` is what the page and the
 * delete's cascade list say (what goes AND what survives).
 *
 * Members who have LEFT the org still point at their old unit, rank and positions; the delete unlinks them first
 * (lib/db/structure.ts), so only live members block. That is the server's rule, not a key's, and is said there.
 *
 * Pure: imported by the server (counts, delete words) and the client (the "what reads this" panel).
 */

export type StructureTarget = 'units' | 'ranks' | 'personnel_positions' | 'certifications' | 'specialization_tags';
export const STRUCTURE_TARGETS: readonly StructureTarget[] = ['units', 'ranks', 'personnel_positions', 'certifications', 'specialization_tags'];

export type ReaderEffect = 'cascade' | 'unlink' | 'blocks';

export interface StructureReader {
    /** The table holding the foreign key. */
    readonly table: string;
    /** Its column; an org-pair key (organization_id, col) as the generated types carry it, "organization_id,col". */
    readonly column: string;
    /** The key's constraint name (as lib/database.types.ts carries it). */
    readonly constraint: string;
    readonly effect: ReaderEffect;
    /** Plural noun words for the reader's rows ("member postings"). */
    readonly words: string;
    /** True when the reader's table has its own organization_id (a count scopes by it); false = guarded by the parent. */
    readonly orgScoped: boolean;
}

const r = (x: StructureReader): StructureReader => Object.freeze({ ...x });

/** Every foreign key into the five structure tables, with what a delete does to it. */
export const STRUCTURE_READERS: Readonly<Record<StructureTarget, readonly StructureReader[]>> = Object.freeze({
    units: Object.freeze([
        r({ table: 'users', column: 'unit_id', constraint: 'users_unit_id_fkey', effect: 'blocks', words: 'member postings', orgScoped: true }),
        r({ table: 'units', column: 'parent_unit_id', constraint: 'units_parent_unit_id_fkey', effect: 'blocks', words: 'units under it', orgScoped: true }),
        // An order IN FORCE or in DRAFT blocks; a revoked or expired order's row is unlinked by the delete, and its
        // unit_label keeps the history readable. No order ever widens to everyone (applies_to_all stays false).
        r({ table: 'government_order_scopes', column: 'unit_id', constraint: 'government_order_scopes_unit_id_fkey', effect: 'blocks', words: 'orders in force or in draft that name it', orgScoped: true }),
        r({ table: 'unit_posts', column: 'unit_id', constraint: 'unit_posts_unit_id_fkey', effect: 'cascade', words: 'unit posts', orgScoped: false }),
        r({ table: 'comms_nets', column: 'unit_id', constraint: 'comms_nets_unit_id_fkey', effect: 'cascade', words: 'unit net settings', orgScoped: true }),
        r({ table: 'comms_net_access', column: 'unit_id', constraint: 'comms_net_access_unit_id_fkey', effect: 'cascade', words: 'hear and speak rules naming it', orgScoped: true }),
        r({ table: 'operations', column: 'unit_id', constraint: 'operations_unit_id_fkey', effect: 'unlink', words: 'operations', orgScoped: true }),
        // 045: a wing head's unit, an org-pair key, SET NULL (reach_unit_id); the head keeps its reach, so it never reads as everyone's.
        r({ table: 'eam_messages', column: 'organization_id,reach_unit_id', constraint: 'eam_messages_reach_unit_fk', effect: 'unlink', words: 'emergency messages sent to it', orgScoped: true }),
        r({ table: 'operation_tasks', column: 'assigned_unit_id', constraint: 'operation_tasks_assigned_unit_id_fkey', effect: 'unlink', words: 'operation tasks', orgScoped: false }),
        r({ table: 'operation_command_nodes', column: 'assigned_unit_id', constraint: 'operation_command_nodes_assigned_unit_id_fkey', effect: 'unlink', words: 'command-node assignments', orgScoped: false }),
        r({ table: 'hr_transfer_requests', column: 'current_unit_id', constraint: 'hr_transfer_requests_current_unit_id_fkey', effect: 'unlink', words: 'transfer requests out of it', orgScoped: true }),
        r({ table: 'hr_transfer_requests', column: 'target_unit_id', constraint: 'hr_transfer_requests_target_unit_id_fkey', effect: 'unlink', words: 'transfer requests into it', orgScoped: true }),
        r({ table: 'personnel_positions', column: 'unit_id', constraint: 'personnel_positions_unit_id_fkey', effect: 'unlink', words: 'positions bound to it', orgScoped: true }),
        // A unit's kit ask, an org-pair key, CASCADE; the delete withdraws an open one and resolves its owed row first.
        r({ table: 'qm_unit_asks', column: 'organization_id,unit_id', constraint: 'qm_unit_asks_unit_fkey', effect: 'cascade', words: 'kit asks for it', orgScoped: true }),
        // A unit's event, an org-pair key, CASCADE; its events go, never unlinked; unlinked it would reach nobody's unit, and org_events_unit_pair refuses that.
        r({ table: 'org_events', column: 'organization_id,unit_id', constraint: 'org_events_unit_fkey', effect: 'cascade', words: 'events for this unit', orgScoped: true }),
        // A course meant for a unit's members, an org-pair key (organization_id, unit_id), SET NULL (unit_id); advice only, so the delete unlinks it.
        r({ table: 'academy_courses', column: 'organization_id,unit_id', constraint: 'academy_courses_unit_id_fkey', effect: 'unlink', words: 'courses meant for it', orgScoped: true }),
    ]),
    ranks: Object.freeze([
        r({ table: 'users', column: 'rank_id', constraint: 'users_rank_id_fkey', effect: 'blocks', words: 'members holding it', orgScoped: true }),
        r({ table: 'personnel_positions', column: 'min_rank_id', constraint: 'personnel_positions_min_rank_id_fkey', effect: 'blocks', words: 'positions whose minimum it is', orgScoped: true }),
        r({ table: 'rank_mappings', column: 'rank_id', constraint: 'rank_mappings_rank_id_fkey', effect: 'blocks', words: 'Discord roles mapped to it', orgScoped: true }),
        // An org-pair key (organization_id, min_rank_id), RESTRICT.
        r({ table: 'academy_courses', column: 'organization_id,min_rank_id', constraint: 'academy_courses_min_rank_id_fkey', effect: 'blocks', words: 'courses whose minimum it is', orgScoped: true }),
    ]),
    personnel_positions: Object.freeze([
        r({ table: 'users', column: 'position_id', constraint: 'users_position_id_fkey', effect: 'blocks', words: 'members holding it', orgScoped: true }),
        r({ table: 'users', column: 'secondary_position_id', constraint: 'users_secondary_position_id_fkey', effect: 'blocks', words: 'members holding it as a second position', orgScoped: true }),
        r({ table: 'hr_job_postings', column: 'position_id', constraint: 'hr_job_postings_position_id_fkey', effect: 'blocks', words: 'open listings for it (a draft, closed or filled one is unlinked)', orgScoped: true }),
        r({ table: 'user_hr_position_history', column: 'position_id', constraint: 'user_hr_position_history_position_id_fkey', effect: 'unlink', words: 'position history rows (kept with the name; 028)', orgScoped: true }),
        r({ table: 'position_requirements', column: 'position_id', constraint: 'position_requirements_position_id_fkey', effect: 'cascade', words: 'its requirements', orgScoped: true }),
    ]),
    certifications: Object.freeze([
        r({ table: 'user_certifications', column: 'certification_id', constraint: 'user_certifications_certification_id_fkey', effect: 'blocks', words: 'members holding it', orgScoped: false }),
        r({ table: 'position_requirements', column: 'certification_id', constraint: 'position_requirements_certification_id_fkey', effect: 'blocks', words: 'positions requiring it', orgScoped: true }),
        r({ table: 'academy_courses', column: 'certification_id', constraint: 'academy_courses_certification_id_fkey', effect: 'unlink', words: 'courses that award it', orgScoped: true }),
        // An org-pair key (organization_id, certification_id), RESTRICT.
        r({ table: 'academy_course_requirements', column: 'organization_id,certification_id', constraint: 'academy_course_requirements_certification_fkey', effect: 'blocks', words: 'courses requiring it', orgScoped: true }),
        // The certificate a seat advises, SET NULL; the seat stays, its requirement gone. The slot has no org column.
        r({ table: 'operation_ship_slots', column: 'required_certification_id', constraint: 'operation_ship_slots_required_certification_id_fkey', effect: 'unlink', words: 'operation seats that advise it', orgScoped: false }),
        // An org-pair key (organization_id, certification_id), CASCADE; a host's picks of it on an ally's operation
        // (operation_guest_certifications) cascade with it.
        r({ table: 'alliance_shared_certifications', column: 'organization_id,certification_id', constraint: 'alliance_shared_certifications_certification_fkey', effect: 'cascade', words: "certificates shared with allies, and partners' picks of them", orgScoped: true }),
    ]),
    specialization_tags: Object.freeze([
        r({ table: 'user_specializations', column: 'specialization_id', constraint: 'user_specializations_specialization_id_fkey', effect: 'blocks', words: 'members holding it', orgScoped: false }),
        r({ table: 'position_requirements', column: 'specialisation_id', constraint: 'position_requirements_specialisation_id_fkey', effect: 'blocks', words: 'positions requiring it', orgScoped: true }),
        // An org-pair key (organization_id, specialisation_id), RESTRICT.
        r({ table: 'academy_course_requirements', column: 'organization_id,specialisation_id', constraint: 'academy_course_requirements_specialisation_fkey', effect: 'blocks', words: 'courses requiring it', orgScoped: true }),
    ]),
});

/** The readers of one target that refuse its delete while a row points at it. */
export const blockingReaders = (target: StructureTarget): StructureReader[] => STRUCTURE_READERS[target].filter((x) => x.effect === 'blocks');
