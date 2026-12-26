// What only the Admin role may do here, asked on the server each time: a permission can be handed to any role, this cannot.
import { holdsSystemAdminRole } from './db/clearanceGrant.js';
import { refusedDenial } from './errors.js';
import { THE_ORG_ID } from './installation.js';
import { supabase } from './supabaseServer.js';

/** Whether this member is on the system Admin role now. A read that failed throws: nobody is let in on a guess. */
export async function isAdmin(userId: number): Promise<boolean> {
    const { data, error } = await supabase.from('users').select('role_id').eq('organization_id', THE_ORG_ID).eq('id', userId).is('deleted_at', null).maybeSingle();
    if (error) throw Object.assign(new Error('the member could not be read'), { code: error.code });
    return holdsSystemAdminRole(THE_ORG_ID, data?.role_id);
}

export async function mustBeAdmin(userId: number, auditEvent: string): Promise<void> {
    if (!(await isAdmin(userId))) {
        throw refusedDenial('Only someone with the Admin role can do this.', { auditEvent, clientCode: 'ADMIN_ROLE_ONLY', fields: { organizationId: THE_ORG_ID, userId } });
    }
}

/** Whether this member is on the Admin role and none of `others` is. */
export async function isOnlyAdmin(userId: number, others: readonly number[]): Promise<boolean> {
    if (!(await isAdmin(userId))) return false;
    for (let at = 0; at < others.length; at += 100) {
        const { data, error } = await supabase.from('users').select('role_id').eq('organization_id', THE_ORG_ID).in('id', others.slice(at, at + 100)).is('deleted_at', null).limit(100);
        if (error) throw Object.assign(new Error('the members could not be read'), { code: error.code });
        for (const role of new Set((data ?? []).map((r) => r.role_id))) if (await holdsSystemAdminRole(THE_ORG_ID, role)) return false;
    }
    return true;
}
