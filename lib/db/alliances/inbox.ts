// =============================================================================
// The diplomatic inbox
// =============================================================================
// A message waiting on us is one open row per conversation, in our tenant, owed by the claimer, else the members of the
// diplomacy role (settings.alliancesConfig.diplomacyRoleId) who hold alliance:view, else everyone holding
// alliance:manage. A deleted role, another org's role or the system Client role reads as unset. Resolved by our reply
// (every conversation id we hold with that partner, all of them), the conversation deleted (our last copy gone), a hand
// (every other holder's row closed, the new holder owed), a claimer gone and either org gone (gone.ts). Who is owed or
// told is read live: never a departed member, a Client (by ROLE ID) or an actively banned member. Nothing here ever fails
// a send or a delete.
//
// Every conversation id from the wire is asserted in the caller's org first (assertConversationInOrg; one 404 in words, a
// SecurityDenial with one audit) before anything reads or writes with it; a conversation whose partner is withheld from the
// acting member is that same 404, and a message is never owed to a member it is withheld from. claim
// (alliance:claim_conversation, manage) takes an unclaimed conversation for the caller; the next message is
//          theirs. What is already owed stays with whoever holds it until a reply, a hand or a gone path. hand (alliance:hand_conversation, manage) gives a
//          conversation, claimed or not, to a live alliance:view holder of ours (the target asserted in-org, never a Client by role id, never banned),
//          claim-first on the claim it read, and moves what is owed on it: the new holder owed, then every other holder's row closed, named to the hander.
//          read (alliance:mark_read, view) is per member: one diplomatic_reads row per member and conversation. cold (assertMayWrite, from
//          sendDiplomaticMessage before it writes): an org withheld from the sender is the ONE 404 first, partner or not; else with no live relationship
//          the sender must not be held or hidden (assertMayApproach), the recipient must be listed and accept approaches, and its copy may hold at most
//          COLD_PER_DAY of our messages in COLD_WINDOW_HOURS.

import { supabase, getSystemRoles } from '../common.js';
import { usersHoldingPermission, userHoldsPermission, liveMembersOnRoles, HOLDER_CAP_MAX } from '../permissionHolders.js';
import { log as baseLog } from '../../log.js';
import { orgWithheldFromMembers } from './reads/partners.js';
import { ALLIANCES_SOURCE, ALLIANCE_NOTIFY_CAP, allianceManageHolders, liveNonClientsOf, oweMessage } from './notices.js';

const log = baseLog.child({ module: 'db.alliances.inbox' });

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/**
 * Distinct conversation ids one org's copies hold with one partner, one a read. A new id needs our whole copy deleted
 * first, so a pair past this many is a fault: refused (thrown), never cut short.
 */
const MAX_CONVERSATIONS_PER_PARTNER = 1_000;

/**
 * The diplomacy role (settings.alliancesConfig.diplomacyRoleId) when it is one of this org's roles and not its system
 * Client role; else null (unset). A read that fails reads as unset (logged): the message falls to the manage holders,
 * who can open the inbox anyway.
 */
export async function readDiplomacyRoleId(organizationId: string): Promise<number | null> {
    if (!organizationId) throw new Error('readDiplomacyRoleId: organizationId is required');
    const { data, error } = await supabase.from('settings').select('value')
        .eq('organization_id', organizationId).eq('key', 'alliancesConfig').maybeSingle();
    if (error) {
        log.warn('alliances: the diplomacy role could not be read; it reads as unset', { organizationId, code: error.code });
        return null;
    }
    const roleId = ((data as { value?: unknown } | null)?.value as { diplomacyRoleId?: unknown } | null | undefined)?.diplomacyRoleId;
    if (!isId(roleId)) return null;
    const { data: role, error: roleErr } = await supabase.from('roles').select('id')
        .eq('id', roleId).eq('organization_id', organizationId).maybeSingle();
    if (roleErr) {
        log.warn('alliances: the diplomacy role could not be placed; it reads as unset', { organizationId, code: roleErr.code });
        return null;
    }
    if (!role) return null;
    const clientRoleId = (await getSystemRoles(organizationId).catch(() => null))?.client?.id;
    if (!isId(clientRoleId) || clientRoleId === roleId) return null;
    return roleId;
}

/**
 * Of `candidates`, those holding alliance:view (the gate on the inbox) and not actively banned, ascending. A saturated
 * holder list asks after the rest one by one rather than reading them as "no"; a failed read is nobody (logged), so the
 * row falls to the next rung.
 */
async function holdingAllianceView(organizationId: string, candidates: readonly number[]): Promise<number[]> {
    if (candidates.length === 0) return [];
    try {
        const { ids, saturated } = await usersHoldingPermission(organizationId, 'alliance:view', { cap: HOLDER_CAP_MAX, excludeBanned: true });
        const held = new Set(ids);
        const out = candidates.filter((id) => held.has(id));
        if (saturated) {
            for (const id of candidates) {
                if (!held.has(id) && await userHoldsPermission(organizationId, id, 'alliance:view', { excludeBanned: true })) out.push(id);
            }
        }
        return [...new Set(out)].sort((x, y) => x - y);
    } catch (err) {
        log.warn('alliances: who can open the inbox could not be read', { organizationId, err });
        return [];
    }
}

/** The partner our copy of a conversation is with, or null when we hold no copy of it. Throws on a failed read. */
async function conversationPartnerOf(organizationId: string, conversationId: string): Promise<string | null> {
    const { data, error } = await supabase.from('diplomatic_messages').select('partner_org_id')
        .eq('organization_id', organizationId).eq('conversation_id', conversationId)
        .order('id', { ascending: true }).limit(1);
    if (error) throw new Error('messageAudience: the conversation could not be read');
    return ((data ?? []) as Array<{ partner_org_id: string }>)[0]?.partner_org_id ?? null;
}

/**
 * Who owes a message on this conversation in this org: its claimer (live, not a Client, holding alliance:view), else the
 * diplomacy role's alliance:view holders, else the alliance:manage holders. Ascending ids, the gate's answer. Never a
 * member the conversation's partner is withheld from (partners.ts orgWithheldFromMembers, each read as the reader they
 * are): they are dropped from each rung, and a rung left empty falls to the next, so the message is owed only to members
 * who can open it. A conversation we hold no copy of is owed to nobody. A failed read of the conversation or of the
 * sight throws (messageArrived then owes nothing, never a wider audience).
 */
export async function messageAudience(organizationId: string, conversationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('messageAudience: organizationId is required');
    const partner = await conversationPartnerOf(organizationId, conversationId);
    if (partner === null) return [];
    const mayOpen = async (ids: number[]): Promise<number[]> => {
        const withheld = await orgWithheldFromMembers(organizationId, partner, ids);
        return withheld.size === 0 ? ids : ids.filter((id) => !withheld.has(id));
    };
    const { data: claim, error } = await supabase.from('diplomatic_conversation_claims').select('claimed_by')
        .eq('organization_id', organizationId).eq('conversation_id', conversationId).maybeSingle();
    if (error) log.warn('alliances: the conversation\'s claim could not be read; it goes to the role', { organizationId, code: error.code });
    const claimedBy = (claim as { claimed_by?: unknown } | null)?.claimed_by;
    if (isId(claimedBy)) {
        const claimer = await mayOpen(await holdingAllianceView(organizationId, await liveNonClientsOf(organizationId, [claimedBy])));
        if (claimer.length > 0) return claimer;
    }
    const roleId = await readDiplomacyRoleId(organizationId);
    if (roleId !== null) {
        let role: number[] = [];
        try {
            const { ids } = await liveMembersOnRoles(organizationId, [roleId], ALLIANCE_NOTIFY_CAP);
            role = await holdingAllianceView(organizationId, ids);
        } catch (err) {
            log.warn('alliances: the diplomacy role\'s members could not be read; it goes to the managers', { organizationId, err });
        }
        const open = await mayOpen(role);
        if (open.length > 0) return open;
    }
    return mayOpen(await allianceManageHolders(organizationId));
}

/** An open alliance_message row on this conversation in this org. A failed read answers false (logged): owing it twice is
 *  better than not at all, and one resolve closes both. */
async function hasOpenMessageRow(organizationId: string, conversationId: string): Promise<boolean> {
    const { data, error } = await supabase.from('notifications').select('id')
        .eq('organization_id', organizationId).eq('source', ALLIANCES_SOURCE).eq('source_id', conversationId)
        .eq('type', 'alliance_message').eq('kind', 'action').is('resolved_at', null)
        .order('id', { ascending: true }).limit(1);
    if (error) {
        log.warn('alliances: the open message row could not be read; owing it again', { organizationId, code: error.code });
        return false;
    }
    return ((data ?? []) as unknown[]).length > 0;
}

/**
 * A message arrived on `recipientOrgId`'s copy of `conversationId`: owed there (inbox.ts's audience), once per
 * conversation while a row is open. Never throws (logged).
 */
export async function messageArrived(recipientOrgId: string, conversationId: string): Promise<void> {
    try {
        if (await hasOpenMessageRow(recipientOrgId, conversationId)) return;
        const to = await messageAudience(recipientOrgId, conversationId);
        if (to.length === 0) {
            log.warn('alliances: nobody can answer the inbox; the message is owed to nobody', { organizationId: recipientOrgId, conversationId });
            return;
        }
        await oweMessage(recipientOrgId, conversationId, to);
    } catch (err) {
        log.warn('alliances: a message could not be owed', { organizationId: recipientOrgId, conversationId, err });
    }
}

/**
 * EVERY distinct conversation id on `organizationId`'s copies with `partnerOrgId`, ascending: a skip-scan, one row a read
 * to an empty one (a deleted side starts a new id, so a pair can hold more than one). Throws on a failed read, a cursor
 * the server ignored, or a pair past the bound.
 */
export async function ourConversationIdsWith(organizationId: string, partnerOrgId: string): Promise<string[]> {
    if (!organizationId) throw new Error('ourConversationIdsWith: organizationId is required');
    const out: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; ; i++) {
        if (i > MAX_CONVERSATIONS_PER_PARTNER) throw new Error('ourConversationIdsWith: the conversations did not end');
        let q = supabase.from('diplomatic_messages').select('conversation_id')
            .eq('organization_id', organizationId).eq('partner_org_id', partnerOrgId);
        if (cursor !== null) q = q.gt('conversation_id', cursor);
        const { data, error } = await q.order('conversation_id', { ascending: true }).limit(1);
        if (error) throw new Error('ourConversationIdsWith: the conversations could not be read');
        const row = ((data ?? []) as Array<{ conversation_id: string }>)[0];
        if (!row) return out;
        if (cursor !== null && row.conversation_id <= cursor) throw new Error('ourConversationIdsWith: the cursor did not advance');
        out.push(row.conversation_id);
        cursor = row.conversation_id;
    }
}
