// =============================================================================
// =============================================================================
// Hand-written at the module edge: a reader selects its columns in a plain string and types the result as one of these,
// never as an inferred `Tables<>` pick. Each word column carries the union its CHECK holds (lib/alliances.ts); every key
// and nullability is the generated row's (tests/allianceRules.test.ts holds each interface to lib/database.types.ts under
// `npm run typecheck`). Snake case: these are rows, not the wire. Type-only, import-free but for type imports: browser
// code may read it.

import type { AllianceCloseReason, AllianceStanding, TermKind, TermState } from '../alliances.js';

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
