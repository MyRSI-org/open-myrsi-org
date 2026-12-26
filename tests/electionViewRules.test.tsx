import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render } from '@testing-library/react';
import { ElectionStatus, ElectionType, type GovernmentElection } from '../types';
import { resolveStatus } from '../lib/statusVocabulary';
import { ELECTION_STATUSES } from '../lib/governmentClock';
import StatusChip from '../components/shared/ui/surface/StatusChip';
import {
    advanceStep, earlyByMs, editableWindows, flagWords, inVotingGap, isActiveElection,
    joinNames, needsOfficer, nextStep, pendingWindow, pendingWindowProblem, pollsOpen, scheduleProblems,
    scheduledFor, spanWords, standingFlag, votingOpensAt, FLAG_CLEAR_PROBLEM,
    type WindowKey,
} from '../components/views/government/electionView';
import { COUNTED_STATUSES, FORMER_MEMBER, officerOf, recordLines, type ElectionRecordData } from '../components/views/government/elections/electionRecordModel';
import type { GovElectionActors, GovElectionRecord, GovStepActor } from '../lib/governmentReads';

// Every rule here is also driven through a mounted screen in tests/electionRecord.test.tsx; this file pins the edges
// the screens cannot reach cheaply.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-09-23T12:00:00.000Z');
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();

const election = (over: Partial<GovernmentElection> = {}): GovernmentElection => ({
    id: 1, organizationId: 'org-1', positionId: 3, title: 'Speaker election', electionType: ElectionType.SimpleMajority,
    status: ElectionStatus.Voting, minCandidates: 2, maxWinners: 1, allowRunoff: false, runoffTopN: 2,
    isByElection: false, createdById: 1, createdAt: at(-10 * DAY), updatedAt: at(-DAY),
    ...over,
});

// The record lines read the strict record's actors (the server names a person in the org, or nobody it can show).
const byPerson = (id: number, name: string | null): GovStepActor => ({ by: 'person', person: name === null ? null : { id, name, avatarUrl: null } });
const VALE = byPerson(7, 'Cdr Vale');
const RAGHU = byPerson(8, 'Lt Raghunathan');
const CLOCK: GovStepActor = { by: 'clock' };
const NO_ACTORS: GovElectionActors = { candidacyOpened: null, nominationsClosed: null, votingOpened: null, pollsClosed: null, ended: null };
const recordOf = (over: Partial<ElectionRecordData>): ElectionRecordData => ({
    id: 1, title: 'Speaker election', status: 'Voting', electionType: 'SimpleMajority', office: null, isByElection: false, parentElectionId: null,
    candidacyStart: null, candidacyEnd: null, votingStart: null, votingEnd: null, countOutcome: null, flagReason: null, createdAt: at(-10 * DAY),
    description: null, minCandidates: 2, maxWinners: 1, minVoterTurnoutPct: null, minVoteThresholdPct: null, allowRunoff: false, runoffTopN: 2,
    remainingTermDays: null, createdBy: null, concludedAt: null, conclusionReason: null, certifiedAt: null, certifiedBy: null, countedAt: null,
    pollsClosedAt: null, votingOpenedAt: null, nominationsClosedAt: null, flaggedAt: null, candidacyOpenedAt: null, actors: NO_ACTORS,
    parent: null, runoff: null, ...over,
});
const texts = (e: ElectionRecordData) => recordLines(e).map((l) => l.text);

describe('the 9 words the elections screens render', () => {
    it('registers Counting, Counted, Void and Concluded, each under an existing hue', () => {
        expect(resolveStatus('Counting')).toEqual({ word: 'Counting', tone: 'info', registered: true });
        expect(resolveStatus('Counted')).toEqual({ word: 'Counted', tone: 'warn', registered: true });
        expect(resolveStatus('Void')).toEqual({ word: 'Void', tone: 'risk', registered: true });
        expect(resolveStatus('Concluded')).toEqual({ word: 'Concluded', tone: 'ok', registered: true });
    });

    it('has a registered word for every election status, so no election chip can render as Unknown', () => {
        for (const status of ELECTION_STATUSES) expect(resolveStatus(status).registered, status).toBe(true);
    });

    it('a status chip for each new word renders in development without throwing', () => {
        vi.stubEnv('DEV', true);
        for (const word of ['Counting', 'Counted', 'Void', 'Concluded']) {
            const { getByText, unmount } = render(<StatusChip word={word} />);
            expect(getByText(word)).toHaveAttribute('data-status', word);
            unmount();
        }
        vi.unstubAllEnvs();
    });
});

describe('editableWindows — only the windows still ahead', () => {
    it('Draft moves all four, Candidacy the three after it opened, Voting only the close', () => {
        expect(editableWindows({ status: ElectionStatus.Draft })).toEqual(['candidacyStart', 'candidacyEnd', 'votingStart', 'votingEnd']);
        expect(editableWindows({ status: ElectionStatus.Candidacy })).toEqual(['candidacyEnd', 'votingStart', 'votingEnd']);
        expect(editableWindows({ status: ElectionStatus.Voting })).toEqual(['votingEnd']);
    });

    it('once nominations have closed, only the voting windows (the server refuses the passed close)', () => {
        expect(editableWindows({ status: ElectionStatus.Candidacy, nominationsClosedAt: at(-HOUR) })).toEqual(['votingStart', 'votingEnd']);
    });

    it('a closed election has none', () => {
        for (const s of [ElectionStatus.Counting, ElectionStatus.Counted, ElectionStatus.Concluded, ElectionStatus.Void, ElectionStatus.Cancelled, ElectionStatus.Runoff]) {
            expect(editableWindows({ status: s }), s).toEqual([]);
        }
    });
});

describe('pendingWindow — the one window whose move clears a flag (the server pendingDueAt)', () => {
    it('Draft: candidacy opens; Candidacy: nominations close, then voting opens once they have; Voting: voting closes', () => {
        expect(pendingWindow({ status: ElectionStatus.Draft })).toBe('candidacyStart');
        expect(pendingWindow({ status: ElectionStatus.Candidacy })).toBe('candidacyEnd');
        expect(pendingWindow({ status: ElectionStatus.Candidacy, nominationsClosedAt: at(-HOUR) })).toBe('votingStart');
        expect(pendingWindow({ status: ElectionStatus.Voting })).toBe('votingEnd');
        for (const s of [ElectionStatus.Counting, ElectionStatus.Counted, ElectionStatus.Concluded]) expect(pendingWindow({ status: s }), s).toBeNull();
    });

    it('a save that leaves it blank or past is refused on that field; a future one passes', () => {
        expect(pendingWindowProblem({ candidacyStart: null, votingEnd: at(DAY) }, 'candidacyStart', NOW)).toEqual({ candidacyStart: FLAG_CLEAR_PROBLEM });
        expect(pendingWindowProblem({ candidacyEnd: at(-HOUR) }, 'candidacyEnd', NOW)).toEqual({ candidacyEnd: FLAG_CLEAR_PROBLEM });
        expect(pendingWindowProblem({ candidacyEnd: at(0) }, 'candidacyEnd', NOW)).toEqual({ candidacyEnd: FLAG_CLEAR_PROBLEM });
        expect(pendingWindowProblem({ candidacyEnd: at(HOUR) }, 'candidacyEnd', NOW)).toEqual({});
        expect(pendingWindowProblem({}, null, NOW)).toEqual({});
    });
});

describe('scheduleProblems', () => {
    const all = (keys: WindowKey[]) => new Set<WindowKey>(keys);

    it('accepts a schedule in order, voting opening the moment nominations close', () => {
        const values = { candidacyStart: at(HOUR), candidacyEnd: at(DAY), votingStart: at(DAY), votingEnd: at(3 * DAY) };
        expect(scheduleProblems(values, all(['candidacyStart', 'candidacyEnd', 'votingStart', 'votingEnd']), NOW)).toEqual({});
    });

    it('refuses a time the person set in the past, and says so on that field', () => {
        const values = { votingEnd: at(-HOUR) };
        expect(scheduleProblems(values, all(['votingEnd']), NOW)).toEqual({ votingEnd: 'Pick a future time.' });
    });

    it('does not judge a stored window the person did not touch', () => {
        // A Candidacy election whose nominations close passed (flagged missed): extending the vote is fine.
        const values = { candidacyStart: at(-5 * DAY), candidacyEnd: at(-DAY), votingEnd: at(2 * DAY) };
        expect(scheduleProblems(values, all(['votingEnd']), NOW)).toEqual({});
    });

    it('refuses windows out of order and blames the one that moved', () => {
        const values = { candidacyStart: at(2 * DAY), candidacyEnd: at(DAY) };
        expect(scheduleProblems(values, all(['candidacyEnd']), NOW)).toEqual({ candidacyEnd: 'Set this after candidacy opens.' });
        expect(scheduleProblems(values, all(['candidacyStart']), NOW)).toEqual({ candidacyStart: 'Set this before nominations close.' });
        // Both moved: the later one carries it.
        expect(scheduleProblems(values, all(['candidacyStart', 'candidacyEnd']), NOW)).toEqual({ candidacyEnd: 'Set this after candidacy opens.' });
    });

    it('lets voting open at the close of nominations but not before it', () => {
        const values = { candidacyEnd: at(2 * DAY), votingStart: at(DAY) };
        expect(scheduleProblems(values, all(['votingStart']), NOW)).toEqual({ votingStart: "Can't be before nominations close." });
    });

    it('checks pairs that skip a blank window (candidacy opens after voting closes)', () => {
        const values = { candidacyStart: at(5 * DAY), votingEnd: at(2 * DAY) };
        expect(scheduleProblems(values, all(['candidacyStart', 'votingEnd']), NOW)).toEqual({ votingEnd: 'Set this after candidacy opens.' });
    });

    it('a blank window is legal: that step waits for a person', () => {
        expect(scheduleProblems({ candidacyStart: null, votingEnd: '' }, all(['candidacyStart', 'votingEnd']), NOW)).toEqual({});
    });
});

describe('early by', () => {
    it('is measured from the stored window, from a minute ahead', () => {
        expect(earlyByMs(at(2 * DAY), at(0))).toBe(2 * DAY);
        expect(earlyByMs(at(30_000), at(0))).toBeNull();
        expect(earlyByMs(at(0), at(HOUR))).toBeNull(); // late is not early
        expect(earlyByMs(undefined, at(0))).toBeNull();
    });

    it('reads in minutes, hours, then days', () => {
        expect(spanWords(60_000)).toBe('1 minute');
        expect(spanWords(40 * 60_000)).toBe('40 minutes');
        expect(spanWords(59.8 * 60_000)).toBe('1 hour');
        expect(spanWords(5 * HOUR)).toBe('5 hours');
        expect(spanWords(47 * HOUR)).toBe('47 hours');
        expect(spanWords(2 * DAY)).toBe('2 days');
    });
});

describe('recordLines (the strict record\'s actors)', () => {
    it('names a person who closed a step early, and by how much', () => {
        expect(texts(recordOf({ votingEnd: at(2 * DAY), pollsClosedAt: at(0), actors: { ...NO_ACTORS, pollsClosed: VALE } })))
            .toEqual(['Polls closed early by Cdr Vale, 2 days before schedule']);
    });

    it('names a person who moved a step on time or late, without an early clause', () => {
        expect(texts(recordOf({ candidacyEnd: at(-HOUR), nominationsClosedAt: at(0), actors: { ...NO_ACTORS, nominationsClosed: RAGHU } })))
            .toEqual(['Nominations closed by Lt Raghunathan']);
    });

    it('says the clock did it, and a former member for a person the org can no longer show', () => {
        expect(texts(recordOf({
            status: 'Concluded', candidacyOpenedAt: at(-9 * DAY), pollsClosedAt: at(-2 * DAY), votingEnd: at(-DAY),
            countedAt: at(-2 * DAY), certifiedAt: at(-DAY), certifiedBy: { id: 8, name: 'Lt Raghunathan', avatarUrl: null },
            actors: { ...NO_ACTORS, candidacyOpened: CLOCK, pollsClosed: byPerson(99, null) },
        }))).toEqual([
            'Candidacy opened automatically',
            `Polls closed early by ${FORMER_MEMBER}, 24 hours before schedule`,
            'Votes counted',
            'Certified by Lt Raghunathan',
        ]);
    });

    it('records who opened voting, and how early against the voting-opens time', () => {
        const scheduled = { status: 'Voting', candidacyEnd: at(-DAY), votingStart: at(2 * DAY) };
        expect(texts(recordOf({ ...scheduled, votingOpenedAt: at(0), actors: { ...NO_ACTORS, votingOpened: VALE } }))).toEqual(['Voting opened early by Cdr Vale, 2 days before schedule']);
        expect(texts(recordOf({ ...scheduled, votingOpenedAt: at(2 * DAY), actors: { ...NO_ACTORS, votingOpened: RAGHU } }))).toEqual(['Voting opened by Lt Raghunathan']);
        expect(texts(recordOf({ ...scheduled, votingOpenedAt: at(2 * DAY), actors: { ...NO_ACTORS, votingOpened: CLOCK } }))).toEqual(['Voting opened automatically']);
    });

    it('keeps the steps in the order they happen', () => {
        expect(recordLines(recordOf({
            status: 'Counted', nominationsClosedAt: at(-3 * DAY), votingOpenedAt: at(-2 * DAY), pollsClosedAt: at(-DAY),
            actors: { ...NO_ACTORS, nominationsClosed: CLOCK, votingOpened: CLOCK, pollsClosed: CLOCK },
        })).map((l) => l.key)).toEqual(['nominations', 'voting', 'polls']);
    });

    it('records who voided or cancelled, and nothing for a void the count found', () => {
        expect(texts(recordOf({ status: 'Void', concludedAt: at(0), actors: { ...NO_ACTORS, ended: VALE } }))).toEqual(['Voided by Cdr Vale']);
        expect(texts(recordOf({ status: 'Cancelled', actors: { ...NO_ACTORS, ended: RAGHU } }))).toEqual(['Cancelled by Lt Raghunathan']);
        expect(texts(recordOf({ status: 'Void', actors: { ...NO_ACTORS, ended: CLOCK } }))).toEqual([]);
    });
});

describe('flags', () => {
    it('stand only on an election the clock would otherwise move', () => {
        expect(standingFlag({ status: ElectionStatus.Candidacy, flagReason: 'too_few_candidates' })).toBe('too_few_candidates');
        expect(standingFlag({ status: ElectionStatus.Counting, flagReason: 'count_failed' })).toBe('count_failed');
        expect(standingFlag({ status: ElectionStatus.Cancelled, flagReason: 'missed' })).toBeNull();
        expect(standingFlag({ status: ElectionStatus.Concluded, flagReason: 'missed' })).toBeNull();
        expect(standingFlag({ status: ElectionStatus.Voting })).toBeNull();
    });

    it('say what clears them in the words of the button that does it', () => {
        expect(flagWords('missed', { status: ElectionStatus.Voting }).clears).toBe('Close the polls or set a new time.');
        expect(flagWords('missed', { status: ElectionStatus.Draft }).clears).toBe('Open candidacy or set a new time.');
        expect(flagWords('missed', { status: ElectionStatus.Candidacy }).clears).toBe('Close nominations or set a new time.');
        expect(flagWords('too_few_candidates', { status: ElectionStatus.Candidacy }).clears).toBe('Give nominations more time or cancel it.');
        expect(flagWords('count_failed', { status: ElectionStatus.Counting })).toEqual({ reason: "The count couldn't finish.", clears: 'Count it again or cancel it.' });
        expect(flagWords('runoff_unscheduled', { status: ElectionStatus.Draft }).clears).toBe('Set when candidacy opens, or open it by hand.');
    });

    it('once nominations have closed, the step that clears them is opening voting', () => {
        const gap = { status: ElectionStatus.Candidacy, nominationsClosedAt: at(-HOUR) };
        expect(flagWords('missed', gap).clears).toBe('Open voting or set a new time.');
        expect(flagWords('electorate_unknown', gap)).toEqual({
            reason: "The eligible voter count couldn't be read, so voting didn't open.",
            clears: 'Open voting to try again.',
        });
    });

    it('a stopped count says what happened to the count, and each way out is a control the officer has', () => {
        expect(flagWords('electorate_unknown', { status: ElectionStatus.Counting })).toEqual({
            reason: "No voter count was recorded when voting opened, so turnout can't be checked.",
            clears: 'Cancel it with a reason.',
        });
        expect(flagWords('missed', { status: ElectionStatus.Counting })).toEqual({
            reason: 'The count stopped while the clock was down.',
            clears: 'Count it again or cancel it.',
        });
    });

    it('an electoral officer is needed for a standing flag or a count waiting on a signature', () => {
        expect(needsOfficer({ status: ElectionStatus.Counted })).toBe(true);
        expect(needsOfficer({ status: ElectionStatus.Candidacy, flagReason: 'missed' })).toBe(true);
        expect(needsOfficer({ status: ElectionStatus.Cancelled, flagReason: 'missed' })).toBe(false);
        expect(needsOfficer({ status: ElectionStatus.Voting })).toBe(false);
    });
});

describe('the manual step and the next scheduled one', () => {
    it('offers the step for the status, and a recount only where one can finish', () => {
        const advanceVerb = (e: Parameters<typeof advanceStep>[0]) => advanceStep(e)?.verb ?? null;
        expect(advanceVerb({ status: ElectionStatus.Draft })).toBe('Open candidacy');
        expect(advanceVerb({ status: ElectionStatus.Candidacy })).toBe('Close nominations');
        expect(advanceVerb({ status: ElectionStatus.Voting })).toBe('Close polls');
        expect(advanceVerb({ status: ElectionStatus.Counting })).toBeNull();
        expect(advanceVerb({ status: ElectionStatus.Counting, flagReason: 'count_failed' })).toBe('Count again');
        expect(advanceVerb({ status: ElectionStatus.Counting, flagReason: 'missed' })).toBe('Count again');
        // No voter count on record: a recount would only flag again.
        expect(advanceVerb({ status: ElectionStatus.Counting, flagReason: 'electorate_unknown' })).toBeNull();
        expect(advanceVerb({ status: ElectionStatus.Counted })).toBeNull();
    });

    it('between nominations closing and voting opening, the step is opening voting', () => {
        const gap = { status: ElectionStatus.Candidacy, nominationsClosedAt: at(-HOUR) };
        expect(inVotingGap(gap)).toBe(true);
        expect(inVotingGap({ status: ElectionStatus.Candidacy })).toBe(false);
        expect(inVotingGap({ status: ElectionStatus.Voting, nominationsClosedAt: at(-HOUR) })).toBe(false);
        expect(advanceStep(gap)).toEqual({ verb: 'Open voting', title: 'Open voting now?', done: 'Voting opened', attributed: true });
        expect(advanceStep({ status: ElectionStatus.Counting, flagReason: 'missed' }))
            .toEqual({ verb: 'Count again', title: 'Count again?', done: 'Counted again', attributed: false });
    });

    it('reads the next step from the stored window for the status', () => {
        expect(nextStep(election({ status: ElectionStatus.Candidacy, candidacyEnd: at(DAY) }))).toEqual({ label: 'Nominations close', at: at(DAY) });
        expect(nextStep(election({ status: ElectionStatus.Voting, votingEnd: at(DAY) }))).toEqual({ label: 'Voting closes', at: at(DAY) });
        expect(nextStep(election({ status: ElectionStatus.Voting }))).toBeNull();
    });

    it('once nominations have closed, the next step is voting opening at its own time', () => {
        const gap = election({ status: ElectionStatus.Candidacy, candidacyEnd: at(-HOUR), votingStart: at(DAY), nominationsClosedAt: at(-HOUR) });
        expect(nextStep(gap)).toEqual({ label: 'Voting opens', at: at(DAY) });
        expect(scheduledFor(gap)).toBe(at(DAY));
        // No voting-opens time: voting opens as nominations close (already due).
        expect(nextStep({ ...gap, votingStart: undefined })).toEqual({ label: 'Voting opens', at: at(-HOUR) });
    });

    it('voting opens at the later of the two stored times, as the server reads it', () => {
        expect(votingOpensAt({ candidacyEnd: at(DAY), votingStart: at(2 * DAY) })).toBe(at(2 * DAY));
        expect(votingOpensAt({ candidacyEnd: at(2 * DAY), votingStart: at(DAY) })).toBe(at(2 * DAY));
        expect(votingOpensAt({ candidacyEnd: at(DAY) })).toBe(at(DAY));
        expect(votingOpensAt({ votingStart: at(DAY) })).toBe(at(DAY));
        expect(votingOpensAt({})).toBeUndefined();
    });
});

describe('results', () => {
    const asRecord = (e: Partial<ElectionRecordData>): GovElectionRecord => ({
        election: recordOf(e), candidates: { state: 'ok', data: [] }, turnout: null, me: { hasVoted: false, sealed: false, mayProject: false },
    });
    const officer = { id: 5, isOfficer: true };

    it('a legacy result (Concluded, no count, no certification) is offered to certify; a counted or certified one is not', () => {
        expect(officerOf(asRecord({ status: 'Concluded' }), officer).certify).toBe(true);
        expect(officerOf(asRecord({ status: 'Concluded', certifiedAt: at(-DAY) }), officer).certify).toBe(false);
        expect(officerOf(asRecord({ status: 'Concluded', countedAt: at(-DAY) }), officer).certify).toBe(false);
        expect(officerOf(asRecord({ status: 'Counted' }), officer).certify).toBe(true);
        expect(officerOf(asRecord({ status: 'Counted' }), officer).void).toBe(true);
        expect(officerOf(asRecord({ status: 'Concluded' }), officer).void).toBe(false);
    });
});

describe('who sees what', () => {
    it('counts show once the polls have closed, never while voting runs', () => {
        for (const s of ['Counted', 'Void', 'Runoff', 'Concluded']) expect(COUNTED_STATUSES.has(s), s).toBe(true);
        for (const s of ['Draft', 'Candidacy', 'Voting', 'Counting', 'Cancelled']) expect(COUNTED_STATUSES.has(s), s).toBe(false);
    });

    it('a Runoff parent is past; a count waiting on a signature is still active', () => {
        expect(isActiveElection(ElectionStatus.Runoff)).toBe(false);
        expect(isActiveElection(ElectionStatus.Counted)).toBe(true);
        expect(isActiveElection(ElectionStatus.Counting)).toBe(true);
        expect(isActiveElection(ElectionStatus.Void)).toBe(false);
    });

    it('the polls are open only in Voting and before the stored close', () => {
        expect(pollsOpen({ status: ElectionStatus.Voting, votingEnd: at(HOUR) }, NOW)).toBe(true);
        expect(pollsOpen({ status: ElectionStatus.Voting }, NOW)).toBe(true);
        expect(pollsOpen({ status: ElectionStatus.Voting, votingEnd: at(-60_000) }, NOW)).toBe(false);
        expect(pollsOpen({ status: ElectionStatus.Counting, votingEnd: at(HOUR) }, NOW)).toBe(false);
    });

    it('joins names the way a sentence does', () => {
        expect(joinNames([])).toBe('');
        expect(joinNames(['A'])).toBe('A');
        expect(joinNames(['A', 'B'])).toBe('A and B');
        expect(joinNames(['A', 'B', 'C'])).toBe('A, B and C');
    });
});
