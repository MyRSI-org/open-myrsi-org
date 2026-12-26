// =============================================================================
// =============================================================================
// Hand-written at the module edge: a reader selects its columns in a plain string and types the result as one of these,
// never as an inferred `Tables<>` pick. Each word column carries the union its CHECK holds (lib/alliances.ts); every key
// and nullability is the generated row's (tests/allianceRules.test.ts holds each interface to lib/database.types.ts under
// `npm run typecheck`). Snake case: these are rows, not the wire. Type-only, import-free but for type imports: browser
// code may read it.

import type {
    AllianceCloseReason, AllianceReading, AllianceStanding, PullOutcome, SharingState, ShareOutcome, ShareReason,
    ShareRecordKind, TermKind, TermState,
} from '../alliances.js';
import type { IntelWord } from '../intelVocab.js';

export interface OrgAllianceRow {
    id: string;
    org_a_id: string;
    org_b_id: string;
    type: AllianceStanding;
    status: 'Pending' | 'Active' | 'Dissolved';
    initiated_by: string;
    message: string | null;
    org_a_api_key_id: string | null;
    org_a_feed_id: string | null;
    org_b_api_key_id: string | null;
    org_b_feed_id: string | null;
    created_at: string | null;
    updated_at: string | null;
    closed_reason: AllianceCloseReason | null;
    closed_at: string | null;
    decline_line: string | null;
    expires_at: string | null;
    nudged_at: string | null;
    /** The member who sent the request; null on a v15 row ("your org") or once they are gone. */
    sent_by_user_id: number | null;
    /** The org waiting for the other to agree to become allies (Active, not yet an Alliance), when, and its member; null: none. */
    ally_asked_by: string | null;
    ally_asked_at: string | null;
    ally_asked_by_user_id: number | null;
}

/** diplomatic_health_ratings: our private reading of another org and its review date; `rating` is v15's word, kept. */
export interface AllianceReadingRow {
    id: string;
    organization_id: string;
    target_org_id: string;
    rating: string | null;
    reading: AllianceReading | null;
    review_at: string | null;
    review_flagged_at: string | null;
    set_by_user_id: number;
    created_at: string;
    updated_at: string;
}

/** alliance_sharing: what our feed sends one partner. */
export interface AllianceSharingRow {
    id: string;
    organization_id: string;
    alliance_id: string | null;
    partner_org_id: string;
    send_advisories: boolean;
    send_reports: boolean;
    send_bulletins: boolean;
    send_places: boolean;
    report_words: IntelWord[];
    ceiling: number;
    state: SharingState;
    inherited: boolean;
    signed_by: number | null;
    signed_at: string | null;
    withdrawn_at: string | null;
    created_at: string;
    updated_at: string;
}

/** alliance_share_ledger: one record our feed sent a partner or withheld from it (append-only). */
export interface AllianceShareLedgerRow {
    id: number;
    organization_id: string;
    partner_org_id: string;
    alliance_id: string | null;
    api_key_id: string | null;
    record_kind: ShareRecordKind;
    record_id: string;
    level: number;
    outcome: ShareOutcome;
    reason: ShareReason | null;
    at: string;
}

/** alliance_terms: a term our org (the grantor and proposer) gives a partner. */
export interface AllianceTermRow {
    id: string;
    organization_id: string;
    alliance_id: string;
    partner_org_id: string;
    kind: TermKind;
    body: string | null;
    ceiling: number | null;
    state: TermState;
    inherited: boolean;
    proposed_by: number | null;
    proposed_at: string;
    decided_at: string | null;
    dropped_by_org: string | null;
    dropped_at: string | null;
}

/** alliance_term_pages: a wiki page a wiki-pages term shares (the grantor's own). */
export interface AllianceTermPageRow {
    organization_id: string;
    term_id: string;
    page_id: string;
    created_at: string;
}

/** alliance_term_stockrooms: a stockroom a kit term names (the grantor's own). */
export interface AllianceTermStockroomRow {
    organization_id: string;
    term_id: string;
    location_id: number;
    created_at: string;
}

/** alliance_member_lines: the one sentence our members read about a partner. */
export interface AllianceMemberLineRow {
    organization_id: string;
    partner_org_id: string;
    alliance_id: string | null;
    line: string;
    set_by: number | null;
    set_at: string;
}

/** diplomatic_conversation_claims: who answers a conversation. */
export interface DiplomaticConversationClaimRow {
    organization_id: string;
    conversation_id: string;
    claimed_by: number;
    claimed_at: string;
}

/** diplomatic_reads: one member's last read of a conversation. */
export interface DiplomaticReadRow {
    organization_id: string;
    conversation_id: string;
    user_id: number;
    read_at: string;
}

/** alliance_shared_certifications: one of our certificates allowed to show on an ally's guest seat. */
export interface AllianceSharedCertificationRow {
    organization_id: string;
    certification_id: number;
    created_at: string;
}

/** operation_guest_certifications: the host's pick, per operation, from an ally's allowed list. */
export interface OperationGuestCertificationRow {
    organization_id: string;
    operation_id: string;
    ally_org_id: string;
    certification_id: number;
    created_at: string;
}

/** alliance_partner_clients: a client of ours a dispatcher marked as flying for a partner. */
export interface AlliancePartnerClientRow {
    organization_id: string;
    user_id: number;
    partner_org_id: string;
    marked_by: number | null;
    marked_at: string;
}

/** trusted_intel_feeds: the scheduled pull's columns, as the pull reads them. */
export interface FeedPullRow {
    id: string;
    organization_id: string;
    pull_claimed_at: string | null;
    last_pull_at: string | null;
    last_pull_outcome: PullOutcome | null;
}
