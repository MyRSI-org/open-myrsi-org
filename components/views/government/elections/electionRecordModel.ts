/**
 * The election record's pure half: the console, the booth and the count decide here what they show and to whom, from the
 * strict `gov_election` read (lib/db/government/reads/records.ts). No React: each rule is tested without mounting a
 * screen.
 *
 * What never happens here: a ballot or a choice is never read or kept (Change opens a blank ballot), a running total is
 * never shown before the polls close (the officer's projection is its own read, behind a reveal), and a figure that
 * could not be counted is never drawn as a number.
 */
import { ElectionStatus, type ElectionCountOutcome, type ElectionFlagReason, type GovernmentElection } from '../../../../types';
import type {
    GovElectionCandidate, GovElectionProjection, GovElectionRecord, GovElectionRow, GovPerson, GovStepActor, GovTurnout,
} from '../../../../lib/governmentReads';
import type { StepRailStep } from '../../../shared/ui';
import { ELECTION_TYPE_LABELS, earlyByMs, pollsOpen, spanWords, standingFlag, votingOpensAt } from '../electionView';

export type ElectionRecordData = GovElectionRecord['election'];

/** Said where a person is named on the record but this org can no longer show them. */
export const FORMER_MEMBER = 'a former member';

const nameOf = (p: GovPerson | null | undefined): string => (p && p.name ? p.name : FORMER_MEMBER);

/**
 * The same fields, with the read's nulls as the bundle's absent values. Only what those helpers and the schedule
 * dialog read.
 */
export function asElection(e: ElectionRecordData): GovernmentElection {
    const u = <T>(v: T | null): T | undefined => (v === null ? undefined : v);
    return {
        id: e.id,
        organizationId: '',
        positionId: e.office?.id ?? 0,
        title: e.title,
        description: u(e.description),
        electionType: e.electionType as GovernmentElection['electionType'],
        status: e.status as ElectionStatus,
        candidacyStart: u(e.candidacyStart),
        candidacyEnd: u(e.candidacyEnd),
        votingStart: u(e.votingStart),
        votingEnd: u(e.votingEnd),
        minCandidates: e.minCandidates,
        maxWinners: e.maxWinners,
        minVoterTurnoutPct: u(e.minVoterTurnoutPct),
        minVoteThresholdPct: u(e.minVoteThresholdPct),
        allowRunoff: e.allowRunoff,
        runoffTopN: e.runoffTopN,
        parentElectionId: u(e.parentElectionId),
        isByElection: e.isByElection,
        remainingTermDays: u(e.remainingTermDays),
        createdById: e.createdBy?.id ?? 0,
        concludedAt: u(e.concludedAt),
        conclusionReason: u(e.conclusionReason),
        certifiedAt: u(e.certifiedAt),
        candidacyOpenedAt: u(e.candidacyOpenedAt),
        nominationsClosedAt: u(e.nominationsClosedAt),
        votingOpenedAt: u(e.votingOpenedAt),
        pollsClosedAt: u(e.pollsClosedAt),
        countedAt: u(e.countedAt),
        countOutcome: u(e.countOutcome) as ElectionCountOutcome | undefined,
        flagReason: u(e.flagReason) as ElectionFlagReason | undefined,
        flaggedAt: u(e.flaggedAt),
        createdAt: e.createdAt,
        updatedAt: e.createdAt,
    };
}

/** The record's own fields are not on a row. */
export function rowAsElection(row: GovElectionRow): GovernmentElection {
    return asElection({
        ...row, description: null, minCandidates: 0, maxWinners: 0, minVoterTurnoutPct: null, minVoteThresholdPct: null, allowRunoff: false,
        runoffTopN: 0, remainingTermDays: null, createdBy: null, concludedAt: null, conclusionReason: null, certifiedAt: null, certifiedBy: null,
        countedAt: null, pollsClosedAt: null, votingOpenedAt: null, nominationsClosedAt: null, flaggedAt: null, candidacyOpenedAt: null,
        actors: { candidacyOpened: null, nominationsClosed: null, votingOpened: null, pollsClosed: null, ended: null }, parent: null, runoff: null,
    });
}

// ── The record lines (who moved each step, and how early) ────────────────────────────────────────────────

export interface RecordLine {
    key: string;
    text: string;
    at?: string;
}

/** Each step that happened, who moved it and, for a person, how far ahead of the schedule. Early-by is derived, never stored. */
export function recordLines(e: ElectionRecordData): RecordLine[] {
    const lines: RecordLine[] = [];
    const step = (key: string, label: string, at: string | null, actor: GovStepActor | null, scheduled: string | null | undefined) => {
        if (!at) return;
        let text = label;
        if (actor?.by === 'clock') {
            text = `${label} automatically`;
        } else if (actor?.by === 'person') {
            const ahead = earlyByMs(scheduled ?? undefined, at);
            const who = nameOf(actor.person);
            text = ahead !== null ? `${label} early by ${who}, ${spanWords(ahead)} before schedule` : `${label} by ${who}`;
        }
        lines.push({ key, text, at });
    };
    step('candidacy', 'Candidacy opened', e.candidacyOpenedAt, e.actors.candidacyOpened, e.candidacyStart);
    step('nominations', 'Nominations closed', e.nominationsClosedAt, e.actors.nominationsClosed, e.candidacyEnd);
    step('voting', 'Voting opened', e.votingOpenedAt, e.actors.votingOpened, votingOpensAt({ candidacyEnd: e.candidacyEnd ?? undefined, votingStart: e.votingStart ?? undefined }));
    step('polls', 'Polls closed', e.pollsClosedAt, e.actors.pollsClosed, e.votingEnd);
    if (e.countedAt) lines.push({ key: 'counted', text: 'Votes counted', at: e.countedAt });
    if (e.certifiedAt) lines.push({ key: 'certified', text: e.certifiedBy ? `Certified by ${nameOf(e.certifiedBy)}` : 'Certified', at: e.certifiedAt });
    if ((e.status === ElectionStatus.Void || e.status === ElectionStatus.Cancelled) && e.actors.ended?.by === 'person') {
        lines.push({ key: 'ended', text: `${e.status === ElectionStatus.Void ? 'Voided' : 'Cancelled'} by ${nameOf(e.actors.ended.person)}`, at: e.concludedAt ?? undefined });
    }
    return lines;
}

// ── The passage rail (1o: an election's four stages) ─────────────────────────────────────────────────────────────

const AFTER_NOMINATIONS: ReadonlySet<string> = new Set(['Voting', 'Counting', 'Counted', 'Concluded', 'Void', 'Runoff']);
const AFTER_VOTING: ReadonlySet<string> = new Set(['Counting', 'Counted', 'Concluded', 'Void', 'Runoff']);
const AFTER_COUNT: ReadonlySet<string> = new Set(['Counted', 'Concluded', 'Void', 'Runoff']);

export interface Passage {
    steps: StepRailStep[];
    current: string;
    done: string[];
}

/**
 * The four stages and where this election stands. The current stage carries what it measures: the turnout while voting
 * ("156 of 412", only when both counts are known), else its words. A Draft has started nothing; a decided election has
 * every stage it reached behind it.
 */
export function passageOf(e: ElectionRecordData, opts: { stood: number | null; turnout: GovTurnout | null; when: (iso: string) => string; nowMs?: number }): Passage {
    const { stood, turnout, when, nowMs } = opts;
    const status = e.status;
    const done = new Set<string>();
    if (e.nominationsClosedAt || AFTER_NOMINATIONS.has(status)) done.add('nominations');
    if (e.pollsClosedAt || AFTER_VOTING.has(status)) done.add('voting');
    if (e.countedAt || AFTER_COUNT.has(status)) done.add('count');
    if (e.certifiedAt || status === ElectionStatus.Concluded) done.add('certify');
    // A void or a runoff decided the contest at the count: nothing waits on a signature.
    let current = 'none';
    if (status === ElectionStatus.Candidacy) current = done.has('nominations') ? 'voting' : 'nominations';
    else if (status === ElectionStatus.Voting) current = 'voting';
    else if (status === ElectionStatus.Counting) current = 'count';
    else if (status === ElectionStatus.Counted) current = 'certify';

    // Nominations still open speak in the future and the present ("Closes … · 3 standing"); once closed, in the past.
    const nominations: StepRailStep = {
        key: 'nominations',
        label: 'Nominations',
        note: done.has('nominations')
            ? [e.nominationsClosedAt ? `Closed ${when(e.nominationsClosedAt)}` : 'Closed', stood === null ? null : `${stood} stood`].filter(Boolean).join(' · ')
            : current === 'nominations'
                ? [e.candidacyEnd ? `Closes ${when(e.candidacyEnd)}` : 'No close set', stood === null ? null : `${stood} standing`].filter(Boolean).join(' · ')
                : e.candidacyStart ? `Opens ${when(e.candidacyStart)}` : undefined,
    };
    const opens = votingOpensAt({ candidacyEnd: e.candidacyEnd ?? undefined, votingStart: e.votingStart ?? undefined });
    const counted = turnout && turnout.voters !== null && turnout.electorate !== null && turnout.electorate > 0;
    const voting: StepRailStep = {
        key: 'voting',
        label: 'Voting',
        ...(current === 'voting' && status === ElectionStatus.Voting && counted ? { count: { done: turnout.voters ?? 0, of: turnout.electorate ?? 0 } } : {}),
        note: done.has('voting')
            ? (e.pollsClosedAt ? `Closed ${when(e.pollsClosedAt)}` : 'Closed')
            : status === ElectionStatus.Voting
                ? (e.votingEnd ? closesWords(e.votingEnd, when, nowMs) : 'No close set')
                : opens ? `Opens ${when(opens)}` : undefined,
    };
    const count: StepRailStep = {
        key: 'count',
        label: 'Count',
        note: e.countedAt ? `Counted ${when(e.countedAt)}` : current === 'count' ? 'Counting' : undefined,
    };
    const certify: StepRailStep = {
        key: 'certify',
        label: 'Certify',
        note: e.certifiedAt ? `Certified ${when(e.certifiedAt)}`
            : current === 'certify' ? 'Not certified yet'
                : status === ElectionStatus.Void ? 'Void: nobody is seated'
                    : status === ElectionStatus.Runoff ? 'Went to a runoff'
                        : undefined,
    };
    return { steps: [nominations, voting, count, certify], current, done: [...done] };
}

/** "Closes in 2 days · 17 Sep, 20:00 UTC" (the clock closes it then); past the time, the time alone. */
function closesWords(end: string, when: (iso: string) => string, nowMs: number | undefined): string {
    const left = nowMs === undefined ? NaN : Date.parse(end) - nowMs;
    return Number.isFinite(left) && left > 0 ? `Closes in ${spanWords(left)} · ${when(end)}` : `Closes ${when(end)}`;
}

// ── Turnout and the quorum line ─────────────────────────────────────────────────────────────────────────────────

const grouped = (n: number): string => n.toLocaleString('en-GB');
const pct = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(1)}%`;

export interface TurnoutView {
    /** The big figure, or null when there is no percentage to give. */
    percent: string | null;
    /** "156 of 412", "156 have voted", or the reason there is no figure. */
    line: string;
    /** The quorum line's words, or null with no quorum rule. */
    quorum: string | null;
    /** The marker's own name ("Quorum 35%"), or null with no quorum rule. */
    quorumLabel: string | null;
    /** The bar's measures, only with both counts known. */
    bar: { held: number; level: number; marker: number | null } | null;
    reached: boolean | null;
}

/**
 * Turnout as the band says it. A percentage only when both counts are known (a saturated or failed electorate count is
 * unknown, and says so in words); a live electorate (no snapshot yet) is said as "who can vote now".
 */
export function turnoutView(t: GovTurnout): TurnoutView {
    const known = t.voters !== null && t.electorate !== null && t.electorate > 0;
    const quorumLabel = t.quorumPct === null ? null : `Quorum ${pct(t.quorumPct)}`;
    const quorum = t.quorumPct === null ? null : `Quorum ${pct(t.quorumPct)} · ${t.reached === true ? 'reached' : t.reached === false ? 'not reached' : 'not known yet'}`;
    // A KNOWN electorate of nobody is not an unknown one: it is said as it is, and there is no percentage of nobody.
    if (t.electorate === 0) {
        const who = t.voters === null ? "Couldn't count who has voted." : t.voters === 0 ? 'Nobody has voted.' : `${grouped(t.voters)} ${t.voters === 1 ? 'has' : 'have'} voted.`;
        return { percent: null, line: `${who} Nobody can vote now, so there is no percentage.`, quorum, quorumLabel, bar: null, reached: null };
    }
    if (!known) {
        return {
            percent: null,
            line: t.voters === null
                ? "Couldn't count who has voted, so there is no turnout figure."
                : `${grouped(t.voters)} ${t.voters === 1 ? 'has' : 'have'} voted. The electorate couldn't be counted, so there is no percentage.`,
            quorum,
            quorumLabel,
            bar: null,
            reached: null,
        };
    }
    const voters = t.voters ?? 0;
    const electorate = t.electorate ?? 0;
    return {
        percent: t.percent === null ? null : pct(t.percent),
        line: `${grouped(voters)} of ${grouped(electorate)}${t.electorateSource === 'live' ? ' who can vote now' : ''}`,
        quorum,
        quorumLabel,
        bar: { held: voters, level: electorate, marker: t.quorumPct === null ? null : (t.quorumPct / 100) * electorate },
        reached: t.reached,
    };
}

// ── The booth (1g) ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Where the viewer stands with the ballot:
 *   - absent: not a voter here (no gov:participate, a Client) or no poll open: nothing is drawn;
 *   - closed: the poll is past its close (the clock records it within minutes);
 *   - unavailable: the candidates could not be read, so no ballot can be shown;
 *   - ballot: a blank ballot to cast;
 *   - done: cast, and may be changed until the polls close;
 *   - sealed: cast, and sealed (they read the running count), so no Change.
 */
export type BoothState = 'absent' | 'closed' | 'unavailable' | 'ballot' | 'done' | 'sealed';

export function boothOf(rec: GovElectionRecord, viewer: { canVote: boolean }, nowMs: number): BoothState {
    const e = rec.election;
    if (!viewer.canVote || e.status !== ElectionStatus.Voting) return 'absent';
    if (!pollsOpen({ status: e.status as ElectionStatus, votingEnd: e.votingEnd ?? undefined }, nowMs)) return 'closed';
    if (rec.me.hasVoted) return rec.me.sealed ? 'sealed' : 'done';
    if (rec.candidates.state !== 'ok') return 'unavailable';
    return 'ballot';
}

/** The booth's secrecy line, word for word. */
export const SECRECY_LINE = "Nobody in the app can see how you voted. Whoever runs the database could still read it.";

/** The rule line under the office ("One seat. Pick one. You can change your mind until polls close."). */
export function ballotRule(electionType: string, seats: number): string {
    const seatWords = seats === 1 ? 'One seat.' : `${seats} seats.`;
    const pick = electionType === 'Preferential'
        ? 'Rank as many as you like, first choice on top.'
        : electionType === 'Approval'
            ? 'Pick everyone you approve of.'
            : 'Pick one.';
    return `${seatWords} ${pick} You can change your mind until polls close.`;
}

// ── The officer's controls ──────────────────────────────────────────────────────────────────────────────────────

export interface OfficerView {
    /** Holds gov:electoral_officer. */
    officer: boolean;
    /** Stands in this election (a standing candidate). Null: the candidates could not be read. */
    standing: boolean | null;
    cancel: boolean;
    certify: boolean;
    void: boolean;
    /** Why the viewer is not offered certify, void or cancel on their own contest, in words; null when nothing is held back. */
    conflict: string | null;
}

const CANCELLABLE: ReadonlySet<string> = new Set(['Draft', 'Candidacy', 'Voting']);

export const CANDIDATE_OFFICER_WORDS = "You're standing in this election, so another electoral officer must certify, void or cancel it.";
export const CANDIDATES_UNREAD_WORDS = "Couldn't check whether you stand in this election, so certify, void and cancel wait until it can be read.";

/**
 * What an electoral officer may do here. A standing candidate who is an officer is never offered certify, void or cancel
 * for their own contest (the server refuses the last two after the polls and every certify), and is told why; when the
 * candidates could not be read, those three wait (fail closed). Advancing and the schedule stay theirs.
 */
export function officerOf(rec: GovElectionRecord, viewer: { id: number | null | undefined; isOfficer: boolean }): OfficerView {
    const e = rec.election;
    const standing = rec.candidates.state === 'ok'
        ? rec.candidates.data.some((c) => c.person?.id === viewer.id)
        : null;
    const clear = viewer.isOfficer && standing === false;
    const status = e.status;
    const legacy = status === ElectionStatus.Concluded && !e.certifiedAt && !e.countedAt;
    const certifiable = status === ElectionStatus.Counted || legacy;
    const cancellable = CANCELLABLE.has(status)
        || (status === ElectionStatus.Counting && standingFlag({ status: status as ElectionStatus, flagReason: (e.flagReason ?? undefined) as ElectionFlagReason | undefined }) !== null);
    const held = viewer.isOfficer && !clear && (certifiable || cancellable);
    return {
        officer: viewer.isOfficer,
        standing,
        cancel: clear && cancellable,
        certify: clear && certifiable,
        void: clear && status === ElectionStatus.Counted,
        conflict: held ? (standing === null ? CANDIDATES_UNREAD_WORDS : CANDIDATE_OFFICER_WORDS) : null,
    };
}

// ── The count (1h) ──────────────────────────────────────────────────────────────────────────────────────────────

export type TestVerdict = 'passed' | 'not_met' | 'fired' | 'unknown';

export interface CountTest {
    key: string;
    label: string;
    figures: string;
    verdict: TestVerdict;
    /** The verdict's word ("Passed", "Not met", "Called", "Couldn't check"). */
    word: string;
}

const VERDICT_WORD: Readonly<Record<TestVerdict, string>> = { passed: 'Passed', not_met: 'Not met', fired: 'Fired', unknown: "Couldn't check" };

/** Statuses whose count has landed: the tests and the first count are public to every gov:view holder. */
export const COUNTED_STATUSES: ReadonlySet<string> = new Set(['Counted', 'Concluded', 'Void', 'Runoff']);

/** Whether the first count has figures to draw (a legacy result may carry none): then it is the one list of who stood. */
export function firstCountDrawn(record: GovElectionRecord): boolean {
    return record.candidates.state === 'ok' && record.candidates.data.some((c) => typeof c.percent === 'number');
}

/** The standing candidates, most votes first (a tie keeps the order they declared). */
export function rankedCandidates(cands: readonly GovElectionCandidate[]): GovElectionCandidate[] {
    return [...cands].sort((a, b) => (b.votes ?? -1) - (a.votes ?? -1) || a.id - b.id);
}

/**
 * The count's working, in the order the count runs it (electionClock.ts decideCount): enough candidates stood, the
 * quorum, the winning threshold, then the rule that fired. A test the election did not set is left out; a figure that
 * could not be read is "Couldn't check", never a pass.
 */
export function countTests(rec: GovElectionRecord): CountTest[] {
    const e = rec.election;
    const tests: CountTest[] = [];
    const say = (key: string, label: string, figures: string, verdict: TestVerdict, word?: string) =>
        tests.push({ key, label, figures, verdict, word: word ?? VERDICT_WORD[verdict] });
    const cands = rec.candidates.state === 'ok' ? rec.candidates.data : null;

    // The count stops at the first test it fails (electionClock.ts decideCount): a test after that one never ran, so it
    // is not drawn with a verdict it never had.
    const stopped = () => tests.some((t) => t.verdict === 'not_met');
    if (cands) say('stood', 'Enough candidates stood', `${cands.length} stood · ${e.minCandidates} required`, cands.length >= e.minCandidates ? 'passed' : 'not_met');
    else say('stood', 'Enough candidates stood', `${e.minCandidates} required`, 'unknown');

    if (e.minVoterTurnoutPct !== null && !stopped()) {
        const t = rec.turnout?.state === 'ok' ? rec.turnout.data : null;
        // The read's own verdict when it gave one; otherwise the two known figures against each other (never "not met" for a
        // verdict nobody gave).
        const reached = t?.reached ?? (t && t.percent !== null ? t.percent >= e.minVoterTurnoutPct : null);
        if (t && t.percent !== null && reached !== null) say('quorum', 'Turnout reached quorum', `${pct(t.percent)} · ${pct(e.minVoterTurnoutPct)} required`, reached ? 'passed' : 'not_met');
        else say('quorum', 'Turnout reached quorum', `${pct(e.minVoterTurnoutPct)} required`, 'unknown');
    }

    if (e.minVoteThresholdPct !== null && e.countOutcome !== 'no_quorum' && e.countOutcome !== 'no_votes' && !stopped()) {
        const top = cands ? rankedCandidates(cands)[0]?.percent ?? null : null;
        if (top !== null && top !== undefined) {
            const cleared = top >= e.minVoteThresholdPct;
            // "No clear winner" with the threshold cleared: the count stopped before the threshold (it could not separate
            // the candidates), so the test is left out rather than drawn as passed.
            if (!(cleared && e.countOutcome === 'inconclusive')) {
                say('threshold', 'Somebody cleared the winning threshold', `Top was ${pct(top)} · ${pct(e.minVoteThresholdPct)} needed`, cleared ? 'passed' : 'not_met');
            }
        } else {
            say('threshold', 'Somebody cleared the winning threshold', `${pct(e.minVoteThresholdPct)} needed`, 'unknown');
        }
    }

    const fired = firedRule(rec);
    if (fired) tests.push(fired);
    return tests;
}

/** The last row: what the count decided, in its own words. Null before the count. */
function firedRule(rec: GovElectionRecord): CountTest | null {
    const e = rec.election;
    const cands = rec.candidates.state === 'ok' ? rankedCandidates(rec.candidates.data) : [];
    const names = (list: readonly GovElectionCandidate[]) => list.map((c) => nameOf(c.person)).join(' vs ');
    // An officer's void of a counted result is a signed act, not a rule (drawn as its own signed line).
    if (e.status === ElectionStatus.Void && e.actors.ended?.by === 'person') return null;
    switch (e.countOutcome) {
        case 'runoff': {
            const field = runoffFieldOf(rec);
            return {
                key: 'fired', label: `So the rule fires: runoff between the top ${field.length}`, figures: names(field), verdict: 'fired',
                word: e.runoff ? 'Called' : 'Not called yet',
            };
        }
        case 'tie':
            return { key: 'fired', label: 'A tie for the last seat, so the result is void', figures: e.conclusionReason ?? '', verdict: 'fired', word: 'Void' };
        case 'no_quorum':
            return { key: 'fired', label: 'Below quorum, so the result is void', figures: e.conclusionReason ?? '', verdict: 'fired', word: 'Void' };
        case 'no_votes':
            return { key: 'fired', label: 'No valid votes, so the result is void', figures: e.conclusionReason ?? '', verdict: 'fired', word: 'Void' };
        case 'inconclusive':
            return { key: 'fired', label: 'No clear winner, so the result is void', figures: e.conclusionReason ?? '', verdict: 'fired', word: 'Void' };
        case 'elected': {
            const winners = cands.filter((c) => c.isWinner);
            return {
                key: 'fired', label: winners.length > 1 ? 'So the count elects them' : 'So the count elects the winner', figures: winners.map((c) => nameOf(c.person)).join(', '),
                verdict: 'passed', word: e.status === ElectionStatus.Concluded ? 'Elected' : 'Counted',
            };
        }
        default:
            return null;
    }
}

/** Who went through to the runoff, as the count's rule names them: the top N, most votes first. */
function runoffFieldOf(rec: GovElectionRecord): GovElectionCandidate[] {
    const cands = rec.candidates.state === 'ok' ? rankedCandidates(rec.candidates.data) : [];
    return cands.slice(0, Math.max(2, rec.election.runoffTopN));
}

/**
 * The count's verdict in one sentence, said first (1h's focal line): who won and with what share, that it went to a
 * runoff, or that it is void. Null before a count, or when the count named nobody it can show.
 */
export function countSentence(rec: GovElectionRecord): string | null {
    const e = rec.election;
    if (e.status === ElectionStatus.Void) return 'The result is void. Nobody is seated.';
    if (e.status === ElectionStatus.Runoff || e.countOutcome === 'runoff') {
        const field = runoffFieldOf(rec);
        return field.length > 1
            ? `Nobody won outright, so it went to a runoff between ${joinWords(field.map((c) => nameOf(c.person)))}.`
            : 'Nobody won outright, so it went to a runoff.';
    }
    if (e.countOutcome !== 'elected' || rec.candidates.state !== 'ok') return null;
    const winners = rankedCandidates(rec.candidates.data).filter((c) => c.isWinner);
    if (winners.length === 0) return null;
    const names = joinWords(winners.map((c) => nameOf(c.person)));
    const only = winners.length === 1 ? winners[0] : null;
    const share = only && typeof only.percent === 'number' ? ` with ${pct(only.percent)}` : '';
    if (e.status === ElectionStatus.Concluded) return `${names} ${only ? 'was' : 'were'} elected${share}.`;
    if (e.status === ElectionStatus.Counted) return `${names} won the count${share}.`;
    return null;
}

/** Whether this count ended in a tie (the void, or a runoff the tie called). */
export const isTie = (e: ElectionRecordData): boolean =>
    e.countOutcome === 'tie' || (e.countOutcome === 'runoff' && /tied/i.test(e.conclusionReason ?? ''));

// ── The officer's projection ("if it closed now") ───────────────────────────────────────────────────────────────

/** One sentence from the count's own decision on the ballots so far. */
export function projectionSentence(p: GovElectionProjection, cands: readonly GovElectionCandidate[], thresholdPct: number | null): string {
    const byId = new Map(cands.map((c) => [c.id, c]));
    const nameById = (id: number) => nameOf(byId.get(id)?.person);
    const pctOf = (id: number) => p.results.find((r) => r.candidateId === id)?.percent ?? null;
    if (p.decision === 'flag') return "The count couldn't decide: no electorate is on record for the quorum rule.";
    if (p.decision === 'Void') return p.reason ? `It would be void. ${p.reason}` : 'It would be void, and nobody would be seated.';
    if (p.decision === 'Runoff') {
        const field = p.runoffSeeds.map(nameById);
        return `${p.reason ?? 'The count would call a runoff.'} The runoff would be between ${joinWords(field)}.`;
    }
    const winners = p.winners.map((id) => ({ name: nameById(id), pct: pctOf(id) }));
    if (winners.length === 1) {
        const w = winners[0];
        const share = w.pct === null ? '' : ` with ${pct(w.pct)}`;
        const over = thresholdPct !== null && w.pct !== null ? `, above the ${pct(thresholdPct)} threshold, so no runoff is needed` : '';
        return `${w.name} wins on the first count${share}${over}.`;
    }
    return `${joinWords(winners.map((w) => w.name))} win on the first count.`;
}

/** "A", "A and B", "A, B and C". */
export function joinWords(names: readonly string[]): string {
    if (names.length <= 1) return names[0] ?? '';
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The ballot method as the rules panel says it: the call dialog's own words (one list). */
export const METHOD_WORDS: Readonly<Record<string, string>> = ELECTION_TYPE_LABELS;

/** "7 months", "3 weeks", "12 days". */
export function termWords(days: number): string {
    if (days >= 60) return `${Math.round(days / 30)} months`;
    if (days >= 21) return `${Math.round(days / 7)} weeks`;
    return `${days} day${days === 1 ? '' : 's'}`;
}

/** "2 days left", "5 hours left"; null past the close or with none. */
export function timeLeftWords(votingEnd: string | null, nowMs: number): string | null {
    if (!votingEnd) return null;
    const left = Date.parse(votingEnd) - nowMs;
    if (!Number.isFinite(left) || left <= 0) return null;
    return `${spanWords(left)} left`;
}
