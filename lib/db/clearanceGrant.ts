// The clearance grant clamp's rule, in one place (lib/db/users.ts assertCanGrantClearance; design points there): the org's
// system Admin role, matched by role id, grants any level; anyone else grants up to their own level AS IT READS (the
// 12-month lapse applied). The clamp refuses a level above it; clearanceGrantCeiling says it ahead, for a screen that offers
// only the levels a grant would pass (the accept's Decide facts, lib/db/peopleOpsReads/case.ts).
import { supabase, getSystemRoles } from './common.js';
import { effectiveClearanceLevels } from './clearanceLapse.js';
import type { ClearanceCeiling } from '../hireFollowUps.js';

/** The clamp's escape (design point 1): the org's system Admin role by IDENTITY, never a tier or a name. */
export async function holdsSystemAdminRole(organizationId: string, roleId: unknown): Promise<boolean> {
    const sysRoles = await getSystemRoles(organizationId);
    return !!sysRoles.admin && typeof roleId === 'number' && roleId > 0 && roleId === sysRoles.admin.id;
}

/** The level an actor grants up to: their stored rung as it reads now. */
export async function grantLevelAsRead(organizationId: string, storedLevel: number, reviewedAt: string | null): Promise<number> {
    const [level] = await effectiveClearanceLevels(organizationId, [{ level: storedLevel, reviewedAt }]);
    return level;
}

/**
 * How high this actor may grant a clearance, by the clamp's own rule: 'any' for the system Admin role; else their level as
 * it reads (0 with none); null for an actor who is not in this org (the clamp's actor_not_in_org: they grant nothing).
 * Strict: a read that fails throws, never a ceiling guessed.
 */
export async function clearanceGrantCeiling(organizationId: string, actorId: number): Promise<ClearanceCeiling> {
    if (!organizationId) throw new Error('clearanceGrantCeiling: organizationId is required');
    const { data: actor, error } = await supabase.from('users')
        .select('id, role_id, clearance_level_id, clearance_reviewed_at')
        .eq('id', actorId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (error) throw new Error(`clearanceGrantCeiling: ${error.code ?? 'the actor read failed'}`);
    const row = actor as { role_id?: unknown; clearance_level_id?: unknown; clearance_reviewed_at?: unknown } | null;
    if (!row) return null;
    if (await holdsSystemAdminRole(organizationId, row.role_id)) return 'any';
    let stored = 0;
    if (typeof row.clearance_level_id === 'number' && row.clearance_level_id > 0) {
        const { data: level, error: levelError } = await supabase.from('security_clearances')
            .select('id, level')
            .eq('organization_id', organizationId)
            .eq('id', row.clearance_level_id)
            .maybeSingle();
        if (levelError) throw new Error(`clearanceGrantCeiling: ${levelError.code ?? 'the level read failed'}`);
        const n = Number((level as { level?: unknown } | null)?.level);
        stored = Number.isFinite(n) ? n : 0;
    }
    return grantLevelAsRead(organizationId, stored, typeof row.clearance_reviewed_at === 'string' ? row.clearance_reviewed_at : null);
}

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const CHUNK = 200;

/**
 * clearanceGrantCeiling for many actors at once (who an owed grant is routed to: lib/db/clearanceNotices.ts), by the same
 * rule: the system Admin role 'any', else each one's level as it reads (0 with none). An id not in this org is absent from
 * the answer (it grants nothing). Strict: a read that fails throws.
 */
export async function clearanceGrantCeilings(organizationId: string, actorIds: readonly number[]): Promise<Map<number, ClearanceCeiling>> {
    if (!organizationId) throw new Error('clearanceGrantCeilings: organizationId is required');
    const ids = [...new Set(actorIds.filter(isId))];
    const out = new Map<number, ClearanceCeiling>();
    if (ids.length === 0) return out;
    type ActorRow = { id: number; role_id: unknown; clearance_level_id: unknown; clearance_reviewed_at: unknown };
    const actors: ActorRow[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        const { data, error } = await supabase.from('users')
            .select('id, role_id, clearance_level_id, clearance_reviewed_at')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) throw new Error(`clearanceGrantCeilings: ${error.code ?? 'the actor read failed'}`);
        actors.push(...((data ?? []) as ActorRow[]));
    }
    const rest: ActorRow[] = [];
    for (const a of actors) {
        if (await holdsSystemAdminRole(organizationId, a.role_id)) out.set(a.id, 'any');
        else rest.push(a);
    }
    const levelIds = [...new Set(rest.map((a) => a.clearance_level_id).filter(isId))];
    const rungOf = new Map<number, number>();
    for (let i = 0; i < levelIds.length; i += CHUNK) {
        const chunk = levelIds.slice(i, i + CHUNK);
        const { data, error } = await supabase.from('security_clearances')
            .select('id, level')
            .eq('organization_id', organizationId)
            .in('id', chunk)
            .order('id', { ascending: true })
            .limit(chunk.length);
        if (error) throw new Error(`clearanceGrantCeilings: ${error.code ?? 'the level read failed'}`);
        for (const r of (data ?? []) as Array<{ id: number; level: unknown }>) {
            const n = Number(r.level);
            rungOf.set(r.id, Number.isFinite(n) ? n : 0);
        }
    }
    const asRead = await effectiveClearanceLevels(organizationId, rest.map((a) => ({
        level: isId(a.clearance_level_id) ? rungOf.get(a.clearance_level_id) ?? 0 : 0,
        reviewedAt: typeof a.clearance_reviewed_at === 'string' ? a.clearance_reviewed_at : null,
    })));
    rest.forEach((a, i) => out.set(a.id, asRead[i]));
    return out;
}
