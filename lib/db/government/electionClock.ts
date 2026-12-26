// The election half of the Government clock.
//
// WHAT THE CLOCK MAY DO, AND THE ONE THING IT MAY NOT. It opens candidacy at a stored
// candidacy_start, closes nominations at candidacy_end, opens voting at GREATEST(candidacy_end,
// voting_start), closes the polls at voting_end and COUNTS. It stops at `Counted`. It never
// certifies and never seats: this module imports nothing that writes a holder row, and calls no
// function that does — certification is elections.ts certifyElection, a named person, one atomic
// SQL function. An election with no stored time for its next step is manual-only and the clock
// never touches it.
//
// THE SAME FUNCTIONS SERVE A PERSON. The manual advance (elections.ts advanceElection) calls the
// transitions below in `manual` mode: the due predicate and the `flag_reason IS NULL` guard are
// dropped (a person may move a flagged election on — that is how a flag clears), the actor is
// `user:<id>`, and everything else — the status guard, the count, its side effects — is shared.
//
// CLAIM FIRST, THEN ACT. The runner's lease fails open (lib/cronLock.ts), so two replicas may run
// one tick. Every transition is a conditional UPDATE carrying the FROM status, the due predicate
// and `flag_reason IS NULL`, and reads its row back: only the winner has side effects (the notice,
// the runoff, the log line). An extension that lands first defeats the close (the due predicate
// no longer holds). The count is claimed with `counting_started_at` and lands with a CAS on that
// stamp, so a slow worker whose claim was taken over writes nothing. A notice is its own claim on
// its `*_told_at` column: set where NULL, then notify; a throw un-claims so the next tick retries.
//
// FLAG, NEVER ADVANCE. A step whose due time is before the tick's `watchingSince` came due while
// the clock was not watching this org (before v16, while Government was off or the org suspended,
// or while the runner was down). It is FLAGGED `missed` for an electoral officer, never moved. A
// flag stops the clock for that election until a person acts.
//
// EXACT READS. Ballots, candidates and the voter registry are read through lib/db/exactReads.ts
// (paged, checked against an exact head count, org-scoped). PostgREST trims a response at max-rows
// without an error, and a count decided on a trimmed read is a wrong result.

import { supabase, handleSupabaseError } from '../common.js';
import { readExactly, countExactly } from '../exactReads.js';
import { applyDue, askDue, type DueCheck, type DuePredicate } from './dueProbe.js';
import { notify, resolveNotifications } from '../notifications.js';
import { usersHoldingPermission } from '../permissionHolders.js';
import { electionLink } from '../../governmentLinks.js';
import { standsInCount } from '../../governmentReadTime.js';
import { noticeCandidacyOpen, noticeElectionVotingOpen, noticeCertified, noticeCountVoid, resolveVoteEnded } from './notices.js';
import { GOV_TEXT_MAX } from './textLimits.js';
import {
    COUNT_RESUME_SECONDS, ELECTION_MIN_VOTING_HOURS, GOV_CLOCK_ACTOR, GOV_FLAG_GRACE_SECONDS,
} from '../../governmentClock.js';
import type { GovTick, GovTickResult, SweepLogEntry } from '../../sweeps.js';
import { ElectionType } from '../../../types.js';
import type { ElectionCountOutcome, ElectionFlagReason } from '../../../types.js';
import type { Database } from '../../database.types.js';
import type { Tables } from '../rows.js';
import {
    log,
    findSeatTie,
    tallySimpleMajority,
    tallyPlurality,
    tallyApproval,
    tallyPreferentialBallots,
    tallyProportional,
    type TallyResult,
    type ElectionVoteRow,
} from './internal.js';

// ---------------------------------------------------------------------------
// Shapes and limits
// ---------------------------------------------------------------------------

type ElectionPatch = Database['public']['Tables']['government_elections']['Update'];

/** The columns every transition and the count read. Server-side only: it carries the claim stamps. */
const CLOCK_COLS = 'id, organization_id, position_id, title, description, status, election_type, candidacy_start, candidacy_end, voting_start, voting_end, nominations_closed_at, polls_closed_at, counting_started_at, counted_at, min_candidates, max_winners, min_voter_turnout_pct, min_vote_threshold_pct, allow_runoff, runoff_top_n, parent_election_id, is_by_election, remaining_term_days, created_by_id, eligible_voter_count, flag_reason, flagged_at, flag_told_at, certify_told_at, voting_opened_at';

export type ClockRow = Pick<Tables<'government_elections'>,
    'id' | 'organization_id' | 'position_id' | 'title' | 'description' | 'status' | 'election_type'
    | 'candidacy_start' | 'candidacy_end' | 'voting_start' | 'voting_end' | 'nominations_closed_at'
    | 'polls_closed_at' | 'counting_started_at' | 'counted_at' | 'min_candidates' | 'max_winners'
    | 'min_voter_turnout_pct' | 'min_vote_threshold_pct' | 'allow_runoff' | 'runoff_top_n'
    | 'parent_election_id' | 'is_by_election' | 'remaining_term_days' | 'created_by_id'
    | 'eligible_voter_count' | 'flag_reason' | 'flagged_at' | 'flag_told_at' | 'certify_told_at' | 'voting_opened_at'>;

interface CandidateRow {
    id: number;
    user_id: number;
    platform_statement: string | null;
    withdrawn_at: string | null;
}

/** What one org's slice of a tick may start (ordered by due time — a queue; the rest waits). */
export const TICK_RECORD_CAP = 100;
/** How many owed notices one tick may try to deliver for one org. */
const TELL_CAP = 100;
/** A candidate list larger than this is not an election the count will trust itself to read. */
const CANDIDATE_CAP = 2_000;
/** Ballot rows one count will hold (an org of 2,000 members naming 100 candidates each). */
const BALLOT_ROW_CAP = 200_000;
/** A flag or a count this fresh is told on sight; after that a notice nobody could receive waits for the hour. */
const TELL_FRESH_MS = 120_000;

/** The log line's noun. */
export const ELECTION_SUBJECT = 'government_election';

type LogLine = Omit<SweepLogEntry, 'organizationId' | 'job'>;

/** Who is acting and how. `clock` adds the due predicate and `flag_reason IS NULL` to every CAS. */
export interface ClockCtx {
    organizationId: string;
    nowIso: string;
    /** `system:government_windows` or `user:<id>` (lib/notificationSpine.ts formatResolvedBy). */
    actor: string;
    mode: 'clock' | 'manual';
    log?: (entry: LogLine) => void;
}

const sourceIdOf = (electionId: number): string => `election:${electionId}`;

const msOf = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : Number.NaN);

/** Two timestamps name the same instant (Postgres answers `…+00:00`, we write `…Z`). */
export function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
    const x = msOf(a);
    const y = msOf(b);
    return Number.isFinite(x) && x === y;
}

/** A turnout rule is set when it is a positive percentage (numeric arrives as a string or a number). */
function turnoutRule(row: Pick<ClockRow, 'min_voter_turnout_pct'>): number | null {
    const n = Number(row.min_voter_turnout_pct);
    return row.min_voter_turnout_pct != null && Number.isFinite(n) && n > 0 ? n : null;
}

function thresholdRule(row: Pick<ClockRow, 'min_vote_threshold_pct'>): number | null {
    const n = Number(row.min_vote_threshold_pct);
    return row.min_vote_threshold_pct != null && Number.isFinite(n) && n > 0 ? n : null;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

function line(ctx: ClockCtx, electionId: number | null, outcome: LogLine['outcome'], count?: number): void {
    ctx.log?.({ subject: ELECTION_SUBJECT, recordId: electionId === null ? null : String(electionId), outcome, ...(count !== undefined ? { count } : {}) });
}

// ---------------------------------------------------------------------------
// Due times (the stored schedule; the clock moves an election only when these say so)
// ---------------------------------------------------------------------------

/** When candidacy opens (Draft). Null: a person opens it. */
export const candidacyOpensAt = (row: Pick<ClockRow, 'candidacy_start'>): string | null => row.candidacy_start ?? null;

/** When nominations close (Candidacy, still open). Null: a person closes them. */
export const nominationsCloseAt = (row: Pick<ClockRow, 'candidacy_end'>): string | null => row.candidacy_end ?? null;

/** When voting opens once nominations have closed: GREATEST(candidacy_end, voting_start). */
export function votingOpensAt(row: Pick<ClockRow, 'candidacy_end' | 'voting_start'>): string | null {
    if (!row.candidacy_end) return null;
    if (!row.voting_start) return row.candidacy_end;
    return msOf(row.voting_start) > msOf(row.candidacy_end) ? row.voting_start : row.candidacy_end;
}

/** When the polls close (Voting). Null: a person closes them. */
export const pollsCloseAt = (row: Pick<ClockRow, 'voting_end'>): string | null => row.voting_end ?? null;

/** When a claimed count that never landed is picked up again. */
export function countResumesAt(row: Pick<ClockRow, 'counting_started_at'>): string | null {
    const t = msOf(row.counting_started_at);
    return Number.isFinite(t) ? new Date(t + COUNT_RESUME_SECONDS * 1000).toISOString() : null;
}

// ---------------------------------------------------------------------------
// The conditional UPDATE
// ---------------------------------------------------------------------------

const electionUpdate = (patch: ElectionPatch) => supabase.from('government_elections').update(patch);
type ElectionUpdate = ReturnType<typeof electionUpdate>;
type Guard = (q: ElectionUpdate) => ElectionUpdate;

/** The flag columns a person's act clears (the told stamp too, so a later flag is told afresh). */
const CLEAR_FLAG: ElectionPatch = { flag_reason: null, flagged_at: null, flag_told_at: null };

/**
 * Run a CAS: id + org + the guard (+ `flag_reason IS NULL` on the clock), read back. True when
 * this call won. A database error throws; a lost race is false and writes nothing.
 */
async function cas(ctx: ClockCtx, electionId: number, patch: ElectionPatch, guard: Guard, what: string): Promise<boolean> {
    let q = electionUpdate({ ...(ctx.mode === 'manual' ? CLEAR_FLAG : {}), ...patch, updated_at: ctx.nowIso })
        .eq('id', electionId)
        .eq('organization_id', ctx.organizationId);
    if (ctx.mode === 'clock') q = q.is('flag_reason', null);
    q = guard(q);
    const { data, error } = await q.select('id').maybeSingle();
    handleSupabaseError({ error, message: `Failed to ${what}` });
    return !!data;
}

/**
 * Raise a flag (the clock stops short and a person is told). The guard carries the FROM status and
 * the due predicate, so a flag never lands on an election a person has just moved or rescheduled.
 */
async function flagElection(ctx: ClockCtx, electionId: number, reason: ElectionFlagReason, guard: Guard): Promise<boolean> {
    let q = electionUpdate({ flag_reason: reason, flagged_at: ctx.nowIso, flag_told_at: null, updated_at: ctx.nowIso })
        .eq('id', electionId)
        .eq('organization_id', ctx.organizationId)
        .is('flag_reason', null);
    q = guard(q);
    const { data, error } = await q.select('id').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to flag the election' });
    if (data) line(ctx, electionId, 'flagged');
    return !!data;
}

// The FROM status and the due predicate of each step. The flag CAS and the clock's transition CAS
// share them, so "due" means the same thing to both.
const draftDue = (nowIso: string): Guard => (q) => q.eq('status', 'Draft').lte('candidacy_start', nowIso);
const nominationsDue = (nowIso: string): Guard => (q) => q.eq('status', 'Candidacy').is('nominations_closed_at', null).lte('candidacy_end', nowIso);
function votingDue(nowIso: string, row: Pick<ClockRow, 'voting_start'>): Guard {
    return (q) => {
        const base = q.eq('status', 'Candidacy').not('nominations_closed_at', 'is', null).lte('candidacy_end', nowIso);
        return row.voting_start == null ? base.is('voting_start', null) : base.lte('voting_start', nowIso);
    };
}
const pollsDue = (nowIso: string): Guard => (q) => q.eq('status', 'Voting').lte('voting_end', nowIso);

/**
 * The earliest instant a person below gov:admin may close the polls by hand: the scheduled close, or, with none,
 * ELECTION_MIN_VOTING_HOURS after voting opened. Null when neither is known (only a government administrator closes it).
 */
export function pollsHeldUntil(row: Pick<ClockRow, 'voting_end' | 'voting_opened_at'>): number | null {
    const end = msOf(row.voting_end);
    if (Number.isFinite(end)) return end;
    const opened = msOf(row.voting_opened_at);
    return Number.isFinite(opened) ? opened + ELECTION_MIN_VOTING_HOURS * 3_600_000 : null;
}

/** The same rule as a CAS guard, so a close judged on time cannot land after the schedule moved under it. */
const pollsHeldGuard = (nowIso: string, row: Pick<ClockRow, 'voting_end'>): Guard => (row.voting_end != null
    ? pollsDue(nowIso)
    : (q) => q.eq('status', 'Voting').is('voting_end', null)
        .lte('voting_opened_at', new Date(Date.parse(nowIso) - ELECTION_MIN_VOTING_HOURS * 3_600_000).toISOString()));
const countClaim = (claim: string | null): Guard => (q) => (claim == null
    ? q.eq('status', 'Counting').is('counting_started_at', null)
    : q.eq('status', 'Counting').eq('counting_started_at', claim));

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** One election's clock row, org-scoped. Null when it is not in this org. */
export async function readClockRow(organizationId: string, electionId: number): Promise<ClockRow | null> {
    if (!organizationId) throw new Error('readClockRow: organizationId is required');
    const { data, error } = await supabase.from('government_elections')
        .select(CLOCK_COLS)
        .eq('id', electionId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the election' });
    return (data as ClockRow | null) ?? null;
}

/** How many candidates are standing (not withdrawn). An exact head count. */
export async function countStandingCandidates(organizationId: string, electionId: number): Promise<number> {
    if (!organizationId) throw new Error('countStandingCandidates: organizationId is required');
    return countExactly("the election's candidates", () => supabase.from('government_election_candidates')
        .select('id', { count: 'exact', head: true })
        .eq('election_id', electionId)
        .eq('organization_id', organizationId)
        .is('withdrawn_at', null));
}

/** Every candidate row of the election (withdrawn ones too — the count voids their ballots). */
async function readCandidates(organizationId: string, electionId: number): Promise<CandidateRow[]> {
    return readExactly<CandidateRow>("the election's candidates", CANDIDATE_CAP,
        () => supabase.from('government_election_candidates')
            .select('id', { count: 'exact', head: true })
            .eq('election_id', electionId)
            .eq('organization_id', organizationId),
        (from, to) => supabase.from('government_election_candidates')
            .select('id, user_id, platform_statement, withdrawn_at')
            .eq('election_id', electionId)
            .eq('organization_id', organizationId)
            .order('id', { ascending: true })
            .range(from, to));
}

/** The user ids of the candidates still standing — the officers' notices leave them out. */
export async function standingCandidateUserIds(organizationId: string, electionId: number): Promise<number[]> {
    if (!organizationId) throw new Error('standingCandidateUserIds: organizationId is required');
    const rows = await readCandidates(organizationId, electionId);
    return rows.filter((c) => !c.withdrawn_at).map((c) => c.user_id);
}

/**
 * Those still standing, and those whose withdrawal was written at or after the polls closed. That
 * withdrawal raced the close (its status read came first), so the count saw them standing and may
 * have made them a winner. Before the close a withdrawal is final. `closedAt` null (no close on
 * record) counts the standing only.
 */
export async function conflictedCandidateUserIds(organizationId: string, electionId: number, closedAt: string | null): Promise<number[]> {
    if (!organizationId) throw new Error('conflictedCandidateUserIds: organizationId is required');
    const rows = await readCandidates(organizationId, electionId);
    // The one rule (lib/governmentReadTime.ts), which the Overview's Certify verb reads too.
    return rows
        .filter((c) => standsInCount(c.withdrawn_at, closedAt))
        .map((c) => c.user_id);
}

/**
 * The electorate as voting opens: the members the vote gate would let cast (`gov:participate`). Null when it cannot
 * be known: a failed read or a saturated answer. With a turnout rule set, null does not open voting.
 */
async function snapshotElectorate(organizationId: string): Promise<number | null> {
    try {
        const { count, saturated } = await usersHoldingPermission(organizationId, 'gov:participate', {
            countOnly: true,
            excludeClients: true,
        });
        if (saturated) {
            log.warn('electorate snapshot saturated', { organizationId });
            return null;
        }
        return count;
    } catch (err) {
        log.warn('electorate snapshot failed', { organizationId, err });
        return null;
    }
}

// ---------------------------------------------------------------------------
// The transitions (shared by the clock and the manual advance)
// ---------------------------------------------------------------------------

/**
 * Draft → Candidacy. The members who may stand are told, a bell row and no push; every other phase change stays
 * record-only.
 */
export async function openCandidacy(ctx: ClockCtx, row: Pick<ClockRow, 'id'>): Promise<boolean> {
    const won = await cas(ctx, row.id, {
        status: 'Candidacy',
        candidacy_opened_at: ctx.nowIso,
        candidacy_opened_by: ctx.actor,
    }, ctx.mode === 'clock' ? draftDue(ctx.nowIso) : (q) => q.eq('status', 'Draft'), 'open candidacy');
    if (won) {
        line(ctx, row.id, 'advanced');
        // A person who opened it is not told of their own act; the clock tells everyone.
        const opener = /^user:([1-9][0-9]*)$/.exec(ctx.actor);
        await noticeCandidacyOpen(ctx.organizationId, row.id, opener ? Number(opener[1]) : null);
    }
    return won;
}

/**
 * The clock closes nominations at candidacy_end. Fewer than min_candidates standing ⇒ the stated
 * halt: flagged `too_few_candidates`, the status unchanged, nothing opened.
 */
export async function closeNominations(ctx: ClockCtx, row: Pick<ClockRow, 'id' | 'min_candidates'>): Promise<'closed' | 'too_few' | 'lost'> {
    const standing = await countStandingCandidates(ctx.organizationId, row.id);
    if (standing < row.min_candidates) {
        return (await flagElection(ctx, row.id, 'too_few_candidates', nominationsDue(ctx.nowIso))) ? 'too_few' : 'lost';
    }
    const won = await cas(ctx, row.id, {
        nominations_closed_at: ctx.nowIso,
        nominations_closed_by: ctx.actor,
    }, ctx.mode === 'clock' ? nominationsDue(ctx.nowIso) : (q) => q.eq('status', 'Candidacy').is('nominations_closed_at', null), 'close nominations');
    if (won) line(ctx, row.id, 'advanced');
    return won ? 'closed' : 'lost';
}

/**
 * Candidacy → Voting, snapshotting the electorate as the ballot opens (the quorum's denominator).
 * With a turnout rule set, an electorate that cannot be counted does NOT open voting: the clock
 * retries, a person is refused. On a win, the members who can vote are told.
 *
 * The manual path closes nominations in the same write when they are still open.
 */
export async function openVoting(ctx: ClockCtx, row: Pick<ClockRow, 'id' | 'voting_start' | 'nominations_closed_at' | 'min_voter_turnout_pct'>): Promise<'opened' | 'electorate_unknown' | 'lost'> {
    const electorate = await snapshotElectorate(ctx.organizationId);
    if (electorate === null && turnoutRule(row) !== null) {
        if (ctx.mode === 'manual') throw new Error('Could not count who can vote. Try again.');
        return 'electorate_unknown';
    }
    // Who opened voting and when: the record says "Voting opened early by X" from these and the
    // stored voting_start, as it does for the other steps.
    const patch: ElectionPatch = { status: 'Voting', eligible_voter_count: electorate, voting_opened_at: ctx.nowIso, voting_opened_by: ctx.actor };
    if (ctx.mode === 'manual' && !row.nominations_closed_at) {
        patch.nominations_closed_at = ctx.nowIso;
        patch.nominations_closed_by = ctx.actor;
    }
    const won = await cas(ctx, row.id, patch,
        ctx.mode === 'clock' ? votingDue(ctx.nowIso, row) : (q) => q.eq('status', 'Candidacy'), 'open voting');
    if (!won) return 'lost';
    line(ctx, row.id, 'advanced');
    await announceVotingOpen(ctx.organizationId, row.id);
    return 'opened';
}

/**
 * Voting → Counting: the polls close and the count is CLAIMED (`counting_started_at`). Returns the
 * claim stamp, or null when another worker (or a person) moved it first.
 */
export async function closePolls(ctx: ClockCtx, row: Pick<ClockRow, 'id' | 'voting_end'>, opts: { held?: boolean } = {}): Promise<string | null> {
    const claim = ctx.nowIso;
    // A person below gov:admin closes only once the window is over (`held`), judged in the write itself.
    const guard: Guard = ctx.mode === 'clock' ? pollsDue(ctx.nowIso)
        : opts.held ? pollsHeldGuard(ctx.nowIso, row) : (q) => q.eq('status', 'Voting');
    const won = await cas(ctx, row.id, {
        status: 'Counting',
        polls_closed_at: ctx.nowIso,
        polls_closed_by: ctx.actor,
        counting_started_at: claim,
    }, guard, 'close the polls');
    if (!won) return null;
    line(ctx, row.id, 'advanced');
    // The vote ended, for everyone who did not cast (the clock's close and a person's alike).
    await resolveVoteEnded(ctx.organizationId, 'election', row.id, 'closed');
    return claim;
}

/** Take over a count whose claim went stale (or, for a person, a flagged one). Returns the new claim. */
export async function reclaimCount(ctx: ClockCtx, row: Pick<ClockRow, 'id' | 'counting_started_at'>): Promise<string | null> {
    const claim = ctx.nowIso;
    const won = await cas(ctx, row.id, { counting_started_at: claim }, countClaim(row.counting_started_at), 'resume the count');
    return won ? claim : null;
}

// ---------------------------------------------------------------------------
// The count (never seats)
// ---------------------------------------------------------------------------

export type CountDecision =
    | { kind: 'flag'; reason: 'electorate_unknown' }
    | {
        kind: 'result';
        status: 'Counted' | 'Void' | 'Runoff';
        outcome: ElectionCountOutcome;
        reason: string | null;
        tally: TallyResult;
        /** Candidate ids the runoff seeds (status Runoff only). */
        runoffSeeds: number[];
    };

export interface CountInput {
    electionType: string;
    minCandidates: number;
    maxWinners: number;
    turnoutPct: number | null;
    thresholdPct: number | null;
    allowRunoff: boolean;
    runoffTopN: number;
    eligibleVoters: number | null;
    voters: number;
    standing: number;
    ballots: readonly ElectionVoteRow[];
    withdrawn: ReadonlySet<number>;
}

function tallyFor(input: CountInput): TallyResult {
    const valid = input.withdrawn.size === 0 ? input.ballots : input.ballots.filter((v) => !input.withdrawn.has(v.candidate_id));
    switch (input.electionType as ElectionType) {
        case ElectionType.Preferential: return tallyPreferentialBallots(input.ballots, input.maxWinners, input.withdrawn);
        case ElectionType.ProportionalRepresentation: return tallyProportional([...valid], input.maxWinners);
        case ElectionType.Approval: return tallyApproval([...valid], input.maxWinners);
        case ElectionType.Plurality: return tallyPlurality([...valid], input.maxWinners);
        default: return tallySimpleMajority([...valid], input.maxWinners);
    }
}

/** The runoff's field: the top N, widened to include every candidate tied at the cut. */
function runoffField(tally: TallyResult, topN: number, mustInclude: readonly number[]): number[] {
    const must = new Set(mustInclude);
    const lastRequired = tally.allResults.reduce((acc, r, i) => (must.has(r.candidateId) ? i : acc), -1);
    return [...new Set([
        ...tally.allResults.slice(0, Math.max(topN || 2, lastRequired + 1)).map((r) => r.candidateId),
        ...mustInclude,
    ])];
}

/**
 * The count's decision, test by test, in the order the count shows its working: enough
 * candidates stood, the quorum, a vote was cast, the threshold, a tie at the cut line. Pure.
 *
 *   - fewer stood than the minimum ⇒ Void `inconclusive`;
 *   - a turnout rule with no electorate on record ⇒ a flag, never a pass.
 *   - below the quorum ⇒ Void `no_quorum`.
 *   - no valid ballot ⇒ Void `no_votes`;
 *   - nobody at the threshold ⇒ a runoff, or Void `inconclusive` with runoffs off;
 *   - a tie at the cut line ⇒ a runoff, or Void `tie`;
 *   - otherwise Counted `elected` — waiting for a named person to certify it.
 */
export function decideCount(input: CountInput): CountDecision {
    const tally = tallyFor(input);
    const done = (status: 'Counted' | 'Void' | 'Runoff', outcome: ElectionCountOutcome, reason: string | null, runoffSeeds: number[] = []): CountDecision =>
        ({ kind: 'result', status, outcome, reason, tally, runoffSeeds });

    if (input.standing < input.minCandidates) {
        return done('Void', 'inconclusive', `${input.standing} candidate${input.standing === 1 ? '' : 's'} stood. The election needs ${input.minCandidates}.`);
    }
    if (input.turnoutPct !== null) {
        if (input.eligibleVoters === null || input.eligibleVoters <= 0) return { kind: 'flag', reason: 'electorate_unknown' };
        const turnout = (input.voters / input.eligibleVoters) * 100;
        if (turnout < input.turnoutPct) {
            return done('Void', 'no_quorum', `Turnout was ${turnout.toFixed(1)}%. The quorum is ${input.turnoutPct}%.`);
        }
    }
    if (tally.allResults.length === 0 || tally.totalVotes === 0) {
        return done('Void', 'no_votes', 'No valid votes were cast.');
    }
    if (!tally.isConclusive || tally.winners.length === 0) {
        return done('Void', 'inconclusive', 'The count could not separate the candidates.');
    }
    if (input.thresholdPct !== null && !tally.winners.some((w) => w.percentage >= (input.thresholdPct ?? 0))) {
        return input.allowRunoff
            ? done('Runoff', 'runoff', `No candidate reached ${input.thresholdPct}% of the vote. A runoff was called.`, runoffField(tally, input.runoffTopN, []))
            : done('Void', 'inconclusive', `No candidate reached ${input.thresholdPct}% of the vote.`);
    }
    // Proportional resolves its own exclusions (D'Hondt quotients) and reports the tie itself;
    // the count-based tallies expose the whole field, so the cut line is read here.
    const seatTie = input.electionType === ElectionType.ProportionalRepresentation
        ? tally.seatTie ?? null
        : (tally.seatTie ?? findSeatTie(tally.allResults, input.maxWinners));
    if (seatTie && seatTie.length > 1) {
        return input.allowRunoff
            ? done('Runoff', 'runoff', `${seatTie.length} candidates tied for the last seat. A runoff was called.`, runoffField(tally, input.runoffTopN, seatTie))
            : done('Void', 'tie', `${seatTie.length} candidates tied for the last seat.`);
    }
    return done('Counted', 'elected', null);
}

export interface CountResult {
    status: 'Counted' | 'Void' | 'Runoff' | 'Counting';
    outcome: ElectionCountOutcome | null;
    flag?: ElectionFlagReason;
    runoffElectionId?: number;
}

/**
 * Count a claimed election. Returns what landed, or null when the claim is no longer this caller's
 * (another worker took it over, or the election moved). Throws when a read fails — the caller keeps
 * the claim (the clock resumes it after COUNT_RESUME_SECONDS) and flags `count_failed` once the
 * failure has outlived GOV_FLAG_GRACE_SECONDS.
 *
 * NEVER SEATS: it writes the election row, the candidates' counts and (for a runoff) the runoff's
 * own rows. Winners are marked; certification (elections.ts) is the only thing that seats them.
 */
export async function countElection(ctx: ClockCtx, electionId: number, claim: string): Promise<CountResult | null> {
    const org = ctx.organizationId;
    if (!org) throw new Error('countElection: organizationId is required');
    const row = await readClockRow(org, electionId);
    if (!row || row.status !== 'Counting' || !sameInstant(row.counting_started_at, claim)) return null;

    const candidates = await readCandidates(org, electionId);
    const ballots = await readExactly<ElectionVoteRow & { id: string }>("the election's ballots", BALLOT_ROW_CAP,
        () => supabase.from('government_election_votes')
            .select('id', { count: 'exact', head: true })
            .eq('election_id', electionId)
            .eq('organization_id', org),
        (from, to) => supabase.from('government_election_votes')
            .select('id, voter_hash, candidate_id, rank_order')
            .eq('election_id', electionId)
            .eq('organization_id', org)
            .order('voter_hash', { ascending: true })
            .order('rank_order', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to));
    // Turnout counts the REGISTRY (who voted), never the ballots — an approval ballot is several rows.
    const voters = await countExactly("the election's voters", () => supabase.from('government_election_voter_registry')
        .select('id', { count: 'exact', head: true })
        .eq('election_id', electionId)
        .eq('organization_id', org));

    const known = new Set(candidates.map((c) => c.id));
    if (ballots.some((b) => !known.has(b.candidate_id))) {
        // A ballot naming a candidate outside this election's rows (castElectionVote refuses one,
        // so this is corruption). Counting around it would be a silent correction.
        throw new Error('countElection: a ballot names a candidate this election does not have');
    }

    const decision = decideCount({
        electionType: row.election_type,
        minCandidates: row.min_candidates,
        maxWinners: row.max_winners,
        turnoutPct: turnoutRule(row),
        thresholdPct: thresholdRule(row),
        allowRunoff: row.allow_runoff,
        runoffTopN: row.runoff_top_n,
        eligibleVoters: row.eligible_voter_count,
        voters,
        standing: candidates.filter((c) => !c.withdrawn_at).length,
        ballots,
        withdrawn: new Set(candidates.filter((c) => c.withdrawn_at).map((c) => c.id)),
    });

    if (decision.kind === 'flag') {
        const flagged = await flagElection(ctx, electionId, decision.reason, countClaim(claim));
        return flagged ? { status: 'Counting', outcome: null, flag: decision.reason } : null;
    }

    // The runoff exists before anything claims it does (the unique index on parent_election_id
    // makes a second creation — a taken-over worker, a replayed tick — find the first).
    const runoffElectionId = decision.status === 'Runoff'
        ? await ensureRunoff(ctx, row, candidates, decision.runoffSeeds)
        : undefined;

    // The working, on the candidates: every count shows its numbers, whatever it decided.
    const winnerIds = new Set(decision.status === 'Counted' ? decision.tally.winners.map((w) => w.candidateId) : []);
    for (const r of decision.tally.allResults) {
        const { error } = await supabase.from('government_election_candidates')
            .update({ vote_count: r.voteCount, vote_percentage: round2(r.percentage), is_winner: winnerIds.has(r.candidateId) })
            .eq('id', r.candidateId)
            .eq('election_id', electionId)
            .eq('organization_id', org);
        handleSupabaseError({ error, message: 'Failed to record the count' });
    }

    // Land it — only while the claim is still ours.
    const { data: landed, error } = await electionUpdate({
        status: decision.status,
        count_outcome: decision.outcome,
        counted_at: ctx.nowIso,
        total_votes_cast: voters,
        conclusion_reason: decision.reason,
        concluded_at: decision.status === 'Counted' ? null : ctx.nowIso,
        updated_at: ctx.nowIso,
    })
        .eq('id', electionId)
        .eq('organization_id', org)
        .eq('status', 'Counting')
        .eq('counting_started_at', claim)
        .select('id')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to record the count' });
    if (!landed) return null;

    line(ctx, electionId, decision.status === 'Counted' ? 'counted' : decision.status === 'Runoff' ? 'runoff' : 'voided');
    if (decision.status === 'Void') await announceCountVoid(org, electionId);
    return { status: decision.status, outcome: decision.outcome, runoffElectionId };
}

/** Added to the parent's title, which is cut to leave room: the title stays one the server and 075's CHECK take, so a count lands. */
const RUNOFF_SUFFIX = ' · Runoff';

/**
 * The runoff: ONE child per parent (uq on parent_election_id), created in Draft with its field
 * seeded and flagged `runoff_unscheduled` — the clock never invents a schedule, so an officer
 * sets one or advances it by hand. Nobody may declare into it (declareCandidacy). Idempotent:
 * a second call finds the first child and seeds only who is missing.
 */
async function ensureRunoff(ctx: ClockCtx, parent: ClockRow, candidates: readonly CandidateRow[], seeds: readonly number[]): Promise<number> {
    const org = ctx.organizationId;
    const { data: created, error } = await supabase.from('government_elections')
        .insert({
            organization_id: org,
            position_id: parent.position_id,
            title: `${[...parent.title.trim()].slice(0, GOV_TEXT_MAX.title - RUNOFF_SUFFIX.length).join('')}${RUNOFF_SUFFIX}`,
            description: 'Runoff election following inconclusive results.',
            election_type: parent.election_type,
            status: 'Draft',
            min_candidates: 2,
            max_winners: parent.max_winners,
            allow_runoff: false,
            runoff_top_n: 2,
            parent_election_id: parent.id,
            is_by_election: parent.is_by_election,
            remaining_term_days: parent.remaining_term_days,
            created_by_id: parent.created_by_id,
            flag_reason: 'runoff_unscheduled',
            flagged_at: ctx.nowIso,
        })
        .select('id')
        .maybeSingle();
    if (error && error.code !== '23505') handleSupabaseError({ error, message: 'Failed to create the runoff' });
    let childId: number;
    if (created) {
        childId = created.id;
    } else {
        const { data: existing, error: readErr } = await supabase.from('government_elections')
            .select('id')
            .eq('parent_election_id', parent.id)
            .eq('organization_id', org)
            .maybeSingle();
        handleSupabaseError({ error: readErr, message: 'Failed to read the runoff' });
        if (!existing) throw new Error('countElection: the runoff could not be created');
        childId = existing.id;
    }

    const byId = new Map(candidates.map((c) => [c.id, c]));
    // Read exactly, as the parent's candidates are (one `.limit(2000)` was answered with 1,000 rows).
    const seeded = await readExactly<{ user_id: number }>("the runoff's candidates", CANDIDATE_CAP,
        () => supabase.from('government_election_candidates')
            .select('id', { count: 'exact', head: true })
            .eq('election_id', childId)
            .eq('organization_id', org),
        (from, to) => supabase.from('government_election_candidates')
            .select('user_id')
            .eq('election_id', childId)
            .eq('organization_id', org)
            .order('id', { ascending: true })
            .range(from, to));
    const already = new Set(seeded.map((c) => c.user_id));
    for (const candidateId of seeds) {
        const c = byId.get(candidateId);
        // A candidate who stood down is not re-entered by the runoff.
        if (!c || c.withdrawn_at || already.has(c.user_id)) continue;
        const { error: insErr } = await supabase.from('government_election_candidates').insert({
            organization_id: org,
            election_id: childId,
            user_id: c.user_id,
            platform_statement: c.platform_statement,
        });
        // UNIQUE (election_id, user_id): another worker seeded this one first.
        if (insErr && insErr.code !== '23505') handleSupabaseError({ error: insErr, message: 'Failed to seed the runoff' });
        already.add(c.user_id);
    }
    return childId;
}

// ---------------------------------------------------------------------------
// Notices (all through notify(); generic bodies — no names, titles, reasons or figures)
// ---------------------------------------------------------------------------

/**
 * Voting opened on something the member can vote in. Owed work, one action row per voter, resolved by their cast or by
 * the end of the vote (./notices.ts).
 */
export async function announceVotingOpen(organizationId: string, electionId: number): Promise<void> {
    await noticeElectionVotingOpen(organizationId, electionId);
}

/** The count found no result (Void): the electoral officers are told, nobody else. */
async function announceCountVoid(organizationId: string, electionId: number): Promise<void> {
    await noticeCountVoid(organizationId, electionId);
}

/** A result was certified: announced once, to everyone who can see Government. */
export async function announceCertified(organizationId: string, electionId: number): Promise<void> {
    await noticeCertified(organizationId, electionId);
}

type TellKind = 'flag' | 'certify';

/**
 * Notices nobody could receive, or whose delivery failed, by `org:election:kind`: tried again only on
 * the hourly boundary, so the log says `told_nobody` or `failed` once an hour, not every five minutes.
 * Per process and best-effort — it only spares the log; the told stamp stays NULL, so nothing is lost
 * by forgetting it.
 */
const toldNobody = new Map<string, number>();
const TOLD_NOBODY_MAX = 10_000;

export type TellOutcome = 'told' | 'nobody' | 'lost' | 'failed';

/**
 * Deliver one owed notice under its claim. The flag's is `election_flag` (push off); the count's is
 * `election_certify` (push on). Both go to the electoral officers minus the candidates still
 * standing (a candidate may not certify, and is not asked to).
 *
 * After the rows are written the election is read again: if a person cleared the flag (or
 * certified / voided the count) between the claim and the write, their resolve ran before these
 * rows existed, so they are resolved here — an open action nobody can clear is a permanent badge.
 */
async function tellOne(ctx: ClockCtx, electionId: number, kind: TellKind, flagReason: string | null, pollsClosedAt: string | null): Promise<TellOutcome> {
    const org = ctx.organizationId;
    const column = kind === 'flag' ? 'flag_told_at' : 'certify_told_at';
    if (kind === 'flag' && !flagReason) return 'lost';
    let claimQ = electionUpdate(kind === 'flag' ? { flag_told_at: ctx.nowIso } : { certify_told_at: ctx.nowIso })
        .eq('id', electionId)
        .eq('organization_id', org)
        .is(column, null);
    claimQ = kind === 'flag' ? claimQ.eq('flag_reason', flagReason ?? '') : claimQ.eq('status', 'Counted');
    const { data: claimed, error: claimErr } = await claimQ.select('id').maybeSingle();
    handleSupabaseError({ error: claimErr, message: 'Failed to claim the notice' });
    if (!claimed) return 'lost';

    const unclaim = async () => {
        const { error } = await electionUpdate(kind === 'flag' ? { flag_told_at: null } : { certify_told_at: null })
            .eq('id', electionId)
            .eq('organization_id', org)
            .eq(column, ctx.nowIso);
        if (error) log.warn('un-claim failed', { organizationId: org, electionId, kind, code: error.code });
    };

    const key = `${org}:${electionId}:${kind}`;
    try {
        const exclude = await conflictedCandidateUserIds(org, electionId, pollsClosedAt);
        const { recipientIds } = await notify(kind === 'flag'
            ? {
                organizationId: org,
                to: { permission: 'gov:electoral_officer' },
                kind: 'action',
                category: 'work',
                source: 'government',
                sourceId: sourceIdOf(electionId),
                type: 'election_flag',
                title: 'An election needs an electoral officer',
                body: 'Open it to see what stopped it.',
                link: electionLink(electionId),
                push: false,
                excludeUserIds: exclude,
            }
            : {
                organizationId: org,
                to: { permission: 'gov:electoral_officer' },
                kind: 'action',
                category: 'work',
                source: 'government',
                sourceId: sourceIdOf(electionId),
                type: 'election_certify',
                title: 'A count is ready to certify',
                body: 'Certify it, or void it with a reason.',
                link: electionLink(electionId),
                excludeUserIds: exclude,
            });
        if (recipientIds.length === 0) {
            await unclaim();
            if (toldNobody.size >= TOLD_NOBODY_MAX) toldNobody.clear();
            toldNobody.set(key, Date.parse(ctx.nowIso));
            line(ctx, electionId, 'told_nobody');
            return 'nobody';
        }
        toldNobody.delete(key);
        line(ctx, electionId, 'told', recipientIds.length);
    } catch (err) {
        await unclaim();
        // Held to the hourly retry as a notice nobody could receive is (tellDue).
        if (toldNobody.size >= TOLD_NOBODY_MAX) toldNobody.clear();
        toldNobody.set(key, Date.parse(ctx.nowIso));
        log.warn('election notice failed', { organizationId: org, electionId, kind, err });
        line(ctx, electionId, 'failed');
        return 'failed';
    }

    // The re-read that closes the claim-then-clear race.
    const after = await readClockRow(org, electionId);
    const stillOwed = kind === 'flag'
        ? !!after && after.flag_reason === flagReason
        : !!after && after.status === 'Counted';
    if (!stillOwed) {
        await resolveNotifications({
            organizationId: org,
            source: 'government',
            sourceId: sourceIdOf(electionId),
            resolvedBy: { by: 'system', reason: 'completed' },
            scope: 'group',
            types: [kind === 'flag' ? 'election_flag' : 'election_certify'],
        }).catch((err: unknown) => log.warn('late resolve failed', { organizationId: org, electionId, err }));
    }
    return 'told';
}

/** Is a notice worth trying on this tick? Fresh, just re-watched, or the hourly retry. */
function tellDue(key: string, stampIso: string | null, t: Pick<GovTick, 'nowIso' | 'watchingSince'>): boolean {
    if (!toldNobody.has(key)) return true;
    const now = Date.parse(t.nowIso);
    if (Number.isFinite(msOf(stampIso)) && now - msOf(stampIso) < TELL_FRESH_MS) return true;
    if (now - msOf(t.watchingSince) < TELL_FRESH_MS) return true;
    return new Date(now).getUTCMinutes() < 5;
}

/**
 * Tell whatever one election still owes, now (the manual advance calls this after it moves an
 * election): its count is ready, it is flagged, or — for a Runoff parent — its runoff is waiting
 * for a schedule. The clock's own tell step does the same for every election each tick.
 */
export async function tellOwedForElection(organizationId: string, electionId: number, nowIso: string, actor: string): Promise<void> {
    if (!organizationId) throw new Error('tellOwedForElection: organizationId is required');
    const ctx: ClockCtx = { organizationId, nowIso, actor, mode: 'manual' };
    const row = await readClockRow(organizationId, electionId);
    if (!row) return;
    if (row.status === 'Counted' && !row.certify_told_at) await tellOne(ctx, row.id, 'certify', null, row.polls_closed_at);
    if (row.flag_reason && !row.flag_told_at) await tellOne(ctx, row.id, 'flag', row.flag_reason, row.polls_closed_at);
    if (row.status === 'Runoff') {
        const { data: child, error } = await supabase.from('government_elections')
            .select('id, flag_reason, flag_told_at, polls_closed_at')
            .eq('parent_election_id', row.id)
            .eq('organization_id', organizationId)
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to read the runoff' });
        if (child && child.flag_reason && !child.flag_told_at) await tellOne(ctx, child.id, 'flag', child.flag_reason, child.polls_closed_at);
    }
}

// ---------------------------------------------------------------------------
// The tick (lib/db/sweeps/** calls it once per eligible org, job government_windows)
// ---------------------------------------------------------------------------

export interface TickState {
    budget: number;
    changed: boolean;
    deferred: boolean;
}

/** A due time before the watch began came due unwatched: flag it, never move it. */
function missed(dueIso: string | null, t: Pick<GovTick, 'watchingSince'>): boolean {
    const due = msOf(dueIso);
    const since = msOf(t.watchingSince);
    return Number.isFinite(due) && Number.isFinite(since) && due < since;
}

/** Past the soft deadline: start nothing new. */
function outOfTime(t: Pick<GovTick, 'deadlineMs'>, st: TickState): boolean {
    if (Date.now() > t.deadlineMs) st.deferred = true;
    return st.deferred;
}

/** One record's work, isolated: its failure is logged and the next record still runs. */
async function perRecord(ctx: ClockCtx, electionId: number, work: () => Promise<void>): Promise<void> {
    try {
        await work();
    } catch (err) {
        log.warn('election clock: record failed', { organizationId: ctx.organizationId, electionId, err });
        line(ctx, electionId, 'failed');
    }
}

/** The seven scans of one org's election tick, in the order they run. */
export type ElectionDueStep = 'openCandidacy' | 'closeNominations' | 'openVoting' | 'closePolls' | 'resumeCounts' | 'tellFlags' | 'tellCounts';

/**
 * What each scan reads, at the tick's instant: ONE definition, put on the scan as filters and on the tick's probe as one
 * member of its `or` (./dueProbe.ts), so the probe answers "idle" only when every scan would read nothing.
 */
export const ELECTION_STEP_DUE: Readonly<Record<ElectionDueStep, (nowIso: string) => DuePredicate>> = {
    openCandidacy: (nowIso) => [
        { col: 'status', op: 'eq', val: 'Draft' }, { col: 'flag_reason', op: 'is_null' },
        { col: 'candidacy_start', op: 'not_null' }, { col: 'candidacy_start', op: 'lte', val: nowIso },
    ],
    closeNominations: (nowIso) => [
        { col: 'status', op: 'eq', val: 'Candidacy' }, { col: 'flag_reason', op: 'is_null' }, { col: 'nominations_closed_at', op: 'is_null' },
        { col: 'candidacy_end', op: 'not_null' }, { col: 'candidacy_end', op: 'lte', val: nowIso },
    ],
    // votingOpensAt's rule in SQL: GREATEST(candidacy_end, voting_start) has come (no voting_start: candidacy_end alone).
    openVoting: (nowIso) => [
        { col: 'status', op: 'eq', val: 'Candidacy' }, { col: 'flag_reason', op: 'is_null' }, { col: 'nominations_closed_at', op: 'not_null' },
        { col: 'candidacy_end', op: 'not_null' }, { col: 'candidacy_end', op: 'lte', val: nowIso },
        { op: 'any', of: [{ col: 'voting_start', op: 'is_null' }, { col: 'voting_start', op: 'lte', val: nowIso }] },
    ],
    closePolls: (nowIso) => [
        { col: 'status', op: 'eq', val: 'Voting' }, { col: 'flag_reason', op: 'is_null' },
        { col: 'voting_end', op: 'not_null' }, { col: 'voting_end', op: 'lte', val: nowIso },
    ],
    resumeCounts: (nowIso) => [
        { col: 'status', op: 'eq', val: 'Counting' }, { col: 'flag_reason', op: 'is_null' },
        { col: 'counting_started_at', op: 'lte', val: new Date(Date.parse(nowIso) - COUNT_RESUME_SECONDS * 1000).toISOString() },
    ],
    tellFlags: () => [{ col: 'flag_reason', op: 'not_null' }, { col: 'flag_told_at', op: 'is_null' }],
    tellCounts: () => [{ col: 'status', op: 'eq', val: 'Counted' }, { col: 'certify_told_at', op: 'is_null' }],
};

/** Every scan's predicate at this instant: the tick's probe asks for any row matching one of them. */
export const electionDuePredicates = (nowIso: string): DuePredicate[] =>
    (Object.keys(ELECTION_STEP_DUE) as ElectionDueStep[]).map((step) => ELECTION_STEP_DUE[step](nowIso));

/** The slice's one question: its probe and the tick's gov_clock_due check (lib/db/sweeps/governmentJobs.ts) are this. */
export const ELECTION_DUE_CHECK = (nowIso: string): DueCheck => ({ table: 'government_elections', predicates: electionDuePredicates(nowIso) });

/** One step's scan: this org's elections matching the step's due predicate, at most `cap` of them (the caller orders it). */
const scanFrom = (ctx: ClockCtx, step: ElectionDueStep, cap: number) => applyDue(
    supabase.from('government_elections').select(CLOCK_COLS).eq('organization_id', ctx.organizationId).limit(cap),
    ELECTION_STEP_DUE[step](ctx.nowIso),
);

/** Scan one step's due rows, oldest due first, at most the remaining budget. */
async function scan(build: () => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>, what: string): Promise<ClockRow[]> {
    const { data, error } = await build();
    handleSupabaseError({ error, message: `Failed to scan ${what}` });
    return (Array.isArray(data) ? data : []) as ClockRow[];
}

/**
 * After the polls close (or a stale claim is taken over): count, and keep a failure contained. A
 * failure keeps the claim — the next pick-up is COUNT_RESUME_SECONDS later — and becomes the
 * `count_failed` flag once it has outlived GOV_FLAG_GRACE_SECONDS since the polls closed.
 */
export async function countAndContain(ctx: ClockCtx, electionId: number, claim: string, pollsClosedAt: string | null, st?: TickState): Promise<CountResult | null> {
    try {
        const res = await countElection(ctx, electionId, claim);
        if (res && st) st.changed = true;
        return res;
    } catch (err) {
        log.warn('election count failed', { organizationId: ctx.organizationId, electionId, err });
        line(ctx, electionId, 'failed');
        const closed = msOf(pollsClosedAt);
        const overdue = !Number.isFinite(closed) || Date.parse(ctx.nowIso) - closed >= GOV_FLAG_GRACE_SECONDS * 1000;
        if (overdue && await flagElection(ctx, electionId, 'count_failed', countClaim(claim)) && st) st.changed = true;
        return null;
    }
}

async function stepOpenCandidacy(t: GovTick, ctx: ClockCtx, st: TickState): Promise<void> {
    const rows = await scan(() => scanFrom(ctx, 'openCandidacy', st.budget)
        .order('candidacy_start', { ascending: true })
        .order('id', { ascending: true }), 'elections due to open candidacy');
    for (const row of rows) {
        if (outOfTime(t, st)) return;
        st.budget--;
        await perRecord(ctx, row.id, async () => {
            if (missed(candidacyOpensAt(row), t)) {
                if (await flagElection(ctx, row.id, 'missed', draftDue(ctx.nowIso))) st.changed = true;
                return;
            }
            if (await openCandidacy(ctx, row)) st.changed = true;
        });
    }
}

async function stepCloseNominations(t: GovTick, ctx: ClockCtx, st: TickState): Promise<void> {
    const rows = await scan(() => scanFrom(ctx, 'closeNominations', st.budget)
        .order('candidacy_end', { ascending: true })
        .order('id', { ascending: true }), 'elections due to close nominations');
    for (const row of rows) {
        if (outOfTime(t, st)) return;
        st.budget--;
        await perRecord(ctx, row.id, async () => {
            if (missed(nominationsCloseAt(row), t)) {
                if (await flagElection(ctx, row.id, 'missed', nominationsDue(ctx.nowIso))) st.changed = true;
                return;
            }
            if ((await closeNominations(ctx, row)) !== 'lost') st.changed = true;
        });
    }
}

async function stepOpenVoting(t: GovTick, ctx: ClockCtx, st: TickState): Promise<void> {
    // Only the due ones (GREATEST(candidacy_end, voting_start) has come, in SQL), so an election parked with nominations
    // closed and voting still ahead is never read, and never keeps the tick's probe true.
    const rows = await scan(() => scanFrom(ctx, 'openVoting', st.budget)
        .order('voting_start', { ascending: true, nullsFirst: true })
        .order('id', { ascending: true }), 'elections due to open voting');
    const now = Date.parse(ctx.nowIso);
    for (const row of rows) {
        const due = votingOpensAt(row);
        if (!(msOf(due) <= now)) continue;
        if (outOfTime(t, st)) return;
        st.budget--;
        await perRecord(ctx, row.id, async () => {
            if (missed(due, t)) {
                if (await flagElection(ctx, row.id, 'missed', votingDue(ctx.nowIso, row))) st.changed = true;
                return;
            }
            const res = await openVoting(ctx, row);
            if (res === 'opened') {
                st.changed = true;
            } else if (res === 'electorate_unknown') {
                line(ctx, row.id, 'failed');
                if (now - msOf(due) >= GOV_FLAG_GRACE_SECONDS * 1000
                    && await flagElection(ctx, row.id, 'electorate_unknown', votingDue(ctx.nowIso, row))) st.changed = true;
            }
        });
    }
}

async function stepClosePolls(t: GovTick, ctx: ClockCtx, st: TickState): Promise<void> {
    const rows = await scan(() => scanFrom(ctx, 'closePolls', st.budget)
        .order('voting_end', { ascending: true })
        .order('id', { ascending: true }), 'elections due to close the polls');
    for (const row of rows) {
        if (outOfTime(t, st)) return;
        st.budget--;
        await perRecord(ctx, row.id, async () => {
            if (missed(pollsCloseAt(row), t)) {
                if (await flagElection(ctx, row.id, 'missed', pollsDue(ctx.nowIso))) {
                    st.changed = true;
                    // Its polls' close time passed unwatched: no ballot is taken now (the window is the trigger's), so the
                    // owed votes end as expired. A person who extends the window brings the computed rail item back.
                    await resolveVoteEnded(ctx.organizationId, 'election', row.id, 'expired');
                }
                return;
            }
            const claim = await closePolls(ctx, row);
            if (!claim) return;
            st.changed = true;
            await countAndContain(ctx, row.id, claim, ctx.nowIso, st);
        });
    }
}

async function stepResumeCounts(t: GovTick, ctx: ClockCtx, st: TickState): Promise<void> {
    const rows = await scan(() => scanFrom(ctx, 'resumeCounts', st.budget)
        .order('counting_started_at', { ascending: true })
        .order('id', { ascending: true }), 'counts to resume');
    for (const row of rows) {
        if (outOfTime(t, st)) return;
        st.budget--;
        await perRecord(ctx, row.id, async () => {
            if (missed(countResumesAt(row), t)) {
                if (await flagElection(ctx, row.id, 'missed', countClaim(row.counting_started_at))) st.changed = true;
                return;
            }
            const claim = await reclaimCount(ctx, row);
            if (!claim) return;
            await countAndContain(ctx, row.id, claim, row.polls_closed_at, st);
        });
    }
}

async function stepTell(t: GovTick, ctx: ClockCtx, st: TickState): Promise<void> {
    const flagged = await scan(() => scanFrom(ctx, 'tellFlags', TELL_CAP)
        .order('flagged_at', { ascending: true })
        .order('id', { ascending: true }), 'flags to tell');
    for (const row of flagged) {
        if (outOfTime(t, st)) return;
        if (!tellDue(`${ctx.organizationId}:${row.id}:flag`, row.flagged_at, t)) continue;
        await perRecord(ctx, row.id, async () => { await tellOne(ctx, row.id, 'flag', row.flag_reason, row.polls_closed_at); });
    }
    const counted = await scan(() => scanFrom(ctx, 'tellCounts', TELL_CAP)
        .order('counted_at', { ascending: true })
        .order('id', { ascending: true }), 'counts to tell');
    for (const row of counted) {
        if (outOfTime(t, st)) return;
        if (!tellDue(`${ctx.organizationId}:${row.id}:certify`, row.counted_at, t)) continue;
        await perRecord(ctx, row.id, async () => { await tellOne(ctx, row.id, 'certify', null, row.polls_closed_at); });
    }
}

/**
 * One org's election work for one `government_windows` tick. The runner (lib/db/sweeps/**) has
 * already decided the org is eligible, touched its watch row and will broadcast once when
 * `changed`; this does none of the three. At most TICK_RECORD_CAP records are started, in due
 * order, and nothing new is started past `t.deadlineMs` — the rest waits for the next tick.
 */
export async function tickElections(t: GovTick): Promise<GovTickResult> {
    if (!t.organizationId) throw new Error('tickElections: organizationId is required');
    if (!Number.isFinite(Date.parse(t.nowIso)) || !Number.isFinite(Date.parse(t.watchingSince))) {
        throw new Error('tickElections: a tick needs its instants');
    }
    // One question first: is any election of this org due for any step? The tick's verdict answers it when the runner
    // holds one, else one probe. Only a clear "no" skips the scans; a probe that could not tell runs them as before. A step
    // can only make work for a later one by acting on a due row, so "no" at the start holds for the whole tick.
    if (await askDue(t, ELECTION_DUE_CHECK(t.nowIso)) === 'idle') return { changed: false };
    const ctx: ClockCtx = { organizationId: t.organizationId, nowIso: t.nowIso, actor: GOV_CLOCK_ACTOR, mode: 'clock', log: t.log };
    const st: TickState = { budget: TICK_RECORD_CAP, changed: false, deferred: false };
    // Lifecycle order: an election whose windows are all due moves as far as they allow in one tick.
    const steps: Array<[string, (t: GovTick, ctx: ClockCtx, st: TickState) => Promise<void>]> = [
        ['open candidacy', stepOpenCandidacy],
        ['close nominations', stepCloseNominations],
        ['open voting', stepOpenVoting],
        ['close the polls', stepClosePolls],
        ['resume counts', stepResumeCounts],
        ['tell', stepTell],
    ];
    for (const [name, step] of steps) {
        if (st.deferred || (st.budget <= 0 && name !== 'tell')) continue;
        try {
            await step(t, ctx, st);
        } catch (err) {
            // A step's scan failed: nothing in it moved. The next step still runs.
            log.warn('election clock: step failed', { organizationId: t.organizationId, step: name, err });
            line(ctx, null, 'failed');
        }
    }
    if (st.deferred) line(ctx, null, 'deferred');
    return { changed: st.changed };
}
