// =============================================================================
// Partner priority
// =============================================================================
// Our org GRANTS a partner priority: an alliance_terms row of kind partner_priority, in force, organization_id us,
// partner_org_id them. Nothing links one of our clients to the org they fly with, so a dispatcher marks it by hand:
//   - markPartnerClient (request:mark_partner_client { clientUserId, partnerOrgId | null }, request:dispatch, Client-denied
//     by action): only on OUR OWN Client record (a live user of our org on the system Client ROLE ID, never a member; the
//     role not placed fails closed), only naming a partner we grant the term to today; null clears the mark. One row per
//     client (alliance_partner_clients, our tenant).
//   - partnerStampAtFiling: request filing (lib/db/requests.ts, both doors) stamps partner_org_id and partner_stamped_at
//     when the filer is our live Client, marked, and our grant to that partner is in force at filing. It never fails the
//     filing: any failure files the request unstamped.
//   - priorityPartnersNow: the queue's read (lib/db.ts) chips and orders a stamped request only while our grant to its
//     partner is in force NOW, so a dropped or ended term stops the ordering at once (the stamp alone never does).
// The stamp and the order read nothing of the partner's: our clients, our pairs, our terms and our requests; the partner is
// an id. The mark reads only its public face, to ask our Intelligence whether it is withheld from the dispatcher. The
// client is told nothing. The picker's list is alliance_partners?for=priority (reads/partners.ts).

import { supabase, handleSupabaseError, getSystemRoles } from '../common.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { requireUuid } from '../../pgrest.js';
import { allianceRefusal } from './requests.js';
import { partnersWithTerm, termInForce, termInForceRow } from './terms.js';
import { orgWithheldFrom } from './reads/partners.js';
import type { IntelReaderSource } from '../../intelReader.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'db.alliances.priority' });

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** The refusals in words this module adds (the partner's are ALLIANCE_WORDS': TERM_NOT_IN_FORCE, RECORD_GONE). */
export const PRIORITY_WORDS = {
    NOT_OURS: "That client isn't in this organization.",
    CLIENT_ONLY: 'Only a client can be marked as flying with a partner.',
    CLIENT_GONE: 'That client is no longer with the org.',
    ROLE_UNKNOWN: "The Client role couldn't be found, so nobody can be marked.",
} as const;

function priorityRefusal(organizationId: string, code: 'CLIENT_ONLY' | 'CLIENT_GONE' | 'ROLE_UNKNOWN', clientUserId: number): RenderableDenial {
    return new RenderableDenial(PRIORITY_WORDS[code], {
        auditEvent: 'alliance.write.refused', outcome: 'refused', clientCode: code, httpStatus: 409,
        fields: { organizationId, clientUserId },
    });
}

/** The org's system Client ROLE ID, or null when it cannot be told. */
async function clientRoleIdOf(organizationId: string): Promise<number | null> {
    const id = (await getSystemRoles(organizationId))?.client?.id;
    return isId(id) ? id : null;
}

export interface PartnerClientMark { clientUserId: number; partnerOrgId: string | null }

/**
 * request:mark_partner_client: `clientUserId` (a Client of ours) flies with `partnerOrgId`, a partner we grant priority to
 * today; null clears the mark. Every id is checked before anything is written: the client in OUR org (a SecurityDenial
 * otherwise, the cross-org audit), live and on the system Client ROLE ID (in words), then the partner (the ONE 404 for a
 * malformed id or our own; none is the narrowest reader).
 */
export async function markPartnerClient(
    organizationId: string, clientUserId: unknown, partnerOrgId: unknown, actorUserId?: number | null, viewer?: IntelReaderSource | null,
): Promise<PartnerClientMark> {
    if (!organizationId) throw new Error('markPartnerClient: organizationId is required');
    const notOurs = (fields: Record<string, string | number>) => new SecurityDenial(PRIORITY_WORDS.NOT_OURS, {
        auditEvent: 'authz.cross_org.denied', fields: { organizationId, ...fields },
    });
    if (!isId(clientUserId)) throw notOurs({});
    const { data, error } = await supabase.from('users').select('id, role_id, deleted_at')
        .eq('id', clientUserId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the client' });
    const user = data as { id: number; role_id: number | null; deleted_at: string | null } | null;
    if (!user || user.id !== clientUserId) throw notOurs({ clientUserId });
    const clientRoleId = await clientRoleIdOf(organizationId);
    if (clientRoleId === null) throw priorityRefusal(organizationId, 'ROLE_UNKNOWN', clientUserId);
    if (user.deleted_at !== null) throw priorityRefusal(organizationId, 'CLIENT_GONE', clientUserId);
    if (user.role_id !== clientRoleId) throw priorityRefusal(organizationId, 'CLIENT_ONLY', clientUserId);

    if (partnerOrgId === null) {
        const { error: clearErr } = await supabase.from('alliance_partner_clients').delete()
            .eq('organization_id', organizationId).eq('user_id', clientUserId);
        handleSupabaseError({ error: clearErr, message: 'Failed to clear the mark' });
        return { clientUserId, partnerOrgId: null };
    }

    let partner: string;
    try { partner = requireUuid(partnerOrgId, 'partnerOrgId'); } catch { throw allianceRefusal(organizationId, 'RECORD_GONE', { clientUserId }); }
    if (partner === organizationId) throw allianceRefusal(organizationId, 'RECORD_GONE', { clientUserId });
    // An org withheld from the dispatcher is answered as one we grant nothing to. Both reads run whatever the other finds
    // (termInForceRow reads the pair and the term every time), so a withheld partner and a stranger cost the same reads.
    const withheld = await orgWithheldFrom(organizationId, viewer, partner);
    if (!(await termInForceRow(organizationId, partner, 'partner_priority')) || withheld) {
        throw allianceRefusal(organizationId, 'TERM_NOT_IN_FORCE', { clientUserId, partnerOrgId: partner });
    }
    const { error: markErr } = await supabase.from('alliance_partner_clients').upsert({
        organization_id: organizationId, user_id: clientUserId, partner_org_id: partner,
        marked_by: isId(actorUserId) ? actorUserId : null, marked_at: new Date().toISOString(),
    }, { onConflict: 'organization_id,user_id' });
    handleSupabaseError({ error: markErr, message: 'Failed to mark the client' });
    return { clientUserId, partnerOrgId: partner };
}

/** The two columns a filing writes when it carries the mark. */
export interface PartnerStamp { partner_org_id: string; partner_stamped_at: string }

/**
 * The stamp a request filed by `clientUserId` carries: the partner they are marked as flying with, when they are our live
 * Client and our grant to that partner is in force now; else null. Never throws: a failed read files unstamped.
 */
export async function partnerStampAtFiling(organizationId: string, clientUserId: number | null | undefined): Promise<PartnerStamp | null> {
    if (!organizationId || !isId(clientUserId)) return null;
    try {
        const { data: mark, error: markErr } = await supabase.from('alliance_partner_clients').select('partner_org_id')
            .eq('organization_id', organizationId).eq('user_id', clientUserId).maybeSingle();
        handleSupabaseError({ error: markErr, message: 'Failed to read the mark' });
        const partner = (mark as { partner_org_id?: unknown } | null)?.partner_org_id;
        if (typeof partner !== 'string' || partner === organizationId) return null;
        const { data: user, error: userErr } = await supabase.from('users').select('role_id')
            .eq('id', clientUserId).eq('organization_id', organizationId).is('deleted_at', null).maybeSingle();
        handleSupabaseError({ error: userErr, message: 'Failed to read the client' });
        const clientRoleId = await clientRoleIdOf(organizationId);
        const roleId = (user as { role_id?: unknown } | null)?.role_id;
        if (clientRoleId === null || roleId !== clientRoleId) return null;
        if (!(await termInForce(organizationId, partner, 'partner_priority'))) return null;
        return { partner_org_id: partner, partner_stamped_at: new Date().toISOString() };
    } catch (err) {
        // Our words and the code. The filing may yet be refused, so nothing here says it was filed.
        const raw = err !== null && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
        log.warn('the partner mark could not be read: the request goes on unstamped', { organizationId, clientUserId, code: typeof raw === 'string' ? raw : null, ...(err instanceof Error ? { name: err.name } : {}) });
        return null;
    }
}

/** The partners our org grants priority to NOW (an Active Alliance, our row in force). Strict: a failed read throws. */
export async function priorityPartnersNow(organizationId: string): Promise<Set<string>> {
    if (!organizationId) throw new Error('priorityPartnersNow: organizationId is required');
    return new Set(await partnersWithTerm(organizationId, 'partner_priority', 'granted'));
}

/** One client's mark, for the client record's "Flies with" picker: the partner's id, else null. Strict. */
export async function readPartnerMark(organizationId: string, clientUserId: number): Promise<string | null> {
    if (!organizationId) throw new Error('readPartnerMark: organizationId is required');
    const { data, error } = await supabase.from('alliance_partner_clients').select('partner_org_id')
        .eq('organization_id', organizationId).eq('user_id', clientUserId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the mark' });
    const partner = (data as { partner_org_id?: unknown } | null)?.partner_org_id;
    return typeof partner === 'string' ? partner : null;
}
