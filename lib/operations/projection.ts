/**
 * What one viewer may read of one operation. Pure: the three server reads (getOperations,
 * getOperationById, getFullOperationDetails) and the write guard's visibility step all decide with
 * these, so a write can never reach what a read hides.
 *
 *   hidden  null: clearance or markers fail (viewerCanSeeOperation, the manage bypass held to the host
 *           org), or a DRAFT the viewer is not staff, a deputy or on the roster of. stub a PIN
 *           operation (is_special) the viewer is off the roster of and is not staff or a deputy of:
 *           the seven keys of OperationStub and nothing else — no name, brief or roster until the
 *           code is entered. full everything, but `joinCode` and `commanderNotes` only to the staff
 *           and the deputies.
 */
import {
    OperationStatus, type HydratedOperation, type OperationAlliedOrg, type OperationInvite, type OperationSeriesFacts, type OperationStub, type OperationViewerFlags,
} from '../../types.js';
import { viewerCanSeeOperation, type OpViewer } from '../opVisibility.js';
import { permissionSatisfied } from '../permissionImplications.js';

export type OperationVerdict = 'hidden' | 'stub' | 'full';

/** The viewer, as the server holds it (the dispatcher's user): never a payload field. */
export interface OperationReader extends OpViewer {
    id?: number;
    organizationId?: string | null;
    permissions?: string[] | null;
}

/** What the verdict reads of an operation. */
export interface OperationProjectionSource {
    id: string;
    status: OperationStatus | string;
    type: HydratedOperation['type'];
    organizationId?: string | null;
    ownerId?: number;
    isSpecial?: boolean | null;
    clearanceLevel?: number | null;
    limitingMarkers?: Array<{ id: number }> | null;
    scheduledStart?: string;
    scheduledEnd?: string;
}

/**
 * The operation's staff: operations:manage IN THE HOST ORG (read through the one resolved set), or
 * the operation's owner. An accepted ally's manager is never staff of the host's operation.
 */
export function isOperationStaff(op: Pick<OperationProjectionSource, 'organizationId' | 'ownerId'>, viewer: OperationReader | null | undefined): boolean {
    if (!viewer || viewer.id == null) return false;
    const hostOrg = !!op.organizationId && !!viewer.organizationId && op.organizationId === viewer.organizationId;
    if (!hostOrg) return false;
    return permissionSatisfied(viewer.permissions, 'operations:manage') || (op.ownerId != null && op.ownerId === viewer.id);
}

/**
 * The Operations rework: an officer of an ACCEPTED ally — operations:manage in their OWN org (through the one
 * resolved set), on an operation another org hosts. `acceptedAlly` is the caller's own reading of the org link
 * (the write guard's verifyOperationAccess, or a list read that holds only own and accepted joint operations);
 * without it nobody is an ally officer. Never staff, never a deputy: the rules marked allyOwn, for their own
 * org's members only.
 */
export function isAllyOfficer(op: Pick<OperationProjectionSource, 'organizationId'>, viewer: OperationReader | null | undefined, acceptedAlly: boolean): boolean {
    if (!acceptedAlly || !viewer || viewer.id == null) return false;
    if (!op.organizationId || !viewer.organizationId || op.organizationId === viewer.organizationId) return false;
    return permissionSatisfied(viewer.permissions, 'operations:manage');
}

/** The flags, from the viewer, the roster and the grant the caller read (a live RUN grant). */
export function operationViewerFlags(
    op: Pick<OperationProjectionSource, 'organizationId' | 'ownerId'>,
    viewer: OperationReader | null | undefined,
    facts: { onRoster: boolean; liveRunGrant: boolean; acceptedAlly?: boolean },
): OperationViewerFlags {
    return {
        staff: isOperationStaff(op, viewer),
        // A grant is a host-org member's (opGrants refuses anyone else); held to the host org here too.
        deputy: facts.liveRunGrant && !!viewer?.organizationId && viewer.organizationId === op.organizationId,
        onRoster: facts.onRoster,
        allyOfficer: isAllyOfficer(op, viewer, facts.acceptedAlly === true),
    };
}

export function operationVerdict(op: OperationProjectionSource, viewer: OperationReader | null | undefined, flags: OperationViewerFlags): OperationVerdict {
    if (!viewerCanSeeOperation(op, viewer)) return 'hidden';
    const command = flags.staff || flags.deputy;
    if (op.status === OperationStatus.Planning && !command && !flags.onRoster) return 'hidden';
    if (op.isSpecial && !command && !flags.onRoster) return 'stub';
    return 'full';
}

/**
 * Would this member read the operation in FULL once the write that names them lands — seated (on its
 * roster) or named a deputy? The gate's own verdict (operationVerdict, the flags operationViewerFlags
 * makes) with the one flag that write gives them: on the roster, a draft and a PIN operation open to
 * them; as a deputy (a host-org member), the same. What is left is the clearance and marker rule with
 * the host-org manage bypass and the owner — so a seat or a grant never lands on someone the operation
 * stays hidden from. The member's org decides the rest (an accepted ally's manager is not staff here).
 */
export function memberWouldSee(op: OperationProjectionSource, member: OperationReader, as: 'roster' | 'deputy'): boolean {
    const flags = operationViewerFlags(op, member, { onRoster: as === 'roster', liveRunGrant: as === 'deputy' });
    return operationVerdict(op, member, flags) === 'full';
}

/**
 * A joint operation the viewer's org is invited to and has NOT accepted. Only the org's operations:manage holders are sent anything —
 * they answer the invite — and only what the card needs (OperationInvite); a PIN operation stays the seven-key stub with ONE more
 * key, `invitation: 'pending'`: the fact of their own invitation, so their card can say so, and nothing else of it; hidden (a draft,
 * over their clearance or markers) and every other member: null. `ownLink` is the invitee org's own row of operation_allied_orgs,
 * never another's.
 */
export function projectInviteForViewer(
    op: OperationProjectionSource & { name: string },
    viewer: OperationReader | null | undefined,
    ownLink: OperationAlliedOrg,
): OperationInvite | OperationStub | null {
    if (!viewer || !op.organizationId || viewer.organizationId === op.organizationId) return null;
    if (ownLink.organizationId !== viewer.organizationId || ownLink.accepted) return null;
    if (!permissionSatisfied(viewer.permissions, 'operations:manage')) return null;
    const flags = operationViewerFlags(op, viewer, { onRoster: false, liveRunGrant: false });
    const verdict = operationVerdict(op, viewer, flags);
    if (verdict === 'hidden') return null;
    if (verdict === 'stub') return { ...operationStubOf(op), invitation: 'pending' };
    const invite: OperationInvite = {
        id: op.id,
        name: op.name,
        type: op.type,
        status: op.status as OperationStatus,
        organizationId: op.organizationId,
        isJoint: true,
        alliedOrgs: [{
            id: ownLink.id,
            operationId: ownLink.operationId,
            organizationId: ownLink.organizationId,
            accepted: false,
            invitedAt: ownLink.invitedAt,
        }],
        participants: [],
        limitingMarkers: [],
        log: [],
        commsPlan: [],
    };
    if (op.scheduledStart) invite.scheduledStart = op.scheduledStart;
    if (op.scheduledEnd) invite.scheduledEnd = op.scheduledEnd;
    return invite;
}

/** Exactly the seven keys a PIN stub carries. */
export function operationStubOf(op: OperationProjectionSource): OperationStub {
    const stub: OperationStub = {
        id: op.id,
        status: op.status as OperationStatus,
        type: op.type,
        isSpecial: true,
        withheld: 'code',
    };
    if (op.scheduledStart) stub.scheduledStart = op.scheduledStart;
    if (op.scheduledEnd) stub.scheduledEnd = op.scheduledEnd;
    return stub;
}

/**
 * A series as anyone who reads an instance in full reads it: the rule, rebuilt from this allowlist. The clock behind it (its rev, what is
 * made, a stopped fill, the drafts held) is the staff's, and a stub, an invite or a hidden operation carries no series at all.
 */
const memberSeriesOf = (series: OperationSeriesFacts): OperationSeriesFacts => ({
    id: series.id,
    everyWeeks: series.everyWeeks,
    weekday: series.weekday,
    localTime: series.localTime,
    timeZone: series.timeZone,
    occurrences: series.occurrences,
    stopped: series.stopped,
});

/**
 * The operation as this viewer may read it: null, the stub, or the full record with the join code
 * and the commander's notes removed unless the viewer is staff or a deputy. Never mutates `op`.
 */
export function projectOperationForViewer<T extends HydratedOperation>(
    op: T,
    viewer: OperationReader | null | undefined,
    flags: OperationViewerFlags,
): T | OperationStub | null {
    const verdict = operationVerdict(op, viewer, flags);
    if (verdict === 'hidden') return null;
    if (verdict === 'stub') return operationStubOf(op);
    const out: T = { ...op, viewer: flags };
    if (!flags.staff && !flags.deputy) {
        delete out.joinCode;
        delete out.commanderNotes;
    }
    if (op.series && !flags.staff) out.series = memberSeriesOf(op.series);
    return out;
}

/** True for a PIN stub (the server's seven keys, or the client's filled-out copy). */
export const isOperationStub = (op: unknown): op is OperationStub =>
    !!op && typeof op === 'object' && (op as { withheld?: unknown }).withheld === 'code';
