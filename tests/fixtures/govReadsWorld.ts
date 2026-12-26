// org-1 with a two-branch government, a foreign org-2 whose every record id is reachable by a probe, and the records
// each read needs. Times are relative to NOW so the read-time predicates (a lapsed term, an expired order) hold.
import type { Row } from './govReadsDb';

export const ORG = 'org-1';
export const OTHER = 'org-2';
export const NOW = Date.now();
const DAY = 86_400_000;
export const iso = (ms: number) => new Date(ms).toISOString();
export const ago = (days: number) => iso(NOW - days * DAY);
export const ahead = (days: number) => iso(NOW + days * DAY);

/** Members: 1 viewer (a citizen), 2 an author, 3 a senator, 4 a second senator, 5 a departed member, 6 a Client. */
export const VIEWER = 1;
export const AUTHOR = 2;
export const SENATOR = 3;
export const SENATOR_2 = 4;
export const DEPARTED = 5;
export const CLIENT = 6;
export const CLIENT_ROLE = 3;

export function govWorld(): Record<string, Row[]> {
    const user = (id: number, name: string, over: Row = {}): Row => ({ id, organization_id: ORG, name, avatar_url: `https://x/${id}.png`, rsi_handle: `h${id}`, role_id: 1, unit_id: 10, deleted_at: null, ...over });
    return {
        users: [
            user(VIEWER, 'Viewer'), user(AUTHOR, 'Author', { unit_id: 11 }), user(SENATOR, 'Senator One'), user(SENATOR_2, 'Senator Two'),
            user(DEPARTED, 'Gone', { deleted_at: ago(30) }), user(CLIENT, 'A Client', { role_id: CLIENT_ROLE }),
            { id: 900, organization_id: OTHER, name: 'Foreigner', avatar_url: null, rsi_handle: 'f', role_id: 1, unit_id: null, deleted_at: null },
        ],
        government_branches: [
            { id: 1, organization_id: ORG, name: 'Senate', branch_type: 'Legislative', archived_at: null },
            { id: 2, organization_id: ORG, name: 'Executive', branch_type: 'Executive', archived_at: null },
            { id: 9, organization_id: OTHER, name: 'Their branch', branch_type: 'Executive', archived_at: null },
        ],
        government_positions: [
            // The Senate: three voting seats, two held (one empty chair).
            { id: 10, organization_id: ORG, branch_id: 1, name: 'Senator', description: 'Votes on bills', fill_method: 'Elected', term_length_days: 120, max_holders: 3, created_at: ago(200), archived_at: null, sort_order: 0, can_propose_legislation: true, can_vote_legislation: true, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, permissions_granted: ['gov:elected_official', 'wiki:edit', 'admin:data:purge'] },
            // The President: issues orders; vacant since a seat ended 9 days ago.
            { id: 20, organization_id: ORG, branch_id: 2, name: 'President', description: null, fill_method: 'Elected', term_length_days: 90, max_holders: 1, created_at: ago(200), archived_at: null, sort_order: 0, can_propose_legislation: false, can_vote_legislation: false, can_veto_legislation: true, can_call_elections: true, can_issue_orders: true, permissions_granted: [] },
            // An abolished office (a restructure).
            { id: 30, organization_id: ORG, branch_id: 2, name: 'Old Chancellor', description: null, fill_method: 'Appointed', term_length_days: null, max_holders: 1, created_at: ago(400), archived_at: ago(50), sort_order: 1, can_propose_legislation: false, can_vote_legislation: false, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, permissions_granted: [] },
            { id: 99, organization_id: OTHER, branch_id: 9, name: 'Their office', description: null, fill_method: 'Appointed', term_length_days: null, max_holders: 1, created_at: ago(10), archived_at: null, sort_order: 0, can_propose_legislation: false, can_vote_legislation: true, can_veto_legislation: false, can_call_elections: false, can_issue_orders: false, permissions_granted: [] },
        ],
        government_position_holders: [
            { id: 100, organization_id: ORG, position_id: 10, user_id: SENATOR, appointed_by_id: null, election_id: 1, started_at: ago(60), term_ends_at: ahead(10), ended_at: null, end_reason: null },
            { id: 101, organization_id: ORG, position_id: 10, user_id: SENATOR_2, appointed_by_id: AUTHOR, election_id: null, started_at: ago(40), term_ends_at: null, ended_at: null, end_reason: null },
            // History of the Senate: a removal (the ban vacate's token), a legacy free-text end, a lapse not yet recorded.
            { id: 102, organization_id: ORG, position_id: 10, user_id: DEPARTED, appointed_by_id: AUTHOR, election_id: null, started_at: ago(150), term_ends_at: null, ended_at: ago(100), end_reason: 'removed' },
            { id: 103, organization_id: ORG, position_id: 10, user_id: AUTHOR, appointed_by_id: null, election_id: null, started_at: ago(190), term_ends_at: null, ended_at: ago(160), end_reason: 'banned for griefing' },
            // The President's last term: ended 9 days ago.
            { id: 104, organization_id: ORG, position_id: 20, user_id: AUTHOR, appointed_by_id: null, election_id: null, started_at: ago(99), term_ends_at: ago(9), ended_at: ago(9), end_reason: 'term_ended' },
            { id: 105, organization_id: ORG, position_id: 10, user_id: VIEWER, appointed_by_id: AUTHOR, election_id: null, started_at: ago(30), term_ends_at: ago(2), ended_at: null, end_reason: null },
            { id: 199, organization_id: OTHER, position_id: 99, user_id: 900, appointed_by_id: null, election_id: null, started_at: ago(5), term_ends_at: null, ended_at: null, end_reason: null },
        ],
        government_elections: [
            { id: 1, organization_id: ORG, position_id: 10, title: 'Senate 1', description: null, status: 'Concluded', election_type: 'SimpleMajority', is_by_election: false, parent_election_id: null, candidacy_start: null, candidacy_end: null, voting_start: ago(70), voting_end: ago(61), count_outcome: 'elected', flag_reason: null, flagged_at: null, created_at: ago(80), min_candidates: 1, max_winners: 1, min_voter_turnout_pct: null, min_vote_threshold_pct: null, allow_runoff: false, runoff_top_n: 2, remaining_term_days: null, created_by_id: AUTHOR, concluded_at: ago(60), conclusion_reason: null, certified_at: ago(60), certified_by_id: AUTHOR, counted_at: ago(61), polls_closed_at: ago(61), voting_opened_at: ago(70), nominations_closed_at: ago(70), eligible_voter_count: 4, total_votes_cast: 3 },
            // Voting now, a quorum of 50%, the electorate snapshot 4.
            { id: 2, organization_id: ORG, position_id: 20, title: 'President', description: 'The top seat', status: 'Voting', election_type: 'SimpleMajority', is_by_election: false, parent_election_id: null, candidacy_start: ago(5), candidacy_end: ago(2), voting_start: ago(1), voting_end: ahead(2), count_outcome: null, flag_reason: null, flagged_at: null, created_at: ago(6), min_candidates: 1, max_winners: 1, min_voter_turnout_pct: 50, min_vote_threshold_pct: null, allow_runoff: false, runoff_top_n: 2, remaining_term_days: null, created_by_id: AUTHOR, concluded_at: null, conclusion_reason: null, certified_at: null, certified_by_id: null, counted_at: null, polls_closed_at: null, voting_opened_at: ago(1), nominations_closed_at: ago(2), eligible_voter_count: 4, total_votes_cast: null },
            // Counted, waiting for certification; and a flagged Draft.
            { id: 3, organization_id: ORG, position_id: 10, title: 'Senate 2', description: null, status: 'Counted', election_type: 'SimpleMajority', is_by_election: true, parent_election_id: null, candidacy_start: null, candidacy_end: null, voting_start: ago(4), voting_end: ago(1), count_outcome: 'elected', flag_reason: null, flagged_at: null, created_at: ago(7), min_candidates: 1, max_winners: 1, min_voter_turnout_pct: null, min_vote_threshold_pct: null, allow_runoff: false, runoff_top_n: 2, remaining_term_days: null, created_by_id: AUTHOR, concluded_at: null, conclusion_reason: null, certified_at: null, certified_by_id: null, counted_at: ago(1), polls_closed_at: ago(1), voting_opened_at: ago(4), nominations_closed_at: ago(4), eligible_voter_count: 4, total_votes_cast: 2 },
            { id: 4, organization_id: ORG, position_id: 20, title: 'Missed one', description: null, status: 'Draft', election_type: 'SimpleMajority', is_by_election: false, parent_election_id: null, candidacy_start: ago(3), candidacy_end: null, voting_start: null, voting_end: null, count_outcome: null, flag_reason: 'missed', flagged_at: ago(1), created_at: ago(8), min_candidates: 1, max_winners: 1, min_voter_turnout_pct: null, min_vote_threshold_pct: null, allow_runoff: false, runoff_top_n: 2, remaining_term_days: null, created_by_id: AUTHOR, concluded_at: null, conclusion_reason: null, certified_at: null, certified_by_id: null, counted_at: null, polls_closed_at: null, voting_opened_at: null, nominations_closed_at: null, eligible_voter_count: null, total_votes_cast: null },
            { id: 9, organization_id: OTHER, position_id: 99, title: 'Theirs', description: null, status: 'Voting', election_type: 'SimpleMajority', is_by_election: false, parent_election_id: null, candidacy_start: null, candidacy_end: null, voting_start: ago(1), voting_end: ahead(1), count_outcome: null, flag_reason: null, flagged_at: null, created_at: ago(2), min_candidates: 1, max_winners: 1, min_voter_turnout_pct: null, min_vote_threshold_pct: null, allow_runoff: false, runoff_top_n: 2, remaining_term_days: null, created_by_id: 900, concluded_at: null, conclusion_reason: null, certified_at: null, certified_by_id: null, counted_at: null, polls_closed_at: null, voting_opened_at: ago(1), nominations_closed_at: ago(1), eligible_voter_count: 1, total_votes_cast: null },
        ],
        government_election_candidates: [
            { id: 11, organization_id: ORG, election_id: 1, user_id: SENATOR, platform_statement: 'Vote me', declared_at: ago(75), withdrawn_at: null, is_winner: true, vote_count: 2, vote_percentage: '66.67' },
            { id: 12, organization_id: ORG, election_id: 1, user_id: SENATOR_2, platform_statement: null, declared_at: ago(75), withdrawn_at: null, is_winner: false, vote_count: 1, vote_percentage: '33.33' },
            // The Voting election: two standing, one withdrawn; the cached counts must NOT show while voting.
            { id: 21, organization_id: ORG, election_id: 2, user_id: SENATOR, platform_statement: 'Again', declared_at: ago(4), withdrawn_at: null, is_winner: false, vote_count: 7, vote_percentage: '70' },
            { id: 22, organization_id: ORG, election_id: 2, user_id: SENATOR_2, platform_statement: null, declared_at: ago(4), withdrawn_at: null, is_winner: false, vote_count: 3, vote_percentage: '30' },
            { id: 23, organization_id: ORG, election_id: 2, user_id: AUTHOR, platform_statement: null, declared_at: ago(4), withdrawn_at: ago(3), is_winner: false, vote_count: null, vote_percentage: null },
            { id: 91, organization_id: OTHER, election_id: 9, user_id: 900, platform_statement: null, declared_at: ago(2), withdrawn_at: null, is_winner: false, vote_count: null, vote_percentage: null },
        ],
        government_election_voter_registry: [
            { id: 1, organization_id: ORG, election_id: 2, user_id: SENATOR_2, voted_at: ago(0.5), sealed_at: null },
            { id: 2, organization_id: ORG, election_id: 2, user_id: AUTHOR, voted_at: ago(0.4), sealed_at: null },
            { id: 3, organization_id: ORG, election_id: 1, user_id: VIEWER, voted_at: ago(65), sealed_at: null },
        ],
        government_election_votes: [
            { id: 'v1', organization_id: ORG, election_id: 2, voter_hash: 'hash-senator-2', candidate_id: 21, rank_order: null },
            { id: 'v2', organization_id: ORG, election_id: 2, voter_hash: 'hash-author', candidate_id: 22, rank_order: null },
        ],
        government_legislation: [
            { id: 1, organization_id: ORG, title: 'Fuel Act', summary: 'Fuel for all', body: { type: 'doc' }, status: 'Passed', author_id: AUTHOR, sponsor_position_id: 10, is_constitutional_amendment: false, voting_start: ago(40), voting_end: ago(35), votes_for: 2, votes_against: 0, votes_abstain: 0, created_at: ago(45), updated_at: ago(35), parent_legislation_id: null, parent_action: null, passed_at: ago(35), vetoed_at: null, vetoed_by_id: null, veto_reason: null, repealed_at: null, repealed_by_legislation_id: null, stalled_flagged_at: null },
            { id: 2, organization_id: ORG, title: 'Hangar Bill', summary: null, body: { type: 'doc' }, status: 'Voting', author_id: SENATOR, sponsor_position_id: 10, is_constitutional_amendment: false, voting_start: ago(20), voting_end: null, votes_for: 1, votes_against: 0, votes_abstain: 0, created_at: ago(22), updated_at: ago(20), parent_legislation_id: 1, parent_action: null, passed_at: null, vetoed_at: null, vetoed_by_id: null, veto_reason: null, repealed_at: null, repealed_by_legislation_id: null, stalled_flagged_at: ago(6) },
            { id: 3, organization_id: ORG, title: 'Secret draft', summary: null, body: { type: 'doc' }, status: 'Draft', author_id: AUTHOR, sponsor_position_id: null, is_constitutional_amendment: false, voting_start: null, voting_end: null, votes_for: 0, votes_against: 0, votes_abstain: 0, created_at: ago(3), updated_at: ago(3), parent_legislation_id: null, parent_action: null, passed_at: null, vetoed_at: null, vetoed_by_id: null, veto_reason: null, repealed_at: null, repealed_by_legislation_id: null, stalled_flagged_at: null },
            { id: 4, organization_id: ORG, title: 'Viewer draft', summary: null, body: { type: 'doc' }, status: 'Draft', author_id: VIEWER, sponsor_position_id: null, is_constitutional_amendment: false, voting_start: null, voting_end: null, votes_for: 0, votes_against: 0, votes_abstain: 0, created_at: ago(2), updated_at: ago(2), parent_legislation_id: null, parent_action: null, passed_at: null, vetoed_at: null, vetoed_by_id: null, veto_reason: null, repealed_at: null, repealed_by_legislation_id: null, stalled_flagged_at: null },
            { id: 5, organization_id: ORG, title: 'Old Tax Act (Repeal)', summary: 'Tax relief', body: { type: 'doc' }, status: 'Repealed', author_id: AUTHOR, sponsor_position_id: null, is_constitutional_amendment: false, voting_start: ago(90), voting_end: ago(85), votes_for: 2, votes_against: 1, votes_abstain: 0, created_at: ago(95), updated_at: ago(10), parent_legislation_id: null, parent_action: null, passed_at: ago(85), vetoed_at: null, vetoed_by_id: null, veto_reason: null, repealed_at: ago(10), repealed_by_legislation_id: 1, stalled_flagged_at: null },
            { id: 9, organization_id: OTHER, title: 'Their act', summary: null, body: { type: 'doc' }, status: 'Passed', author_id: 900, sponsor_position_id: null, is_constitutional_amendment: false, voting_start: null, voting_end: null, votes_for: 1, votes_against: 0, votes_abstain: 0, created_at: ago(5), updated_at: ago(5), parent_legislation_id: null, parent_action: null, passed_at: ago(5), vetoed_at: null, vetoed_by_id: null, veto_reason: null, repealed_at: null, repealed_by_legislation_id: null, stalled_flagged_at: null },
        ],
        government_legislation_votes: [
            { id: 1, organization_id: ORG, legislation_id: 2, user_id: SENATOR, position_id: 10, vote: 'for', cast_at: ago(19) },
            // A vote from a member who has since left the seat (counted, shown as a former seat).
            { id: 2, organization_id: ORG, legislation_id: 1, user_id: DEPARTED, position_id: 10, vote: 'for', cast_at: ago(36) },
            { id: 3, organization_id: ORG, legislation_id: 1, user_id: SENATOR, position_id: 10, vote: 'for', cast_at: ago(36) },
        ],
        government_legislation_comments: [
            { id: 1, organization_id: ORG, legislation_id: 2, user_id: VIEWER, content: 'Good bill', created_at: ago(19) },
            { id: 2, organization_id: ORG, legislation_id: 2, user_id: SENATOR, content: 'Agreed', created_at: ago(18) },
        ],
        government_motions: [
            // A SECRET motion in Voting with a running tally cached on the row (the cast path writes it).
            { id: 1, organization_id: ORG, title: 'Secret vote', description: '{"type":"doc"}', status: 'Voting', is_secret_ballot: true, restricted_to_position_ids: null, created_by_id: AUTHOR, voting_start: ago(0.5), voting_end: null, closes_at: ahead(1), concluded_at: null, concluded_by: null, flagged_at: null, votes_for: 3, votes_against: 1, votes_abstain: 0, created_at: ago(1), updated_at: ago(0.2) },
            // An OPEN motion in Voting: its tally is public, and the viewer's own choice is theirs.
            { id: 2, organization_id: ORG, title: 'Open vote', description: 'Plain', status: 'Voting', is_secret_ballot: false, restricted_to_position_ids: [10], created_by_id: AUTHOR, voting_start: ago(0.5), voting_end: null, closes_at: ahead(1), concluded_at: null, concluded_by: null, flagged_at: null, votes_for: 1, votes_against: 0, votes_abstain: 0, created_at: ago(1), updated_at: ago(0.2) },
            // A secret motion that concluded: its result is public.
            { id: 3, organization_id: ORG, title: 'Secret, decided', description: null, status: 'Passed', is_secret_ballot: true, restricted_to_position_ids: null, created_by_id: AUTHOR, voting_start: ago(9), voting_end: ago(8), closes_at: ago(8), concluded_at: ago(8), concluded_by: 'system:government_windows', flagged_at: null, votes_for: 5, votes_against: 2, votes_abstain: 1, created_at: ago(10), updated_at: ago(8) },
            // A secret motion cancelled mid-vote: its partial tally is never a result.
            { id: 4, organization_id: ORG, title: 'Secret, cancelled', description: null, status: 'Cancelled', is_secret_ballot: true, restricted_to_position_ids: null, created_by_id: AUTHOR, voting_start: ago(6), voting_end: null, closes_at: ago(5), concluded_at: ago(5.5), concluded_by: 'user:2', flagged_at: null, votes_for: 1, votes_against: 2, votes_abstain: 0, created_at: ago(7), updated_at: ago(5.5) },
            { id: 9, organization_id: OTHER, title: 'Theirs', description: null, status: 'Voting', is_secret_ballot: false, restricted_to_position_ids: null, created_by_id: 900, voting_start: ago(1), voting_end: null, closes_at: ahead(1), concluded_at: null, concluded_by: null, flagged_at: null, votes_for: 0, votes_against: 0, votes_abstain: 0, created_at: ago(1), updated_at: ago(1) },
        ],
        government_motion_votes: [
            // A legacy secret ballot that carried the voter (v15): it must never become anyone's `myVote`.
            { id: 1, organization_id: ORG, motion_id: 1, user_id: VIEWER, voter_hash: null, vote: 'against', cast_at: ago(0.3) },
            { id: 2, organization_id: ORG, motion_id: 1, user_id: null, voter_hash: 'h2', vote: 'for', cast_at: ago(0.3) },
            { id: 3, organization_id: ORG, motion_id: 2, user_id: SENATOR, voter_hash: null, vote: 'for', cast_at: ago(0.3) },
        ],
        government_motion_voter_registry: [
            { id: 1, organization_id: ORG, motion_id: 1, user_id: AUTHOR },
            { id: 2, organization_id: ORG, motion_id: 1, user_id: VIEWER },
        ],
        government_orders: [
            { id: 'aaaaaaaa-0000-4000-8000-000000000001', organization_id: ORG, number: 'EO-1', title: 'Everyone order', preamble: null, body: 'All hands', rationale: null, status: 'active', effective_at: ago(3), expires_at: null, issued_at: ago(3), revoked_at: null, revoked_reason: null, created_at: ago(3), issuer_user_id: AUTHOR, issuer_position_id: 20, applies_to_all: true, revoked_by_user_id: null, revoked_by_position_id: null, related_bill_id: 1 },
            { id: 'aaaaaaaa-0000-4000-8000-000000000002', organization_id: ORG, number: 'EO-2', title: 'Medics order', preamble: null, body: 'Medics only', rationale: null, status: 'active', effective_at: ago(2), expires_at: ahead(5), issued_at: ago(2), revoked_at: null, revoked_reason: null, created_at: ago(2), issuer_user_id: AUTHOR, issuer_position_id: 20, applies_to_all: false, revoked_by_user_id: null, revoked_by_position_id: null, related_bill_id: null },
            { id: 'aaaaaaaa-0000-4000-8000-000000000003', organization_id: ORG, number: null, title: 'Expired order', preamble: null, body: 'Old', rationale: null, status: 'active', effective_at: ago(30), expires_at: ago(1), issued_at: ago(30), revoked_at: null, revoked_reason: null, created_at: ago(30), issuer_user_id: AUTHOR, issuer_position_id: 20, applies_to_all: true, revoked_by_user_id: null, revoked_by_position_id: null, related_bill_id: null },
            { id: 'aaaaaaaa-0000-4000-8000-000000000004', organization_id: ORG, number: null, title: 'Revoked order', preamble: null, body: 'Gone', rationale: null, status: 'revoked', effective_at: ago(20), expires_at: null, issued_at: ago(20), revoked_at: ago(4), revoked_reason: 'Superseded', created_at: ago(20), issuer_user_id: AUTHOR, issuer_position_id: 20, applies_to_all: true, revoked_by_user_id: AUTHOR, revoked_by_position_id: 20, related_bill_id: null },
            { id: 'aaaaaaaa-0000-4000-8000-000000000005', organization_id: ORG, number: null, title: 'Author draft', preamble: null, body: 'Draft text', rationale: null, status: 'draft', effective_at: null, expires_at: null, issued_at: null, revoked_at: null, revoked_reason: null, created_at: ago(1), issuer_user_id: AUTHOR, issuer_position_id: 20, applies_to_all: true, revoked_by_user_id: null, revoked_by_position_id: null, related_bill_id: null },
            { id: 'aaaaaaaa-0000-4000-8000-000000000006', organization_id: ORG, number: null, title: 'Viewer draft', preamble: null, body: 'Mine', rationale: null, status: 'draft', effective_at: null, expires_at: null, issued_at: null, revoked_at: null, revoked_reason: null, created_at: ago(0.5), issuer_user_id: VIEWER, issuer_position_id: 20, applies_to_all: true, revoked_by_user_id: null, revoked_by_position_id: null, related_bill_id: null },
            { id: 'bbbbbbbb-0000-4000-8000-000000000009', organization_id: OTHER, number: null, title: 'Their order', preamble: null, body: 'x', rationale: null, status: 'active', effective_at: ago(1), expires_at: null, issued_at: ago(1), revoked_at: null, revoked_reason: null, created_at: ago(1), issuer_user_id: 900, issuer_position_id: 99, applies_to_all: true, revoked_by_user_id: null, revoked_by_position_id: null, related_bill_id: null },
        ],
        government_order_scopes: [
            { id: 1, organization_id: ORG, order_id: 'aaaaaaaa-0000-4000-8000-000000000002', unit_id: 10, unit_label: 'Medical Det.' },
        ],
    };
}
