
import { supabase, handleSupabaseError, safeFetch } from '../common.js';
import { SecurityDenial, RenderableDenial, refusedDenial } from '../../errors.js';
import { RECORD_GONE_WORDS } from '../recordGone.js';
import { ElectionType, ElectionStatus, GovernmentElection, GovernmentElectionCandidate } from '../../../types.js';
import {
    log,
    USER_HYDRATE,
    broadcastGovernmentUpdate,
    toGovernmentElection,
    toGovernmentElectionCandidate,
    computeVoterHash,
    isApexPosition,
    NOT_ELECTABLE_WORDS,
    assertElectorateMayFill,
    assertMaySeatWithGrants,
    unseatableWinners,
    readLiveSeats,
    termEndsAtFor,
    liveSeatFilter,
    APEX_POSITION_COLS,
    seatRuleDenial,
    throwIfSeatRule,
    fanOutSeatChanges,
    type GovActor,
} from './internal.js';
import { assertMayCallElection } from './seatAuthority.js';
import {
    readClockRow,
    openCandidacy,
    closeNominations,
    openVoting,
    closePolls,
    reclaimCount,
    countAndContain,
    tellOwedForElection,
    conflictedCandidateUserIds,
    countStandingCandidates,
    votingOpensAt,
    pollsHeldUntil,
    sameInstant,
    type ClockCtx,
} from './electionClock.js';
import { readExactly } from '../exactReads.js';
import { resolveOwnVote, resolveVoteEnded, releaseBillVotesOf } from './notices.js';
import { releaseBenchSeatsOf } from './justice/bench.js';
import { resolveNotifications } from '../notifications.js';
import { formatResolvedBy, type ResolvedBy } from '../../notificationSpine.js';
import { COUNT_RESUME_SECONDS, ELECTION_MIN_VOTING_HOURS, GOV_REASON_MAX } from '../../governmentClock.js';
import { assertGovText } from './textLimits.js';
import { permissionSatisfied } from '../../permissionImplications.js';

// Explicit column lists (no wildcard selects). Base lists match the columns the
// mappers / state-machine read.
const ELECTION_COLS = 'id, organization_id, position_id, title, description, election_type, status, candidacy_start, candidacy_end, voting_start, voting_end, min_candidates, max_winners, min_voter_turnout_pct, min_vote_threshold_pct, allow_runoff, runoff_top_n, parent_election_id, is_by_election, remaining_term_days, created_by_id, concluded_at, conclusion_reason, certified_by_id, certified_at, eligible_voter_count, total_votes_cast, candidacy_opened_at, candidacy_opened_by, nominations_closed_at, nominations_closed_by, voting_opened_at, voting_opened_by, polls_closed_at, polls_closed_by, counted_at, count_outcome, ended_by, flag_reason, flagged_at, created_at, updated_at';
const ELECTION_CANDIDATE_COLS = 'id, organization_id, election_id, user_id, platform_statement, declared_at, withdrawn_at, is_winner, vote_count, vote_percentage';
const GOV_POSITION_COLS = 'id, organization_id, branch_id, name, description, fill_method, term_length_days, max_holders, icon, sort_order, permissions_granted, can_propose_legislation, can_vote_legislation, can_veto_legislation, can_call_elections, created_at, can_issue_orders';

// Election creation input. Mirrors the ElectionData RPC payload in
// api/actions/government.ts (plus the server-injected userId); lib/db cannot
// import from the action layer.
interface ElectionInput {
    title?: string;
    positionId?: number;
    description?: string;
    electionType?: string;
    candidacyStart?: string;
    candidacyEnd?: string;
    votingStart?: string;
    votingEnd?: string;
    minCandidates?: number;
    maxWinners?: number;
    minVoterTurnoutPct?: number;
    minVoteThresholdPct?: number;
    allowRunoff?: boolean;
    runoffTopN?: number;
    isByElection?: boolean;
    remainingTermDays?: number;
    userId?: number;
}

/** An election's subject on the notification spine (older rows keep bare ids). */
const electionSourceId = (electionId: number): string => `election:${electionId}`;

/** A person's act, as the actor text the election's record keeps. */
const personActor = (userId: number): string => formatResolvedBy({ by: 'user', userId });

/**
 * The officers' owed work on an election (the clock's flag, the certify ask). A voter's owed vote is NOT here: it ends only
 * through ./notices.ts (resolveOwnVote, resolveVoteEnded), whose signal never names who had voted.
 */
const ELECTION_OFFICER_TYPES = ['election_flag', 'election_certify'] as const;

/**
 * Clear the officers' owed work a person's act settled. Awaited so the badge is right when the response
 * lands; a resolve failure never fails the act — the election already moved.
 */
async function resolveElectionWork(organizationId: string, electionId: number, resolvedBy: ResolvedBy, types: readonly string[] = ELECTION_OFFICER_TYPES): Promise<void> {
    await resolveNotifications({
        organizationId,
        source: 'government',
        sourceId: electionSourceId(electionId),
        resolvedBy,
        scope: 'group',
        types,
    }).catch((err: unknown) => log.warn('election resolve failed', { organizationId, electionId, err }));
}

/** One election, flat (the handler's return value; the dashboard refetches the full state). */
async function readElection(organizationId: string, electionId: number): Promise<GovernmentElection | null> {
    const { data, error } = await supabase.from('government_elections')
        .select(ELECTION_COLS)
        .eq('id', electionId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to read the election' });
    return data ? toGovernmentElection(data as unknown as Parameters<typeof toGovernmentElection>[0]) : null;
}

/** The by-id in-org assert: a miss is a cross-org probe, audited like every other. */
function electionNotFound(organizationId: string, electionId: number): SecurityDenial {
    return new SecurityDenial('Election not found', {
        auditEvent: 'authz.cross_org.denied',
        fields: { organizationId, electionId },
    });
}

/** A reason a person gives (cancel, void): required, trimmed, at most GOV_REASON_MAX characters. */
function requireReason(reason: unknown): string {
    const text = typeof reason === 'string' ? reason.trim() : '';
    if (!text) throw new Error('Give a reason.');
    if (text.length > GOV_REASON_MAX) throw new Error(`Keep the reason to ${GOV_REASON_MAX} characters.`);
    return text;
}

// ---------------------------------------------------------------------------
// Election State (included in government subset)
// ---------------------------------------------------------------------------

/** Statuses whose poll has opened: the viewer's "have I voted" is answered for these. */
const POLL_OPENED: ReadonlySet<string> = new Set([
    ElectionStatus.Voting, ElectionStatus.Counting, ElectionStatus.Counted,
    ElectionStatus.Concluded, ElectionStatus.Void, ElectionStatus.Runoff,
]);

/** Running totals stay hidden until the count has landed. */
const COUNT_VISIBLE: ReadonlySet<string> = new Set([
    ElectionStatus.Counted, ElectionStatus.Void, ElectionStatus.Runoff, ElectionStatus.Concluded,
]);

const ELECTION_LIST_LIMIT = 50;

export async function getElectionsState(organizationId: string, viewerUserId?: number): Promise<GovernmentElection[]> {
    if (!organizationId) throw new Error('getElectionsState: organizationId is required');
    const electionsResult = await safeFetch(
        supabase.from('government_elections')
            .select(`
                ${ELECTION_COLS},
                position:government_positions(${GOV_POSITION_COLS}),
                created_by:users!government_elections_created_by_id_fkey(${USER_HYDRATE}),
                candidates:government_election_candidates(
                    ${ELECTION_CANDIDATE_COLS},
                    user:users!government_election_candidates_user_id_fkey(${USER_HYDRATE})
                )
            `)
            .eq('organization_id', organizationId)
            .order('created_at', { ascending: false })
            .limit(ELECTION_LIST_LIMIT),
        [], 'government_elections'
    );

    const elections = Array.isArray(electionsResult)
        ? (electionsResult as unknown as Parameters<typeof toGovernmentElection>[0][]).map(toGovernmentElection)
        : [];

    // Whether THIS viewer has voted, answered on the server (the needs-you rail and the booth trust
    // it). Only the registry — who voted, never how. Every election whose poll has opened gets a
    // definite true/false; a failed read leaves it unset rather than guessing "not voted".
    if (typeof viewerUserId === 'number' && viewerUserId > 0) {
        const opened = elections.filter((e) => POLL_OPENED.has(e.status)).map((e) => e.id);
        if (opened.length > 0) {
            const { data: voted, error } = await supabase
                .from('government_election_voter_registry')
                .select('election_id')
                .eq('user_id', viewerUserId)
                .eq('organization_id', organizationId)
                .in('election_id', opened)
                .limit(ELECTION_LIST_LIMIT);
            if (error) {
                log.warn('hasVoted read failed', { organizationId, code: error.code });
            } else {
                const votedSet = new Set((voted || []).map((v: { election_id: number }) => v.election_id));
                for (const election of elections) {
                    if (POLL_OPENED.has(election.status)) election.hasVoted = votedSet.has(election.id);
                }
            }
        }
    }

    for (const election of elections) {
        // Withdrawn candidates leave the ballot.
        if (election.candidates) {
            election.candidates = election.candidates.filter(c => !c.withdrawnAt);
        }
        // No running totals while the poll is open or the count is running.
        if (!COUNT_VISIBLE.has(election.status)) {
            for (const c of election.candidates || []) {
                c.voteCount = undefined;
                c.votePercentage = undefined;
            }
        }
    }

    return elections;
}

// ---------------------------------------------------------------------------
// The schedule (what a person may set; the clock only reads it)
// ---------------------------------------------------------------------------

type WindowColumn = 'candidacy_start' | 'candidacy_end' | 'voting_start' | 'voting_end';
type Schedule = Record<WindowColumn, string | null>;

/** Lifecycle order. Voting may open the moment nominations close; every other pair is strict. */
const WINDOW_FIELDS: ReadonlyArray<readonly ['candidacyStart' | 'candidacyEnd' | 'votingStart' | 'votingEnd', WindowColumn]> = [
    ['candidacyStart', 'candidacy_start'],
    ['candidacyEnd', 'candidacy_end'],
    ['votingStart', 'voting_start'],
    ['votingEnd', 'voting_end'],
];

/** A window from a payload: undefined = not sent, null = cleared (that step waits for a person). */
function parseWindow(value: unknown): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const t = typeof value === 'string' ? Date.parse(value) : Number.NaN;
    if (!Number.isFinite(t)) throw new Error('That date is not valid.');
    return new Date(t).toISOString();
}

const instantOf = (iso: string | null | undefined): number | null => {
    if (!iso) return null;
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : null;
};

/**
 * What is wrong with a schedule, or null. A window a person set must be in the future, and every
 * pair that involves one runs in order (candidacy opens < nominations close ≤ voting opens <
 * voting closes). Pairs the person did not touch are not re-judged: a legacy schedule stays as it
 * was stored. Mirrors components/views/government/electionView.ts scheduleProblems.
 */
function scheduleProblem(schedule: Schedule, changed: ReadonlySet<WindowColumn>, nowMs: number): string | null {
    for (const col of changed) {
        const t = instantOf(schedule[col]);
        if (t !== null && t <= nowMs) return 'A new time has to be in the future.';
    }
    for (let j = 1; j < WINDOW_FIELDS.length; j++) {
        for (let i = 0; i < j; i++) {
            const early = WINDOW_FIELDS[i][1];
            const late = WINDOW_FIELDS[j][1];
            if (!changed.has(early) && !changed.has(late)) continue;
            const a = instantOf(schedule[early]);
            const b = instantOf(schedule[late]);
            if (a === null || b === null) continue;
            const mayTie = early === 'candidacy_end' && late === 'voting_start';
            if (mayTie ? a > b : a >= b) return 'Those times are out of order.';
        }
    }
    return null;
}

/** The windows still ahead at this status: the only ones a person may move (1b "Extend a window"). */
function upcomingWindows(status: string, nominationsClosed: boolean): ReadonlySet<WindowColumn> {
    if (status === 'Draft') return new Set<WindowColumn>(['candidacy_start', 'candidacy_end', 'voting_start', 'voting_end']);
    if (status === 'Candidacy') {
        return new Set<WindowColumn>(nominationsClosed ? ['voting_start', 'voting_end'] : ['candidacy_end', 'voting_start', 'voting_end']);
    }
    if (status === 'Voting') return new Set<WindowColumn>(['voting_end']);
    return new Set<WindowColumn>();
}

/** The next time the clock would act on this election, or null (manual-only). */
function pendingDueAt(status: string, schedule: Schedule, nominationsClosed: boolean): string | null {
    if (status === 'Draft') return schedule.candidacy_start;
    if (status === 'Candidacy') return nominationsClosed ? votingOpensAt(schedule) : schedule.candidacy_end;
    if (status === 'Voting') return schedule.voting_end;
    return null;
}

function positiveWhole(value: unknown, max: number): number | null {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : null;
}

// ---------------------------------------------------------------------------
// The electorate's window
// ---------------------------------------------------------------------------
//
// An electoral officer (a seeded Dispatcher default) runs the election, but the electorate's time to vote is not theirs
// to cut: a schedule they write gives voting at least ELECTION_MIN_VOTING_HOURS, they do not open voting by hand with
// less than that left, they do not bring the close earlier once voting is open, and they do not close the polls by hand
// before the scheduled close (with none, before the polls have been open that long). A government administrator
// (gov:admin) may. The clock keeps the stored schedule. Separately, whoever read the running count of an election (the
// projection's mark, 039 `government_election_count_seen`) does not decide it: they neither close its polls, move its
// close, cancel, void nor certify it.

const MIN_VOTING_MS = ELECTION_MIN_VOTING_HOURS * 3_600_000;

/** Whether the acting member may run a vote shorter than the electorate's window (gov:admin, through the ladder). */
const mayShortenVote = (actor: GovActor | undefined): boolean => permissionSatisfied(actor?.permissions ?? [], 'gov:admin');

export const VOTE_TOO_SHORT_WORDS = `Voting must stay open at least ${ELECTION_MIN_VOTING_HOURS} hours. Move its close later, or ask a government administrator.`;
export const CLOSE_EARLIER_WORDS = 'Once voting is open, only a government administrator can bring its close earlier.';
export const POLLS_HELD_WORDS = `The polls stay open until their scheduled close, and with none for ${ELECTION_MIN_VOTING_HOURS} hours. Only a government administrator can close them sooner.`;

function windowDenial(words: string, clientCode: string, fields: Record<string, unknown>): RenderableDenial {
    return new RenderableDenial(words, { auditEvent: 'authz.election_window.denied', clientCode, httpStatus: 403, fields });
}

/**
 * Whether voting under this schedule would run shorter than the window. Voting opens no earlier than now, the close of
 * nominations and the stored opening, whichever is latest (a person may open it from there). No close: false.
 */
function voteTooShort(schedule: Schedule, nowMs: number): boolean {
    const end = instantOf(schedule.voting_end);
    if (end === null) return false;
    const opens = Math.max(nowMs, instantOf(schedule.candidacy_end) ?? nowMs, instantOf(schedule.voting_start) ?? nowMs);
    return end - opens < MIN_VOTING_MS;
}

type CountSeenAct = 'close' | 'reschedule' | 'cancel' | 'void' | 'certify';
const COUNT_SEEN_ACT_WORDS: Record<CountSeenAct, string> = {
    close: 'You read the running count of this election, so you cannot close its polls.',
    reschedule: 'You read the running count of this election, so you cannot change when its polls close.',
    cancel: 'You read the running count of this election, so you cannot cancel it.',
    void: 'You read the running count of this election, so you cannot void it.',
    certify: 'You read the running count of this election, so you cannot certify it.',
};

/**
 * A member who read the running count of this election (the projection leaves the mark before it counts) may not
 * decide it. Org-scoped; a read that fails refuses (throws), never a guessed "not seen".
 */
async function assertHasNotSeenCount(organizationId: string, electionId: number, userId: number, act: CountSeenAct): Promise<void> {
    const { data, error } = await supabase.from('government_election_count_seen')
        .select('user_id')
        .eq('organization_id', organizationId)
        .eq('election_id', electionId)
        .eq('user_id', userId)
        .limit(1);
    handleSupabaseError({ error, message: 'Could not check whether you read the running count.' });
    if ((data ?? []).length === 0) return;
    throw new RenderableDenial(COUNT_SEEN_ACT_WORDS[act], {
        auditEvent: 'authz.election_count_seen.denied',
        clientCode: 'COUNT_SEEN',
        httpStatus: 403,
        fields: { organizationId, electionId, userId, act },
    });
}

// ---------------------------------------------------------------------------
// Election CRUD
// ---------------------------------------------------------------------------

// BOLA guard: positionId is client-supplied on the election paths; confirm it
// names a position in the caller's own org before persisting a reference to it.
//
// It also refuses to call an election for an APEX seat the electorate is not
// entitled to fill. Calling an election looks harmless, but CERTIFYING one seats a
// holder through assertElectorateMayFill — and gov:create_election is gated on
// gov:electoral_officer, a seeded DISPATCHER default. Refusing at the door means
// the escalation is dead before a Draft row exists, and the officer gets an
// actionable error instead of an election that can never be certified.
//
// A flat refusal rather than a gov:admin ceiling, deliberately: because the seating
// gate refuses the same combination regardless of who created the election, an
// admin-only escape hatch would only permit an election that can never seat anyone
// — a dead end that reads as a bug. The sanctioned route is to set the seat's
// fill_method to 'Elected' via gov:update_position, which is already gov:admin.
//
// Non-apex Appointed seats stay electable on purpose: the seating gate permits them
// (isApexPosition is false, so the ceiling returns early), so refusing here would
// break an informal-ballot workflow that works today.
async function assertPositionElectable(positionId: number | null | undefined, organizationId: string, actorUserId: number | null | undefined, fnName: string): Promise<{ max_holders: number } | null> {
    if (positionId == null) return null;
    const { data, error } = await supabase.from('government_positions')
        .select(`id, ${APEX_POSITION_COLS}, archived_at`)
        .eq('id', positionId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error, message: 'Could not read the office.' });
    // Security stage 1 (LOW 9): another org's office and a missing one get the ONE 404, never a function name.
    if (!data) {
        throw refusedDenial(RECORD_GONE_WORDS, {
            auditEvent: 'authz.cross_org.denied', httpStatus: 404, clientCode: 'RECORD_GONE',
            fields: { fn: fnName, organizationId, positionId: typeof positionId === 'number' ? positionId : null },
        });
    }
    // An abolished office takes no election (certify would refuse it anyway, so the result could only be voided).
    if (data.archived_at != null) throw seatRuleDenial('office_archived', organizationId, { positionId, fn: fnName });
    if (data.fill_method !== 'Elected' && isApexPosition(data)) {
        // In words, as a 403 (never a 500).
        throw new RenderableDenial(NOT_ELECTABLE_WORDS, {
            auditEvent: 'authz.apex_office.denied',
            clientCode: 'NOT_ELECTABLE',
            httpStatus: 403,
            fields: {
                fn: fnName, organizationId, actorUserId: actorUserId ?? null,
                positionId, fillMethod: data.fill_method ?? null,
            },
        });
    }
    return { max_holders: data.max_holders };
}

/** An election's own words, as the call and the edit both hold them. */
function assertElectionTexts(organizationId: string, sent: { title?: unknown; description?: unknown; electionType?: unknown }): void {
    assertGovText(organizationId, 'title', 'The title', sent.title);
    assertGovText(organizationId, 'description', 'The description', sent.description);
    assertGovText(organizationId, 'kind', 'The kind of election', sent.electionType);
}

/**
 * Call an election: the electoral officer, or a member in a live seat that can call one
 * (./seatAuthority.ts assertMayCallElection). Everything after the call stays the officer's.
 */
export async function createElection(data: ElectionInput, organizationId: string, actor: GovActor): Promise<GovernmentElection | null> {
    if (!organizationId) throw new Error('createElection: organizationId is required');
    assertElectionTexts(organizationId, data);
    const callerId = await assertMayCallElection(organizationId, actor);
    const position = await assertPositionElectable(data.positionId, organizationId, callerId, 'createElection');

    const maxWinners = data.maxWinners === undefined ? 1 : positiveWhole(data.maxWinners, 100);
    if (maxWinners === null) throw new Error('Seats to fill must be a whole number from 1 to 100.');
    if (position && maxWinners > position.max_holders) {
        throw new Error(`This office has ${position.max_holders} seat${position.max_holders === 1 ? '' : 's'}. An election cannot fill more.`);
    }
    const minCandidates = data.minCandidates === undefined ? 1 : positiveWhole(data.minCandidates, 100);
    if (minCandidates === null) throw new Error('The minimum number of candidates must be a whole number from 1 to 100.');

    // Every window given is checked: in the future and in order. An election with no windows is
    // manual-only and the clock never touches it.
    const schedule: Schedule = { candidacy_start: null, candidacy_end: null, voting_start: null, voting_end: null };
    const given = new Set<WindowColumn>();
    for (const [key, col] of WINDOW_FIELDS) {
        const v = parseWindow(data[key]);
        if (v === undefined || v === null) continue;
        schedule[col] = v;
        given.add(col);
    }
    const problem = scheduleProblem(schedule, given, Date.now());
    if (problem) throw new Error(problem);
    // Below gov:admin, a scheduled vote runs at least the electorate's window.
    if (!mayShortenVote(actor) && voteTooShort(schedule, Date.now())) {
        throw windowDenial(VOTE_TOO_SHORT_WORDS, 'VOTE_TOO_SHORT', { fn: 'createElection', organizationId, actorUserId: callerId, positionId: data.positionId ?? null });
    }

    const payload = {
        organization_id: organizationId,
        position_id: data.positionId,
        title: data.title,
        description: data.description || null,
        election_type: data.electionType || 'SimpleMajority',
        status: 'Draft',
        ...schedule,
        min_candidates: minCandidates,
        max_winners: maxWinners,
        min_voter_turnout_pct: data.minVoterTurnoutPct || null,
        min_vote_threshold_pct: data.minVoteThresholdPct || null,
        allow_runoff: data.allowRunoff ?? false,
        runoff_top_n: data.runoffTopN ?? 2,
        is_by_election: data.isByElection ?? false,
        remaining_term_days: data.remainingTermDays || null,
        created_by_id: callerId,
    };
    const { data: result, error } = await supabase.from('government_elections')
        .insert(payload).select(ELECTION_COLS).single();
    handleSupabaseError({ error, message: 'Failed to create election' });
    const createdId = (result as { id?: number } | null)?.id ?? null;
    if (data.positionId != null && typeof createdId === 'number') await takeBackIfOfficeAbolished(organizationId, data.positionId, createdId);
    broadcastGovernmentUpdate(organizationId, 'election', createdId);
    return result ? toGovernmentElection(result) : null;
}

/**
 * The office was read live BEFORE the insert, and 022 guards seats, not elections. An office abolished in between would
 * keep a live contest it can never seat, and one deleted in between (never used) would cascade it away under a success. So
 * the office is read again AFTER the insert: abolished, gone, or unreadable, this call takes its own Draft back and
 * refuses. gov:delete_position reads the contests again after its own archive, so of a racing create and abolition one
 * always sees the other.
 */
async function takeBackIfOfficeAbolished(organizationId: string, positionId: number, electionId: number): Promise<void> {
    const { data: office, error } = await supabase.from('government_positions').select('archived_at')
        .eq('id', positionId).eq('organization_id', organizationId).maybeSingle();
    if (!error && office && (office as { archived_at: string | null }).archived_at == null) return;
    const { error: takeBackError } = await supabase.from('government_elections').delete()
        .eq('id', electionId).eq('organization_id', organizationId).eq('status', 'Draft');
    if (takeBackError) log.warn('an election called as its office was abolished was not taken back', { organizationId, electionId, code: takeBackError.code });
    handleSupabaseError({ error, message: 'Could not read the office.' });
    throw seatRuleDenial('office_archived', organizationId, { positionId, fn: 'createElection' });
}

/**
 * updateElection's editable columns, tiered by WHEN they stop being editable.
 *
 * The old allowlist was flat, and it contained every column the count reads to
 * decide the result. updateElection never looked at `status`, so a
 * gov:electoral_officer — a seeded DISPATCHER default — could rewrite the tally
 * rules over ballots ALREADY CAST: change election_type from SimpleMajority to
 * Proportional, drop max_winners, lower min_vote_threshold_pct until their
 * candidate clears it, or flip allow_runoff to convert a loss into a second go.
 * The vote rows never change; the arithmetic applied to them does.
 *
 * Its siblings cancelElection and certifyElection carry status predicates too,
 * but a filter-only shape is NOT a safe template on its own: a PostgREST update
 * matching zero rows is not an error, so a copied predicate would silently no-op
 * and report success. Hence the explicit read and denial below, with the
 * predicate kept as well to close the race.
 */
const ELECTION_TEXT_FIELDS = [
    ['title', 'title'],
    ['description', 'description'],
] as const;

/** Frozen once the election leaves Draft — these decide who wins. */
const ELECTION_BALLOT_RULE_FIELDS = [
    ['electionType', 'election_type'],
    ['maxWinners', 'max_winners'],
    ['minVoterTurnoutPct', 'min_voter_turnout_pct'],
    ['minVoteThresholdPct', 'min_vote_threshold_pct'],
    ['allowRunoff', 'allow_runoff'],
    ['runoffTopN', 'runoff_top_n'],
] as const;

/** Frozen once the election is closed — rescheduling a finished contest is meaningless. */
const ELECTION_SCHEDULE_KEYS = ['candidacyStart', 'candidacyEnd', 'votingStart', 'votingEnd', 'minCandidates'] as const;

/** The polls have closed (Counting, Counted, Void) or it is over — nothing is rescheduled. */
const CLOSED_ELECTION_STATUSES: ReadonlySet<string> = new Set(['Counting', 'Counted', 'Void', 'Concluded', 'Cancelled', 'Runoff']);

/**
 * Edit an election. Only the windows still ahead may move, a moved window must be in the future
 * and in order, and a schedule change that puts the next step back in the future clears a flag
 * (the clock then does that step on time) and resolves the officers' `election_flag` rows. The
 * clock's own CAS carries the due predicate, so an extension that lands first beats a close that
 * was about to happen.
 */
export async function updateElection(electionId: number, updates: Partial<GovernmentElection>, organizationId: string, actorUserId?: number, actor?: GovActor) {
    if (!organizationId) throw new Error('updateElection: organizationId is required');
    assertElectionTexts(organizationId, updates);
    // Org-scoped read first: the freeze decision needs the CURRENT status, and this
    // doubles as the by-id in-org assert the update predicate alone would not give
    // (a zero-row update is not an error).
    const { data: election } = await supabase.from('government_elections')
        .select('id, status, candidacy_start, candidacy_end, voting_start, voting_end, nominations_closed_at, voting_opened_at, flag_reason')
        .eq('id', electionId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    if (!election) {
        // The by-id in-org assert IS a cross-org guard — a zero-row update is not an
        // error, which is why this read exists — so its miss branch has to emit the
        // audit record every other converted assert does.
        throw electionNotFound(organizationId, electionId);
    }

    const status = election.status as string;
    const frozen: string[] = [];
    if (status !== 'Draft') {
        for (const [key] of ELECTION_BALLOT_RULE_FIELDS) {
            if (updates[key] !== undefined) frozen.push(key);
        }
    }
    if (frozen.length > 0) {
        throw new SecurityDenial('The rules of an election cannot be changed once it has left draft.', {
            auditEvent: 'authz.election_rules.denied',
            fields: { fn: 'updateElection', organizationId, electionId, status, attemptedFields: frozen },
        });
    }

    const rescheduled: string[] = [];
    if (CLOSED_ELECTION_STATUSES.has(status)) {
        for (const key of ELECTION_SCHEDULE_KEYS) {
            if (updates[key] !== undefined) rescheduled.push(key);
        }
    }
    if (rescheduled.length > 0) {
        throw new SecurityDenial('A closed election cannot be rescheduled.', {
            auditEvent: 'authz.election_rules.denied',
            fields: { fn: 'updateElection', organizationId, electionId, status, attemptedFields: rescheduled },
        });
    }

    // The schedule: a window re-sent unchanged is not a change (a form sends every field).
    const stored: Schedule = {
        candidacy_start: election.candidacy_start ?? null,
        candidacy_end: election.candidacy_end ?? null,
        voting_start: election.voting_start ?? null,
        voting_end: election.voting_end ?? null,
    };
    const next: Schedule = { ...stored };
    const changed = new Set<WindowColumn>();
    for (const [key, col] of WINDOW_FIELDS) {
        const v = parseWindow(updates[key]);
        if (v === undefined) continue;
        if (v === null ? stored[col] === null : sameInstant(v, stored[col])) continue;
        next[col] = v;
        changed.add(col);
    }
    const nominationsClosed = !!election.nominations_closed_at;
    const upcoming = upcomingWindows(status, nominationsClosed);
    if ([...changed].some((col) => !upcoming.has(col))) throw new Error('Only the windows still ahead can be changed.');
    const problem = scheduleProblem(next, changed, Date.now());
    if (problem) throw new Error(problem);
    // The electorate's window. Once voting is open, whoever read the running count does not move its close, and below
    // gov:admin the close only moves later; before then, a vote below gov:admin is scheduled at least the window.
    const nowMs = Date.now();
    const windowFields = { fn: 'updateElection', organizationId, electionId, actorUserId: actorUserId ?? null, status };
    if (status === 'Voting' && changed.has('voting_end')) {
        if (typeof actorUserId === 'number') await assertHasNotSeenCount(organizationId, electionId, actorUserId, 'reschedule');
        if (!mayShortenVote(actor)) {
            const held = pollsHeldUntil({ voting_end: stored.voting_end, voting_opened_at: election.voting_opened_at ?? null }) ?? nowMs + MIN_VOTING_MS;
            const nextEnd = instantOf(next.voting_end);
            if (nextEnd === null || nextEnd < held) throw windowDenial(CLOSE_EARLIER_WORDS, 'CLOSE_EARLIER', windowFields);
        }
    } else if (status !== 'Voting' && !mayShortenVote(actor)
        && (changed.has('voting_end') || changed.has('voting_start') || changed.has('candidacy_end'))
        && voteTooShort(next, nowMs)) {
        throw windowDenial(VOTE_TOO_SHORT_WORDS, 'VOTE_TOO_SHORT', windowFields);
    }

    let minCandidates: number | undefined;
    if (updates.minCandidates !== undefined) {
        const n = positiveWhole(updates.minCandidates, 100);
        if (n === null) throw new Error('The minimum number of candidates must be a whole number from 1 to 100.');
        minCandidates = n;
    }

    // Allowlist rebuild, never a spread of the client blob. Denial above is
    // all-or-nothing on purpose: applying the permitted half of a mixed payload
    // would leave the caller believing the whole edit landed.
    const dbUpdates: Record<string, unknown> = {};
    for (const [key, column] of [...ELECTION_TEXT_FIELDS, ...ELECTION_BALLOT_RULE_FIELDS]) {
        if (updates[key] !== undefined) dbUpdates[column] = updates[key];
    }
    for (const col of changed) dbUpdates[col] = next[col];
    if (minCandidates !== undefined) dbUpdates.min_candidates = minCandidates;

    // A flag clears when the change puts the next step back in the future.
    const pending = instantOf(pendingDueAt(status, next, nominationsClosed));
    const flagReason = election.flag_reason ?? null;
    const clearsFlag = flagReason !== null && changed.size > 0 && pending !== null && pending > Date.now();
    if (clearsFlag) {
        dbUpdates.flag_reason = null;
        dbUpdates.flagged_at = null;
        dbUpdates.flag_told_at = null;
    }
    if (Object.keys(dbUpdates).length === 0) return;
    dbUpdates.updated_at = new Date().toISOString();

    // The write is guarded on everything the decision above read, so the clock cannot overtake it
    // half-way: the status (an election that opened for voting in between must not take a rule
    // change), the flag as read (a flag raised in between is not silently kept or cleared — a
    // rescheduled, flagged election would otherwise sit still for ever, since the clock never moves
    // a flagged one), and, when nominations are being extended, that they are still open (a close
    // in between must not turn "more time to stand" into "voting opens later"). Zero rows means the
    // election moved on; the returning clause is what makes the predicates more than decoration.
    let write = supabase.from('government_elections')
        .update(dbUpdates)
        .eq('id', electionId)
        .eq('organization_id', organizationId)
        .eq('status', status);
    write = flagReason === null ? write.is('flag_reason', null) : write.eq('flag_reason', flagReason);
    if (changed.has('candidacy_end')) write = write.is('nominations_closed_at', null);
    const { data: written, error } = await write.select('id').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to update election' });
    if (!written) throw movedOn();
    if (clearsFlag) {
        await resolveElectionWork(organizationId, electionId,
            typeof actorUserId === 'number' && actorUserId > 0 ? { by: 'user', userId: actorUserId } : { by: 'system', reason: 'completed' },
            ['election_flag']);
    }
    broadcastGovernmentUpdate(organizationId, 'election', electionId);
}

// ---------------------------------------------------------------------------
// The manual advance
// ---------------------------------------------------------------------------

const movedOn = () => new Error('This election has moved on. Reload to see where it is.');

/**
 * A person moves the election one step on, through the SAME transitions the clock uses
 * (lib/db/government/electionClock.ts) in `manual` mode: no due predicate, the actor recorded as
 * `user:<id>` beside the stored window (so the record can say how early it was), and a flag
 * cleared — this is one of the acts that clears one, so the officers' `election_flag` rows resolve.
 *
 *   Draft → Candidacy; Candidacy → Voting (nominations close in the same write if still open;
 *   refused below min_candidates, and with a turnout rule when the electorate cannot be counted);
 *   Voting → the polls close and the count runs, and it STOPS at Counted (or Void / Runoff). A
 *   Counting election is recounted when its claim is stale or it is flagged.
 *
 * Returns the election as it now stands. Never seats anybody: certification does that.
 */
export async function advanceElection(electionId: number, organizationId: string, actorUserId: number, actorUser?: GovActor): Promise<GovernmentElection | null> {
    if (!organizationId) throw new Error('advanceElection: organizationId is required');
    const row = await readClockRow(organizationId, electionId);
    if (!row) throw electionNotFound(organizationId, electionId);

    const nowIso = new Date().toISOString();
    const actor = personActor(actorUserId);
    const ctx: ClockCtx = { organizationId, nowIso, actor, mode: 'manual' };
    const clearedFlag = async () => {
        if (row.flag_reason) await resolveElectionWork(organizationId, electionId, { by: 'user', userId: actorUserId }, ['election_flag']);
    };

    if (row.status === 'Draft') {
        if (!await openCandidacy(ctx, row)) throw movedOn();
        await clearedFlag();
    } else if (row.status === 'Candidacy') {
        const standing = await countStandingCandidates(organizationId, electionId);
        if (standing < row.min_candidates) {
            throw new Error(`Need at least ${row.min_candidates} candidate(s), currently ${standing}`);
        }
        // Closing nominations early leaves a later voting time alone: the clock opens voting at
        // voting_start, or an officer opens it by hand from the gap.
        const votingStart = instantOf(row.voting_start);
        const votingLater = !row.nominations_closed_at && votingStart !== null && votingStart > Date.parse(nowIso);
        if (votingLater) {
            if ((await closeNominations(ctx, row)) !== 'closed') throw movedOn();
        } else {
            // Voting is not opened by hand with less than the electorate's window left before its scheduled close.
            if (!mayShortenVote(actorUser) && voteTooShort({ ...row, voting_start: null, candidacy_end: null }, Date.parse(nowIso))) {
                throw windowDenial(VOTE_TOO_SHORT_WORDS, 'VOTE_TOO_SHORT', { fn: 'advanceElection', organizationId, electionId, actorUserId });
            }
            if ((await openVoting(ctx, row)) !== 'opened') throw movedOn();
        }
        await clearedFlag();
    } else if (row.status === 'Voting') {
        // Whoever read the running count does not close the polls; below gov:admin, not before the window is over
        // (judged again in the close's own write, so a schedule moved in between is not overtaken).
        await assertHasNotSeenCount(organizationId, electionId, actorUserId, 'close');
        const held = !mayShortenVote(actorUser);
        if (held) {
            const until = pollsHeldUntil(row);
            if (until === null || Date.parse(nowIso) < until) {
                throw windowDenial(POLLS_HELD_WORDS, 'POLLS_HELD', { fn: 'advanceElection', organizationId, electionId, actorUserId });
            }
        }
        const claim = await closePolls(ctx, row, { held });
        if (!claim) throw movedOn();
        await clearedFlag();
        await countAndContain(ctx, electionId, claim, nowIso);
    } else if (row.status === 'Counting') {
        const started = instantOf(row.counting_started_at);
        const stale = started === null || Date.parse(nowIso) - started >= COUNT_RESUME_SECONDS * 1000;
        if (!row.flag_reason && !stale) throw new Error('The count is still running. Try again in a few minutes.');
        const claim = await reclaimCount(ctx, row);
        if (!claim) throw movedOn();
        await clearedFlag();
        await countAndContain(ctx, electionId, claim, row.polls_closed_at);
    } else {
        throw new Error(`Cannot advance election from status: ${row.status}`);
    }

    // Owed notices, now rather than at the next tick: a count ready to certify, a flag the count
    // raised, or a runoff waiting for a schedule. Best-effort: the clock's tell step retries.
    await tellOwedForElection(organizationId, electionId, nowIso, actor)
        .catch((err: unknown) => log.warn('election tell failed', { organizationId, electionId, err }));
    broadcastGovernmentUpdate(organizationId, 'election', electionId);
    return readElection(organizationId, electionId);
}

// ---------------------------------------------------------------------------
// Candidacy
// ---------------------------------------------------------------------------

export async function declareCandidacy(electionId: number, userId: number, statement: string | null, organizationId: string): Promise<GovernmentElectionCandidate | null> {
    if (!organizationId) throw new Error('declareCandidacy: organizationId is required');
    assertGovText(organizationId, 'statement', 'The statement', statement);
    const { data: election } = await supabase.from('government_elections')
        .select('status, candidacy_end, nominations_closed_at, parent_election_id')
        .eq('id', electionId).eq('organization_id', organizationId).maybeSingle();
    if (!election || election.status !== 'Candidacy') throw new Error('Election is not in candidacy phase');
    // A runoff's field is set by the count that called it; nobody enters it.
    if (election.parent_election_id != null) throw new Error("A runoff's candidates come from the count.");
    // Nominations close at their stored time, whether or not the clock has written it down yet.
    const closesAt = instantOf(election.candidacy_end);
    if (election.nominations_closed_at || (closesAt !== null && closesAt <= Date.now())) {
        throw new Error('Nominations have closed.');
    }

    const { data: result, error } = await supabase.from('government_election_candidates')
        .insert({
            organization_id: organizationId,
            election_id: electionId,
            user_id: userId,
            platform_statement: statement || null,
        })
        .select(ELECTION_CANDIDATE_COLS)
        .single();
    handleSupabaseError({ error, message: 'Failed to declare candidacy' });
    broadcastGovernmentUpdate(organizationId, 'election', electionId);
    return result ? toGovernmentElectionCandidate(result) : null;
}

/** Statuses a candidate may still stand down in. Once the polls close the field is the count's. */
const WITHDRAWABLE: ReadonlySet<string> = new Set(['Draft', 'Candidacy', 'Voting']);

/**
 * Stand down. Allowed until the polls close — the ballots already cast for a candidate who
 * withdraws during Voting are void at the count and the runner-up wins (the count reads the
 * withdrawal). After the polls close it is refused: a winner who declines is a result an officer
 * voids with a reason (1h), never a silent change to the field the count used.
 */
export async function withdrawCandidacy(electionId: number, userId: number, organizationId: string) {
    if (!organizationId) throw new Error('withdrawCandidacy: organizationId is required');
    const { data: election } = await supabase.from('government_elections')
        .select('status')
        .eq('id', electionId).eq('organization_id', organizationId).maybeSingle();
    if (!election) throw electionNotFound(organizationId, electionId);
    if (!WITHDRAWABLE.has(election.status)) throw new Error('The polls have closed. You can no longer withdraw.');
    const { data, error } = await supabase.from('government_election_candidates')
        .update({ withdrawn_at: new Date().toISOString() })
        .eq('election_id', electionId)
        .eq('user_id', userId)
        .eq('organization_id', organizationId)
        .is('withdrawn_at', null)
        .select('id');
    handleSupabaseError({ error, message: 'Failed to withdraw candidacy' });
    if (!data || data.length === 0) throw new Error('You are not standing in this election.');
    broadcastGovernmentUpdate(organizationId, 'election', electionId);
}

// ---------------------------------------------------------------------------
// Voting (secret ballot)
// ---------------------------------------------------------------------------

/**
 * Hard ceiling on one ballot. Far above any real slate — an org electing a
 * President has a handful of candidates — so it cannot truncate a legitimate
 * preferential ballot, while bounding the row volume one member can submit in a
 * single request.
 */
const MAX_BALLOT_SELECTIONS = 100;

/** gov_cast_ballot's `count_seen` refusal, in its own words (039's DETAIL). */
export const COUNT_SEEN_WORDS = 'You read the running count of this election, so you cannot vote in it.';

/** Statuses whose poll opened and has since closed. */
const POLL_CLOSED: ReadonlySet<string> = new Set([
    ElectionStatus.Counting, ElectionStatus.Counted, ElectionStatus.Void, ElectionStatus.Runoff, ElectionStatus.Concluded,
]);

/** The ballot trigger refusing a closed poll. */
const pollClosedByTrigger = (error: { code?: string; message?: string } | null): boolean =>
    !!error && error.code === 'P0001' && /polls_closed/.test(error.message ?? '');

export async function castElectionVote(
    electionId: number,
    userId: number,
    selections: { candidateId: number; rankOrder?: number }[],
    organizationId: string
) {
    if (!organizationId) throw new Error('castElectionVote: organizationId is required');
    // Verify election is in Voting phase
    const { data: election } = await supabase.from('government_elections')
        .select('status, election_type, voting_end')
        .eq('id', electionId).eq('organization_id', organizationId).single();
    // A ballot that arrives as the polls close says so in the words the trigger's refusal uses.
    if (election && POLL_CLOSED.has(election.status)) throw new Error('Voting has closed.');
    if (!election || election.status !== 'Voting') throw new Error('Election is not in voting phase');
    // The polls close at their stored time whether or not the clock has closed them yet; the
    // trigger enforces the same at the database.
    const closesAt = instantOf(election.voting_end);
    if (closesAt !== null && closesAt <= Date.now()) throw new Error('Voting has closed.');

    // A ballot can be CHANGED until the polls close, so a second cast is not refused here; gov_cast_ballot replaces
    // the voter's earlier ballot in one statement (and refuses a sealed one).

    // Shape guard. `selections` arrives from the client and was previously mapped
    // straight to rows: a non-array reached .map as a TypeError (a 500 any member
    // could trigger), and an unbounded one was the stuffing vector below.
    if (!Array.isArray(selections) || selections.length === 0) {
        throw new Error('A ballot must contain at least one selection.');
    }
    if (selections.length > MAX_BALLOT_SELECTIONS) {
        throw new Error(`A ballot may contain at most ${MAX_BALLOT_SELECTIONS} selections.`);
    }

    // THE STUFFING FIX. The old code deduplicated candidateIds for VALIDATION and
    // then inserted the UNDEDUPED array, while every non-preferential tally counts
    // one vote per ROW (internal.ts tallySimpleMajority, aliased by Plurality and
    // Approval; tallyProportional likewise). So a ballot of
    // [{C,1},{C,2},…,{C,N}] passed validation — the deduped set {C} is a real
    // candidate — inserted N rows, slipped past the partial unique index because
    // each rank_order differed, and produced N votes against a turnout of 1.
    // `gov:participate` is a MEMBER default, so that was every member of every org
    // running the Government module.
    //
    // One row per candidate is now the rule, enforced here AND by a unique index.
    // The app layer decides HOW MANY candidates a ballot may name; the database
    // decides that a candidate appears on it at most once.
    const seenCandidates = new Set<number>();
    const seenRanks = new Set<number>();
    for (const s of selections) {
        if (!s || typeof s.candidateId !== 'number' || !Number.isFinite(s.candidateId)) {
            throw new Error('Invalid candidate selection for this election.');
        }
        if (seenCandidates.has(s.candidateId)) {
            throw new Error('A ballot may name each candidate only once.');
        }
        seenCandidates.add(s.candidateId);

        if (s.rankOrder != null) {
            if (!Number.isInteger(s.rankOrder) || s.rankOrder < 1) {
                throw new Error('Rank order must be a positive whole number.');
            }
            if (seenRanks.has(s.rankOrder)) {
                throw new Error('A ballot may use each rank only once.');
            }
            seenRanks.add(s.rankOrder);
        }
    }

    // How many candidates this ballot may name, by election type. `election_type`
    // was fetched by the original code and then never read — a strong signal the
    // type-scoping was intended and never written.
    const elType = election.election_type as ElectionType;
    const multiSelectAllowed = elType === ElectionType.Approval
        || elType === ElectionType.Preferential
        || elType === ElectionType.ProportionalRepresentation;
    if (!multiSelectAllowed && selections.length > 1) {
        throw new Error('This election allows one candidate per ballot.');
    }

    // Validate every submitted candidate belongs to THIS election. candidate_id is FK-
    // constrained to government_election_candidates(id) but NOT to this election — without
    // this a crafted ballot could vote for a candidate from another election/org, and the
    // count would then tally that foreign candidate cross-org.
    //
    // Also rejects WITHDRAWN candidates: a withdrawal is only recorded as
    // withdrawn_at, the old lookup selected `id` and never filtered on it, so a
    // withdrawn candidate could still be voted for, tallied and win.
    const candidateIds = Array.from(seenCandidates);
    const { data: validCands } = await supabase.from('government_election_candidates')
        .select('id')
        .eq('election_id', electionId)
        .eq('organization_id', organizationId)
        .is('withdrawn_at', null)
        .in('id', candidateIds)
        .limit(MAX_BALLOT_SELECTIONS);
    const validSet = new Set((validCands || []).map((r: { id: number }) => r.id));
    for (const id of candidateIds) {
        if (!validSet.has(id)) throw new Error('Invalid candidate selection for this election.');
    }

    const voterHash = computeVoterHash('election', electionId, userId, organizationId);

    // ONE statement casts or changes the ballot: its own open-poll check, the voter a live member, every choice a
    // standing candidate once; then the registry row (locked, its first voted_at kept, refused when sealed) and the
    // voter's ballot rows replaced by their pseudonym. The two-statement registry-then- ballot order it replaces could
    // leave one half without the other; now both land or neither does. The HMAC key never leaves the server: the
    // function is handed the pseudonym, never the means to make one.
    const { error } = await supabase.rpc('gov_cast_ballot', {
        p_org: organizationId,
        p_election: electionId,
        p_user: userId,
        p_voter_hash: voterHash,
        p_choices: selections.map((s) => ({ candidate_id: s.candidateId, rank_order: s.rankOrder ?? null })),
    });
    if (pollClosedByTrigger(error)) throw new Error('Voting has closed.');
    if (error?.code === 'P0001' && error.message === 'ballot_sealed') throw new Error('Your ballot can no longer be changed.');
    // The voter read this election's running count ("If it closed now"), which left their mark.
    if (error?.code === 'P0001' && error.message === 'count_seen') throw new Error(COUNT_SEEN_WORDS);
    if (error?.code === 'P0001' && error.message === 'bad_ballot') throw new Error('Invalid candidate selection for this election.');
    // A change that finds no earlier ballot under this voter's pseudonym (one a v15 write lost, or a key changed
    // mid-election): refused, so an old ballot never counts beside the new one.
    if (error?.code === 'P0001' && error.message === 'ballot_unmatched') {
        throw new Error('Your earlier ballot could not be matched, so it was not changed. Ask an electoral officer.');
    }
    if (error?.code === 'P0001' && error.message === 'not_a_member') {
        throw new SecurityDenial('You are not a member of this organization.', {
            auditEvent: 'authz.cross_org.denied',
            fields: { organizationId, userId, electionId },
        });
    }
    handleSupabaseError({ error, message: 'Failed to cast vote' });

    // The voter's owed vote is theirs alone to clear (a change of ballot finds it already cleared). A ballot emits
    // NOTHING on the channel: the moment of a cast is not broadcast to every staff socket.
    await resolveOwnVote(organizationId, 'election', electionId, userId);
}

// ---------------------------------------------------------------------------
// By-Elections, Cancellation, Void, Certification (the named human acts)
// ---------------------------------------------------------------------------

export async function callByElection(data: ElectionInput, organizationId: string, actor: GovActor) {
    if (!organizationId) throw new Error('callByElection: organizationId is required');
    await assertMayCallElection(organizationId, actor);
    // Calculate remaining term if the position has a term length. Org-scoped so a
    // foreign position's term_length can't leak (createElection re-asserts in-org).
    const { data: position } = await supabase.from('government_positions')
        .select('term_length_days').eq('id', data.positionId).eq('organization_id', organizationId).maybeSingle();

    return createElection({
        ...data,
        isByElection: true,
        remainingTermDays: position?.term_length_days || undefined,
    }, organizationId, actor);
}

/** Statuses a person may cancel from. A running count may be cancelled only once it is stuck (flagged). */
const CANCELLABLE: ReadonlySet<string> = new Set(['Draft', 'Candidacy', 'Voting']);

/**
 * Cancel an election, with a reason (required, 1–500). Draft, Candidacy and Voting; a Counting
 * election only while flagged — a count that cannot finish needs a way out, or its flag is a badge
 * nobody can ever clear. Cancelling a stuck count ends the contest as finally as a void, so a
 * candidate may not do it (its own audit event); before the polls close a candidate's cancel is an
 * officer's ordinary act. Records who did it (`ended_by`). Refuses a stale status and writes
 * nothing, so the caller notifies only on a real change. Resolves every open action about it.
 */
export async function cancelElection(electionId: number, actorUserId: number, reason: unknown, organizationId: string): Promise<GovernmentElection | null> {
    if (!organizationId) throw new Error('cancelElection: organizationId is required');
    const text = requireReason(reason);
    const { data: election } = await supabase.from('government_elections')
        .select('id, status, flag_reason, polls_closed_at')
        .eq('id', electionId).eq('organization_id', organizationId).maybeSingle();
    if (!election) throw electionNotFound(organizationId, electionId);
    const stuckCount = election.status === 'Counting' && election.flag_reason != null;
    if (!CANCELLABLE.has(election.status) && !stuckCount) throw new Error('This election can no longer be cancelled.');
    if (stuckCount) await assertNotStanding(organizationId, electionId, actorUserId, 'cancel', election.polls_closed_at ?? null);
    // Whoever read the running count does not end the contest.
    await assertHasNotSeenCount(organizationId, electionId, actorUserId, 'cancel');

    const now = new Date().toISOString();
    let write = supabase.from('government_elections')
        .update({
            status: 'Cancelled',
            concluded_at: now,
            conclusion_reason: text,
            ended_by: personActor(actorUserId),
            flag_reason: null,
            flagged_at: null,
            flag_told_at: null,
            updated_at: now,
        })
        .eq('id', electionId)
        .eq('organization_id', organizationId)
        .eq('status', election.status);
    if (stuckCount) write = write.not('flag_reason', 'is', null);
    const { data: written, error } = await write.select('id').maybeSingle();
    handleSupabaseError({ error, message: 'Failed to cancel election' });
    if (!written) throw new Error('This election can no longer be cancelled.');
    // The vote rows end as the system's (the vote ended: nobody cast them), then the officers' work as the actor's.
    await resolveVoteEnded(organizationId, 'election', electionId, 'cancelled');
    await resolveElectionWork(organizationId, electionId, { by: 'user', userId: actorUserId });
    broadcastGovernmentUpdate(organizationId, 'election', electionId);
    return readElection(organizationId, electionId);
}

/**
 * A returning officer who stood may not put their name to this count — certify it, void it, or
 * cancel a stuck one. "Stood" includes a withdrawal written at or after the polls closed
 * (`closedAt`): it raced the close, the count saw them standing, and a withdrawal there must not
 * buy the right to decide the result.
 */
async function assertNotStanding(organizationId: string, electionId: number, actorUserId: number, act: 'certify' | 'void' | 'cancel', closedAt: string | null): Promise<void> {
    const conflicted = await conflictedCandidateUserIds(organizationId, electionId, closedAt);
    if (!conflicted.includes(actorUserId)) return;
    if (act === 'certify') {
        throw new SecurityDenial('You are a candidate in this election, so you cannot certify it.', {
            auditEvent: 'authz.election_certify.conflict',
            fields: { organizationId, electionId, userId: actorUserId },
        });
    }
    if (act === 'cancel') {
        throw new SecurityDenial('You are a candidate in this election, so you cannot cancel it.', {
            auditEvent: 'authz.election_cancel.conflict',
            fields: { organizationId, electionId, userId: actorUserId },
        });
    }
    throw new SecurityDenial('You are a candidate in this election, so you cannot void it.', {
        auditEvent: 'authz.election_void.conflict',
        fields: { organizationId, electionId, userId: actorUserId },
    });
}

/**
 * Void a counted result (Counted → Void) with a written reason (1h: "An uncertified result can be
 * voided with a written reason and the election re-run. A certified one cannot be un-certified").
 * A candidate may not void. Seats nobody. Refuses a stale status.
 */
export async function voidElection(electionId: number, actorUserId: number, reason: unknown, organizationId: string): Promise<GovernmentElection | null> {
    if (!organizationId) throw new Error('voidElection: organizationId is required');
    const text = requireReason(reason);
    const { data: election } = await supabase.from('government_elections')
        .select('id, status, polls_closed_at')
        .eq('id', electionId).eq('organization_id', organizationId).maybeSingle();
    if (!election) throw electionNotFound(organizationId, electionId);
    if (election.status !== 'Counted') throw new Error('Only a counted result can be voided.');
    await assertNotStanding(organizationId, electionId, actorUserId, 'void', election.polls_closed_at ?? null);
    // Whoever read the running count does not decide the result.
    await assertHasNotSeenCount(organizationId, electionId, actorUserId, 'void');

    const now = new Date().toISOString();
    const { data: written, error } = await supabase.from('government_elections')
        .update({
            status: 'Void',
            conclusion_reason: text,
            ended_by: personActor(actorUserId),
            concluded_at: now,
            updated_at: now,
        })
        .eq('id', electionId)
        .eq('organization_id', organizationId)
        .eq('status', 'Counted')
        .select('id')
        .maybeSingle();
    handleSupabaseError({ error, message: 'Failed to void election' });
    if (!written) throw new Error('This election can no longer be voided.');
    await resolveVoteEnded(organizationId, 'election', electionId, 'closed');
    await resolveElectionWork(organizationId, electionId, { by: 'user', userId: actorUserId }, ['election_certify', 'election_flag']);
    broadcastGovernmentUpdate(organizationId, 'election', electionId);
    return readElection(organizationId, electionId);
}

/**
 * Whether any winner holds a live seat in another office of a LEGISLATIVE branch (the one-seat-per-chamber rule, 022).
 * Org-scoped and exact for a winner list (at most 100); a read that fails throws.
 */
/** More offices than this in one chamber refuses the check in words rather than deciding on a partial list. */
const CHAMBER_OFFICES_CAP = 100;

async function winnersHoldChamberSeat(organizationId: string, branchId: number, positionId: number, winnerIds: readonly number[]): Promise<boolean> {
    if (!organizationId) throw new Error('winnersHoldChamberSeat: organizationId is required');
    if (winnerIds.length === 0) return false;
    const { data: branch, error: branchErr } = await supabase.from('government_branches')
        .select('branch_type').eq('id', branchId).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: branchErr, message: 'Failed to read the chamber' });
    if (branch?.branch_type !== 'Legislative') return false;
    // The chamber's other offices (a chamber holds a few), then any live seat a winner holds in one of them.
    const { data: offices, error: officesErr } = await supabase.from('government_positions')
        .select('id')
        .eq('organization_id', organizationId)
        .eq('branch_id', branchId)
        .neq('id', positionId)
        .order('id', { ascending: true })
        .limit(CHAMBER_OFFICES_CAP);
    handleSupabaseError({ error: officesErr, message: 'Failed to read the chamber' });
    const officeIds = (offices ?? []).map((o: { id: number }) => o.id);
    if (officeIds.length >= CHAMBER_OFFICES_CAP) throw new Error('This chamber has too many offices to check. Void it with a reason.');
    if (officeIds.length === 0) return false;
    const query = supabase.from('government_position_holders')
        .select('id')
        .eq('organization_id', organizationId)
        .in('user_id', [...winnerIds])
        .in('position_id', officeIds)
        .limit(1);
    const { data, error } = await liveSeatFilter(query, new Date().toISOString());
    handleSupabaseError({ error, message: 'Failed to read the seats the winners hold' });
    return (data ?? []).length > 0;
}

/**
 * Who certifies, as the delegation rule reads them: their ROLE id. The dispatcher's user when it is the certifier,
 * else read from the member row (org-scoped; a member of no role, or of another org, holds nothing). A read that fails
 * throws.
 */
async function certifierOf(organizationId: string, userId: number, actor: GovActor | undefined): Promise<GovActor> {
    if (actor && actor.id === userId && actor.roleId !== undefined) return actor;
    const { data, error } = await supabase.from('users')
        .select('role_id')
        .eq('id', userId)
        .eq('organization_id', organizationId)
        .maybeSingle();
    handleSupabaseError({ error, message: 'Could not check your role.' });
    return { id: userId, roleId: (data as { role_id?: number | null } | null)?.role_id ?? null };
}

/**
 * Certify a counted result: the named human act, and the only thing between a count and a seat
 * changing hands. Counted only — a legacy `Concluded` row was seated by v15 at the close, so
 * certifying one is a stamp that seats nobody (certifying it again would seat twice).
 *
 * Refused to a candidate still standing (SecurityDenial + one audit). The winners must be live
 * non-Client members, and the office one the electorate may fill; otherwise the officer is told
 * to void it.
 *
 * Seats atomically through `gov_certify_election`: the CAS Counted → Concluded, the displaced
 * holders ended, every winner seated with the recorded term — all or none. Displaced holders on
 * a multi-seat office are the non-winning incumbents, oldest first, only as many as the winners
 * need; a re-elected incumbent's seat is ended and started again (a new term); a by-election
 * ends nobody. The term ends `term_length_days` after certification; NULL when the office
 * records none.
 */
export async function certifyElection(electionId: number, userId: number, organizationId: string, actor?: GovActor): Promise<GovernmentElection | null> {
    if (!organizationId) throw new Error('certifyElection: organizationId is required');
    const { data: election } = await supabase.from('government_elections')
        .select('id, status, position_id, is_by_election, certified_at, polls_closed_at, concluded_at')
        .eq('id', electionId).eq('organization_id', organizationId).maybeSingle();
    if (!election) throw electionNotFound(organizationId, electionId);

    if (election.status === 'Concluded') {
        if (election.certified_at) throw new Error('This result is already certified.');
        // A v15 row has no polls_closed_at; its close is when it concluded (v15 let a candidate
        // withdraw at any time, even after that).
        await assertNotStanding(organizationId, electionId, userId, 'certify', election.polls_closed_at ?? election.concluded_at ?? null);
        const now = new Date().toISOString();
        const { data: stamped, error } = await supabase.from('government_elections')
            .update({ certified_by_id: userId, certified_at: now, updated_at: now })
            .eq('id', electionId)
            .eq('organization_id', organizationId)
            .eq('status', 'Concluded')
            .is('certified_at', null)
            .select('id')
            .maybeSingle();
        handleSupabaseError({ error, message: 'Failed to certify election' });
        if (!stamped) throw new Error('This result is already certified.');
        await resolveElectionWork(organizationId, electionId, { by: 'user', userId }, ['election_certify', 'election_flag']);
        broadcastGovernmentUpdate(organizationId, 'election', electionId);
        return readElection(organizationId, electionId);
    }
    if (election.status !== 'Counted') throw new Error('Only a counted result can be certified.');
    await assertNotStanding(organizationId, electionId, userId, 'certify', election.polls_closed_at ?? null);
    // Whoever read the running count does not decide the result.
    await assertHasNotSeenCount(organizationId, electionId, userId, 'certify');

    // Every winner the count marked, withdrawn or not. A winner whose withdrawal landed after the
    // count read the field (withdrawCandidacy read Voting just before the close) is not quietly
    // dropped from the slate: the result is one a person voids with a reason.
    const winners = await readExactly<{ user_id: number; withdrawn_at: string | null }>("the election's winners", 100,
        () => supabase.from('government_election_candidates')
            .select('id', { count: 'exact', head: true })
            .eq('election_id', electionId)
            .eq('organization_id', organizationId)
            .eq('is_winner', true),
        (from, to) => supabase.from('government_election_candidates')
            .select('user_id, withdrawn_at')
            .eq('election_id', electionId)
            .eq('organization_id', organizationId)
            .eq('is_winner', true)
            .order('id', { ascending: true })
            .range(from, to));
    if (winners.some((w) => w.withdrawn_at != null)) throw new Error('A winner can no longer hold this office. Void it with a reason.');
    // In id order: the seat-rule trigger locks each winner as it seats them, and two certifications that name the same
    // people take those locks in the same order (no deadlock between them).
    const winnerIds = [...new Set(winners.map((w) => w.user_id))].sort((a, b) => a - b);
    if (winnerIds.length === 0) throw new Error('This count has no winner to seat. Void it with a reason.');

    const { data: position, error: posErr } = await supabase.from('government_positions')
        .select(`id, ${APEX_POSITION_COLS}, term_length_days, branch_id, archived_at`)
        .eq('id', election.position_id).eq('organization_id', organizationId).maybeSingle();
    handleSupabaseError({ error: posErr, message: 'Failed to read the office' });
    if (!position) throw new Error('The office no longer exists. Void it with a reason.');
    const ruleFields = { electionId, positionId: election.position_id };
    if (position.archived_at != null) throw seatRuleDenial('office_archived', organizationId, ruleFields, 'certify');
    await assertElectorateMayFill(position, organizationId, election.position_id, 'certifyElection');
    // The certify IS the seating. An office that gives a released permission the certifier's ROLE lacks is certified
    // only by someone who could seat in it by hand (the role holds it, or it is the system Admin role), so no flip to
    // Elected and run of an election hands out what the hand seating refuses.
    await assertMaySeatWithGrants(await certifierOf(organizationId, userId, actor), position, organizationId, election.position_id, 'certify');

    if ((await unseatableWinners(organizationId, winnerIds)).length > 0) {
        throw new Error('A winner can no longer hold this office. Void it with a reason.');
    }

    const nowMs = Date.now();
    const seats = await readLiveSeats(organizationId, election.position_id, nowMs);
    const winnerSet = new Set(winnerIds);
    let endHolderIds: number[];
    if (election.is_by_election) {
        // A by-election fills a vacancy: it ends nobody.
        if (seats.some((s) => winnerSet.has(s.user_id))) throw new Error('A winner already holds this office. Void it with a reason.');
        if (seats.length + winnerIds.length > position.max_holders) throw new Error('This office has no free seat for the winner. Void it with a reason, or end a term first.');
        endHolderIds = [];
    } else {
        const reseated = seats.filter((s) => winnerSet.has(s.user_id));
        const others = seats.filter((s) => !winnerSet.has(s.user_id));
        const need = Math.max(0, seats.length + winnerIds.length - position.max_holders - reseated.length);
        if (winnerIds.length > position.max_holders || need > others.length) {
            throw new Error('This office has fewer seats than winners. Void it with a reason.');
        }
        endHolderIds = [...reseated.map((s) => s.id), ...others.slice(0, need).map((s) => s.id)];
    }

    // A winner who holds a live seat in ANOTHER office of this legislative chamber cannot be seated (one seat per
    // chamber). Said before the click, in the words the trigger's refusal maps to; the trigger stays the guard.
    if (position.branch_id != null && await winnersHoldChamberSeat(organizationId, position.branch_id, election.position_id, winnerIds)) {
        throw seatRuleDenial('one_seat_per_chamber', organizationId, ruleFields, 'certify');
    }

    let termEndsAt = termEndsAtFor(nowMs, position.term_length_days);
    if (election.is_by_election) {
        // The vacated seat is the office's most recently ended one. Its recorded end is inherited
        // only when there is one and it is still ahead; otherwise (a legacy seat with no recorded
        // term, or one already past) the winner gets the office's own term. Filtering on a future
        // term_ends_at in the query would skip the vacated seat and hand the winner some other
        // seat's shorter term.
        const { data: vacated, error: vacErr } = await supabase.from('government_position_holders')
            .select('term_ends_at')
            .eq('position_id', election.position_id)
            .eq('organization_id', organizationId)
            .not('ended_at', 'is', null)
            .order('ended_at', { ascending: false })
            .order('id', { ascending: false })
            .limit(1)
            .maybeSingle();
        handleSupabaseError({ error: vacErr, message: 'Failed to read the vacated term' });
        const inherited = instantOf(vacated?.term_ends_at);
        if (vacated?.term_ends_at && inherited !== null && inherited > nowMs) termEndsAt = vacated.term_ends_at;
    }

    const { data: seated, error } = await supabase.rpc('gov_certify_election', {
        p_org: organizationId,
        p_election: electionId,
        p_actor: userId,
        p_end_holder_ids: endHolderIds,
        p_winner_user_ids: winnerIds,
        ...(termEndsAt ? { p_term_ends_at: termEndsAt } : {}),
    });
    // They arrive as errors and are said in words (409).
    throwIfSeatRule(error, organizationId, ruleFields, 'certify');
    handleSupabaseError({ error, message: 'Failed to certify election' });
    if (seated !== true) throw new Error('The office or the count changed while you certified it. Reload and try again.');

    // The seats this result ended (an incumbent it replaced) may have been voting ones; a member left with no live seat
    // that votes on bills is released from the bill votes they owed (a re-seated winner keeps theirs).
    const endedSet = new Set(endHolderIds);
    const endedMembers = seats.filter((s) => endedSet.has(s.id)).map((s) => s.user_id);
    await releaseBillVotesOf(organizationId, endedMembers);
    // An incumbent whose seat ended leaves any bench they sat on by it, and the case is redrawn (never fails).
    await releaseBenchSeatsOf(organizationId, endedMembers);
    // A judgment's owed unseat of an incumbent's seat this result ended is settled (never fails; loaded on use).
    await (await import('./justice/settle.js')).settleSeatActionsOf(organizationId, endedMembers);
    // The winners seated and the incumbents ended in an office that names a grantable permission gained or lost its
    // grants; their clients re-read themselves. The office's names are read again AFTER the seats (fanOutSeatChanges), so
    // an edit of them that landed between the read above and the certify cannot leave a winner untold.
    await fanOutSeatChanges(organizationId, [...winnerIds, ...endedMembers].map((userId) => ({ userId, positionId: election.position_id })));
    await resolveElectionWork(organizationId, electionId, { by: 'user', userId }, ['election_certify', 'election_flag']);
    broadcastGovernmentUpdate(organizationId, 'election', electionId);
    return readElection(organizationId, electionId);
}

/**
 * The elections that could still owe somebody work (anything not yet finished) for one office —
 * gov:delete_position reads them BEFORE the delete cascades them away, then closes their open
 * actions.
 */
export async function listOpenElectionIdsForPosition(positionId: number, organizationId: string): Promise<number[]> {
    if (!organizationId) throw new Error('listOpenElectionIdsForPosition: organizationId is required');
    const OPEN = ['Draft', 'Candidacy', 'Voting', 'Counting', 'Counted'];
    const rows = await readExactly<{ id: number }>("the office's elections", 2_000,
        () => supabase.from('government_elections')
            .select('id', { count: 'exact', head: true })
            .eq('position_id', positionId)
            .eq('organization_id', organizationId)
            .in('status', OPEN),
        (from, to) => supabase.from('government_elections')
            .select('id')
            .eq('position_id', positionId)
            .eq('organization_id', organizationId)
            .in('status', OPEN)
            .order('id', { ascending: true })
            .range(from, to));
    return rows.map((r) => r.id);
}

/**
 * Close EVERY open action about these elections (every voter's owed vote, as the end of a vote: its signal names the
 * whole audience; then an officer's flag or certify row) as the system's: `closed` when the elections are gone,
 * `cancelled` when a restructure or an abolished office cancelled them.
 */
export async function closeElectionWork(organizationId: string, electionIds: readonly number[], reason: 'closed' | 'cancelled' = 'closed'): Promise<void> {
    if (!organizationId) throw new Error('closeElectionWork: organizationId is required');
    for (const electionId of electionIds) {
        await resolveVoteEnded(organizationId, 'election', electionId, reason);
        await resolveElectionWork(organizationId, electionId, { by: 'system', reason });
    }
}

