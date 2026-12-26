/**
 * The elections screens' pure half. Which windows a person may still move, whether a schedule holds together, how early a manual step was, what a flag means and what
 * clears it. No React: the rules are tested without mounting a view, and the create form, the "Edit schedule" dialog and the record all read the same words.
 *
 * The clock itself lives on the server (lib/db/government/electionClock.ts). Nothing here
 * decides anything the server does not re-check; it only keeps a person from sending a
 * schedule the server would refuse, and says what the server recorded.
 */
import { ElectionStatus, type ElectionFlagReason, type GovernmentElection } from '../../../types';
import { formatOpDateTimeWithZone, fromLocalDatetimeValue, getUserTimezoneLabel, toLocalDatetimeValue, type FormatPrefs } from '../../../lib/time';
import { CLOCKED_ELECTION_STATUSES, ELECTION_MIN_VOTING_HOURS } from '../../../lib/governmentClock';

/** The ballot method in words, the same on the call dialog, the list and the record (sentence case). */
export const ELECTION_TYPE_LABELS: Readonly<Record<string, string>> = {
    SimpleMajority: 'Simple majority',
    Preferential: 'Ranked (instant runoff)',
    ProportionalRepresentation: 'Proportional',
    Approval: 'Approval',
    Plurality: 'Plurality',
};

export type WindowKey = 'candidacyStart' | 'candidacyEnd' | 'votingStart' | 'votingEnd';

/** Lifecycle order. A schedule runs in this order (voting may open the moment nominations close). */
export const WINDOW_KEYS: readonly WindowKey[] = ['candidacyStart', 'candidacyEnd', 'votingStart', 'votingEnd'];

export const WINDOW_LABELS: Readonly<Record<WindowKey, string>> = {
    candidacyStart: 'Candidacy opens',
    candidacyEnd: 'Nominations close',
    votingStart: 'Voting opens',
    votingEnd: 'Voting closes',
};

const IN_SENTENCE: Readonly<Record<WindowKey, string>> = {
    candidacyStart: 'candidacy opens',
    candidacyEnd: 'nominations close',
    votingStart: 'voting opens',
    votingEnd: 'voting closes',
};

type Stage = Pick<GovernmentElection, 'status' | 'nominationsClosedAt'>;

/**
 * Nominations have closed and voting has not opened yet. The clock takes the two steps apart
 * (voting opens at its own time), so a Candidacy election can sit here for hours.
 */
export const inVotingGap = (e: Stage): boolean => e.status === ElectionStatus.Candidacy && Boolean(e.nominationsClosedAt);

/**
 * The windows still ahead at this stage: the only ones a person may move (1b "Extend a
 * window"). A window already passed is history; a closed election has none. Mirrors the
 * server's upcomingWindows.
 */
const AFTER_CANDIDACY_OPENS: readonly WindowKey[] = ['candidacyEnd', 'votingStart', 'votingEnd'];
const AFTER_NOMINATIONS_CLOSE: readonly WindowKey[] = ['votingStart', 'votingEnd'];
const AFTER_VOTING_OPENS: readonly WindowKey[] = ['votingEnd'];
const NO_WINDOWS: readonly WindowKey[] = [];

export function editableWindows(e: Stage): readonly WindowKey[] {
    switch (e.status) {
        case ElectionStatus.Draft: return WINDOW_KEYS;
        case ElectionStatus.Candidacy: return inVotingGap(e) ? AFTER_NOMINATIONS_CLOSE : AFTER_CANDIDACY_OPENS;
        case ElectionStatus.Voting: return AFTER_VOTING_OPENS;
        default: return NO_WINDOWS;
    }
}

/**
 * The window the clock acts on next: moving it into the future is what clears a flag (the
 * server's pendingDueAt). Once nominations have closed, that is when voting opens.
 */
export function pendingWindow(e: Stage): WindowKey | null {
    switch (e.status) {
        case ElectionStatus.Draft: return 'candidacyStart';
        case ElectionStatus.Candidacy: return inVotingGap(e) ? 'votingStart' : 'candidacyEnd';
        case ElectionStatus.Voting: return 'votingEnd';
        default: return null;
    }
}

export type WindowValues = Partial<Record<WindowKey, string | null | undefined>>;
export type WindowProblems = Partial<Record<WindowKey, string>>;

/** The schedule as a form holds it: `<input type="datetime-local">` values, '' for "no time". */
export type ScheduleDraft = Record<WindowKey, string>;

export const EMPTY_SCHEDULE: ScheduleDraft = { candidacyStart: '', candidacyEnd: '', votingStart: '', votingEnd: '' };

/** A form's draft as the ISO values the server stores (null = no time). */
export function draftToIso(draft: ScheduleDraft): Record<WindowKey, string | null> {
    const out = {} as Record<WindowKey, string | null>;
    for (const key of WINDOW_KEYS) out[key] = fromLocalDatetimeValue(draft[key]);
    return out;
}

/** The stored schedule as a form's draft. */
export function draftFrom(e: Pick<GovernmentElection, WindowKey>): ScheduleDraft {
    const out = { ...EMPTY_SCHEDULE };
    for (const key of WINDOW_KEYS) out[key] = toLocalDatetimeValue(e[key]);
    return out;
}

const instant = (v: string | null | undefined): number | null => {
    if (!v) return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? t : null;
};

/**
 * What is wrong with a schedule, per field. `values` is the whole schedule as it would be
 * saved (ISO or empty); `changed` is what the person set in this form. A time they set must
 * be in the future; any pair that involves a time they set must run in order. An empty
 * window is legal: that step waits for a person.
 */
export function scheduleProblems(values: WindowValues, changed: ReadonlySet<WindowKey>, nowMs: number): WindowProblems {
    const problems: WindowProblems = {};
    for (const key of WINDOW_KEYS) {
        if (!changed.has(key)) continue;
        const t = instant(values[key]);
        if (t !== null && t <= nowMs) problems[key] = 'Pick a future time.';
    }
    for (let j = 1; j < WINDOW_KEYS.length; j++) {
        for (let i = 0; i < j; i++) {
            const early = WINDOW_KEYS[i];
            const late = WINDOW_KEYS[j];
            if (!changed.has(early) && !changed.has(late)) continue;
            const a = instant(values[early]);
            const b = instant(values[late]);
            if (a === null || b === null) continue;
            const mayTie = early === 'candidacyEnd' && late === 'votingStart';
            if (mayTie ? a <= b : a < b) continue;
            // Blame the one the person moved; the later one when they moved both.
            const blame = changed.has(late) ? late : early;
            if (problems[blame]) continue;
            problems[blame] = blame === late
                ? (mayTie ? `Can't be before ${IN_SENTENCE[early]}.` : `Set this after ${IN_SENTENCE[early]}.`)
                : (mayTie ? `Can't be after ${IN_SENTENCE[late]}.` : `Set this before ${IN_SENTENCE[late]}.`);
        }
    }
    return problems;
}

export const FLAG_CLEAR_PROBLEM = 'Pick a future time to clear the flag.';

/**
 * A flagged election's schedule saves only when its pending window (as it would be saved) is
 * in the future: the server clears the flag on that and nothing else, so any other save would
 * leave the election stopped under a new schedule.
 */
export function pendingWindowProblem(values: WindowValues, pending: WindowKey | null, nowMs: number): WindowProblems {
    if (!pending) return {};
    const t = instant(values[pending]);
    return t !== null && t > nowMs ? {} : { [pending]: FLAG_CLEAR_PROBLEM };
}

/** A manual step counts as early from a minute ahead of its stored time. */
const EARLY_FLOOR_MS = 60_000;

/** How far ahead of the stored window a step happened, in ms; null when it was not early. */
export function earlyByMs(scheduled: string | undefined, actual: string | undefined): number | null {
    const s = instant(scheduled);
    const a = instant(actual);
    if (s === null || a === null) return null;
    const ahead = s - a;
    return ahead >= EARLY_FLOOR_MS ? ahead : null;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "40 minutes", "5 hours", "2 days". */
export function spanWords(ms: number): string {
    const minutes = Math.round(ms / 60_000);
    if (minutes < 60) return plural(Math.max(1, minutes), 'minute');
    const hours = Math.round(ms / 3_600_000);
    if (hours < 48) return plural(hours, 'hour');
    return plural(Math.round(ms / 86_400_000), 'day');
}

export const FLAG_TITLE = 'Needs an electoral officer';

/**
 * A flag in plain words, and what clears it. `clears` is for the people who can act; a member
 * without the permission is shown the reason only. Each `clears` names a control the officer
 * has on this stage.
 */
export function flagWords(reason: ElectionFlagReason, e: Stage): { reason: string; clears: string } {
    const counting = e.status === ElectionStatus.Counting;
    const gap = inVotingGap(e);
    switch (reason) {
        case 'missed': {
            if (counting) return { reason: 'The count stopped while the clock was down.', clears: 'Count it again or cancel it.' };
            const verb = e.status === ElectionStatus.Draft ? 'Open candidacy'
                : e.status === ElectionStatus.Candidacy ? (gap ? 'Open voting' : 'Close nominations')
                    : e.status === ElectionStatus.Voting ? 'Close the polls'
                        : null;
            return { reason: 'A scheduled step was missed.', clears: verb ? `${verb} or set a new time.` : 'Move it on by hand.' };
        }
        case 'too_few_candidates':
            return { reason: 'Fewer candidates stood than this election needs.', clears: 'Give nominations more time or cancel it.' };
        case 'electorate_unknown':
            if (counting) {
                return { reason: "No voter count was recorded when voting opened, so turnout can't be checked.", clears: 'Cancel it with a reason.' };
            }
            return {
                reason: "The eligible voter count couldn't be read, so voting didn't open.",
                clears: gap ? 'Open voting to try again.' : 'Close nominations to try again.',
            };
        case 'count_failed':
            return { reason: "The count couldn't finish.", clears: 'Count it again or cancel it.' };
        case 'runoff_unscheduled':
            return { reason: 'This runoff has no schedule.', clears: 'Set when candidacy opens, or open it by hand.' };
        default:
            return { reason: 'This election has stopped.', clears: 'Move it on by hand.' };
    }
}

/** A manual step: its button, the confirm's title, the toast once it ran, and whether the actor goes on the record. */
export interface AdvanceStep {
    verb: string;
    title: string;
    done: string;
    attributed: boolean;
}

/**
 * The manual step a person may take from here. A Counting election is the clock's, except
 * when its count failed or stopped while the clock was down: then a person counts it again.
 * Not for `electorate_unknown`: with no voter count recorded a recount flags again, so Cancel
 * is the way out.
 */
export function advanceStep(e: Pick<GovernmentElection, 'status' | 'flagReason' | 'nominationsClosedAt'>): AdvanceStep | null {
    switch (e.status) {
        case ElectionStatus.Draft:
            return { verb: 'Open candidacy', title: 'Open candidacy now?', done: 'Candidacy opened', attributed: true };
        case ElectionStatus.Candidacy:
            return inVotingGap(e)
                ? { verb: 'Open voting', title: 'Open voting now?', done: 'Voting opened', attributed: true }
                : { verb: 'Close nominations', title: 'Close nominations now?', done: 'Nominations closed', attributed: true };
        case ElectionStatus.Voting:
            return { verb: 'Close polls', title: 'Close the polls now?', done: 'Polls closed', attributed: true };
        case ElectionStatus.Counting:
            return e.flagReason === 'count_failed' || e.flagReason === 'missed'
                ? { verb: 'Count again', title: 'Count again?', done: 'Counted again', attributed: false }
                : null;
        default:
            return null;
    }
}

/**
 * Whether the polls are held for the electorate, so the viewer may not close them by hand yet (the step is hidden, never
 * greyed): below gov:admin, not before the scheduled close, and with none, not before they have been open
 * ELECTION_MIN_VOTING_HOURS. An unknown open time holds them. The server's own rule (elections.ts advanceElection).
 */
export function pollsHeld(e: Pick<GovernmentElection, 'status' | 'votingEnd' | 'votingOpenedAt'>, mayShorten: boolean, nowMs: number): boolean {
    if (e.status !== ElectionStatus.Voting || mayShorten) return false;
    const end = instant(e.votingEnd);
    const opened = instant(e.votingOpenedAt);
    const until = end ?? (opened === null ? null : opened + ELECTION_MIN_VOTING_HOURS * 3_600_000);
    return until === null || nowMs < until;
}

/**
 * When voting opens by the schedule: the later of the two stored times, as the server's
 * votingOpensAt (GREATEST(candidacy_end, voting_start)). With one of them blank, the other. (The
 * server has no clock time when nominations close is blank; that never happens between the two
 * steps, since the clock closes nominations only at a stored time. The record's "early by" is
 * then measured against the stored voting-opens time.)
 */
export function votingOpensAt(e: Pick<GovernmentElection, 'candidacyEnd' | 'votingStart'>): string | undefined {
    const end = instant(e.candidacyEnd);
    const start = instant(e.votingStart);
    if (end === null) return e.votingStart;
    if (start === null) return e.candidacyEnd;
    return start > end ? e.votingStart : e.candidacyEnd;
}

/** The stored time of the step a manual advance would take early, if there is one. */
export function scheduledFor(e: GovernmentElection): string | undefined {
    switch (e.status) {
        case ElectionStatus.Draft: return e.candidacyStart;
        case ElectionStatus.Candidacy: return inVotingGap(e) ? votingOpensAt(e) : e.candidacyEnd;
        case ElectionStatus.Voting: return e.votingEnd;
        default: return undefined;
    }
}

/** The next scheduled step, for a card or a header ("Voting closes 17 Sep 20:00"). */
export function nextStep(e: GovernmentElection): { label: string; at: string } | null {
    const at = scheduledFor(e);
    if (!at) return null;
    const label = e.status === ElectionStatus.Draft ? WINDOW_LABELS.candidacyStart
        : e.status === ElectionStatus.Candidacy ? (inVotingGap(e) ? WINDOW_LABELS.votingStart : WINDOW_LABELS.candidacyEnd)
            : WINDOW_LABELS.votingEnd;
    return { label, at };
}

/**
 * An election time as the page shows it: in the viewer's zone and preset, with the zone named
 * ("17 Sep 2026, 20:00 AEST"), as the Operations screens do. Members read it in many zones.
 */
export const zonedTime = (iso: string | null | undefined, prefs?: FormatPrefs): string => formatOpDateTimeWithZone(iso, prefs);

/** The zone a schedule form's times are typed in: the browser's (datetime-local is always browser wall time). */
export const entryZoneLabel = (): string => getUserTimezoneLabel();

/** Still in play: the clock or a person has a step left to take. A Runoff parent is decided; its runoff is its own election. */
const ACTIVE_STATUSES: readonly ElectionStatus[] = [
    ElectionStatus.Draft, ElectionStatus.Candidacy, ElectionStatus.Voting, ElectionStatus.Counting, ElectionStatus.Counted,
];
export const isActiveElection = (status: ElectionStatus): boolean => ACTIVE_STATUSES.includes(status);

/**
 * The flag that stands: only on an election the clock would otherwise move. A flag left on a row
 * a person has since cancelled, voided or certified is history, not work.
 */
export function standingFlag(e: Pick<GovernmentElection, 'status' | 'flagReason'>): ElectionFlagReason | null {
    if (!e.flagReason) return null;
    return (CLOCKED_ELECTION_STATUSES as readonly string[]).includes(e.status) ? e.flagReason : null;
}

/** An election that waits on an electoral officer: flagged by the clock, or counted and not yet certified. */
export const needsOfficer = (e: Pick<GovernmentElection, 'status' | 'flagReason'>): boolean =>
    standingFlag(e) !== null || e.status === ElectionStatus.Counted;

/**
 * A ballot can still land: the election is in Voting and its close has not passed. Past the
 * close the polls are shut before the clock records it (the ballot trigger refuses).
 */
export function pollsOpen(e: Pick<GovernmentElection, 'status' | 'votingEnd'>, nowMs: number): boolean {
    if (e.status !== ElectionStatus.Voting) return false;
    const end = instant(e.votingEnd);
    return end === null || end > nowMs;
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
    if (names.length <= 1) return names[0] ?? '';
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The message the server answers a ballot with once the polls have closed. */
export const VOTING_CLOSED_MESSAGE = 'Voting has closed.';
