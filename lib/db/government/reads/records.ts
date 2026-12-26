// The Government records (an election, a bill, a motion). Each answers null for ONE 404: missing, another org's, or a
// Draft bill that is not the viewer's. What each never carries.
//   - an election: no ballot and no choice, ever. The viewer's own `hasVoted` and `sealed` are the only ballot
//     facts, and only theirs; Change opens a blank ballot. Candidates' counts only once the count has landed.
//     Turnout (who has voted, as a number) goes to every gov:view holder.
//   - a bill: its division is public by seat, empty seats included.
//   - a motion: a secret one's tally only once its vote concluded, and never the viewer's choice; an open one's
//     `myVote` is the viewer's own.
import { supabase, placedClientRoleId } from '../../common.js';
import { readExactly, countExactly, chunksOf } from '../../exactReads.js';
import { usersHoldingPermission } from '../../permissionHolders.js';
import { APEX_POSITION_COLS, isApexPosition, liveSeatFilter, readLiveSeats, unseatableWinners, type ApexPositionFields } from '../internal.js';
import { parseResolvedBy } from '../../../notificationSpine.js';
import { listMetaOf } from '../../../listMeta.js';
import { permissionSatisfied } from '../../../permissionImplications.js';
import {
    certifyBlockerOf, mayProjectElection, turnoutOf,
    type GovActLink, type GovBillComment, type GovCertifyBlocker, type GovElectionActors, type GovStepActor, type GovBillRecord, type GovBlock, type GovDivision, type GovDivisionSeat, type GovElectionCandidate,
    type GovElectionRecord, type GovList, type GovMotionRecord, type GovTurnout,
} from '../../../governmentReads.js';
import { block, oneOf, readOfficeRefs, readPeople, rowsOf, toGovPerson, toOfficeRef, UNAVAILABLE, type GovViewer } from './common.js';
import { MOTION_READ_COLS, toMotionRow, votedMotionIds, type MotionReadRow } from './lists.js';
import { isBillStalled } from '../../../governmentReadTime.js';
import { readWithRepealReason } from '../repealReason.js';

const viewerIdOf = (viewer: GovViewer): number => {
    if (!Number.isSafeInteger(viewer?.id) || viewer.id <= 0) throw new Error('government record: the viewer is required');
    return viewer.id;
};

// ── An election ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Statuses whose poll has opened (turnout is answered for these). */
const POLL_OPENED: ReadonlySet<string> = new Set(['Voting', 'Counting', 'Counted', 'Concluded', 'Void', 'Runoff']);
/** A candidate's count shows only once the count has landed. */
const COUNT_VISIBLE: ReadonlySet<string> = new Set(['Counted', 'Void', 'Runoff', 'Concluded']);

/** Candidates one election may have before the read is refused rather than trusted (the count's own cap is 2,000). */
const CANDIDATE_READ_CAP = 2_000;

const ELECTION_RECORD_COLS = 'id, title, description, status, election_type, position_id, is_by_election, parent_election_id, candidacy_start, candidacy_end, voting_start, voting_end, count_outcome, flag_reason, flagged_at, created_at, min_candidates, max_winners, min_voter_turnout_pct, min_vote_threshold_pct, allow_runoff, runoff_top_n, remaining_term_days, created_by_id, concluded_at, conclusion_reason, certified_at, certified_by_id, counted_at, polls_closed_at, voting_opened_at, nominations_closed_at, eligible_voter_count, candidacy_opened_at, candidacy_opened_by, nominations_closed_by, voting_opened_by, polls_closed_by, ended_by';

export interface ElectionRecordRow {
    id: number; title: string; description: string | null; status: string; election_type: string; position_id: number | null;
    is_by_election: boolean | null; parent_election_id: number | null; candidacy_start: string | null; candidacy_end: string | null;
    voting_start: string | null; voting_end: string | null; count_outcome: string | null; flag_reason: string | null;
    flagged_at: string | null; created_at: string; min_candidates: number; max_winners: number;
    min_voter_turnout_pct: number | string | null; min_vote_threshold_pct: number | string | null; allow_runoff: boolean | null;
    runoff_top_n: number; remaining_term_days: number | null; created_by_id: number | null; concluded_at: string | null;
    conclusion_reason: string | null; certified_at: string | null; certified_by_id: number | null; counted_at: string | null;
    polls_closed_at: string | null; voting_opened_at: string | null; nominations_closed_at: string | null;
    eligible_voter_count: number | null;
    candidacy_opened_at?: string | null; candidacy_opened_by?: string | null; nominations_closed_by?: string | null;
    voting_opened_by?: string | null; polls_closed_by?: string | null; ended_by?: string | null;
}

interface CandidateRow {
    id: number; user_id: number; platform_statement: string | null; declared_at: string; withdrawn_at: string | null;
    is_winner: boolean | null; vote_count: number | null; vote_percentage: number | string | null;
}

/** A percentage stored as numeric (it arrives as a string or a number); null when it is not one. */
const pctOf = (v: number | string | null | undefined): number | null => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

/** The election row, in-org, or null. */
export async function readElectionRow(organizationId: string, electionId: number): Promise<ElectionRecordRow | null> {
    if (!organizationId) throw new Error('readElectionRow: organizationId is required');
    if (!Number.isSafeInteger(electionId) || electionId <= 0) return null;
    return oneOf<ElectionRecordRow>(await supabase.from('government_elections')
        .select(ELECTION_RECORD_COLS)
        .eq('id', electionId)
        .eq('organization_id', organizationId)
        .maybeSingle(), 'the election');
}

/** Every candidate row of the election (withdrawn ones too), exact. */
export async function readElectionCandidates(organizationId: string, electionId: number): Promise<CandidateRow[]> {
    return readExactly<CandidateRow>("the election's candidates", CANDIDATE_READ_CAP,
        () => supabase.from('government_election_candidates')
            .select('id', { count: 'exact', head: true })
            .eq('election_id', electionId)
            .eq('organization_id', organizationId),
        (from, to) => supabase.from('government_election_candidates')
            .select('id, user_id, platform_statement, declared_at, withdrawn_at, is_winner, vote_count, vote_percentage')
            .eq('election_id', electionId)
            .eq('organization_id', organizationId)
            .order('id', { ascending: true })
            .range(from, to));
}

/** The viewer's own registry row (has voted, and whether the ballot is sealed). Strict. */
export async function readOwnBallotFacts(organizationId: string, electionId: number, viewerId: number): Promise<{ hasVoted: boolean; sealed: boolean }> {
    const row = oneOf<{ id: number; sealed_at: string | null }>(await supabase.from('government_election_voter_registry')
        .select('id, sealed_at')
        .eq('organization_id', organizationId)
        .eq('election_id', electionId)
        .eq('user_id', viewerId)
        .maybeSingle(), 'whether you have voted');
    return { hasVoted: row !== null, sealed: row?.sealed_at != null };
}

/** How many have voted (the registry, exact): who, never how. */
export function countVoters(organizationId: string, electionId: number): Promise<number> {
    return countExactly("the election's voters", () => supabase.from('government_election_voter_registry')
        .select('id', { count: 'exact', head: true })
        .eq('election_id', electionId)
        .eq('organization_id', organizationId));
}

/**
 * Who could vote: the count's own snapshot (taken as voting opened, the quorum's denominator), or, while the polls are
 * open and no snapshot was taken, the members the vote gate lets cast, Clients out by the Client ROLE ID. A failed or
 * saturated count is null: no percentage is shown on it.
 */
export async function electorateOf(organizationId: string, row: Pick<ElectionRecordRow, 'eligible_voter_count' | 'status'>): Promise<{ electorate: number | null; source: GovTurnout['electorateSource'] }> {
    if (typeof row.eligible_voter_count === 'number' && row.eligible_voter_count > 0) return { electorate: row.eligible_voter_count, source: 'snapshot' };
    if (row.status !== 'Voting') return { electorate: null, source: null };
    try {
        const { count, saturated } = await usersHoldingPermission(organizationId, 'gov:participate', { countOnly: true, excludeClients: true });
        return saturated ? { electorate: null, source: null } : { electorate: count, source: 'live' };
    } catch {
        return { electorate: null, source: null };
    }
}

/** `gov_election`. */
export async function readElectionRecord(organizationId: string, viewer: GovViewer, electionId: number): Promise<GovElectionRecord | null> {
    const viewerId = viewerIdOf(viewer);
    const row = await readElectionRow(organizationId, electionId);
    if (!row) return null;

    const [own, candidateRows] = await Promise.all([
        readOwnBallotFacts(organizationId, row.id, viewerId),
        readElectionCandidates(organizationId, row.id).then((rows) => ({ ok: true as const, rows })).catch(() => ({ ok: false as const })),
    ]);
    const actorIds = [row.candidacy_opened_by, row.nominations_closed_by, row.voting_opened_by, row.polls_closed_by, row.ended_by]
        .map((a) => parseResolvedBy(a)).flatMap((a) => (a?.by === 'user' ? [a.userId] : []));
    const people = await readPeople(organizationId, [row.created_by_id, row.certified_by_id, ...actorIds, ...(candidateRows.ok ? candidateRows.rows.map((c) => c.user_id) : [])]);
    const offices = await readOfficeRefs(organizationId, [row.position_id]);
    const [parent, runoff] = await Promise.all([readParentElection(organizationId, row.parent_election_id), readRunoffOf(organizationId, row.id)]);
    const actorOf = (stored: string | null | undefined): GovStepActor | null => {
        const a = parseResolvedBy(stored);
        if (!a) return null;
        return a.by === 'system' ? { by: 'clock' } : { by: 'person', person: toGovPerson(people.get(a.userId)) };
    };
    const actors: GovElectionActors = {
        candidacyOpened: actorOf(row.candidacy_opened_by),
        nominationsClosed: actorOf(row.nominations_closed_by),
        votingOpened: actorOf(row.voting_opened_by),
        pollsClosed: actorOf(row.polls_closed_by),
        ended: actorOf(row.ended_by),
    };

    const showCounts = COUNT_VISIBLE.has(row.status);
    const candidates: GovBlock<GovElectionCandidate[]> = candidateRows.ok
        ? {
            state: 'ok',
            data: candidateRows.rows.filter((c) => !c.withdrawn_at).map((c) => ({
                id: c.id,
                person: toGovPerson(people.get(c.user_id)),
                statement: c.platform_statement ?? null,
                declaredAt: c.declared_at,
                ...(showCounts ? { votes: c.vote_count ?? null, percent: pctOf(c.vote_percentage), isWinner: c.is_winner === true } : {}),
            })),
        }
        : UNAVAILABLE;

    let turnout: GovBlock<GovTurnout> | null = null;
    if (POLL_OPENED.has(row.status)) {
        turnout = await block('the turnout', organizationId, async () => {
            const voters = await countVoters(organizationId, row.id);
            const { electorate, source } = await electorateOf(organizationId, row);
            return turnoutOf(voters, electorate, source, pctOf(row.min_voter_turnout_pct));
        });
    }

    const perms = viewer.permissions ?? [];
    const mayProject = candidateRows.ok && mayProjectElection({
        status: row.status,
        isOfficer: permissionSatisfied(perms, 'gov:electoral_officer'),
        isCandidate: candidateRows.rows.some((c) => c.user_id === viewerId),
        inElectorate: permissionSatisfied(perms, 'gov:participate'),
        hasVoted: own.hasVoted,
    });

    return {
        election: {
            id: row.id,
            title: row.title,
            status: row.status,
            electionType: row.election_type,
            office: row.position_id == null ? null : toOfficeRef(offices.get(row.position_id)),
            isByElection: row.is_by_election === true,
            parentElectionId: row.parent_election_id ?? null,
            candidacyStart: row.candidacy_start ?? null,
            candidacyEnd: row.candidacy_end ?? null,
            votingStart: row.voting_start ?? null,
            votingEnd: row.voting_end ?? null,
            countOutcome: row.count_outcome ?? null,
            flagReason: row.flag_reason ?? null,
            createdAt: row.created_at,
            description: row.description ?? null,
            minCandidates: row.min_candidates,
            maxWinners: row.max_winners,
            minVoterTurnoutPct: pctOf(row.min_voter_turnout_pct),
            minVoteThresholdPct: pctOf(row.min_vote_threshold_pct),
            allowRunoff: row.allow_runoff === true,
            runoffTopN: row.runoff_top_n,
            remainingTermDays: row.remaining_term_days ?? null,
            createdBy: row.created_by_id == null ? null : toGovPerson(people.get(row.created_by_id)),
            concludedAt: row.concluded_at ?? null,
            conclusionReason: row.conclusion_reason ?? null,
            certifiedAt: row.certified_at ?? null,
            certifiedBy: row.certified_by_id == null ? null : toGovPerson(people.get(row.certified_by_id)),
            countedAt: row.counted_at ?? null,
            pollsClosedAt: row.polls_closed_at ?? null,
            votingOpenedAt: row.voting_opened_at ?? null,
            nominationsClosedAt: row.nominations_closed_at ?? null,
            flaggedAt: row.flagged_at ?? null,
            candidacyOpenedAt: row.candidacy_opened_at ?? null,
            actors,
            parent,
            runoff,
            ...(POLL_OPENED.has(row.status) ? { hasVoted: own.hasVoted } : {}),
        },
        candidates,
        turnout,
        me: { hasVoted: own.hasVoted, sealed: own.sealed, mayProject },
        // Only an electoral officer is told what stands before certifying (the act is theirs alone): the check reads bans
        // and the Client role, which nobody else may learn about another member, and costs reads nobody else needs.
        ...(row.status === 'Counted' && permissionSatisfied(perms, 'gov:electoral_officer')
            ? { certifyBlocker: candidateRows.ok ? await block('what stands before certifying', organizationId, () => readCertifyBlocker(organizationId, row, candidateRows.rows)) : UNAVAILABLE }
            : {}),
    };
}

/** The election a runoff came from (in this org), or null. Strict. */
async function readParentElection(organizationId: string, parentId: number | null): Promise<{ id: number; title: string } | null> {
    if (parentId == null) return null;
    const p = oneOf<{ id: number; title: string }>(await supabase.from('government_elections')
        .select('id, title')
        .eq('id', parentId)
        .eq('organization_id', organizationId)
        .maybeSingle(), 'the election this runoff came from');
    return p ? { id: p.id, title: p.title } : null;
}

/** The runoff this election went to (its newest, in this org), or null. Strict. */
async function readRunoffOf(organizationId: string, electionId: number): Promise<{ id: number; title: string; status: string } | null> {
    const rows = rowsOf<{ id: number; title: string; status: string }>(await supabase.from('government_elections')
        .select('id, title, status')
        .eq('organization_id', organizationId)
        .eq('parent_election_id', electionId)
        .order('id', { ascending: false })
        .limit(1), "this election's runoff");
    const r = rows[0];
    return r ? { id: r.id, title: r.title, status: r.status } : null;
}

/** More offices than this in one chamber: the check is refused (the block reads unavailable), never decided on a part. */
const CHAMBER_OFFICES_CAP = 100;

type BlockerOfficeRow = ApexPositionFields & { id: number; max_holders: number; branch_id: number | null; archived_at: string | null };

/**
 * What stands between a Counted result and its seats, read the way the certify writer checks it (certifyElection: the
 * winners, the office, who may be seated, the free seats, one seat per chamber) so the officer is told BEFORE the click,
 * with Void as the way out. Advice only: the writer re-checks all of it and the seat-rule triggers stay the guard.
 * Org-scoped at every read; any read that fails throws (the block reads unavailable, never "nothing in the way").
 */
async function readCertifyBlocker(organizationId: string, row: ElectionRecordRow, candidates: readonly CandidateRow[]): Promise<GovCertifyBlocker | null> {
    const winners = candidates.filter((c) => c.is_winner === true).map((c) => ({ userId: c.user_id, withdrawn: c.withdrawn_at != null }));
    const winnerIds = [...new Set(winners.map((w) => w.userId))].sort((a, b) => a - b);
    const open = { archived: false, maxHolders: Number.MAX_SAFE_INTEGER, electable: true };
    const early = certifyBlockerOf({ isByElection: false, winners, unseatableIds: [], office: open, liveHolderIds: [], chamberConflict: false });
    if (early) return early;
    const office = row.position_id == null ? null : oneOf<BlockerOfficeRow>(await supabase.from('government_positions')
        .select(`id, ${APEX_POSITION_COLS}, branch_id, archived_at`)
        .eq('id', row.position_id)
        .eq('organization_id', organizationId)
        .maybeSingle(), "the election's office");
    if (!office) return certifyBlockerOf({ isByElection: false, winners, unseatableIds: [], office: null, liveHolderIds: [], chamberConflict: false });
    const nowMs = Date.now();
    const [unseatable, seats, chamberConflict] = await Promise.all([
        unseatableWinners(organizationId, winnerIds),
        readLiveSeats(organizationId, office.id, nowMs),
        winnersHoldChamberSeatRead(organizationId, office.branch_id, office.id, winnerIds, new Date(nowMs).toISOString()),
    ]);
    return certifyBlockerOf({
        isByElection: row.is_by_election === true,
        winners,
        unseatableIds: unseatable,
        office: {
            archived: office.archived_at != null,
            maxHolders: office.max_holders,
            electable: office.fill_method === 'Elected' || !isApexPosition(office),
        },
        liveHolderIds: seats.map((s) => s.user_id),
        chamberConflict,
    });
}

/** Whether a winner holds a live seat in another office of this office's chamber (a LEGISLATIVE branch only, 022). */
async function winnersHoldChamberSeatRead(organizationId: string, branchId: number | null, officeId: number, winnerIds: readonly number[], nowIso: string): Promise<boolean> {
    if (branchId == null || winnerIds.length === 0) return false;
    const branch = oneOf<{ branch_type: string | null }>(await supabase.from('government_branches')
        .select('branch_type')
        .eq('id', branchId)
        .eq('organization_id', organizationId)
        .maybeSingle(), "the office's chamber");
    if (branch?.branch_type !== 'Legislative') return false;
    const offices = rowsOf<{ id: number }>(await supabase.from('government_positions')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('branch_id', branchId)
        .neq('id', officeId)
        .order('id', { ascending: true })
        .limit(CHAMBER_OFFICES_CAP), "the chamber's offices");
    if (offices.length >= CHAMBER_OFFICES_CAP) throw new Error('certify blocker: the chamber has too many offices to check');
    if (offices.length === 0) return false;
    const seats = rowsOf<{ id: number }>(await liveSeatFilter(supabase.from('government_position_holders')
        .select('id')
        .eq('organization_id', organizationId)
        .in('user_id', [...winnerIds])
        .in('position_id', offices.map((o) => o.id))
        .limit(1), nowIso), 'the seats the winners hold');
    return seats.length > 0;
}

// ── A bill ───────────────────────────────────────────────────────────────────────────────────────────────────────

const BILL_RECORD_COLS = 'id, title, summary, body, status, author_id, sponsor_position_id, is_constitutional_amendment, voting_start, voting_end, votes_for, votes_against, votes_abstain, created_at, updated_at, parent_legislation_id, parent_action, passed_at, vetoed_at, vetoed_by_id, veto_reason, repealed_at, repealed_by_legislation_id, stalled_flagged_at';

interface BillRecordRow {
    id: number; title: string; summary: string | null; body: unknown; status: string; author_id: number;
    sponsor_position_id: number | null; is_constitutional_amendment: boolean | null; voting_start: string | null;
    voting_end: string | null; votes_for: number | null; votes_against: number | null; votes_abstain: number | null;
    created_at: string; updated_at: string; parent_legislation_id: number | null; parent_action: string | null;
    passed_at: string | null; vetoed_at: string | null; vetoed_by_id: number | null; veto_reason: string | null;
    repealed_at: string | null; repealed_by_legislation_id: number | null; stalled_flagged_at: string | null;
    /** Migration 023: absent on a database without it. */
    repeal_reason?: string | null;
}

/** A bill's amend and repeal chain: the bills naming it, refused rather than trusted past this many. */
const CHAIN_CAP = 100;

/** A bill's comments on its record: the newest this many, said when cut. */
export const BILL_COMMENT_CAP = 200;
/** The chamber a division draws (offices that vote on bills, their seats, the bill's votes), refused rather than trusted past these. */
const DIVISION_OFFICE_CAP = 1_000;
const DIVISION_SEAT_CAP = 5_000;
const DIVISION_VOTE_CAP = 20_000;

/** Statuses a bill's vote has opened in (its division is drawn). */
const VOTE_OPENED: ReadonlySet<string> = new Set(['Voting', 'Passed', 'Failed', 'Vetoed', 'Repealed', 'Amended']);

type VoteWord = 'for' | 'against' | 'abstain';
const isVoteWord = (v: unknown): v is VoteWord => v === 'for' || v === 'against' || v === 'abstain';

/**
 * The division, by seat: every seat of every live office that votes on bills (a holder and how they voted, or not yet;
 * an empty seat drawn empty), and the votes counted from members who no longer sit where they voted from. Every read
 * exact, org-scoped; a failure throws (the block reads unavailable).
 */
export async function readDivision(organizationId: string, billId: number, nowIso: string = new Date().toISOString()): Promise<GovDivision> {
    const { offices, seats } = await readChamber(organizationId, nowIso);
    const votes = await readExactly<{ id: number; user_id: number; position_id: number; vote: string }>("the bill's votes", DIVISION_VOTE_CAP,
        () => supabase.from('government_legislation_votes').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('legislation_id', billId),
        (from, to) => supabase.from('government_legislation_votes').select('id, user_id, position_id, vote')
            .eq('organization_id', organizationId).eq('legislation_id', billId)
            .order('id', { ascending: true }).range(from, to));
    return divisionOf(organizationId, offices, seats, votes);
}

type ChamberOffice = { id: number; name: string | null; max_holders: number; sort_order: number | null };
type ChamberSeat = { id: number; user_id: number; position_id: number; started_at: string };

/** The chamber: every live office that votes on bills, and its live seats. Exact (head count first), org-scoped; throws. */
async function readChamber(organizationId: string, nowIso: string): Promise<{ offices: ChamberOffice[]; seats: ChamberSeat[] }> {
    const offices = await readExactly<ChamberOffice>("the chamber's offices", DIVISION_OFFICE_CAP,
        () => supabase.from('government_positions').select('id', { count: 'exact', head: true })
            .eq('organization_id', organizationId).eq('can_vote_legislation', true).is('archived_at', null),
        (from, to) => supabase.from('government_positions').select('id, name, max_holders, sort_order')
            .eq('organization_id', organizationId).eq('can_vote_legislation', true).is('archived_at', null)
            .order('sort_order', { ascending: true }).order('id', { ascending: true }).range(from, to));
    const seats: ChamberSeat[] = [];
    for (const ids of chunksOf(offices.map((o) => o.id))) {
        seats.push(...await readExactly<ChamberSeat>("the chamber's seats", DIVISION_SEAT_CAP,
            () => liveSeatFilter(supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('position_id', ids), nowIso),
            (from, to) => liveSeatFilter(supabase.from('government_position_holders').select('id, user_id, position_id, started_at')
                .eq('organization_id', organizationId).in('position_id', ids)
                .order('started_at', { ascending: true }).order('id', { ascending: true }).range(from, to), nowIso)));
    }
    return { offices, seats };
}

/** How many of the chamber's chairs (held or empty, the division's rule) there are, and how many held ones voted. Pure. */
export function seatsVotedOf(
    offices: readonly ChamberOffice[],
    seats: readonly ChamberSeat[],
    votes: readonly { user_id: number; position_id: number; vote: string }[],
): { voted: number; seats: number } {
    const cast = new Set(votes.filter((v) => isVoteWord(v.vote)).map((v) => `${v.position_id}:${v.user_id}`));
    let chairs = 0;
    let voted = 0;
    for (const o of offices) {
        const held = seats.filter((s) => s.position_id === o.id);
        chairs += Math.max(held.length, o.max_holders);
        voted += new Set(held.filter((s) => cast.has(`${o.id}:${s.user_id}`)).map((s) => s.user_id)).size;
    }
    return { voted, seats: chairs };
}

/**
 * For each of these bills, "3 of 7 seats have voted" by the division's own rule, from one chamber read and one exact read
 * of their votes. Throws when any read fails (the rows then say Unavailable, never 0).
 */
export async function readSeatsVoted(organizationId: string, billIds: readonly number[], nowIso: string = new Date().toISOString()): Promise<Map<number, { voted: number; seats: number }>> {
    if (!organizationId) throw new Error('readSeatsVoted: organizationId is required');
    const out = new Map<number, { voted: number; seats: number }>();
    const ids = [...new Set(billIds.filter((n) => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b);
    if (ids.length === 0) return out;
    const { offices, seats } = await readChamber(organizationId, nowIso);
    const votes: Array<{ id: number; legislation_id: number; user_id: number; position_id: number; vote: string }> = [];
    for (const chunk of chunksOf(ids)) {
        votes.push(...await readExactly<{ id: number; legislation_id: number; user_id: number; position_id: number; vote: string }>("the bills' votes", DIVISION_VOTE_CAP,
            () => supabase.from('government_legislation_votes').select('id', { count: 'exact', head: true })
                .eq('organization_id', organizationId).in('legislation_id', chunk),
            (from, to) => supabase.from('government_legislation_votes').select('id, legislation_id, user_id, position_id, vote')
                .eq('organization_id', organizationId).in('legislation_id', chunk)
                .order('id', { ascending: true }).range(from, to)));
    }
    for (const id of ids) out.set(id, seatsVotedOf(offices, seats, votes.filter((v) => v.legislation_id === id)));
    return out;
}

async function divisionOf(
    organizationId: string,
    offices: readonly ChamberOffice[],
    seats: readonly ChamberSeat[],
    votes: readonly { id: number; user_id: number; position_id: number; vote: string }[],
): Promise<GovDivision> {
    const people = await readPeople(organizationId, [...seats.map((s) => s.user_id), ...votes.map((v) => v.user_id)]);
    const formerOffices = await readOfficeRefs(organizationId, votes.map((v) => v.position_id).filter((id) => !offices.some((o) => o.id === id)));

    const voteBySeat = new Map<string, VoteWord>();
    for (const v of votes) if (isVoteWord(v.vote)) voteBySeat.set(`${v.position_id}:${v.user_id}`, v.vote);
    const used = new Set<string>();
    const out: GovDivisionSeat[] = [];
    for (const o of offices) {
        const ref = { id: o.id, name: o.name ?? '', abolished: false };
        const held = seats.filter((s) => s.position_id === o.id);
        for (const s of held) {
            const key = `${o.id}:${s.user_id}`;
            const vote = voteBySeat.get(key) ?? null;
            if (vote) used.add(key);
            out.push({ office: ref, holder: toGovPerson(people.get(s.user_id)), vote });
        }
        for (let i = held.length; i < o.max_holders; i++) out.push({ office: ref, holder: null, vote: null });
    }
    const formerSeats: GovDivision['formerSeats'] = [];
    for (const v of votes) {
        const key = `${v.position_id}:${v.user_id}`;
        if (used.has(key) || !isVoteWord(v.vote)) continue;
        used.add(key);
        const office = offices.find((o) => o.id === v.position_id);
        const ref = office ? { id: office.id, name: office.name ?? '', abolished: false } : toOfficeRef(formerOffices.get(v.position_id));
        formerSeats.push({ office: ref ?? { id: v.position_id, name: '', abolished: true }, person: toGovPerson(people.get(v.user_id)), vote: v.vote });
    }
    return { seats: out, formerSeats };
}

async function readBillComments(organizationId: string, billId: number): Promise<GovList<GovBillComment>> {
    const rows = rowsOf<{ id: number; user_id: number; content: string; created_at: string }>(await supabase.from('government_legislation_comments')
        .select('id, user_id, content, created_at')
        .eq('organization_id', organizationId)
        .eq('legislation_id', billId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(BILL_COMMENT_CAP), "the bill's comments");
    const people = await readPeople(organizationId, rows.map((r) => r.user_id));
    const meta = listMetaOf(rows, BILL_COMMENT_CAP, (r) => r.created_at);
    // Shown oldest first; the meta describes the newest window the read took.
    return {
        rows: [...rows].reverse().map((r) => ({ id: r.id, person: toGovPerson(people.get(r.user_id)), content: r.content, createdAt: r.created_at })),
        meta,
    };
}

/** `gov_bill`: null for missing, another org's, or a Draft that is not the viewer's (ONE 404). */
export async function readBillRecord(organizationId: string, viewer: GovViewer, billId: number): Promise<GovBillRecord | null> {
    if (!organizationId) throw new Error('readBillRecord: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    if (!Number.isSafeInteger(billId) || billId <= 0) return null;
    // The repeal reason is read where the column exists; without it the record still answers, the reason left out
    // (never a 500).
    const read = await readWithRepealReason((withReason) => supabase.from('government_legislation')
        .select(withReason ? `${BILL_RECORD_COLS}, repeal_reason` : BILL_RECORD_COLS)
        .eq('id', billId)
        .eq('organization_id', organizationId)
        .maybeSingle());
    const row = oneOf<BillRecordRow>(read.answer, 'the bill');
    if (!row) return null;
    if (row.status === 'Draft' && row.author_id !== viewerId) return null;
    const reasonOf = (r: { repeal_reason?: string | null }): { repealReason?: string | null } =>
        (read.reasonRead ? { repealReason: typeof r.repeal_reason === 'string' ? r.repeal_reason : null } : {});

    let parent: GovBillRecord['parent'] = null;
    const parentId = row.parent_legislation_id;
    if (typeof parentId === 'number') {
        const p = oneOf<{ id: number; title: string; status: string; author_id: number; repealed_at: string | null; repealed_by_legislation_id: number | null; repeal_reason?: string | null }>(
            (await readWithRepealReason((withReason) => supabase.from('government_legislation')
                .select(withReason
                    ? 'id, title, status, author_id, repealed_at, repealed_by_legislation_id, repeal_reason'
                    : 'id, title, status, author_id, repealed_at, repealed_by_legislation_id')
                .eq('id', parentId)
                .eq('organization_id', organizationId)
                .maybeSingle())).answer, "the bill's parent");
        if (p && (p.status !== 'Draft' || p.author_id === viewerId)) {
            parent = { id: p.id, title: p.title, status: p.status, repealedAt: p.repealed_at ?? null, repealedByBill: typeof p.repealed_by_legislation_id === 'number', ...reasonOf(p) };
        }
    }
    // The act that repealed this one, named (a repealer is an act in force when it repeals; someone else's Draft is never named).
    let repealedBy: { id: number; title: string } | null = null;
    if (typeof row.repealed_by_legislation_id === 'number') {
        const r = oneOf<{ id: number; title: string; status: string; author_id: number }>(await supabase.from('government_legislation')
            .select('id, title, status, author_id')
            .eq('id', row.repealed_by_legislation_id)
            .eq('organization_id', organizationId)
            .maybeSingle(), 'the repealing act');
        if (r && (r.status !== 'Draft' || r.author_id === viewerId)) repealedBy = { id: r.id, title: r.title };
    }
    const people = await readPeople(organizationId, [row.author_id, row.vetoed_by_id]);
    const offices = await readOfficeRefs(organizationId, [row.sponsor_position_id]);
    const [comments, division, children] = await Promise.all([
        block("the bill's comments", organizationId, () => readBillComments(organizationId, row.id)),
        VOTE_OPENED.has(row.status) ? block("the bill's division", organizationId, () => readDivision(organizationId, row.id)) : Promise.resolve(null),
        block("the act's amendments", organizationId, () => readActChildren(organizationId, viewerId, row.id)),
    ]);
    return {
        bill: {
            id: row.id,
            title: row.title,
            summary: row.summary ?? null,
            status: row.status,
            author: toGovPerson(people.get(row.author_id)),
            sponsorOffice: row.sponsor_position_id == null ? null : toOfficeRef(offices.get(row.sponsor_position_id)),
            isConstitutionalAmendment: row.is_constitutional_amendment === true,
            votingStart: row.voting_start ?? null,
            votingEnd: row.voting_end ?? null,
            tally: { for: row.votes_for ?? 0, against: row.votes_against ?? 0, abstain: row.votes_abstain ?? 0 },
            stalled: isBillStalled({ status: row.status, votingStart: row.voting_start }, Date.now()),
            createdAt: row.created_at,
            updatedAt: row.updated_at,
            body: row.body,
            parentBillId: parent ? parent.id : null,
            // From the parent as this reader may see it: a parent withheld (someone else's Draft) is not hinted at either.
            parentAction: parent === null ? null : row.parent_action === 'repeals' ? 'repeals' : 'amends',
            passedAt: row.passed_at ?? null,
            vetoedAt: row.vetoed_at ?? null,
            vetoedBy: row.vetoed_by_id == null ? null : toGovPerson(people.get(row.vetoed_by_id)),
            vetoReason: row.veto_reason ?? null,
            repealedAt: row.repealed_at ?? null,
            repealedByBillId: row.repealed_by_legislation_id ?? null,
            stalledFlaggedAt: row.stalled_flagged_at ?? null,
            repealedBy,
            ...reasonOf(row),
        },
        parent,
        children,
        comments,
        division,
    };
}

/**
 * The bills that name this act as their parent (amending or repealing it), oldest first, another member's Draft left out
 * IN SQL. Each repealed one carries its own repeal reason (023) where the column can be read. Strict; refused past CHAIN_CAP.
 */
async function readActChildren(organizationId: string, viewerId: number, billId: number): Promise<GovActLink[]> {
    const read = await readWithRepealReason((withReason) => supabase.from('government_legislation')
        .select(withReason
            ? 'id, title, status, parent_action, repealed_at, repealed_by_legislation_id, repeal_reason'
            : 'id, title, status, parent_action, repealed_at, repealed_by_legislation_id')
        .eq('organization_id', organizationId)
        .eq('parent_legislation_id', billId)
        .or(`status.neq.Draft,author_id.eq.${viewerId}`)
        .order('id', { ascending: true })
        .limit(CHAIN_CAP + 1));
    const rows = rowsOf<{
        id: number; title: string; status: string; parent_action: string | null; repealed_at: string | null;
        repealed_by_legislation_id: number | null; repeal_reason?: string | null;
    }>(read.answer, "the act's amendments");
    if (rows.length > CHAIN_CAP) throw new Error('government bill: too many bills name this act to read whole');
    return rows.map((r) => ({
        id: r.id,
        title: r.title,
        status: r.status,
        action: r.parent_action === 'repeals' ? 'repeals' : 'amends',
        repealedAt: r.repealed_at ?? null,
        repealedByBill: typeof r.repealed_by_legislation_id === 'number',
        ...(read.reasonRead ? { repealReason: typeof r.repeal_reason === 'string' ? r.repeal_reason : null } : {}),
    }));
}

// ── A motion ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** Members on live seats of the restricted offices one count will hold. */
const RESTRICTED_SEAT_CAP = 5_000;

/** Legacy rows stored a Tiptap document as a JSON string (to_jsonb during a migration); read it back as the document. */
function motionDescriptionOf(raw: unknown): unknown {
    if (typeof raw === 'string') {
        const t = raw.trim();
        if (t.startsWith('{') || t.startsWith('[')) {
            try {
                const parsed: unknown = JSON.parse(t);
                if (parsed && typeof parsed === 'object') return parsed;
            } catch { /* plain text */ }
        }
    }
    return raw ?? null;
}

/**
 * Who may vote on the motion: the live holders of its restricted offices, or the electorate (gov:participate), Clients
 * out by the Client ROLE ID either way. Null when it cannot be counted (a failed or saturated read).
 */
export async function motionElectorate(organizationId: string, restrictedOfficeIds: readonly number[], nowIso: string = new Date().toISOString()): Promise<number | null> {
    try {
        if (restrictedOfficeIds.length === 0) {
            const { count, saturated } = await usersHoldingPermission(organizationId, 'gov:participate', { countOnly: true, excludeClients: true });
            return saturated ? null : count;
        }
        const holders = new Set<number>();
        for (const ids of chunksOf([...restrictedOfficeIds])) {
            const seats = await readExactly<{ id: number; user_id: number }>('the restricted seats', RESTRICTED_SEAT_CAP,
                () => liveSeatFilter(supabase.from('government_position_holders').select('id', { count: 'exact', head: true })
                    .eq('organization_id', organizationId).in('position_id', ids), nowIso),
                (from, to) => liveSeatFilter(supabase.from('government_position_holders').select('id, user_id')
                    .eq('organization_id', organizationId).in('position_id', ids)
                    .order('id', { ascending: true }).range(from, to), nowIso));
            for (const s of seats) holders.add(s.user_id);
        }
        if (holders.size === 0) return 0;
        // A Client role that cannot be placed fails closed: the electorate is Unavailable, never counted with Clients in.
        const clientRoleId = await placedClientRoleId(organizationId);
        if (clientRoleId === null) return null;
        let n = 0;
        for (const ids of chunksOf([...holders].sort((a, b) => a - b))) {
            const members = rowsOf<{ id: number; role_id: number | null }>(await supabase.from('users')
                .select('id, role_id')
                .eq('organization_id', organizationId)
                .in('id', ids)
                .is('deleted_at', null)
                .order('id', { ascending: true })
                .limit(ids.length), 'the restricted seats\' members');
            n += members.filter((m) => m.role_id !== clientRoleId).length;
        }
        return n;
    } catch {
        return null;
    }
}

/** How many have voted: an open ballot's rows, a secret ballot's registry (who, never how). Exact. */
export function countMotionVoters(organizationId: string, motionId: number, secret: boolean): Promise<number> {
    return countExactly("the motion's voters", () => (secret
        ? supabase.from('government_motion_voter_registry')
            .select('id', { count: 'exact', head: true })
            .eq('motion_id', motionId)
            .eq('organization_id', organizationId)
        : supabase.from('government_motion_votes')
            .select('id', { count: 'exact', head: true })
            .eq('motion_id', motionId)
            .eq('organization_id', organizationId)));
}

/** `gov_motion`: null for missing or another org's (ONE 404). */
export async function readMotionRecord(organizationId: string, viewer: GovViewer, motionId: number): Promise<GovMotionRecord | null> {
    if (!organizationId) throw new Error('readMotionRecord: organizationId is required');
    const viewerId = viewerIdOf(viewer);
    if (!Number.isSafeInteger(motionId) || motionId <= 0) return null;
    const row = oneOf<MotionReadRow & { description: unknown; concluded_by: string | null }>(await supabase.from('government_motions')
        .select(`${MOTION_READ_COLS}, description, concluded_by`)
        .eq('id', motionId)
        .eq('organization_id', organizationId)
        .maybeSingle(), 'the motion');
    if (!row) return null;

    const secret = row.is_secret_ballot === true;
    const restricted = Array.isArray(row.restricted_to_position_ids) ? row.restricted_to_position_ids.filter((n) => Number.isSafeInteger(n) && n > 0) : [];
    const [people, offices, votedIds] = await Promise.all([
        readPeople(organizationId, [row.created_by_id]),
        readOfficeRefs(organizationId, restricted),
        votedMotionIds(organizationId, viewerId, [row.id]),
    ]);
    const hasVoted = votedIds.has(row.id);

    // The viewer's own choice, on an OPEN motion only. A secret motion's choice is never read, for anyone.
    let myVote: VoteWord | undefined;
    if (!secret && hasVoted) {
        const mine = rowsOf<{ vote: string }>(await supabase.from('government_motion_votes')
            .select('vote')
            .eq('organization_id', organizationId)
            .eq('motion_id', row.id)
            .eq('user_id', viewerId)
            .order('id', { ascending: true })
            .limit(2), 'your vote');
        if (mine.length === 1 && isVoteWord(mine[0].vote)) myVote = mine[0].vote;
    }

    let voted: GovMotionRecord['voted'] = null;
    if (row.status === 'Voting') {
        voted = await block("the motion's turnout", organizationId, async () => ({
            count: await countMotionVoters(organizationId, row.id, secret),
            of: await motionElectorate(organizationId, restricted),
        }));
    }

    const base = toMotionRow(row, people, votedIds);
    return {
        motion: {
            ...base,
            description: motionDescriptionOf(row.description),
            restrictedOffices: restricted.map((id) => toOfficeRef(offices.get(id))).filter((o): o is NonNullable<typeof o> => o !== null),
            concludedBy: row.concluded_by ?? null,
        },
        voted,
        me: myVote ? { hasVoted, myVote } : { hasVoted },
    };
}
