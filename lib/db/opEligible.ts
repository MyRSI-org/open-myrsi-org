/**
 * The reads behind the seat and deputy pickers; who the commander could pick, answered the way the
 * writes will answer (operation:assign_slot, operation:grant_run, operation:create's deputies), so a
 * picker never offers someone the server would then refuse.
 *
 * Who could be seated: a live member who can open operations (`operations:view` through the ladder —
 * the gate's answer, which never includes the system Client role, by its ROLE ID) and who would read
 * the operation in FULL once on its roster (lib/operations/projection.ts memberWouldSee: the op gate's
 * own verdict). The host org's members are read in bulk; an accepted ally's members only when they are
 * already on the roster (their org's roster is never listed to the host), each through the write's own
 * check. Who could be a deputy: the host org's members the same way (a deputy is the host's).
 *
 * Ids only: the client names them from the roster it already holds and the operation's participants.
 * Every read is org-scoped, explicit-column and capped; `saturated` says a cap was hit, so someone who
 * could be chosen may be missing (the client must not read the list as complete then). A read error
 * throws: the picker shows that it could not tell, never a shorter list.
 */
import { supabase, handleSupabaseError } from './common.js';
import { lapseClearanceRows } from './clearanceLapse.js';
import { usersHoldingPermission, userHoldsPermission } from './permissionHolders.js';
import { grantingPolicyMemo } from './officeGrants.js';
import { seatableOrgIds } from './opSeats.js';
import { memberWouldSee, type OperationProjectionSource, type OperationReader } from '../operations/projection.js';
import type { OperationEligibleMembers } from '../../types.js';

/** Ids per `.in()` read: the users and their markers. */
const ELIGIBLE_CHUNK = 200;
/** The most roster rows read for the allies' members (an operation's roster). */
const ROSTER_READ_CAP = 1000;
/** The most allied members checked one by one (each is the write's own check). */
const ALLY_CHECK_CAP = 100;

/** What the read needs of the operation: the verdict's inputs (the write guard's row). */
export interface EligibleOperation {
    id: string;
    status: string;
    type: string;
    ownerId: number | undefined;
    isSpecial: boolean;
    clearanceLevel: number;
    limitingMarkers: Array<{ id: number }>;
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;
const ascending = (ids: Iterable<number>): number[] => [...new Set(ids)].sort((a, b) => a - b);

/**
 * One org's members who hold operations:view (the host's, or an accepted ally's for its officer), and of
 * them who would read the operation in full once seated (`roster`) and once named a deputy (`deputy`) —
 * read in bulk: their clearance, the operation's markers they hold, and who holds operations:manage (the
 * gate's bypass, which holds inside the host org only: the reader carries its own org). Each member is the
 * verdict's input exactly as getUserById would make them (the clearance level, the markers, the bypass
 * permission), so the list and the write cannot disagree.
 */
async function membersWhoWouldSee(memberOrg: string, hostOrgId: string, op: EligibleOperation): Promise<{ roster: number[]; deputy: number[]; saturated: boolean }> {
    const view = await usersHoldingPermission(memberOrg, 'operations:view');
    const source: OperationProjectionSource = { ...op, organizationId: hostOrgId, type: op.type as OperationProjectionSource['type'] };
    // No clearance and no marker: nothing but being able to open operations stands between a member and
    // the operation once they are on it (a draft and a PIN operation open to its roster and its deputies).
    if (op.clearanceLevel <= 0 && op.limitingMarkers.length === 0) return { roster: view.ids, deputy: view.ids, saturated: view.saturated };

    const managers = await usersHoldingPermission(memberOrg, 'operations:manage');
    const managing = new Set(managers.ids);
    const markerIds = op.limitingMarkers.map((m) => m.id).filter(isId);
    const clearance = new Map<number, number>();
    const held = new Map<number, Array<{ id: number }>>();
    for (let i = 0; i < view.ids.length; i += ELIGIBLE_CHUNK) {
        const chunk = view.ids.slice(i, i + ELIGIBLE_CHUNK);
        const { data, error } = await supabase.from('users')
            .select('id, organization_id, clearance_reviewed_at, clearance_level:security_clearances(level)')
            .eq('organization_id', memberOrg)
            .in('id', chunk)
            .is('deleted_at', null)
            .order('id', { ascending: true })
            .limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read who could be picked' });
        // Each member's clearance as it READS.
        const asRead = await lapseClearanceRows((data ?? []) as unknown as Array<{ id: number; organization_id: string; clearance_reviewed_at: string | null; clearance_level?: { level?: number | null } | null }>);
        for (const row of asRead) {
            clearance.set(Number(row.id), Number(row.clearance_level?.level ?? 0) || 0);
        }
        if (markerIds.length > 0) {
            // A member's markers are a child of their (org-scoped) member row: read only for this org's ids.
            const { data: marks, error: markErr } = await supabase.from('user_limiting_markers')
                .select('user_id, marker_id')
                .in('user_id', chunk)
                .in('marker_id', markerIds)
                .order('user_id', { ascending: true })
                .limit(chunk.length * markerIds.length);
            handleSupabaseError({ error: markErr, message: 'Failed to read who could be picked' });
            for (const m of (marks ?? []) as Array<{ user_id: number; marker_id: number }>) {
                held.set(Number(m.user_id), [...(held.get(Number(m.user_id)) ?? []), { id: Number(m.marker_id) }]);
            }
        }
    }
    const members: OperationReader[] = view.ids.filter((id) => clearance.has(id)).map((id) => ({
        id,
        organizationId: memberOrg,
        permissions: managing.has(id) ? ['operations:manage'] : [],
        clearanceLevel: { level: clearance.get(id) ?? 0 },
        limitingMarkers: held.get(id) ?? [],
    }));
    return {
        roster: members.filter((m) => memberWouldSee(source, m, 'roster')).map((m) => m.id as number),
        deputy: members.filter((m) => memberWouldSee(source, m, 'deputy')).map((m) => m.id as number),
        saturated: view.saturated || managers.saturated,
    };
}

/**
 * operation:get_eligible_members — the seat picker's list (the staff and a live deputy) and, for the
 * staff only (`deputies`), the deputy picker's. `seesAlly` is the write's own check for an accepted
 * ally's member (memberSeesOperation as the roster, in their org).
 */
export async function eligibleMembers(input: {
    hostOrgId: string;
    op: EligibleOperation;
    deputies: boolean;
    seesAlly: (userId: number, memberOrg: string) => Promise<boolean>;
}): Promise<OperationEligibleMembers> {
    const { hostOrgId, op } = input;
    if (!hostOrgId) throw new Error('eligibleMembers: hostOrgId is required');
    const host = await membersWhoWouldSee(hostOrgId, hostOrgId, op);
    let saturated = host.saturated;

    // An accepted ally's members who are on the roster: read their orgs, keep the accepted allies' ones.
    const { data: roster, error: rosterErr } = await supabase.from('operation_participants')
        .select('user_id')
        .eq('operation_id', op.id)
        .order('user_id', { ascending: true })
        .limit(ROSTER_READ_CAP);
    handleSupabaseError({ error: rosterErr, message: 'Failed to read who could be picked' });
    const rosterIds = ((roster ?? []) as Array<{ user_id: number }>).map((r) => Number(r.user_id)).filter(isId);
    if (rosterIds.length >= ROSTER_READ_CAP) saturated = true;
    // Anyone on the roster who is not one of the host org's members read above (an ally's, or the host's
    // own when they cannot open operations — the org filter below drops those).
    const hostIds = new Set(host.roster);
    const others = rosterIds.filter((id) => !hostIds.has(id));
    const allies = new Set<number>();
    if (others.length > 0) {
        const allowed = await seatableOrgIds(op.id, hostOrgId);
        allowed.delete(hostOrgId);
        const orgOf = new Map<number, string>();
        for (let i = 0; i < others.length && allowed.size > 0; i += ELIGIBLE_CHUNK) {
            const chunk = others.slice(i, i + ELIGIBLE_CHUNK);
            const { data, error } = await supabase.from('users')
                .select('id, organization_id')
                .in('id', chunk)
                .in('organization_id', [...allowed])
                .is('deleted_at', null)
                .order('id', { ascending: true })
                .limit(chunk.length);
            handleSupabaseError({ error, message: 'Failed to read who could be picked' });
            for (const row of (data ?? []) as Array<{ id: number; organization_id: string }>) orgOf.set(Number(row.id), row.organization_id);
        }
        const candidates = [...orgOf.entries()];
        if (candidates.length > ALLY_CHECK_CAP) saturated = true;
        // One read of each ally org's office policy for the whole loop, never one per candidate.
        const grantingPolicy = grantingPolicyMemo();
        for (const [id, org] of candidates.slice(0, ALLY_CHECK_CAP)) {
            if ((await userHoldsPermission(org, id, 'operations:view', { grantingPolicy })) && (await input.seesAlly(id, org))) allies.add(id);
        }
    }

    const out: OperationEligibleMembers = { seat: ascending([...host.roster, ...allies]), saturated };
    if (input.deputies) out.deputy = ascending(host.deputy);
    return out;
}

/**
 * operation:get_eligible_members for an accepted ally's officer (the guard's allyOwn admit): their OWN org's
 * members who can open operations and would read the operation in full once on its roster — exactly who their
 * add and seat may name (every allyOwn write holds the target to the caller's org). Never a host member, never
 * the deputy list (a deputy is the host's).
 */
export async function eligibleOwnOrgMembers(input: { memberOrg: string; hostOrgId: string; op: EligibleOperation }): Promise<OperationEligibleMembers> {
    const { memberOrg, hostOrgId, op } = input;
    if (!memberOrg) throw new Error('eligibleOwnOrgMembers: memberOrg is required');
    if (!hostOrgId) throw new Error('eligibleOwnOrgMembers: hostOrgId is required');
    if (memberOrg === hostOrgId) throw new Error('eligibleOwnOrgMembers: an ally is not the host');
    const own = await membersWhoWouldSee(memberOrg, hostOrgId, op);
    return { seat: ascending(own.roster), saturated: own.saturated };
}

/**
 * operation:get_eligible_deputies — the create page's deputy picker, before there is an operation: the
 * members of the caller's org who could be named a deputy at all (they can open operations; never a
 * Client), the caller left out (they run it already). Whether a pick can open THIS operation (its
 * clearance and markers) is the create's own check, refused in one sentence before anything is written.
 */
export async function eligibleDeputyCandidates(organizationId: string, callerId: number): Promise<{ deputy: number[]; saturated: boolean }> {
    if (!organizationId) throw new Error('eligibleDeputyCandidates: organizationId is required');
    const holders = await usersHoldingPermission(organizationId, 'operations:view', { excludeUserIds: [callerId] });
    return { deputy: ascending(holders.ids), saturated: holders.saturated };
}
