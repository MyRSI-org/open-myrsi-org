// "If it closed now". The count's own decision on the ballots cast so far, for ONE kind of reader: an electoral
// officer who is not a candidate in the election (standing or withdrawn), while its polls are open, and who is outside
// the electorate or has already voted. Everyone else, and every election that is missing, another org's or not in
// Voting, gets the ONE 404 (the reader answers null; nothing says which).
//
// SEEN SEALS. An officer who has voted has their ballot SEALED before anything is counted
// (government_election_voter_registry.sealed_at, set in the caller's org, idempotent). The seal is written first and
// must land: a seal that fails answers nothing. An officer outside the electorate has no ballot to seal.
//
// SEEN MARKS. Before the seal and before anything is counted, the read leaves the reader's has-seen-the-count mark on
// the election (government_election_count_seen, the caller's org, idempotent), for every officer it answers, in the
// electorate or outside it: 039's gov_cast_ballot refuses a cast while it stands (`count_seen`), so an officer given
// gov:participate later in the same election votes in none of it. No mark, no count.
//
// The decision is electionClock.ts decideCount, the function the count itself lands on, over the same exact reads (the
// candidates, every ballot row, the registry's head count). The ballots' pseudonyms never leave this module: only the
// per-candidate totals do.
import { supabase } from '../../common.js';
import { readExactly } from '../../exactReads.js';
import { decideCount } from '../electionClock.js';
import type { ElectionVoteRow } from '../internal.js';
import { permissionSatisfied } from '../../../permissionImplications.js';
import { mayProjectElection, type GovElectionProjection } from '../../../governmentReads.js';
import { GovReadError, rowsOf, type GovViewer } from './common.js';
import { countVoters, readElectionCandidates, readElectionRow } from './records.js';

/** Ballot rows one projection will hold (the count's own ceiling: 2,000 members naming 100 candidates each). */
const PROJECTION_BALLOT_CAP = 200_000;

const round2 = (n: number): number => Math.round(n * 100) / 100;
const pctOf = (v: number | string | null | undefined): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Seal the viewer's own ballot in this election, in this org. Idempotent (an already sealed ballot keeps its first
 * stamp). Answers whether a ballot was there to seal. Throws when the write fails: nothing is shown on an unsealed read.
 */
export async function sealOwnBallot(organizationId: string, electionId: number, viewerId: number, nowIso: string): Promise<boolean> {
    const { error } = await supabase.from('government_election_voter_registry')
        .update({ sealed_at: nowIso })
        .eq('organization_id', organizationId)
        .eq('election_id', electionId)
        .eq('user_id', viewerId)
        .is('sealed_at', null);
    if (error) throw new GovReadError('the seal on your ballot', error);
    // Read back: sealed now or before (another tab's read), or no ballot at all.
    const rows = rowsOf<{ sealed_at: string | null }>(await supabase.from('government_election_voter_registry')
        .select('sealed_at')
        .eq('organization_id', organizationId)
        .eq('election_id', electionId)
        .eq('user_id', viewerId)
        .order('id', { ascending: true })
        .limit(2), 'the seal on your ballot');
    if (rows.length === 0) return false;
    if (rows.length !== 1 || rows[0].sealed_at == null) throw new GovReadError('the seal on your ballot');
    return true;
}

/**
 * Leave the viewer's has-seen-the-count mark on this election, in this org. Idempotent (a second read finds it there
 * and writes nothing). Throws when the write fails: nothing is shown without the mark.
 */
export async function markCountSeen(organizationId: string, electionId: number, viewerId: number): Promise<void> {
    if (!organizationId) throw new Error('markCountSeen: organizationId is required');
    const { error } = await supabase.from('government_election_count_seen')
        .upsert({ organization_id: organizationId, election_id: electionId, user_id: viewerId },
            { onConflict: 'organization_id,election_id,user_id', ignoreDuplicates: true });
    if (error) throw new GovReadError('the mark that you read the count', error);
}

/** `gov_election_projection`: the projection, or null (ONE 404). */
export async function readElectionProjection(organizationId: string, viewer: GovViewer, electionId: number): Promise<GovElectionProjection | null> {
    if (!organizationId) throw new Error('readElectionProjection: organizationId is required');
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) return null;
    const perms = viewer.permissions ?? [];
    // The permission first: a non-officer reads nothing about the election, not even whether it is open.
    if (!permissionSatisfied(perms, 'gov:electoral_officer')) return null;

    const row = await readElectionRow(organizationId, electionId);
    if (!row || row.status !== 'Voting') return null;
    const candidates = await readElectionCandidates(organizationId, row.id);
    const registry = rowsOf<{ id: number }>(await supabase.from('government_election_voter_registry')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('election_id', row.id)
        .eq('user_id', viewer.id)
        .order('id', { ascending: true })
        .limit(2), 'whether you have voted');

    const allowed = mayProjectElection({
        status: row.status,
        isOfficer: true,
        isCandidate: candidates.some((c) => c.user_id === viewer.id),
        inElectorate: permissionSatisfied(perms, 'gov:participate'),
        hasVoted: registry.length > 0,
    });
    if (!allowed) return null;

    const nowIso = new Date().toISOString();
    // Seen marks: the mark lands FIRST, before the seal and the count, or nothing is answered.
    await markCountSeen(organizationId, row.id, viewer.id);
    // Seen seals: the seal lands BEFORE the count is read, or nothing is answered.
    const sealed = registry.length > 0 ? await sealOwnBallot(organizationId, row.id, viewer.id, nowIso) : false;

    const ballots = await readExactly<ElectionVoteRow & { id: string }>("the election's ballots", PROJECTION_BALLOT_CAP,
        () => supabase.from('government_election_votes')
            .select('id', { count: 'exact', head: true })
            .eq('election_id', row.id)
            .eq('organization_id', organizationId),
        (from, to) => supabase.from('government_election_votes')
            .select('id, voter_hash, candidate_id, rank_order')
            .eq('election_id', row.id)
            .eq('organization_id', organizationId)
            .order('voter_hash', { ascending: true })
            .order('rank_order', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to));
    const voters = await countVoters(organizationId, row.id);
    const known = new Set(candidates.map((c) => c.id));
    if (ballots.some((b) => !known.has(b.candidate_id))) throw new GovReadError("the election's ballots");

    const decision = decideCount({
        electionType: row.election_type,
        minCandidates: row.min_candidates,
        maxWinners: row.max_winners,
        turnoutPct: pctOf(row.min_voter_turnout_pct),
        thresholdPct: pctOf(row.min_vote_threshold_pct),
        allowRunoff: row.allow_runoff === true,
        runoffTopN: row.runoff_top_n,
        eligibleVoters: row.eligible_voter_count,
        voters,
        standing: candidates.filter((c) => !c.withdrawn_at).length,
        ballots,
        withdrawn: new Set(candidates.filter((c) => c.withdrawn_at).map((c) => c.id)),
    });

    // Only the totals leave: never a pseudonym, never a row.
    const base = { electionId: row.id, asOf: nowIso, voters, electorate: row.eligible_voter_count ?? null, sealed };
    if (decision.kind === 'flag') {
        return { ...base, decision: 'flag', outcome: null, reason: decision.reason, results: [], winners: [], runoffSeeds: [] };
    }
    return {
        ...base,
        decision: decision.status,
        outcome: decision.outcome,
        reason: decision.reason,
        results: decision.tally.allResults.map((r) => ({ candidateId: r.candidateId, votes: r.voteCount, percent: round2(r.percentage) })),
        winners: decision.status === 'Counted' ? decision.tally.winners.map((w) => w.candidateId) : [],
        runoffSeeds: decision.runoffSeeds,
    };
}
