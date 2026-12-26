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
//          theirs. What is already owed stays with whoever holds it until a reply, a hand or a gone path. hand
//          (alliance:hand_conversation, manage) gives a conversation, claimed or not, to a live alliance:view holder
//          of ours (the target asserted in-org, never a Client by role id, never banned), claim-first on the claim it
//          read, and moves what is owed on it: the new holder owed, then every other holder's row closed, named to the
//          hander. read (alliance:mark_read, view) is per member: one diplomatic_reads row per member and
//          conversation. cold (assertMayWrite, from sendDiplomaticMessage before it writes): an org withheld from the
//          sender is the ONE 404 first, partner or not; else with no live relationship the recipient must be listed
//          and accept approaches, and its copy may hold at most COLD_PER_DAY of our messages in COLD_WINDOW_HOURS.

import { supabase, getSystemRoles, handleSupabaseError, broadcastToOrg } from '../common.js';
import { usersHoldingPermission, userHoldsPermission, liveMembersOnRoles, HOLDER_CAP_MAX } from '../permissionHolders.js';
import { SecurityDenial, RenderableDenial } from '../../errors.js';
import { requireUuid } from '../../pgrest.js';
import { ALLIANCE_WORDS, COLD_PER_DAY, COLD_WINDOW_HOURS, coldRefusal } from '../../alliances.js';
import { log as baseLog } from '../../log.js';
import type { IntelReaderSource } from '../../intelReader.js';
import { orgIsOffline, orgWithheldFrom, orgWithheldFromMembers } from './reads/partners.js';
import {
    ALLIANCES_SOURCE, ALLIANCE_NOTIFY_CAP, allianceManageHolders, liveNonClientsOf, oweMessage, resolveMessageOwed, byActor,
    resolveAllianceOwedFor,
} from './notices.js';

const log = baseLog.child({ module: 'db.alliances.inbox' });

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const asUuid = (v: unknown): string | null => {
    try { return requireUuid(v); } catch { return null; }
};

/**
 * Distinct conversation ids one org's copies hold with one partner, one a read. A new id needs our whole copy deleted
 * first, so a pair past this many is a fault: refused (thrown), never cut short.
 */
const MAX_CONVERSATIONS_PER_PARTNER = 1_000;
/** One page of a conversation's open message rows (the audience is at most ALLIANCE_NOTIFY_CAP). */
const OWED_PAGE = 500;
const MAX_OWED_PAGES = 20;

/** The inbox's own refusals, in words (the request's and the cold limit's are ALLIANCE_WORDS). */
export const INBOX_WORDS = {
    CLAIMED: { status: 409, words: 'Someone else has this conversation. They can hand it to you.' },
    ALREADY_THEIRS: { status: 409, words: 'They already have this conversation.' },
    CANNOT_ANSWER: { status: 409, words: "They can't open the diplomatic inbox." },
    CHANGED: { status: 409, words: 'Someone moved this conversation just now. Try again.' },
} as const;
/** A hand target who is not one of ours (a SecurityDenial: one audit, never the id the client sent). */
export const HAND_TARGET_WORDS = 'That member is not in this organisation.';

type InboxRefusal = keyof typeof INBOX_WORDS | 'RECORD_GONE' | 'NOT_ACCEPTING' | 'COLD_TODAY' | 'ORG_OFFLINE';
const REFUSALS: Readonly<Record<InboxRefusal, { status: number; words: string }>> = {
    ...INBOX_WORDS,
    RECORD_GONE: ALLIANCE_WORDS.RECORD_GONE,
    ORG_OFFLINE: ALLIANCE_WORDS.ORG_OFFLINE,
    NOT_ACCEPTING: ALLIANCE_WORDS.NOT_ACCEPTING,
    COLD_TODAY: ALLIANCE_WORDS.COLD_TODAY,
};

function inboxRefusal(organizationId: string, code: InboxRefusal, fields: Record<string, string | number>, crossOrg = false): RenderableDenial {
    const spec = REFUSALS[code];
    return new RenderableDenial(spec.words, {
        auditEvent: crossOrg ? 'authz.cross_org.denied' : 'alliance.write.refused',
        outcome: crossOrg ? 'denied' : 'refused',
        clientCode: code,
        httpStatus: spec.status,
        fields: { organizationId, ...fields },
    });
}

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

/** Our member replied to `partnerOrgId`: every message row owed on our copies with them clears, named to the replier. */
export async function ourReplySent(organizationId: string, partnerOrgId: string, actorUserId: number | null): Promise<void> {
    try {
        await resolveMessageOwed(organizationId, await ourConversationIdsWith(organizationId, partnerOrgId), byActor(actorUserId));
    } catch (err) {
        log.warn('alliances: a reply\'s owed rows could not be cleared', { organizationId, err });
    }
}

/** Our copy of a conversation is gone: its owed row clears (the deleter, else `system:closed`). Never throws. */
export async function conversationDeleted(organizationId: string, conversationId: string, actorUserId: number | null): Promise<void> {
    await resolveMessageOwed(organizationId, [conversationId], byActor(actorUserId));
}

/** Whether `organizationId` still holds any copy of `conversationId`. A failed read answers true (logged): kept owed. */
export async function conversationStillHeld(organizationId: string, conversationId: string): Promise<boolean> {
    if (!organizationId) throw new Error('conversationStillHeld: organizationId is required');
    const { data, error } = await supabase.from('diplomatic_messages').select('id')
        .eq('organization_id', organizationId).eq('conversation_id', conversationId)
        .order('id', { ascending: true }).limit(1);
    if (error) {
        log.warn('alliances: the conversation could not be read again; its row stays owed', { organizationId, code: error.code });
        return true;
    }
    return ((data ?? []) as unknown[]).length > 0;
}

// ── The conversation asserted in-org, claims, hands, reads, the cold limit ───

/** Our copy of a conversation: its id and the partner it is with. */
export interface OurConversation { conversationId: string; partnerOrgId: string }

/**
 * A conversation id from the wire, held by `organizationId`'s own copies. A malformed id, another org's conversation or none
 * at all is ONE 404 in words (RECORD_GONE), a SecurityDenial with one audit. A failed read refuses (throws). Its partner is
 * read first, as readAllianceConversation reads it, and a partner withheld from the acting member (`viewer`; partners.ts
 * orgWithheldFrom; none is the narrowest reader) is the same ONE 404 in the same words, before anything is written or
 * broadcast, partner or cold. A failed sight read throws.
 */
export async function assertConversationInOrg(organizationId: string, conversationId: unknown, viewer?: IntelReaderSource | null): Promise<OurConversation> {
    if (!organizationId) throw new Error('assertConversationInOrg: organizationId is required');
    const id = asUuid(conversationId);
    if (!id) throw inboxRefusal(organizationId, 'RECORD_GONE', {}, true);
    const { data, error } = await supabase.from('diplomatic_messages').select('conversation_id, partner_org_id')
        .eq('organization_id', organizationId).eq('conversation_id', id)
        .order('id', { ascending: true }).limit(1);
    if (error) throw new Error('assertConversationInOrg: the conversation could not be read');
    const row = ((data ?? []) as Array<{ conversation_id: string; partner_org_id: string }>)[0];
    if (!row || await orgWithheldFrom(organizationId, viewer, row.partner_org_id)) {
        throw inboxRefusal(organizationId, 'RECORD_GONE', { conversationId: id }, true);
    }
    return { conversationId: row.conversation_id, partnerOrgId: row.partner_org_id };
}

/** Our copy of one message: its id and the conversation it is on. */
export interface OurMessage { messageId: string; conversationId: string }

/**
 * A message id from the wire (alliance:delete_message), held on `organizationId`'s own copy, by assertConversationInOrg's
 * rule: a malformed id, another org's copy, none at all, or one whose partner is withheld from the acting member is ONE
 * 404 in words (RECORD_GONE), before anything is deleted. A failed read throws.
 */
export async function assertMessageInOrg(organizationId: string, messageId: unknown, viewer?: IntelReaderSource | null): Promise<OurMessage> {
    if (!organizationId) throw new Error('assertMessageInOrg: organizationId is required');
    const id = typeof messageId === 'string' && messageId !== '' && messageId.length <= 64 ? messageId : null;
    const gone = () => inboxRefusal(organizationId, 'RECORD_GONE', asUuid(id) ? { messageId: id as string } : {}, true);
    if (!id) throw gone();
    const { data, error } = await supabase.from('diplomatic_messages').select('id, conversation_id, partner_org_id')
        .eq('organization_id', organizationId).eq('id', id).maybeSingle();
    // An id that cannot be a message's (22P02, not a uuid) names nothing: the same 404.
    if (error) {
        if (error.code === '22P02') throw gone();
        throw new Error('assertMessageInOrg: the message could not be read');
    }
    const row = data as { id: string; conversation_id: string; partner_org_id: string } | null;
    if (!row || await orgWithheldFrom(organizationId, viewer, row.partner_org_id)) throw gone();
    return { messageId: row.id, conversationId: row.conversation_id };
}

/** Who holds the claim on our conversation, or null. Throws on a failed read (a claim or a hand cannot tell). */
async function claimHolderOf(organizationId: string, conversationId: string): Promise<number | null> {
    const { data, error } = await supabase.from('diplomatic_conversation_claims').select('claimed_by')
        .eq('organization_id', organizationId).eq('conversation_id', conversationId).maybeSingle();
    if (error) throw new Error('the conversation\'s claim could not be read');
    const by = (data as { claimed_by?: unknown } | null)?.claimed_by;
    return isId(by) ? by : null;
}

export interface ClaimResult { conversationId: string; claimedBy: number }

/**
 * Claim an unclaimed conversation for the caller: claim-first, the insert on the claim's key is the claim, so two members
 * racing get one claim and one CLAIMED (409). The caller's own claim again is a no-op.
 */
export async function claimConversation(
    organizationId: string, conversationId: unknown, actorUserId: number | null | undefined, viewer?: IntelReaderSource | null,
): Promise<ClaimResult> {
    if (!organizationId) throw new Error('claimConversation: organizationId is required');
    if (!isId(actorUserId)) throw new Error('claimConversation: a member is required');
    const { conversationId: id } = await assertConversationInOrg(organizationId, conversationId, viewer);
    const { error } = await supabase.from('diplomatic_conversation_claims')
        .insert({ organization_id: organizationId, conversation_id: id, claimed_by: actorUserId, claimed_at: new Date().toISOString() });
    if (error) {
        if (error.code !== '23505') handleSupabaseError({ error, message: 'Failed to claim the conversation' });
        if (await claimHolderOf(organizationId, id) !== actorUserId) throw inboxRefusal(organizationId, 'CLAIMED', { conversationId: id });
        return { conversationId: id, claimedBy: actorUserId };
    }
    await broadcastToOrg(organizationId, 'diplomacy_update', { conversationId: id, kind: 'conversation' });
    return { conversationId: id, claimedBy: actorUserId };
}

/** A hand's target: one of our members, else a SecurityDenial (one audit). */
async function assertHandTargetInOrg(organizationId: string, to: unknown): Promise<number> {
    const deny = (extra: Record<string, number> = {}) => new SecurityDenial(HAND_TARGET_WORDS, {
        auditEvent: 'authz.cross_org.denied', fields: { fn: 'handConversation', organizationId, ...extra },
    });
    if (!isId(to)) throw deny();
    const { data, error } = await supabase.from('users').select('id')
        .eq('id', to).eq('organization_id', organizationId).maybeSingle();
    if (error) throw new Error('handConversation: the member could not be read');
    if (!data) throw deny({ toUserId: to });
    return to;
}

/** The members holding an open alliance_message row on our conversation, ascending; keyset-paged on id to an empty page.
 *  Throws on a failed read. */
async function openMessageHolders(organizationId: string, conversationId: string): Promise<number[]> {
    const out = new Set<number>();
    let cursor: number | null = null;
    for (let page = 0; ; page++) {
        if (page >= MAX_OWED_PAGES) throw new Error('the open message rows did not end');
        let q = supabase.from('notifications').select('id, user_id')
            .eq('organization_id', organizationId).eq('source', ALLIANCES_SOURCE).eq('source_id', conversationId)
            .eq('type', 'alliance_message').eq('kind', 'action').is('resolved_at', null);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(OWED_PAGE);
        if (error) throw new Error('the open message rows could not be read');
        const rows = (data ?? []) as Array<{ id: number; user_id: number }>;
        if (rows.length === 0) break;
        for (const r of rows) if (isId(r.user_id)) out.add(r.user_id);
        cursor = rows[rows.length - 1].id;
    }
    return [...out].sort((x, y) => x - y);
}

/**
 * A hand moves what is owed on the conversation: nothing open (we replied last), nothing written; else the new holder
 * is owed it (unless they already hold a row), and only then every other holder's row closes, named to the hander, so
 * the row is never owed to nobody. Never throws (logged).
 */
async function reoweToHolder(organizationId: string, conversationId: string, to: number, actorUserId: number | null): Promise<void> {
    try {
        const holders = await openMessageHolders(organizationId, conversationId);
        if (holders.length === 0) return;
        if (!holders.includes(to) && (await oweMessage(organizationId, conversationId, [to])).length === 0) {
            log.warn('alliances: a handed conversation could not be owed to its new holder; the old holders keep it', { organizationId, conversationId });
            return;
        }
        for (const id of holders) {
            if (id !== to) await resolveAllianceOwedFor(organizationId, id, conversationId, 'alliance_message', byActor(actorUserId));
        }
    } catch (err) {
        log.warn('alliances: a handed conversation\'s owed rows could not be moved', { organizationId, conversationId, err });
    }
}

/**
 * Hand our conversation, claimed or not, to `to`: one of our members (asserted in-org), live, off the system Client ROLE
 * ID, not banned, holding alliance:view and able to open it (the conversation's partner is not withheld from them,
 * partners.ts orgWithheldFromMembers, as messageAudience reads it), else CANNOT_ANSWER (409) before the claim moves;
 * never to whoever already has it (ALREADY_THEIRS). A failed sight read throws. Claim-first on the claim it read: a claim
 * that moved meanwhile matches nothing (CHANGED, 409). Then what is owed moves to them (reoweToHolder).
 */
export async function handConversation(
    organizationId: string, conversationId: unknown, to: unknown, actorUserId: number | null | undefined, viewer?: IntelReaderSource | null,
): Promise<ClaimResult> {
    if (!organizationId) throw new Error('handConversation: organizationId is required');
    const { conversationId: id, partnerOrgId } = await assertConversationInOrg(organizationId, conversationId, viewer);
    const target = await assertHandTargetInOrg(organizationId, to);
    const fields = { conversationId: id, toUserId: target };
    if ((await liveNonClientsOf(organizationId, [target])).length === 0
        || !await userHoldsPermission(organizationId, target, 'alliance:view', { excludeBanned: true })
        || (await orgWithheldFromMembers(organizationId, partnerOrgId, [target])).has(target)) {
        throw inboxRefusal(organizationId, 'CANNOT_ANSWER', fields);
    }
    const holder = await claimHolderOf(organizationId, id);
    if (holder === target) throw inboxRefusal(organizationId, 'ALREADY_THEIRS', fields);
    const claimedAt = new Date().toISOString();
    let moved: boolean;
    if (holder === null) {
        const { error } = await supabase.from('diplomatic_conversation_claims')
            .insert({ organization_id: organizationId, conversation_id: id, claimed_by: target, claimed_at: claimedAt });
        if (error && error.code !== '23505') handleSupabaseError({ error, message: 'Failed to hand the conversation' });
        moved = !error;
    } else {
        const { data, error } = await supabase.from('diplomatic_conversation_claims')
            .update({ claimed_by: target, claimed_at: claimedAt })
            .eq('organization_id', organizationId).eq('conversation_id', id).eq('claimed_by', holder)
            .select('conversation_id');
        handleSupabaseError({ error, message: 'Failed to hand the conversation' });
        moved = ((data ?? []) as unknown[]).length > 0;
    }
    if (!moved) throw inboxRefusal(organizationId, 'CHANGED', fields);
    await reoweToHolder(organizationId, id, target, isId(actorUserId) ? actorUserId : null);
    await broadcastToOrg(organizationId, 'diplomacy_update', { conversationId: id, kind: 'conversation' });
    return { conversationId: id, claimedBy: target };
}

/**
 * One member read our conversation (read state is per member, never an org-wide bit): one diplomatic_reads row per member
 * and conversation, its time moved on. The conversation asserted in-org first.
 */
export async function markReadBy(
    organizationId: string, conversationId: unknown, userId: number | null | undefined, viewer?: IntelReaderSource | null,
): Promise<{ conversationId: string }> {
    if (!organizationId) throw new Error('markReadBy: organizationId is required');
    if (!isId(userId)) throw new Error('markReadBy: a member is required');
    const { conversationId: id } = await assertConversationInOrg(organizationId, conversationId, viewer);
    const { error } = await supabase.from('diplomatic_reads').upsert(
        { organization_id: organizationId, conversation_id: id, user_id: userId, read_at: new Date().toISOString() },
        { onConflict: 'organization_id,conversation_id,user_id' },
    );
    handleSupabaseError({ error, message: 'Failed to mark the conversation read' });
    return { conversationId: id };
}

/** Our messages on the RECIPIENT's copy from the last COLD_WINDOW_HOURS (their copy, so our own delete never resets it, and
 *  their messages to us never count). A read that fails refuses (throws). */
async function ourColdOnTheirCopy(organizationId: string, partnerOrgId: string): Promise<number> {
    const since = new Date(Date.now() - COLD_WINDOW_HOURS * 3_600_000).toISOString();
    const { count, error } = await supabase.from('diplomatic_messages').select('id', { count: 'exact', head: true })
        .eq('organization_id', partnerOrgId).eq('partner_org_id', organizationId).eq('sender_org_id', organizationId)
        .gte('created_at', since);
    if (error || typeof count !== 'number') throw new Error('assertMayWrite: the messages today could not be counted');
    return count;
}

/**
 * The cold limit, before a message is written. A pair with a live (Active) relationship of any standing writes freely.
 * Else the recipient must be listed and accept approaches (NOT_ACCEPTING, 409), and the RECIPIENT's copy must hold fewer
 * than COLD_PER_DAY messages we sent in the last COLD_WINDOW_HOURS (COLD_TODAY, 429). A read that fails refuses (throws).
 * `cold`: the pair has no live relationship, so the send must also hold its write to the limit once written
 * (holdColdSend). An org withheld from the sending member (none is the narrowest reader) is the ONE 404, partner or not,
 * as alliance:send_request answers it: the sight is read first and nothing else is, so neither the pair nor our traffic
 * with it (allied messages count on their copy) can tell a withheld partner from a withheld stranger, and nothing is
 * written into a conversation the sender cannot read. The directory draws a withheld org as a stranger, its button too, so
 * this answer is what stops it.
 */
export async function assertMayWrite(organizationId: string, partnerOrgId: string, viewer?: IntelReaderSource | null): Promise<{ cold: boolean }> {
    if (!organizationId) throw new Error('assertMayWrite: organizationId is required');
    if (await orgWithheldFrom(organizationId, viewer, partnerOrgId)) throw inboxRefusal(organizationId, 'RECORD_GONE', { partnerOrgId });
    const [a, b] = organizationId < partnerOrgId ? [organizationId, partnerOrgId] : [partnerOrgId, organizationId];
    const { data: live, error: liveErr } = await supabase.from('org_alliances').select('id')
        .eq('org_a_id', a).eq('org_b_id', b).eq('status', 'Active')
        .order('id', { ascending: true }).limit(1);
    if (liveErr) throw new Error('assertMayWrite: the relationship could not be read');
    const allied = ((live ?? []) as unknown[]).length > 0;
    const { data: profile, error: profileErr } = await supabase.from('org_directory_profiles').select('accepts_diplomatic_messages')
        .eq('organization_id', partnerOrgId).eq('is_listed', true).maybeSingle();
    if (profileErr) throw new Error('assertMayWrite: the recipient\'s profile could not be read');
    const acceptsApproaches = (profile as { accepts_diplomatic_messages?: unknown } | null)?.accepts_diplomatic_messages === true;
    // An org the platform has taken offline takes no message, allied or not (ORG_OFFLINE, in words). Asked only of an org we
    // are allied with or that is listed, so an unlisted stranger's id still answers NOT_ACCEPTING and the words never tell
    // whether an id exists or is suspended.
    if ((allied || profile !== null) && await orgIsOffline(partnerOrgId)) throw inboxRefusal(organizationId, 'ORG_OFFLINE', { partnerOrgId });
    const sentInWindow = await ourColdOnTheirCopy(organizationId, partnerOrgId);
    const refusal = coldRefusal({ allied, acceptsApproaches, sentInWindow });
    if (refusal) throw inboxRefusal(organizationId, refusal, { partnerOrgId });
    return { cold: !allied };
}

/**
 * The cold limit's second half, AFTER a cold message is written. assertMayWrite's count and the insert are separate
 * requests, so N sends at once each counted none and each wrote. So the send counts again with its own message on their
 * copy: more than COLD_PER_DAY there and it withdraws what it wrote (both copies, by id) and is refused COLD_TODAY. This
 * holds the bound under any interleaving: of the sends that stay, the last to commit its insert counted after every other
 * one that stays had committed, so it saw them all and still found no more than COLD_PER_DAY. Sends racing each other may
 * all be withdrawn (each can see the others before they withdraw); none is kept past the limit. A count that fails
 * withdraws too, and says it failed (never COLD_TODAY for "could not tell"). Runs before the message is owed, told or
 * broadcast, so a withdrawn send leaves nothing behind.
 */
export async function holdColdSend(organizationId: string, partnerOrgId: string, writtenIds: string[]): Promise<void> {
    if (!organizationId) throw new Error('holdColdSend: organizationId is required');
    let onTheirCopy: number | null = null;
    try {
        onTheirCopy = await ourColdOnTheirCopy(organizationId, partnerOrgId);
    } catch (err) {
        log.warn('alliances: a cold message could not be counted again; it is withdrawn', { organizationId, partnerOrgId, err });
    }
    if (onTheirCopy !== null && onTheirCopy <= COLD_PER_DAY) return;
    const { error } = await supabase.from('diplomatic_messages').delete()
        .in('id', writtenIds).in('organization_id', [organizationId, partnerOrgId]).eq('sender_org_id', organizationId);
    if (error) log.error('alliances: a cold message past the limit could not be withdrawn', { organizationId, partnerOrgId, err: error });
    if (error || onTheirCopy === null) throw new Error('Failed to send diplomatic message');
    throw inboxRefusal(organizationId, 'COLD_TODAY', { partnerOrgId });
}
