
import { supabase, handleSupabaseError, broadcastToOrg } from './common.js';
import type { DiplomaticEventType } from '../../types.js';
import { randomUUID } from 'node:crypto';
import { log as baseLog } from '../log.js';
import {
    messageArrived, ourReplySent, conversationDeleted, conversationStillHeld, assertMayWrite, holdColdSend, markReadBy,
    assertConversationInOrg, assertMessageInOrg,
} from './alliances/inbox.js';
import { requireUuid } from '../pgrest.js';
import type { IntelReaderSource } from '../intelReader.js';
import { BadRequest } from '../../api/actions/badRequest.js';
import { DIPLOMATIC_TEXT_MAX } from '../alliances.js';
import { allianceRefusal } from './alliances/requests.js';
import { orgWithheldFrom } from './alliances/reads/partners.js';

const log = baseLog.child({ module: 'db.diplomacy' });

// The v15 diplomacy readers are retired with the v15 Diplomacy tab (alliance:get_conversations, alliance:get_messages,
// alliance:get_timeline and the `alliances`, `alliance_conversations`, `alliance_note_detail` and `alliance_health_detail`
// subsets): the inbox, a conversation and the partner record's bands read through lib/db/alliances/reads/ (the sight-gated
// reads). set_health's writer went with set_health: our reading replaces it.

// --- Conversations ---

// It writes a row into `partnerOrgId`'s inbox with caller-influenced content. The consent and the cold limit are checked
// HERE, before anything is written (lib/db/alliances/inbox.ts assertMayWrite: a live relationship writes freely; else the
// partner must be listed and accept approaches, and its copy may hold one of our messages a day). A cold message is
// counted again once written (holdColdSend), so sends at once cannot all pass the count before any is written.
// PRECONDITION (the sole caller, alliance:send_message in api/actions/alliances.ts): `senderDisplayName` MUST be derived
// server-side from the authenticated user, never taken from the client payload. `viewer`: the sending member; an org
// withheld from them, partner or not, is the ONE 404 before the pair or our traffic with it is read, and nothing is
// written.
export async function sendDiplomaticMessage(
    orgId: string, partnerOrgId: string,
    senderUserId: number, senderDisplayName: string, content: unknown, viewer?: IntelReaderSource | null,
): Promise<void> {
    if (!orgId) throw new Error('sendDiplomaticMessage: organizationId is required');
    if (orgId === partnerOrgId) throw new Error('Cannot message your own organization');
    const text = cleanDiplomaticText(content, 'message');
    const { cold } = await assertMayWrite(orgId, requireUuid(partnerOrgId, 'partnerOrgId'), viewer);

    // Find or create conversation_id for this org pair: our copy's OLDEST message names it (a fixed order, so a pair that
    // somehow holds two ids always writes into the same one), and a failed read sends nothing rather than mint a new id.
    const { data: existing, error: existingErr } = await supabase.from('diplomatic_messages')
        .select('conversation_id')
        .eq('organization_id', orgId)
        .eq('partner_org_id', partnerOrgId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .limit(1);
    handleSupabaseError({ error: existingErr, message: 'Failed to read the conversation' });

    const conversationId = existing && existing.length > 0
        ? existing[0].conversation_id
        : randomUUID();

    const now = new Date().toISOString();
    const baseRow = {
        conversation_id: conversationId,
        sender_org_id: orgId,
        sender_user_id: senderUserId,
        sender_display_name: senderDisplayName,
        content: text,
        created_at: now,
    };

    // Dual-row insert: one for sender org (read=true), one for receiver org (read=false)
    const { data: written, error } = await supabase.from('diplomatic_messages').insert([
        { ...baseRow, organization_id: orgId, partner_org_id: partnerOrgId, is_read: true },
        { ...baseRow, organization_id: partnerOrgId, partner_org_id: orgId, is_read: false },
    ]).select('id');
    handleSupabaseError({ error, message: 'Failed to send diplomatic message' });
    if (cold) await holdColdSend(orgId, partnerOrgId, ((written ?? []) as Array<{ id: string }>).map((r) => r.id));

    // Our reply clears what we owed on this conversation, and the message is owed in the partner's tenant to whoever
    // answers their inbox (one open row per conversation). Neither fails the send.
    await ourReplySent(orgId, partnerOrgId, senderUserId);
    await messageArrived(partnerOrgId, conversationId);

    // Broadcast to both orgs
    await broadcastToOrg(orgId, 'diplomacy_update', { conversationId, kind: 'conversation' });
    await broadcastToOrg(partnerOrgId, 'diplomacy_update', { conversationId, kind: 'conversation' });
}

/**
 * Delete our copy of a conversation (alliance:delete_conversation). The id is asserted first (assertConversationInOrg): a
 * malformed id, none of ours, or one whose partner is withheld from the acting member is the ONE 404 in words, and nothing
 * is deleted.
 */
export async function deleteConversation(orgId: string, conversationId: unknown, actorUserId?: number | null, viewer?: IntelReaderSource | null): Promise<void> {
    if (!orgId) throw new Error('deleteConversation: organizationId is required');
    const { conversationId: id } = await assertConversationInOrg(orgId, conversationId, viewer);
    // Only delete this org's side of the conversation (dual-row pattern)
    const { error } = await supabase.from('diplomatic_messages')
        .delete()
        .eq('organization_id', orgId)
        .eq('conversation_id', id);
    handleSupabaseError({ error, message: 'Failed to delete conversation' });
    // Our copy is gone, so what we owed on it clears (in our tenant only).
    await conversationDeleted(orgId, id, actorUserId ?? null);
}

/**
 * Delete our copy of one message (alliance:delete_message). The message is asserted first (assertMessageInOrg, the same
 * ONE 404 for a malformed id, none of ours, or a partner withheld from the acting member), so nothing is deleted.
 */
export async function deleteDiplomaticMessage(messageId: unknown, orgId: string, actorUserId?: number | null, viewer?: IntelReaderSource | null): Promise<void> {
    if (!orgId) throw new Error('deleteDiplomaticMessage: organizationId is required');
    // The conversation it belongs to, read first (our copy only), so deleting our last copy of a conversation clears
    // what we owed on it.
    const { messageId: id, conversationId } = await assertMessageInOrg(orgId, messageId, viewer);
    // Only delete this org's copy of the message
    const { error } = await supabase.from('diplomatic_messages')
        .delete()
        .eq('id', id)
        .eq('organization_id', orgId);
    handleSupabaseError({ error, message: 'Failed to delete message' });
    if (!(await conversationStillHeld(orgId, conversationId))) {
        await conversationDeleted(orgId, conversationId, actorUserId ?? null);
    }
}

/**
 * Read state is per member (diplomatic_reads), the conversation asserted in our org first, a partner withheld from the
 * reader the ONE 404. v15's org-wide `is_read` bit is no longer set: the v15 Diplomacy tab that read it is retired, and
 * nothing in v16 reads it.
 */
export async function markConversationRead(orgId: string, conversationId: unknown, userId?: number | null, viewer?: IntelReaderSource | null): Promise<void> {
    if (!orgId) throw new Error('markConversationRead: organizationId is required');
    await markReadBy(orgId, conversationId, userId, viewer);
}

// --- Notes ---

/** A message's or a note's words: trimmed, never empty, at most DIPLOMATIC_TEXT_MAX (refused in words, never cut). */
export function cleanDiplomaticText(raw: unknown, what: 'message' | 'note'): string {
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text === '') throw new BadRequest(`Write the ${what} first.`);
    if (text.length > DIPLOMATIC_TEXT_MAX) throw new BadRequest(`A ${what} is at most ${DIPLOMATIC_TEXT_MAX.toLocaleString('en-GB')} characters.`);
    return text;
}

/**
 * The org a new note is about: any org on the platform but ours, else the ONE 404 (RECORD_GONE). An org withheld from the
 * author (none is the narrowest reader) is that 404 too, its sight read before the org whatever the org read finds
 * (setReading's order), so a withheld org and a stranger cost the same reads. A failed read throws.
 */
async function assertNoteTarget(orgId: string, targetOrgId: unknown, viewer: IntelReaderSource | null | undefined): Promise<string> {
    if (typeof targetOrgId !== 'string' || targetOrgId.toLowerCase() === orgId.toLowerCase()) throw allianceRefusal(orgId, 'RECORD_GONE', {});
    const target = requireUuid(targetOrgId, 'targetOrgId');
    const withheld = await orgWithheldFrom(orgId, viewer, target);
    const { data: org, error } = await supabase.from('organizations').select('id').eq('id', target).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the org' });
    if (!org || withheld) throw allianceRefusal(orgId, 'RECORD_GONE', { targetOrgId: target });
    return target;
}

/**
 * A note of ours by id (the note-id writers, as assertConversationInOrg reads a conversation): a malformed id, another
 * org's note, none at all, or one about an org withheld from the acting member is the ONE 404, nothing written or
 * broadcast. A failed read throws.
 */
async function assertNoteInOrg(orgId: string, noteId: unknown, viewer: IntelReaderSource | null | undefined): Promise<string> {
    let id: string;
    try { id = requireUuid(noteId, 'noteId'); } catch { throw allianceRefusal(orgId, 'RECORD_GONE', {}); }
    const { data, error } = await supabase.from('diplomatic_notes').select('id, target_org_id')
        .eq('id', id).eq('organization_id', orgId).maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the note' });
    const row = data as { id: string; target_org_id: string } | null;
    if (!row || await orgWithheldFrom(orgId, viewer, row.target_org_id)) throw allianceRefusal(orgId, 'RECORD_GONE', { noteId: id });
    return row.id;
}

export async function addDiplomaticNote(orgId: string, targetOrgId: unknown, authorUserId: number, content: unknown, viewer?: IntelReaderSource | null): Promise<void> {
    if (!orgId) throw new Error('addDiplomaticNote: organizationId is required');
    const text = cleanDiplomaticText(content, 'note');
    const target = await assertNoteTarget(orgId, targetOrgId, viewer);
    // .select('id') so the realtime emit below can carry the new row's id.
    const { data: inserted, error } = await supabase.from('diplomatic_notes').insert({
        organization_id: orgId,
        target_org_id: target,
        author_user_id: authorUserId,
        content: text,
    }).select('id').single();
    handleSupabaseError({ error, message: 'Failed to add diplomatic note' });
    // Notes are single-sided (private to the authoring org): emit to orgId only, the note's id and the kind.
    await broadcastToOrg(orgId, 'diplomacy_update', { noteId: inserted?.id, kind: 'note' });
}

export async function updateDiplomaticNote(noteId: unknown, orgId: string, content: unknown, viewer?: IntelReaderSource | null): Promise<void> {
    if (!orgId) throw new Error('updateDiplomaticNote: organizationId is required');
    const text = cleanDiplomaticText(content, 'note');
    const id = await assertNoteInOrg(orgId, noteId, viewer);
    const { error } = await supabase.from('diplomatic_notes')
        .update({ content: text, updated_at: new Date().toISOString() })
        .eq('id', id)
        .eq('organization_id', orgId); // Ensure org ownership
    handleSupabaseError({ error, message: 'Failed to update diplomatic note' });
    await broadcastToOrg(orgId, 'diplomacy_update', { noteId: id, kind: 'note' });
}

export async function deleteDiplomaticNote(noteId: unknown, orgId: string, viewer?: IntelReaderSource | null): Promise<void> {
    if (!orgId) throw new Error('deleteDiplomaticNote: organizationId is required');
    const id = await assertNoteInOrg(orgId, noteId, viewer);
    const { error } = await supabase.from('diplomatic_notes')
        .delete()
        .eq('id', id)
        .eq('organization_id', orgId); // Ensure org ownership
    handleSupabaseError({ error, message: 'Failed to delete diplomatic note' });
    await broadcastToOrg(orgId, 'diplomacy_update', { noteId: id, deleted: true, kind: 'note' });
}

// --- Events ---

/**
 * Log a single diplomatic event for `orgId`'s view of `targetOrgId`.
 * Cross-org events (alliance formation, type change, dissolve) should be
 * logged twice — once per side — so each org's timeline reflects the change.
 * `health_set` is single-sided because health ratings are private.
 *
 * Logging failures are NOT fatal — the underlying mutation has already
 * committed when this is called. We warn and move on so a logs table glitch
 * can't break an alliance form / dissolve flow.
 */
export async function logDiplomaticEvent(
    orgId: string,
    targetOrgId: string,
    eventType: DiplomaticEventType,
    actorUserId: number | null,
    payload: Record<string, unknown> = {},
): Promise<void> {
    try {
        const { error } = await supabase.from('diplomatic_events').insert({
            organization_id: orgId,
            target_org_id: targetOrgId,
            event_type: eventType,
            actor_user_id: actorUserId ?? null,
            payload,
        });
        if (error) log.warn('diplomatic event log failed', { eventType, code: error.code ?? null });
    } catch (err) {
        log.warn('diplomatic event log unexpected error', { eventType, err });
    }
}
