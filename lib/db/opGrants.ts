/**
 * The RUN co-owner grant. A host-org member the operation's staff names may go live, close and run it
 * (RUN_SCOPE, lib/operations/phase.ts) without holding operations:manage. The grant is a row of
 * operation_grants; it COUNTS only while its operation is Scheduled or Active — decided at read time,
 * so a concluded, reopened or re-drafted operation gives a deputy nothing without any row being
 * touched (grants end on any terminal status). At most five per operation, held under concurrent
 * grants (grantRun).
 *
 * Who may be one: a live member of the HOST org (deleted_at null), not on the system Client role,
 * who holds operations:view (userHoldsPermission — the gate's own answer), and who would open THIS
 * operation as its deputy (its clearance and markers: the write guard's own verdict, passed in by the
 * caller). Nothing here is dispatchable on its own: operation:grant_run / revoke_run (staff only,
 * through the write guard), operation:create's deputies and the dispatcher's deputy bypass call in.
 */
import { supabase, handleSupabaseError } from './common.js';
import { RenderableDenial } from '../errors.js';
import { userHoldsPermission } from './permissionHolders.js';
import { OPERATION_TEXT_LIMITS } from '../operations/phase.js';
import { OperationStatus, type OperationRunDeputy } from '../../types.js';
import { log as baseLog } from '../log.js';
import { signalRoomCheck } from './commsCutSignal.js';
import { roomForOperation } from '../commsNets.js';

const log = baseLog.child({ module: 'db.opGrants' });

/** The one scope v16.0 knows (015's operation_grants_scope_check). */
export const RUN_SCOPE_NAME = 'run';
/** A grant counts only while its operation is one of these. */
export const RUN_GRANT_LIVE_STATUSES: readonly string[] = Object.freeze([OperationStatus.Scheduled, OperationStatus.Active]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

export const RUN_GRANT_WORDS = Object.freeze({
    cantOpen: "They can't open operations, so they couldn't run it.",
    /** They can open operations, but not this one (its clearance or its markers). */
    cantSee: "They can't open this operation, so they couldn't run it.",
    full: `An operation has ${OPERATION_TEXT_LIMITS.runDeputies} deputies at most.`,
});

/** A grant refused in words: a 409 the client can branch on (RUN_GRANT_TARGET, RUN_GRANT_FULL). */
export function runGrantDenial(message: string, clientCode: 'RUN_GRANT_TARGET' | 'RUN_GRANT_FULL', fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(message, { auditEvent: 'operations.run_grant.refused', outcome: 'refused', clientCode, httpStatus: 409, fields });
}

/** How many deputies an operation has (an exact head count; a failed read throws). */
async function deputyCount(organizationId: string, operationId: string): Promise<number> {
    const { count, error } = await supabase.from('operation_grants')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('operation_id', operationId)
        .eq('scope', RUN_SCOPE_NAME);
    handleSupabaseError({ error, message: 'Failed to count the deputies' });
    if (typeof count !== 'number') throw new Error('Failed to count the deputies');
    return count;
}

/**
 * Does `userId` hold a LIVE run grant on this operation of this org? False for any operation that is
 * not this org's or not Scheduled / Active. Read errors throw: the caller (the dispatcher's bypass, the
 * write guard) fails closed on a throw, never open.
 */
export async function hasLiveRunGrant(organizationId: string, operationId: unknown, userId: unknown): Promise<boolean> {
    if (!organizationId) throw new Error('hasLiveRunGrant: organizationId is required');
    if (typeof operationId !== 'string' || !UUID_RE.test(operationId) || !isId(userId)) return false;
    const { data: op, error: opErr } = await supabase.from('operations')
        .select('status')
        .eq('id', operationId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: opErr, message: 'Failed to check the operation' });
    if (!op || !RUN_GRANT_LIVE_STATUSES.includes(String((op as { status: string }).status))) return false;
    const { data: grant, error } = await supabase.from('operation_grants')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('operation_id', operationId)
        .eq('user_id', userId)
        .eq('scope', RUN_SCOPE_NAME)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to check the run grant' });
    return !!grant;
}

/**
 * Of `operationIds` (this org's, already read), the ones `userId` holds a run grant on. The caller
 * applies the status rule from the rows it holds (RUN_GRANT_LIVE_STATUSES). Read errors throw.
 */
export async function runGrantedOperationIds(organizationId: string, userId: number, operationIds: readonly string[]): Promise<Set<string>> {
    if (!organizationId) throw new Error('runGrantedOperationIds: organizationId is required');
    const out = new Set<string>();
    const ids = [...new Set(operationIds)].filter((id) => UUID_RE.test(id));
    if (!isId(userId) || ids.length === 0) return out;
    for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        const { data, error } = await supabase.from('operation_grants')
            .select('operation_id')
            .eq('organization_id', organizationId)
            .eq('user_id', userId)
            .eq('scope', RUN_SCOPE_NAME)
            .in('operation_id', chunk)
            .order('operation_id', { ascending: true })
            .limit(chunk.length);
        handleSupabaseError({ error, message: 'Failed to read run grants' });
        for (const r of (data ?? []) as Array<{ operation_id: string }>) out.add(r.operation_id);
    }
    return out;
}

/** The operation's deputies, oldest grant first, with the name each member shows. */
export async function listRunDeputies(organizationId: string, operationId: string): Promise<OperationRunDeputy[]> {
    if (!organizationId) throw new Error('listRunDeputies: organizationId is required');
    const { data, error } = await supabase.from('operation_grants')
        .select('user_id, created_at, user:users!operation_grants_user_id_fkey(id, name, avatar_url)')
        .eq('organization_id', organizationId)
        .eq('operation_id', operationId)
        .eq('scope', RUN_SCOPE_NAME)
        .order('created_at', { ascending: true })
        .limit(OPERATION_TEXT_LIMITS.runDeputies * 2);
    handleSupabaseError({ error, message: 'Failed to read the deputies' });
    return ((data ?? []) as unknown as Array<{ user_id: number; user?: { id: number; name: string | null; avatar_url: string | null } | null }>)
        .map((r) => ({
            userId: r.user_id,
            name: r.user?.name ?? 'Unknown',
            ...(r.user?.avatar_url ? { avatarUrl: r.user.avatar_url } : {}),
        }));
}

/** A member the staff may name a deputy: a live host-org member, not a Client, who can open operations. */
export async function assertRunGrantable(organizationId: string, targetUserId: unknown): Promise<number> {
    if (!organizationId) throw new Error('assertRunGrantable: organizationId is required');
    if (!isId(targetUserId) || !(await userHoldsPermission(organizationId, targetUserId, 'operations:view'))) {
        throw runGrantDenial(RUN_GRANT_WORDS.cantOpen, 'RUN_GRANT_TARGET', { organizationId, targetUserId: isId(targetUserId) ? targetUserId : null });
    }
    return targetUserId;
}

/**
 * Name a deputy. The operation is the guard's (in this org, the caller its staff). Refused, in words,
 * for a member who cannot open operations, for one who could not open THIS operation as its deputy
 * (`seesOperation`: the write guard's own verdict, required so no caller names a deputy the operation
 * stays hidden from), and for a sixth deputy. Granting twice is a no-op (`granted: false`).
 *
 * The cap holds under concurrent grants. The count before the insert only refuses early: two grants at
 * once can both read four. So the count is read again AFTER the insert, and a grant that then sees more
 * than five takes its own row back and is refused. Whichever of any racing grants commits last sees every
 * row committed before it, so more than five never stands (two racing for the last place may both be
 * refused — never both kept). A failed count takes the row back too (fail closed).
 */
export async function grantRun(
    organizationId: string,
    operationId: string,
    targetUserId: unknown,
    actorId: number,
    seesOperation: (userId: number) => Promise<boolean>,
): Promise<{ granted: boolean }> {
    if (!organizationId) throw new Error('grantRun: organizationId is required');
    const target = await assertRunGrantable(organizationId, targetUserId);
    const fields = { organizationId, operationId, targetUserId: target };
    if (!(await seesOperation(target))) throw runGrantDenial(RUN_GRANT_WORDS.cantSee, 'RUN_GRANT_TARGET', fields);
    const { data: mine, error: mineErr } = await supabase.from('operation_grants')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('operation_id', operationId)
        .eq('user_id', target)
        .eq('scope', RUN_SCOPE_NAME)
        .maybeSingle();
    handleSupabaseError({ error: mineErr, message: 'Failed to read the run grant' });
    if (mine) return { granted: false };
    const cap = OPERATION_TEXT_LIMITS.runDeputies;
    if ((await deputyCount(organizationId, operationId)) >= cap) throw runGrantDenial(RUN_GRANT_WORDS.full, 'RUN_GRANT_FULL', fields);
    const { data, error } = await supabase.from('operation_grants')
        .upsert({ organization_id: organizationId, operation_id: operationId, user_id: target, scope: RUN_SCOPE_NAME, granted_by: actorId },
            { onConflict: 'operation_id,user_id,scope', ignoreDuplicates: true })
        .select('id');
    handleSupabaseError({ error, message: 'Failed to name the deputy' });
    const row = Array.isArray(data) ? (data[0] as { id?: number } | undefined) : undefined;
    if (!row || row.id == null) return { granted: false };

    const takeBack = async (): Promise<void> => {
        const { error: delErr } = await supabase.from('operation_grants')
            .delete()
            .eq('id', row.id as number)
            .eq('organization_id', organizationId)
            .eq('operation_id', operationId);
        if (delErr) log.error('a deputy grant over the cap could not be taken back', { organizationId, operationId, code: delErr.code });
    };
    let after: number;
    try {
        after = await deputyCount(organizationId, operationId);
    } catch (err) {
        await takeBack();
        throw err;
    }
    if (after > cap) {
        await takeBack();
        throw runGrantDenial(RUN_GRANT_WORDS.full, 'RUN_GRANT_FULL', fields);
    }
    return { granted: true };
}

/** Take a deputy's grant back. Nothing to take is `revoked: false`. */
export async function revokeRun(organizationId: string, operationId: string, targetUserId: unknown): Promise<{ revoked: boolean }> {
    if (!organizationId) throw new Error('revokeRun: organizationId is required');
    if (!isId(targetUserId)) return { revoked: false };
    const { data, error } = await supabase.from('operation_grants')
        .delete()
        .eq('organization_id', organizationId)
        .eq('operation_id', operationId)
        .eq('user_id', targetUserId)
        .eq('scope', RUN_SCOPE_NAME)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to take the grant back' });
    const revoked = Array.isArray(data) && data.length > 0;
    // A live deputy holds a PIN operation's net off its roster (the floor's grant rule), so the grant taken back is judged at once,
    // never left to the next 30-second renewal. In the host org, as a roster removal is.
    if (revoked) signalRoomCheck(organizationId, roomForOperation(String(operationId).toLowerCase()), 'op_access');
    return { revoked };
}
