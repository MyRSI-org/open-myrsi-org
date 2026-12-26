// The delegation rule for office grants. It is the roles editor's not_held half (lib/db/users.ts
// checkRoleEscalation), held at every door a permission can reach a member through an office.
//
//   - the released list (lib/db/officeGrantPolicy.ts): a name a save turns ON for offices;
//   - an office's names (gov:create_position / gov:update_position, lib/db/government/structure.ts): a name the save ADDS;
//   - a hand seating (gov:appoint_holder, lib/db/government/internal.ts): a seat whose office names a released permission;
//   - the election door to the same seat: switching such an office to Elected (gov:update_position) and certifying its
//     result (gov:certify_results), both through internal.ts assertMaySeatWithGrants.
//
// Each such name must be one the actor's ROLE holds exactly, unless the actor holds the org's system Admin role (matched
// by id, never by name or tier). The role's grants are read from the database, org-scoped: never `user.permissions`,
// which carries what offices gave the actor, so a permission an office gave someone is never theirs to pass on. Taking
// a name away, and unseating, stay open. A read that fails throws (the caller refuses; never a guessed yes).
//
// Kept apart from lib/db/officeGrants.ts and lib/db/government/** (it imports only the service client statically), so the
// policy writer, the office writer and the seat writer share it without an import cycle. The released list is read through
// lib/db/officeGrants.ts's own reader, imported lazily (that module imports government/internal, which imports this one):
// the table keeps its two modules.
import { supabase, handleSupabaseError, getSystemRoles } from './common.js';

/** Who acts: the dispatcher's user. Only its id and its ROLE id are read. */
export type DelegationActor = { id?: number; roleId?: number | null };

/** A role holds at most the whole catalogue; bounded far above it. */
const ONE_ROLE_GRANT_LIMIT = 1000;

const isId = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

/** A role's grant names, read org-scoped (a role outside the org, or no role, holds nothing). Throws on a failed read. */
export async function roleGrantNamesOf(organizationId: string, roleId: number | null | undefined): Promise<string[]> {
    if (!organizationId) throw new Error('roleGrantNamesOf: organizationId is required');
    if (!isId(roleId)) return [];
    const { data: role, error: roleError } = await supabase.from('roles')
        .select('id')
        .eq('id', roleId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error: roleError, message: 'Could not check your role.' });
    if (!role) return [];
    const { data, error } = await supabase.from('role_permissions')
        .select('permission:permissions(name)')
        .eq('role_id', roleId)
        .order('permission_id', { ascending: true })
        .limit(ONE_ROLE_GRANT_LIMIT);
    handleSupabaseError({ error, message: 'Could not check your role.' });
    return ((data ?? []) as Array<{ permission?: { name?: string | null } | Array<{ name?: string | null }> | null }>)
        .map((rp) => (Array.isArray(rp.permission) ? rp.permission[0]?.name : rp.permission?.name))
        .filter((n): n is string => typeof n === 'string' && n !== '');
}

/**
 * Of `names`, the ones the actor may NOT hand out through an office: every name their role does not hold exactly, or none
 * when they hold the org's system Admin role (by id). No names asks nothing. Throws when the role cannot be read.
 */
export async function namesActorRoleLacks(
    organizationId: string,
    actor: DelegationActor | undefined,
    names: readonly string[],
): Promise<string[]> {
    if (!organizationId) throw new Error('namesActorRoleLacks: organizationId is required');
    const wanted = [...new Set(names.filter((n): n is string => typeof n === 'string' && n !== ''))];
    if (wanted.length === 0) return [];
    const sys = await getSystemRoles(organizationId);
    if (sys?.admin && isId(actor?.roleId) && actor.roleId === sys.admin.id) return [];
    const held = new Set(await roleGrantNamesOf(organizationId, actor?.roleId));
    return wanted.filter((n) => !held.has(n));
}

/** What a refusal says when the released list could not be read. */
export const RELEASED_UNREADABLE_WORDS = 'Could not read which permissions offices may give. Try again.';

/**
 * The org's released list as stored, whatever its switch says (a seat judged now keeps what it holds when the switch is
 * turned on later), read uncached through readOfficeGrantPolicy. No row is nothing released. Throws on a failed read
 * (never a guessed empty list).
 */
export async function readReleasedNamesStrict(organizationId: string): Promise<string[]> {
    if (!organizationId) throw new Error('readReleasedNamesStrict: organizationId is required');
    const { readOfficeGrantPolicy } = await import('./officeGrants.js');
    const policy = await readOfficeGrantPolicy(organizationId);
    if (!policy.ok) throw new Error(RELEASED_UNREADABLE_WORDS);
    return policy.released;
}
