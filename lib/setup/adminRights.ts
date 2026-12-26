// The rights a newer version added, given to the Admin role once. 15.x gave Admin every right there was and let an admin take one
// away; so only a right the database did not know is given here, never one it knew.
import { supabase } from '../supabaseServer.js';
import { adminRoleAsRead } from '../orgSetup.js';
import { isRetiredPermission } from '../retiredPermissions.js';
import { versionOf, isBefore } from './versions.js';

/** Rights that came after 15.0.0, by the first published 15.x that had them. A right this list does not name and 15.8 did not have is v16's. */
export const RIGHTS_SINCE: Readonly<Record<string, readonly string[]>> = Object.freeze({
    '15.1.0': ['marketplace:view', 'marketplace:list', 'marketplace:contract', 'marketplace:admin'],
    '15.4.1': ['admin:config:theme', 'academy:view', 'academy:instruct', 'academy:manage'],
    '15.7.0': ['admin:user:ban', 'blueprint:view', 'blueprint:register', 'blueprint:request', 'blueprint:craft', 'blueprint:manage'],
    '16.0.0': ['org:places:view', 'org:places:manage', 'intel:verify', 'comms:manage', 'alliance:sign', 'marketplace:sell_as_org', 'admin:data:purge', 'admin:data:era',
        'hr:case:break_glass', 'hr:case:override_recusal', 'personnel:record_departure', 'support:triage', 'admin:audit:view'],
});

/** 15.4.1 was published with 15.2.0's stamp still in it, so that stamp says either. A right some role already holds was known. */
const STAMP_SAYS_EITHER: Readonly<Record<string, string>> = Object.freeze({ '15.2.0': '15.4.1' });

export function newRights(cameFrom: string, heldByAnyRole: ReadonlySet<string>): string[] {
    const from = versionOf(cameFrom);
    const out: string[] = [];
    for (const [since, names] of Object.entries(RIGHTS_SINCE)) {
        if (!isBefore(from, versionOf(since))) continue;
        if (STAMP_SAYS_EITHER[from.join('.')] === since && names.some((n) => heldByAnyRole.has(n))) continue;
        out.push(...names.filter((n) => !isRetiredPermission(n)));
    }
    return out;
}

const failed = (what: string, error: { code?: string } | null): Error => Object.assign(new Error(what), { code: error?.code });

export async function giveAdminNewRights(organizationId: string, cameFrom: string): Promise<void> {
    if (!organizationId) throw new Error('giveAdminNewRights: organizationId is required');
    const admin = await adminRoleAsRead(organizationId);
    // No Admin role to be told: nothing to give it to, and guessing would hand every right to the wrong people.
    if (admin.state !== 'placed' && admin.state !== 'bare') return;
    const named = Object.values(RIGHTS_SINCE).flat();
    const known = await supabase.from('permissions').select('id, name').in('name', named).limit(200);
    if (known.error) throw failed('the rights could not be read', known.error);
    const roles = await supabase.from('roles').select('id').eq('organization_id', organizationId).order('id').limit(500);
    if (roles.error) throw failed('the roles could not be read', roles.error);
    const idOf = new Map((known.data ?? []).map((p) => [p.name, p.id]));
    const nameOf = new Map((known.data ?? []).map((p) => [p.id, p.name]));

    const heldByAnyRole = new Set<string>();
    const heldByAdmin = new Set<number>();
    const ids = [...nameOf.keys()];
    for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from('role_permissions').select('role_id, permission_id')
            .in('role_id', (roles.data ?? []).map((r) => r.id)).in('permission_id', ids)
            .order('role_id').order('permission_id').range(from, from + 999);
        if (error) throw failed('who holds which right could not be read', error);
        for (const g of data ?? []) {
            heldByAnyRole.add(nameOf.get(g.permission_id) ?? '');
            if (g.role_id === admin.id) heldByAdmin.add(g.permission_id);
        }
        if ((data ?? []).length === 0) break;
    }
    const rows = newRights(cameFrom, heldByAnyRole).map((n) => idOf.get(n))
        .filter((id): id is number => id !== undefined && !heldByAdmin.has(id)).map((permission_id) => ({ role_id: admin.id, permission_id }));
    if (rows.length === 0) return;
    const { error } = await supabase.from('role_permissions').upsert(rows, { onConflict: 'role_id,permission_id', ignoreDuplicates: true });
    if (error) throw failed("the Admin role's new rights were not written", error);
}
