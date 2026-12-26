// =============================================================================
// A member leaving, and an org leaving the platform
// =============================================================================
// allianceMemberGone, from every way a member leaves: the departure (lib/db/departure.ts recordDeparture), the deletion
// (lib/db/users.ts deleteUser), a permanent ban (lib/db/bans.ts createBan) and every wire that moves a member to the Client
// ROLE ID. It
//   1. releases the member's conversation claims (deleted, so the conversation is nobody's);
//   2. re-owes each claimed conversation's open alliance_message row: closed `system:closed`, then owed again through
//      inbox.ts's audience, which (the claim gone) is the diplomacy role's alliance:view holders, else the manage holders;
//   3. resolves their other open Alliances rows `system:closed`, their own copy only: anyone else owed the same subject
//      keeps theirs; a message whose last open row was theirs is owed again the same way (owed until someone replies).
// Every call site runs it after the member has left (moved, deleted or banned), so no audience read again includes them.
// Each step runs even if the one before failed; any failure is thrown at the end so the caller logs it (best-effort).
//
// relabelDeletedSenderMessages, from deleteUser alone: the name stored on the member's sent messages, our copy and the
// partner's, becomes the label (see the function).
//
// allianceOrgGone, from deleteOrganization (lib/db/system.ts) BEFORE the cascade. Every pair naming the departing org is
// read first (a failed read refuses the delete), then:
//   1. THE BOUNDARY, fail closed: every key and feed the pair provisioned, the PARTNER's as well as the departing org's,
//      is withdrawn (lib/db/alliances.ts withdrawAllianceCredentials: keys soft-revoked as their owning org, feeds dropped
//      or stripped), and any live key still stamped with one of the pairs is revoked. Once the pair rows cascade, a
//      surviving key would carry no alliance and read as manual: none survives. A failure here throws, and the org stays.
//   2. In every partner (each pair's other org, and every org holding a copy of a conversation with it),
//      best-effort: every owed alliance_request, alliance_message and alliance_terms (a term it proposed) naming it
//      resolved `system:closed`; its kit asks still open in the partner's queue withdrawn; the partner's sharing
//      row with it ended (`withdrawn`); an id-only signal. The partner's own ledger, member line, reading and notes
//      stay.
// The departing org's own rows go with the cascade.

import { supabase, handleSupabaseError, broadcastToOrg } from '../common.js';
import { requireUuid } from '../../pgrest.js';
import { chunksOf } from '../exactReads.js';
// Type only: the writer is loaded at the call (lib/db/alliances.ts sits on system.ts, which the member wires must not pull in).
import type { AllianceCredentialRow } from '../alliances.js';
import {
    ALLIANCES_SOURCE, ALLIANCE_CLOSED, ALLIANCE_NOTICES, resolveAllianceOwedFor, resolveMessageOwed, resolveRequestOwed,
    resolveTermsOwed, type AllianceNoticeType,
} from './notices.js';
import { proposedTermIdsFrom } from './terms.js';
import { closeOrgAsks } from '../warehouseOwed.js';
import { messageArrived, ourConversationIdsWith } from './inbox.js';
import { otherPartyOf } from './requests.js';
import { FORMER_MEMBER_UNNUMBERED } from '../../memberChip.js';
import { log as baseLog } from '../../log.js';

const log = baseLog.child({ module: 'db.alliances.gone' });

const PAGE = 500;
const MAX_PAGES = 40;
/** Orgs holding a conversation with the departing org, read one a step (a skip-scan). */
const MAX_MESSAGE_PARTNERS = 1_000;

const isId = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;
const isOwedType = (t: unknown): t is AllianceNoticeType =>
    typeof t === 'string' && Object.hasOwn(ALLIANCE_NOTICES, t) && ALLIANCE_NOTICES[t as AllianceNoticeType].kind === 'action';

export interface AllianceGoneResult { claimsReleased: number; reowed: number; resolved: number }

/** Delete the member's claims; the conversations THIS call released. Throws on a failed write. */
async function releaseClaims(organizationId: string, memberId: number): Promise<string[]> {
    const { data, error } = await supabase.from('diplomatic_conversation_claims').delete()
        .eq('organization_id', organizationId).eq('claimed_by', memberId)
        .select('conversation_id');
    handleSupabaseError({ error, message: 'Failed to release the member\'s conversations' });
    return [...new Set(((data ?? []) as Array<{ conversation_id: string }>).map((r) => r.conversation_id))];
}

/** The member's open Alliances owed rows, keyset-paged on id to an EMPTY page. Throws on a failed read. */
async function openOwedOf(organizationId: string, memberId: number): Promise<Array<{ type: string; source_id: string | null }>> {
    const out: Array<{ type: string; source_id: string | null }> = [];
    let cursor: number | null = null;
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error('allianceMemberGone: the owed listing did not end');
        let q = supabase.from('notifications').select('id, type, source_id')
            .eq('organization_id', organizationId).eq('source', ALLIANCES_SOURCE).eq('user_id', memberId)
            .eq('kind', 'action').is('resolved_at', null);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        handleSupabaseError({ error, message: 'Failed to read the member\'s owed work' });
        const rows = (data ?? []) as Array<{ id: number; type: string; source_id: string | null }>;
        if (rows.length === 0) return out;
        out.push(...rows);
        cursor = rows[rows.length - 1].id;
    }
}

/**
 * Close a leaving member's Alliances work (see the file comment). `organizationId` is required (fail closed). Throws after
 * every step has run when any of them failed, so the caller's best-effort wrapper logs it.
 */
export async function allianceMemberGone(organizationId: string, memberId: number): Promise<AllianceGoneResult> {
    if (!organizationId) throw new Error('allianceMemberGone: organizationId is required');
    if (!isId(memberId)) throw new Error('allianceMemberGone: a member id is required');
    const result: AllianceGoneResult = { claimsReleased: 0, reowed: 0, resolved: 0 };
    const failures: unknown[] = [];

    try {
        const released = await releaseClaims(organizationId, memberId);
        result.claimsReleased = released.length;
        for (const conversationId of released) {
            if (await resolveMessageOwed(organizationId, [conversationId], ALLIANCE_CLOSED) > 0) {
                await messageArrived(organizationId, conversationId);
                result.reowed += 1;
            }
            await broadcastToOrg(organizationId, 'diplomacy_update', { conversationId, kind: 'conversation' });
        }
    } catch (err) { failures.push(err); }

    try {
        for (const row of await openOwedOf(organizationId, memberId)) {
            if (!isOwedType(row.type) || !row.source_id) continue;
            result.resolved += await resolveAllianceOwedFor(organizationId, memberId, row.source_id, row.type, ALLIANCE_CLOSED);
            // Owed until someone replies: when theirs was the last open row, the inbox's audience owes it again.
            if (row.type === 'alliance_message') await messageArrived(organizationId, row.source_id);
        }
    } catch (err) { failures.push(err); }

    if (failures.length > 0) throw new Error(`allianceMemberGone: ${failures.length} step(s) failed`, { cause: failures[0] });
    return result;
}

/**
 * A member DELETED (lib/db/users.ts deleteUser alone: a departure keeps the name on the kept row, so it keeps it here): the
 * name stored on every message they sent becomes the label. A send writes two rows from one base (lib/db/diplomacy.ts), ours
 * and the partner's copy, and both carry the sender's org and member id, so the rows are found by those ids, never by the
 * name: our copy (held by our org) reads `label`, our org's own "Former member N"; every partner's copy (held by the org the
 * message went to, its partner our org) reads the bare words, since another org is never given our number
 * (lib/memberChip.ts formerMemberLabel). The partner's copy is written cross-org on purpose and only where its sender is our
 * member. Both writes run; a failure throws after them (the caller logs it, best-effort).
 */
export async function relabelDeletedSenderMessages(organizationId: string, memberId: number, label: string): Promise<void> {
    if (!organizationId) throw new Error('relabelDeletedSenderMessages: organizationId is required');
    if (!isId(memberId)) throw new Error('relabelDeletedSenderMessages: a member id is required');
    if (typeof label !== 'string' || label.trim() === '') throw new Error('relabelDeletedSenderMessages: a label is required');
    const ours = await supabase.from('diplomatic_messages').update({ sender_display_name: label })
        .eq('organization_id', organizationId).eq('sender_org_id', organizationId).eq('sender_user_id', memberId);
    const theirs = await supabase.from('diplomatic_messages').update({ sender_display_name: FORMER_MEMBER_UNNUMBERED })
        .eq('partner_org_id', organizationId).neq('organization_id', organizationId).eq('sender_org_id', organizationId).eq('sender_user_id', memberId);
    const failed: string[] = [];
    if (ours.error) failed.push('ours');
    if (theirs.error) failed.push('theirs');
    if (failed.length > 0) {
        const code = (ours.error ?? theirs.error)?.code ?? null;
        log.warn('alliances: a deleted sender\'s messages could not all be relabelled', { organizationId, memberId, copies: failed, code });
        throw new Error(`relabelDeletedSenderMessages: ${failed.join(', ')} failed`);
    }
}

// ── An org leaving the platform ──────────────────────────────────────────────

type PairRow = AllianceCredentialRow & { status: string; initiated_by: string };
const PAIR_COLS = 'id, org_a_id, org_b_id, status, initiated_by, org_a_api_key_id, org_b_api_key_id, org_a_feed_id, org_b_feed_id';

export interface AllianceOrgGoneResult {
    partners: number;
    /** Pairs whose provisioned keys and feeds were withdrawn. */
    withdrawn: number;
    /** Live keys still stamped with one of the pairs, revoked. */
    keysRevoked: number;
    requestsResolved: number;
    messagesResolved: number;
    termsResolved: number;
    sharingEnded: number;
    /** Its kit asks still open in a partner's queue, withdrawn there. */
    kitAsksClosed: number;
}

/** Every pair naming the org, keyset-paged on id to an EMPTY page. Throws on a failed read (the delete is refused). */
async function pairsOf(org: string): Promise<PairRow[]> {
    const out: PairRow[] = [];
    let cursor: string | null = null;
    for (let page = 0; ; page++) {
        if (page >= MAX_PAGES) throw new Error('allianceOrgGone: the pair listing did not end');
        let q = supabase.from('org_alliances').select(PAIR_COLS).or(`org_a_id.eq.${org},org_b_id.eq.${org}`);
        if (cursor !== null) q = q.gt('id', cursor);
        const { data, error } = await q.order('id', { ascending: true }).limit(PAGE);
        handleSupabaseError({ error, message: 'Failed to read the org\'s alliances' });
        const rows = (data ?? []) as PairRow[];
        if (rows.length === 0) return out;
        out.push(...rows);
        cursor = rows[rows.length - 1].id;
    }
}

/** The orgs holding a copy of a conversation with `org` (a skip-scan, one row a read). A failed read stops the scan (logged). */
async function messagePartnersOf(org: string): Promise<string[]> {
    const out: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < MAX_MESSAGE_PARTNERS; i++) {
        let q = supabase.from('diplomatic_messages').select('organization_id').eq('partner_org_id', org);
        if (cursor !== null) q = q.gt('organization_id', cursor);
        const { data, error } = await q.order('organization_id', { ascending: true }).limit(1);
        if (error) { log.warn('alliances: the departing org\'s correspondents could not be read', { organizationId: org, code: error.code }); return out; }
        const row = ((data ?? []) as Array<{ organization_id: string }>)[0];
        if (!row) return out;
        out.push(row.organization_id);
        cursor = row.organization_id;
    }
    log.warn('alliances: the departing org\'s correspondents ran past the cap', { organizationId: org, cap: MAX_MESSAGE_PARTNERS });
    return out;
}

/**
 * The partner sweep (see the file comment), run by deleteOrganization before the cascade. Throws when a pair cannot be
 * read or a credential cannot be withdrawn, so the org is not deleted with a partner's key still live.
 */
export async function allianceOrgGone(departingOrgId: string): Promise<AllianceOrgGoneResult> {
    if (!departingOrgId) throw new Error('allianceOrgGone: organizationId is required');
    const gone = requireUuid(departingOrgId, 'organizationId');
    const result: AllianceOrgGoneResult = { partners: 0, withdrawn: 0, keysRevoked: 0, requestsResolved: 0, messagesResolved: 0, termsResolved: 0, sharingEnded: 0, kitAsksClosed: 0 };
    const pairs = await pairsOf(gone);
    const { withdrawAllianceCredentials } = await import('../alliances.js');

    // 1. The boundary first: every provisioned credential, both sides; then any live key still stamped with a pair.
    for (const pair of pairs) {
        if (!(pair.org_a_api_key_id || pair.org_b_api_key_id || pair.org_a_feed_id || pair.org_b_feed_id)) continue;
        await withdrawAllianceCredentials(pair, gone);
        result.withdrawn += 1;
    }
    const pairsByPartner = new Map<string, PairRow[]>();
    for (const pair of pairs) {
        const partner = otherPartyOf(pair, gone);
        pairsByPartner.set(partner, [...(pairsByPartner.get(partner) ?? []), pair]);
    }
    const nowIso = new Date().toISOString();
    for (const [partner, mine] of pairsByPartner) {
        for (const chunk of chunksOf(mine.map((p) => p.id))) {
            const { data, error } = await supabase.from('api_keys')
                .update({ revoked_at: nowIso, revoked_by: null })
                .eq('organization_id', partner).in('alliance_id', chunk).is('revoked_at', null)
                .select('id');
            handleSupabaseError({ error, message: 'Failed to revoke a partner\'s alliance keys' });
            result.keysRevoked += ((data ?? []) as unknown[]).length;
        }
    }

    // 2. Every partner's owed rows, sharing row and signal. Best-effort per partner: the boundary already holds.
    const partners = new Set<string>([...pairsByPartner.keys(), ...await messagePartnersOf(gone)]);
    partners.delete(gone);
    result.partners = partners.size;
    for (const partner of partners) {
        try {
            for (const pair of pairsByPartner.get(partner) ?? []) {
                result.requestsResolved += await resolveRequestOwed(partner, pair.id, ALLIANCE_CLOSED);
                await broadcastToOrg(partner, 'alliance_update', { allianceId: pair.id, kind: 'relation' });
            }
            // Every term the departing org proposed to this partner still waits on the partner's signers.
            if (pairsByPartner.has(partner)) {
                for (const termId of await proposedTermIdsFrom(gone, partner)) result.termsResolved += await resolveTermsOwed(partner, termId, ALLIANCE_CLOSED);
                // Its kit asks still open in this partner's queue are withdrawn there, their owed rows closed.
                result.kitAsksClosed += await closeOrgAsks(partner, { requesterOrgId: gone }, ALLIANCE_CLOSED);
            }
            const conversations = await ourConversationIdsWith(partner, gone);
            result.messagesResolved += await resolveMessageOwed(partner, conversations, ALLIANCE_CLOSED);
            for (const conversationId of conversations) await broadcastToOrg(partner, 'diplomacy_update', { conversationId, kind: 'conversation' });
            const { data, error } = await supabase.from('alliance_sharing')
                .update({ state: 'withdrawn', withdrawn_at: nowIso, updated_at: nowIso })
                .eq('organization_id', partner).eq('partner_org_id', gone).neq('state', 'withdrawn')
                .select('id');
            if (error) log.warn('alliances: a partner\'s sharing row could not be ended', { organizationId: partner, code: error.code });
            else result.sharingEnded += ((data ?? []) as unknown[]).length;
        } catch (err) {
            log.warn('alliances: a partner could not be settled for a departing org', { organizationId: partner, err });
        }
    }
    return result;
}
