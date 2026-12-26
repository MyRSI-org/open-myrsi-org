// The Client belt inside the reads that decide their own audience (gov_case?id=, gov_judgment?id=, gov_my_cases). The read router refuses a
// Client first (SUBSET_DENIED_TO_CLIENTS, by the Client ROLE ID); a reader that decides its own audience holds the same line itself, so a
// member moved onto the Client role while in a case reads nothing of it. By the system Client ROLE ID, read from the member's own row (never
// the tier word, never a caller's say-so); a Client role that cannot be placed fails closed (the read throws). A departed member sits on that
// role; a departed or deleted row is refused on its own stamp as well, so no reader here rests on the move having happened.
import { getSystemRoles, supabase } from '../../../common.js';
import { GovReadError, oneOf, type GovViewer } from '../common.js';

export async function viewerOnClientRole(organizationId: string, viewer: GovViewer): Promise<boolean> {
    const roles = await getSystemRoles(organizationId);
    const clientRoleId = roles?.client?.id;
    if (typeof clientRoleId !== 'number') throw new GovReadError('the Client role');
    const me = oneOf<{ role_id: number | null; departed_at: string | null; deleted_at: string | null }>(await supabase.from('users')
        .select('role_id, departed_at, deleted_at').eq('organization_id', organizationId).eq('id', viewer.id).maybeSingle(), 'your role');
    // Not a member of this org: nothing here is theirs to read.
    if (!me || me.departed_at != null || me.deleted_at != null) return true;
    return me.role_id === clientRoleId;
}
