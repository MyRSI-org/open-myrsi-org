
import * as db from '../../lib/db.js';
import { assertIdArray } from '../../lib/pgrest.js';
// Nothing joins the lib/db.ts barrel.
import { issueLoan, returnLoan, extendLoan, nudgeLoan, nameBorrower, loanBorrowerOf } from '../../lib/db/fleetLoans.js';
import { settleClaim, setClaimTimer } from '../../lib/db/fleetInsurance.js';
import { raiseRepair, takeRepair, assignRepair, updateRepair, askRepairParts, withdrawRepair } from '../../lib/db/fleetRepairs.js';
import { closeRepairAndCharge, setRepairAccount, sendRepairCharge } from '../../lib/db/fleetMoney.js';
import {
    createDiagram, renameDiagram, archiveDiagram, saveTemplate, addElement, updateElement, removeElement,
    placeNode, moveNode, clearNode, setNodeWant, attachDiagram, bookDiagram, diagramHeartbeat, endDiagramEdit,
} from '../../lib/db/fleetDiagrams.js';
import type { ShipStatus, FleetGroupType } from '../../types.js';

// Per-REQUEST bound on Retire several's array. assertIdArray is hosted's own helper (lib/pgrest.ts); the writer's own cap
// (RETIRE_SEVERAL_MAX) is lower still.
const FLEET_BULK_SHIP_MAX = 100;

// --- The actor ---
// Every fleet handler builds its actor ONLY from the dispatcher-injected `userId` + `user` (both forced server-side);
// nothing on a payload names who is acting, who owns a hull or who holds a booking. The permission each action sits
// on is api/services.ts fullPermissionMap's; the handlers in lib/db/fleet*.ts narrow further (the owner, fleet staff).

interface ActorUser {
    permissions?: string[];
    clearanceLevel?: { level?: number | null } | null;
    limitingMarkers?: Array<{ id: number }> | null;
    timezone?: string | null;
    dateFormat?: string | null;
}

interface Authed {
    userId: number;
    user?: ActorUser;
    organizationId: string;
}

function actorOf(userId: number, user?: ActorUser): db.FleetBookingActor {
    return {
        id: userId,
        permissions: user?.permissions ?? [],
        clearanceLevel: user?.clearanceLevel ?? null,
        limitingMarkers: user?.limitingMarkers ?? null,
        timezone: user?.timezone ?? null,
        dateFormat: user?.dateFormat ?? null,
    };
}

// --- Payload shapes (the fields each handler reads; every value is validated in the db layer) ---

interface AddShipPayload extends Authed { shipId: unknown; customName?: unknown; loadoutNotes?: unknown }
interface UpdateShipPayload extends Authed {
    userShipId: number;
    updates: { customName?: string | null; loadoutNotes?: string | null; status?: ShipStatus; isPrimary?: boolean };
}
interface RemoveShipPayload extends Authed { userShipId: number }
interface RetireSeveralPayload extends Authed { userShipIds?: unknown; reason?: unknown; typedCount?: unknown }

interface RegisterHullPayload extends Authed { shipId?: unknown; customName?: unknown; berthId?: unknown; claimLevel?: unknown; loadoutNotes?: unknown; orgOwned?: unknown }
interface HullPayload extends Authed { userShipId?: unknown }
interface ClaimPayload extends HullPayload { level?: unknown }
interface UpdateHullPayload extends HullPayload { updates?: unknown }
interface ConditionPayload extends HullPayload { condition?: unknown }
interface BerthMovePayload extends HullPayload { berthId?: unknown }
interface CoverPayload extends HullPayload { coverUntil?: unknown; lti?: unknown }
interface MarkersPayload extends HullPayload { lentOut?: unknown; inStorage?: unknown }
interface RetirePayload extends HullPayload { reason?: unknown; confirmName?: unknown }
interface AskClaimPayload extends HullPayload { capability?: unknown; preview?: unknown }
interface RequestBookingPayload extends HullPayload { operationId?: unknown }
interface AnswerBookingPayload extends Authed { bookingId?: unknown; approve?: unknown }
interface BerthPayload extends Authed { berthId?: unknown; platformLocationId?: unknown; name?: unknown; maxSize?: unknown; capacity?: unknown; storageOnly?: unknown; expectedHulls?: unknown }
interface LendPayload extends HullPayload { borrowerId?: unknown; partnerOrgId?: unknown; dueAt?: unknown; note?: unknown }
interface LoanPayload extends Authed { loanId?: unknown; borrowerId?: unknown; dueAt?: unknown }
interface ReturnLoanPayload extends Authed { loanId?: unknown; outcome?: unknown; berthId?: unknown; note?: unknown }
interface ClaimTimerPayload extends Authed { days?: unknown }
interface RaiseRepairPayload extends HullPayload { report?: unknown }
interface RepairPayload extends Authed { repairId?: unknown }
interface AssignRepairPayload extends RepairPayload { assigneeId?: unknown }
interface UpdateRepairPayload extends RepairPayload { fault?: unknown; estimate?: unknown; cost?: unknown; readyBy?: unknown; expectedVersion?: unknown }
interface RepairPartsPayload extends RepairPayload { stockId?: unknown; quantity?: unknown }
interface CloseRepairPayload extends RepairPayload { condition?: unknown; expectedVersion?: unknown }
interface RepairAccountPayload extends RepairPayload { accountId?: unknown }
// Diagrams (every value validated in lib/db/fleetDiagrams.ts).
interface CreateDiagramPayload extends Authed { name?: unknown; kind?: unknown; from?: unknown }
interface DiagramPayload extends Authed { diagramId?: unknown; name?: unknown }
interface ElementPayload extends Authed {
    diagramId?: unknown; elementId?: unknown; name?: unknown; purpose?: unknown;
    col?: unknown; row?: unknown; cols?: unknown; rows?: unknown; fleetGroupId?: unknown;
}
interface NodePayload extends Authed {
    diagramId?: unknown; nodeId?: unknown; userShipId?: unknown; elementId?: unknown; col?: unknown; row?: unknown;
    wantSize?: unknown; wantCapability?: unknown; expectedAt?: unknown; remove?: unknown;
}
interface AttachDiagramPayload extends Authed { diagramId?: unknown; operationId?: unknown }

// Fields the db create/update path reads off a fleet group payload.
interface FleetGroupData {
    name: string;
    type?: FleetGroupType | string;
    parentId?: number | null;
    commanderId?: number | null;
    description?: string | null;
    icon?: string | null;
    sortOrder?: number;
}

interface CreateGroupPayload { groupData: FleetGroupData; organizationId: string }
interface UpdateGroupPayload { groupId: number; updates: Partial<FleetGroupData>; organizationId: string }
interface DeleteGroupPayload { groupId: number; organizationId: string }
interface AssignShipPayload extends Authed { fleetGroupId: number; userShipId: number }
interface ReorderGroupsPayload { orderedIds?: unknown; organizationId: string }
interface ReorderGroupShipsPayload { fleetGroupId: number; orderedAssignmentIds?: unknown; organizationId: string }
interface ReparentGroupPayload { groupId: number; newParentId?: number | null; newSortOrder: number; organizationId: string }

interface BookHullPayload extends Authed {
    userShipId?: unknown;
    holderKind?: unknown;
    operationId?: unknown;
    startsAt?: unknown;
    endsAt?: unknown;
}
interface EndBookingPayload extends Authed { bookingId?: unknown }

export const fleetActions = {
    // ── The register ─────────────────────────────────────────────────────────────────────────────
    'fleet:register_hull': ({ userId, user, organizationId, shipId, customName, berthId, claimLevel, loadoutNotes, orgOwned }: RegisterHullPayload) =>
        db.registerHull({ organizationId, actor: actorOf(userId, user), shipId, customName, berthId, claimLevel, loadoutNotes, orgOwned }),

    'fleet:set_claim_level': ({ userId, user, organizationId, userShipId, level }: ClaimPayload) =>
        db.setClaimLevel({ organizationId, actor: actorOf(userId, user), userShipId, level }),

    'fleet:update_hull': ({ userId, user, organizationId, userShipId, updates }: UpdateHullPayload) =>
        db.updateHull({ organizationId, actor: actorOf(userId, user), userShipId, updates }),

    'fleet:set_condition': ({ userId, user, organizationId, userShipId, condition }: ConditionPayload) =>
        db.setCondition({ organizationId, actor: actorOf(userId, user), userShipId, condition }),

    'fleet:move_berth': ({ userId, user, organizationId, userShipId, berthId }: BerthMovePayload) =>
        db.moveBerth({ organizationId, actor: actorOf(userId, user), userShipId, berthId }),

    'fleet:set_cover': ({ userId, user, organizationId, userShipId, coverUntil, lti }: CoverPayload) =>
        db.setCover({ organizationId, actor: actorOf(userId, user), userShipId, coverUntil, lti }),

    'fleet:set_markers': ({ userId, user, organizationId, userShipId, lentOut, inStorage }: MarkersPayload) =>
        db.setMarkers({ organizationId, actor: actorOf(userId, user), userShipId, lentOut, inStorage }),

    'fleet:retire_hull': ({ userId, user, organizationId, userShipId, reason, confirmName }: RetirePayload) =>
        db.retireHull({ organizationId, actor: actorOf(userId, user), userShipId, reason, confirmName }),

    // Retire several: one reason, the count typed, each hull through retireHull's rules.
    'fleet:retire_hulls': ({ userId, user, organizationId, userShipIds, reason, typedCount }: RetireSeveralPayload) => {
        // A huge array is refused before any read; anything else malformed is the writer's, in words.
        if (Array.isArray(userShipIds)) assertIdArray(userShipIds, FLEET_BULK_SHIP_MAX, 'userShipIds');
        return db.retireHulls({ organizationId, actor: actorOf(userId, user), userShipIds, reason, typedCount });
    },

    'fleet:ask_claim': ({ userId, user, organizationId, userShipId, capability, preview }: AskClaimPayload) =>
        db.askClaim({ organizationId, actor: actorOf(userId, user), userShipId, capability, preview }),

    'fleet:request_booking': ({ userId, user, organizationId, userShipId, operationId }: RequestBookingPayload) =>
        db.requestBooking({ organizationId, actor: actorOf(userId, user), userShipId, operationId }),

    'fleet:answer_booking': ({ userId, user, organizationId, bookingId, approve }: AnswerBookingPayload) =>
        db.answerBooking({ organizationId, actor: actorOf(userId, user), bookingId, approve }),

    // ── Hull loans (lib/db/fleetLoans.ts; every act on fleet:manage_own, the handler narrows) ──────────
    // The borrower is a member by id, or a partner org by its id alone: any other caller field is dropped here, so no
    // caller text reaches borrower_label; the term and the label are the server's (lib/db/alliances/hullLoans.ts).
    'fleet:lend': async ({ userId, user, organizationId, userShipId, borrowerId, partnerOrgId, dueAt, note }: LendPayload) => {
        return issueLoan({ organizationId, actor: actorOf(userId, user), userShipId, borrower: loanBorrowerOf({ borrowerId, partnerOrgId }), dueAt, note });
    },

    // A loan to a partner org tells that org of its return (a hull that did not come back as `lost`) and its extension
    // (Fleet's hook, fleetNotices.ts tellPartnerLoan: the loan read in this org after the act; a member's loan tells
    // nobody; never fails the act).
    'fleet:return_loan': async ({ userId, user, organizationId, loanId, outcome, berthId, note }: ReturnLoanPayload) => {
        const done = await returnLoan({ organizationId, actor: actorOf(userId, user), loanId, outcome, berthId, note });
        void (await import('../../lib/db/fleetNotices.js')).tellPartnerLoan(organizationId, String(loanId), done.outcome === 'did_not' ? 'lost' : 'returned');
        return done;
    },

    'fleet:extend_loan': async ({ userId, user, organizationId, loanId, dueAt }: LoanPayload) => {
        const done = await extendLoan({ organizationId, actor: actorOf(userId, user), loanId, dueAt });
        void (await import('../../lib/db/fleetNotices.js')).tellPartnerLoan(organizationId, String(loanId), 'extended');
        return done;
    },

    'fleet:nudge_loan': ({ userId, user, organizationId, loanId }: LoanPayload) =>
        nudgeLoan({ organizationId, actor: actorOf(userId, user), loanId }),

    'fleet:name_borrower': ({ userId, user, organizationId, loanId, borrowerId, dueAt }: LoanPayload) =>
        nameBorrower({ organizationId, actor: actorOf(userId, user), loanId, borrowerId, dueAt }),

    // ── Insurance claims (lib/db/fleetInsurance.ts). Settle early as anyone who may report the hull's condition (the
    // handler narrows); the org's claim timer is fleet staff's.
    'fleet:settle_claim': ({ userId, user, organizationId, userShipId }: HullPayload) =>
        settleClaim({ organizationId, actor: actorOf(userId, user), userShipId }),

    'fleet:set_claim_timer': ({ organizationId, days }: ClaimTimerPayload) =>
        setClaimTimer(organizationId, days),

    // ── Repairs (lib/db/fleetRepairs.ts; the map puts all but assign on fleet:manage_own, and the handler narrows: raise as
    // the owner, staff on a shared hull or the borrower; take as the owner or staff; work and close as the assignee, the
    // owner or staff; withdraw as the raiser, the owner or staff). Giving the job to someone is fleet:manage.
    'fleet:raise_repair': ({ userId, user, organizationId, userShipId, report }: RaiseRepairPayload) =>
        raiseRepair({ organizationId, actor: actorOf(userId, user), userShipId, report }),

    'fleet:take_repair': ({ userId, user, organizationId, repairId }: RepairPayload) =>
        takeRepair({ organizationId, actor: actorOf(userId, user), repairId }),

    'fleet:assign_repair': ({ userId, user, organizationId, repairId, assigneeId }: AssignRepairPayload) =>
        assignRepair({ organizationId, actor: actorOf(userId, user), repairId, assigneeId }),

    'fleet:update_repair': ({ userId, user, organizationId, repairId, fault, estimate, cost, readyBy, expectedVersion }: UpdateRepairPayload) =>
        updateRepair({ organizationId, actor: actorOf(userId, user), repairId, fault, estimate, cost, readyBy, expectedVersion }),

    // Parts through Logistics' own withdrawal request: warehouse:request is asserted, and Warehouse off refused, in the
    // handler (the dispatcher's feature gate is by namespace, and this is fleet:).
    'fleet:ask_repair_parts': ({ userId, user, organizationId, repairId, stockId, quantity }: RepairPartsPayload) =>
        askRepairParts({ organizationId, actor: actorOf(userId, user), repairId, stockId, quantity }),

    // The close, then the charge (lib/db/fleetMoney.ts, Fleet's one call site of the ledger spine): a pending withdrawal on
    // the account fleet staff named, once. Nothing here names the account: a closer passes no accountId.
    'fleet:close_repair': ({ userId, user, organizationId, repairId, condition, expectedVersion }: CloseRepairPayload) =>
        closeRepairAndCharge({ organizationId, actor: actorOf(userId, user), repairId, condition, expectedVersion }).then(({ repair, conditionSet, charge }) =>
            ({ repairId: repair.id, state: repair.state, version: repair.version, conditionSet, charge })),

    // Fleet staff name the account (the map's fleet:manage, asserted again in the writer), and send a charge never sent.
    'fleet:set_repair_account': ({ userId, user, organizationId, repairId, accountId }: RepairAccountPayload) =>
        setRepairAccount({ organizationId, actor: actorOf(userId, user), repairId, accountId }),

    'fleet:send_repair_charge': ({ userId, user, organizationId, repairId }: RepairPayload) =>
        sendRepairCharge({ organizationId, actor: actorOf(userId, user), repairId }),

    'fleet:withdraw_repair': ({ userId, user, organizationId, repairId }: RepairPayload) =>
        withdrawRepair({ organizationId, actor: actorOf(userId, user), repairId }),

    // ── Diagrams (lib/db/fleetDiagrams.ts; every act fleet:manage, asked again by the writer) ─────────
    'fleet:create_diagram': ({ userId, user, organizationId, name, kind, from }: CreateDiagramPayload) =>
        createDiagram({ organizationId, actor: actorOf(userId, user), name, kind, from }),

    'fleet:rename_diagram': ({ userId, user, organizationId, diagramId, name }: DiagramPayload) =>
        renameDiagram({ organizationId, actor: actorOf(userId, user), diagramId, name }),

    'fleet:archive_diagram': ({ userId, user, organizationId, diagramId }: DiagramPayload) =>
        archiveDiagram({ organizationId, actor: actorOf(userId, user), diagramId }),

    'fleet:save_template': ({ userId, user, organizationId, diagramId, name }: DiagramPayload) =>
        saveTemplate({ organizationId, actor: actorOf(userId, user), diagramId, name }),

    'fleet:add_element': ({ userId, user, organizationId, diagramId, name, purpose, col, row, cols, rows, fleetGroupId }: ElementPayload) =>
        addElement({ organizationId, actor: actorOf(userId, user), diagramId, name, purpose, col, row, cols, rows, fleetGroupId }),

    'fleet:update_element': ({ userId, user, organizationId, elementId, name, purpose, col, row, cols, rows, fleetGroupId }: ElementPayload) =>
        updateElement({ organizationId, actor: actorOf(userId, user), elementId, name, purpose, col, row, cols, rows, fleetGroupId }),

    'fleet:remove_element': ({ userId, user, organizationId, elementId }: ElementPayload) =>
        removeElement({ organizationId, actor: actorOf(userId, user), elementId }),

    'fleet:place_node': ({ userId, user, organizationId, diagramId, nodeId, userShipId, col, row, elementId, wantSize, wantCapability }: NodePayload) =>
        placeNode({ organizationId, actor: actorOf(userId, user), diagramId, nodeId, userShipId, col, row, elementId, wantSize, wantCapability }),

    'fleet:move_node': ({ userId, user, organizationId, nodeId, col, row, elementId, expectedAt }: NodePayload) =>
        moveNode({ organizationId, actor: actorOf(userId, user), nodeId, col, row, elementId, expectedAt }),

    'fleet:clear_node': ({ userId, user, organizationId, nodeId, remove }: NodePayload) =>
        clearNode({ organizationId, actor: actorOf(userId, user), nodeId, remove }),

    'fleet:set_node_want': ({ userId, user, organizationId, nodeId, wantSize, wantCapability }: NodePayload) =>
        setNodeWant({ organizationId, actor: actorOf(userId, user), nodeId, wantSize, wantCapability }),

    // Attach (and the operation's staff, asked by the writer), Book all, presence.
    'fleet:attach_diagram': ({ userId, user, organizationId, diagramId, operationId }: AttachDiagramPayload) =>
        attachDiagram({ organizationId, actor: actorOf(userId, user), diagramId, operationId }),

    'fleet:book_diagram': ({ userId, user, organizationId, diagramId }: DiagramPayload) =>
        bookDiagram({ organizationId, actor: actorOf(userId, user), diagramId }),

    'fleet:diagram_heartbeat': ({ userId, user, organizationId, diagramId }: DiagramPayload) =>
        diagramHeartbeat({ organizationId, actor: actorOf(userId, user), diagramId }),

    'fleet:diagram_end_edit': ({ userId, user, organizationId, diagramId }: DiagramPayload) =>
        endDiagramEdit({ organizationId, actor: actorOf(userId, user), diagramId }),

    'fleet:create_berth': ({ userId, organizationId, platformLocationId, name, maxSize, capacity, storageOnly }: BerthPayload) =>
        db.createBerth({ organizationId, actorId: userId, platformLocationId, name, maxSize, capacity, storageOnly }),

    'fleet:update_berth': ({ userId, organizationId, berthId, platformLocationId, name, maxSize, capacity, storageOnly }: BerthPayload) =>
        db.updateBerth({ organizationId, actorId: userId, berthId, platformLocationId, name, maxSize, capacity, storageOnly }),

    'fleet:delete_berth': ({ userId, organizationId, berthId, expectedHulls }: BerthPayload) =>
        db.deleteBerth({ organizationId, actorId: userId, berthId, expectedHulls }),

    // `fleet:add_ship` registers at Visible; `fleet:add_ships` (the bulk loader) is RETIRED.
    'fleet:add_ship': ({ userId, user, organizationId, shipId, customName, loadoutNotes }: AddShipPayload) =>
        db.registerHull({ organizationId, actor: actorOf(userId, user), shipId, customName, loadoutNotes, claimLevel: 'visible' }),

    // The owner's edits only; a status change is refused in words.
    'fleet:update_ship': ({ userShipId, updates, organizationId, userId, user }: UpdateShipPayload) =>
        db.updateUserShip(userShipId, updates, organizationId, actorOf(userId, user)),

    // The owner's, and only a hull with nothing behind it ("Retire it instead.").
    'fleet:remove_ship': ({ userShipId, organizationId, userId, user }: RemoveShipPayload) =>
        db.removeUserShip(userShipId, organizationId, actorOf(userId, user)),

    'fleet:create_group': ({ groupData, organizationId }: CreateGroupPayload) =>
        db.createFleetGroup(groupData, organizationId),

    'fleet:update_group': ({ groupId, updates, organizationId }: UpdateGroupPayload) =>
        db.updateFleetGroup(groupId, updates, organizationId),

    'fleet:delete_group': ({ groupId, organizationId }: DeleteGroupPayload) =>
        db.deleteFleetGroup(groupId, organizationId),

    'fleet:assign_ship': ({ fleetGroupId, userShipId, organizationId, userId, user }: AssignShipPayload) =>
        db.assignShipToGroup(fleetGroupId, userShipId, organizationId, actorOf(userId, user)),

    'fleet:unassign_ship': ({ fleetGroupId, userShipId, organizationId }: AssignShipPayload) =>
        db.removeShipFromGroup(fleetGroupId, userShipId, organizationId),

    'fleet:reorder_groups': ({ orderedIds, organizationId }: ReorderGroupsPayload) =>
        db.reorderFleetGroups(orderedIds, organizationId),

    'fleet:reorder_group_ships': ({ fleetGroupId, orderedAssignmentIds, organizationId }: ReorderGroupShipsPayload) =>
        db.reorderGroupShips(fleetGroupId, orderedAssignmentIds, organizationId),

    'fleet:reparent_group': ({ groupId, newParentId, newSortOrder, organizationId }: ReparentGroupPayload) =>
        db.reparentFleetGroup(groupId, newParentId ?? null, newSortOrder, organizationId),

    // The owner books their own hull; fleet staff book an org-owned hull; a request (fleet staff, a member's pledged
    // hull) is fleet:request_booking. Cancelling a request withdraws it.
    'fleet:book': ({ userId, user, organizationId, userShipId, holderKind, operationId, startsAt, endsAt }: BookHullPayload) =>
        db.createFleetBooking({ organizationId, userShipId, holderKind, operationId, startsAt, endsAt, actor: actorOf(userId, user) }),

    'fleet:cancel_booking': ({ userId, user, organizationId, bookingId }: EndBookingPayload) =>
        db.cancelFleetBooking({ organizationId, bookingId, actor: actorOf(userId, user) }),

    'fleet:release_booking': ({ userId, user, organizationId, bookingId }: EndBookingPayload) =>
        db.releaseFleetBooking({ organizationId, bookingId, actor: actorOf(userId, user) }),

    // NOTE: ship-catalog sync is a PLATFORM operation — it writes the global, cross-org platform_ships table and hits
    // external APIs. Do not re-add it here.
};

export const RETIRED_FLEET_ACTIONS: readonly string[] = ['fleet:add_ships'];
