import { describe, it, expect } from 'vitest';
import {
    doneSummary, fileApplication, interviewHeldAt, interviewLineOf, notesWords, resultOfSheet, stageOfMove, stageStates, stageTag, stageVerb, verdictWords,
    type StageLike,
} from '../components/views/peopleOps/caseFile/applicationStages';
import { decisionsFor, landDecideOnly, landPeopleCase, type CaseEntryView } from '../components/views/peopleOps/caseFile/caseFileModel';
import { acceptUnchangedWords, clearanceGrantable } from '../lib/hireFollowUps';
import {
    NO_PLACEMENT, acceptAnswerOf, acceptConfirmWords, acceptMissedWords, acceptPayloadOf, acceptToastWords, declinePayloadOf, declineToastWords,
    firstNameOf, keyedLabels, offeredLists, offeredPlacement, placementNames, placementPermsOf, probationWords,
} from '../components/views/peopleOps/recruitment/decideModel';
import type { InterviewSheetView } from '../components/views/peopleOps/peopleOpsClient';

// =============================================================================
// The application case file, its pure halves: the log filed under the org's stages and each stage's state in every case
// state; a done stage's one line; the forward act named by what the next stage is; the Decide box's payload, confirm words
// (the probation that starts today and its end, the sponsor) and the answer's words, the same for the case file and
// Recruitment's dialogs. The screens: tests/applicationCaseFileScreen.test.tsx.
// =============================================================================

const NOW = Date.parse('2026-12-10T12:00:00Z');
const DAY = 86_400_000;
const at = (d: number) => new Date(NOW - d * DAY).toISOString();
const STAGES: StageLike[] = [
    { id: 's0', name: 'Review', stageType: 'review' },
    { id: 's1', name: 'Screening', stageType: 'screening' },
    { id: 's2', name: 'Interview', stageType: 'conversation' },
    { id: 's3', name: 'Decision', stageType: 'decision' },
];
const e = (id: string, o: Partial<CaseEntryView> = {}): CaseEntryView => ({
    id, kind: 'note', internal: true, message: id, authorId: 10, statementBy: null, named: null, link: null, action: 'entry', createdAt: at(1), editedAt: null, ...o,
});
const move = (id: string, to: string, d: number) => e(id, { kind: 'stage', action: 'stage', message: `Moved to ${to} by Ada Kerr.`, createdAt: at(d) });

describe('the log filed under the stages', () => {
    it('a move names its stage, the longest name first ("Interview" is not "Interview prep")', () => {
        const s = [...STAGES, { id: 's4', name: 'Interview prep', stageType: 'review' }];
        expect(stageOfMove('Moved to Interview prep by Ada.', s)).toBe(4);
        expect(stageOfMove('Moved to Interview, short of 1 check.', s)).toBe(2);
        expect(stageOfMove('Applied.', s)).toBe(-1);
    });

    it('files each entry where it was written, oldest first, with when each stage was left and entered', () => {
        // Newest first, as the read sends them.
        const log = [e('c', { createdAt: at(1) }), move('m2', 'Interview', 2), e('b', { createdAt: at(3) }), move('m1', 'Screening', 4), e('a', { createdAt: at(5) })];
        const f = fileApplication(log, STAGES, 2, true);
        expect((f.byStage.get(0) ?? []).map((x) => x.id)).toEqual(['a']);
        expect((f.byStage.get(1) ?? []).map((x) => x.id)).toEqual(['m1', 'b']);
        expect((f.byStage.get(2) ?? []).map((x) => x.id)).toEqual(['m2', 'c']);
        expect(f.left.get(0)).toEqual({ to: 1, at: at(4) });
        expect(f.left.get(1)).toEqual({ to: 2, at: at(2) });
        expect(f.entered.get(2)).toBe(at(2));
    });

    it('a log that does not walk to the card\'s stage is all filed under that stage, never guessed', () => {
        const f = fileApplication([move('m', 'Screening', 2), e('a', { createdAt: at(3) })], STAGES, 3, true);
        expect((f.byStage.get(3) ?? []).map((x) => x.id)).toEqual(['a', 'm']);
        expect(f.left.size).toBe(0);
    });
});

describe('every stage drawn, in every state', () => {
    it('open: done, now, next, then later and last', () => {
        expect(stageStates({ count: 4, at: 1, decided: false, endedAt: 1, skipped: new Set() })).toEqual(['done', 'now', 'next', 'last']);
        expect(stageStates({ count: 5, at: 0, decided: false, endedAt: 0, skipped: new Set() })).toEqual(['now', 'next', 'later', 'later', 'last']);
    });
    it('a member moving passes screening by: Not needed, and the stage after it is next', () => {
        expect(stageStates({ count: 4, at: 0, decided: false, endedAt: 0, skipped: new Set([1]) })).toEqual(['now', 'skipped', 'next', 'last']);
    });
    it('decided: the stages it passed, those it never reached, and the outcome on the last', () => {
        expect(stageStates({ count: 4, at: 1, decided: true, endedAt: 1, skipped: new Set() })).toEqual(['done', 'done', 'not_reached', 'outcome']);
        expect(stageStates({ count: 4, at: 3, decided: true, endedAt: 3, skipped: new Set() })).toEqual(['done', 'done', 'done', 'outcome']);
    });
    it('each tag in words', () => {
        expect(['now', 'done', 'next', 'last', 'later', 'skipped', 'not_reached'].map((s) => stageTag(s as never, false, null)))
            .toEqual(['Now', 'Done', 'Next', 'Last', 'Later', 'Not needed', 'Not reached']);
        expect(stageTag('now', true, 'on_hold')).toBe('Held here');
        expect(stageTag('outcome', false, 'accepted')).toBe('Accepted');
    });
    it("the Now line's verb is the stage's", () => {
        expect([0, 1, 2].map((i) => stageVerb(STAGES[i], false))).toEqual(['read what they wrote', 'screen them', 'hold the interview']);
        expect(stageVerb(STAGES[3], true)).toBe('decide');
    });
});

describe("a done stage's one line and its notes", () => {
    it('says how it was left: an invitation, a decision, a move back, a closing here', () => {
        expect(doneSummary({ stages: STAGES, index: 1, left: { to: 2, at: '2026-12-06T10:00:00Z' }, closedHere: null })).toBe('Invited to interview 06 Dec');
        expect(doneSummary({ stages: STAGES, index: 2, left: { to: 3, at: '2026-12-08T10:00:00Z' }, closedHere: null })).toBe('Sent to a decision 08 Dec');
        expect(doneSummary({ stages: STAGES, index: 0, left: { to: 1, at: '2026-12-02T10:00:00Z' }, closedHere: null })).toBe('Screening started 02 Dec');
        expect(doneSummary({ stages: STAGES, index: 2, left: { to: 1, at: '2026-12-07T10:00:00Z' }, closedHere: null })).toBe('Sent back to Screening 07 Dec');
        expect(doneSummary({ stages: STAGES, index: 1, left: null, closedHere: { outcome: 'declined', at: '2026-12-09T10:00:00Z' } })).toBe('Declined here 09 Dec');
        expect(doneSummary({ stages: STAGES, index: 0, left: null, closedHere: null })).toBe('Done');
    });
    it('a count only of a log all read', () => {
        expect([notesWords(0, true), notesWords(1, true), notesWords(12, true), notesWords(3, false), notesWords(0, false)])
            .toEqual(['No notes', '1 note', '12 notes', '3+ notes', 'Older notes']);
    });
});

describe('the interview result', () => {
    it("the sheet's verdict and the means, to one decimal, overall and each scorer's", () => {
        const sheet = {
            completedAt: '2026-12-06T20:00:00Z', verdict: { recommended: true, sentence: 'Steady hands.' },
            answers: [{ scorerId: 7, score: 4 }, { scorerId: 7, score: 5 }, { scorerId: 9, score: 3 }, { scorerId: 9, score: null }],
        } as unknown as InterviewSheetView;
        const r = resultOfSheet(sheet);
        expect(r).toMatchObject({ recommended: true, sentence: 'Steady hands.', mean: 4, byScorer: [{ userId: 7, mean: 4.5 }, { userId: 9, mean: 3 }] });
        expect(verdictWords(r!)).toBe('Recommended · 4.0 of 5');
        expect(resultOfSheet({ ...sheet, verdict: null } as InterviewSheetView)).toBeNull();
    });
    it("the log's completion line, where the sheet is not read", () => {
        expect(interviewLineOf(e('x', { action: 'interview_completed', message: 'Interview complete: not recommended. Too green.' }))).toEqual({ recommended: false, sentence: 'Too green.' });
        expect(interviewLineOf(e('y'))).toBeNull();
    });
});

describe('which conversation held the interview: the case says, or nothing is claimed', () => {
    const TALKS: StageLike[] = [
        { id: 't0', name: 'Review', stageType: 'review' }, { id: 't1', name: 'Chat', stageType: 'conversation' },
        { id: 't2', name: 'Interview', stageType: 'conversation' }, { id: 't3', name: 'Decision', stageType: 'decision' },
    ];
    const held = (o: Partial<Parameters<typeof interviewHeldAt>[0]>) => interviewHeldAt({
        entries: [], stages: TALKS, at: 3, complete: true, completedAt: at(4), stageEnteredAt: null, ...o,
    });

    it('completed after the card entered its stage: held there (the card\'s since)', () => {
        expect(held({ at: 2, stageEnteredAt: at(8) })).toBe(2);
        expect(held({ at: 1, stageEnteredAt: at(9) })).toBe(1);
    });

    it('completed before: the stage the log\'s moves had the case on then', () => {
        const log = [move('m3', 'Decision', 1), move('m2', 'Interview', 3), move('m1', 'Chat', 6)];
        // The card entered Decision after it completed: the log says, and it was still at Chat (Interview came a day later).
        expect(held({ entries: log, stageEnteredAt: at(1) })).toBe(1);
        expect(held({ entries: [move('m3', 'Decision', 1), move('m2', 'Interview', 5), move('m1', 'Chat', 6)] })).toBe(2);
        expect(held({ entries: [move('m3', 'Decision', 1), move('m2', 'Interview', 2), move('m1', 'Chat', 6)] })).toBe(1);
        // Without the interview's own time, its completion line's.
        const line = e('done', { action: 'interview_completed', message: 'Interview complete: recommended. Steady.', createdAt: at(4) });
        expect(held({ completedAt: null, entries: [move('m3', 'Decision', 1), line, move('m2', 'Interview', 2), move('m1', 'Chat', 6)] })).toBe(1);
    });

    it('the case cannot say: null, never a guess', () => {
        // No since, no log.
        expect(held({})).toBeNull();
        // A log with older pages unread whose oldest loaded move came after it.
        expect(held({ complete: false, entries: [move('m3', 'Decision', 1), move('m2', 'Interview', 2)] })).toBeNull();
        // A move that names no stage (renamed since), or a walk that does not end where the card is.
        expect(held({ entries: [move('m3', 'Decision', 1), move('m2', 'Talk', 5)] })).toBeNull();
        expect(held({ at: 2, entries: [move('m1', 'Chat', 6)] })).toBeNull();
        // A complete log with no moves while the card is past the first stage.
        expect(held({ at: 2 })).toBeNull();
        // No time at all.
        expect(held({ completedAt: null })).toBeNull();
    });
});

describe('the forward act, named by the stage after', () => {
    const base = { kind: 'application' as const, outcome: null, ladderStage: null, canWrite: true, can: (p: string) => p === 'hr:recruiter' };
    const forward = (next: { id: string; name: string; stageType?: string }, nextFinal = false, canSchedule = false) =>
        decisionsFor({ ...base, application: { next, final: false, nextFinal }, canSchedule }).find((d) => d.key === 'application_next');
    it('a conversation is "Invite to interview"; the last stage is "Ready to decide"; any other is "Move to <name>"; each the filled one', () => {
        expect(forward({ id: 's2', name: 'Interview', stageType: 'conversation' }, false, true)).toMatchObject({ label: 'Invite to interview', tone: 'primary', consequence: 'Moves them to Interview and opens the booking form.' });
        expect(forward({ id: 's2', name: 'Interview', stageType: 'conversation' })?.consequence).toBe('Moves them to Interview, where the interview is booked and held.');
        expect(forward({ id: 's3', name: 'Decision', stageType: 'decision' }, true)).toMatchObject({ label: 'Ready to decide', consequence: 'Moves it to Decision, where you accept or decline.' });
        expect(forward({ id: 's1', name: 'Screening', stageType: 'screening' })).toMatchObject({ label: 'Move to Screening', tone: 'primary' });
    });
    it('none for one who may not: no recruiter, or no write', () => {
        expect(decisionsFor({ ...base, can: () => false, application: { next: STAGES[1], final: false } })).toEqual([]);
        expect(decisionsFor({ ...base, canWrite: false, application: { next: STAGES[1], final: false } })).toEqual([]);
    });
});

describe('the Decide box: one payload, one confirm line, one reading of the answer', () => {
    const joining = { caseId: 'c1', stageId: 's3', internal: false, hasAccount: true };
    const all = placementPermsOf((p) => p === 'admin:user:update' || p === 'admin:user:manage_clearance');
    it('sends only the parts chosen that the viewer may set; none for an internal move or one with no account', () => {
        const placement = { unitId: '4', rankId: '', clearanceId: '2' };
        expect(acceptPayloadOf(joining, { vacate: '', placement, perms: all })).toEqual({ caseId: 'c1', baseStageId: 's3', unitId: 4, clearanceLevelId: 2 });
        expect(acceptPayloadOf(joining, { vacate: '', placement, perms: { unitRank: false, clearance: true } })).toEqual({ caseId: 'c1', baseStageId: 's3', clearanceLevelId: 2 });
        expect(acceptPayloadOf(joining, { vacate: '', placement: NO_PLACEMENT, perms: all })).toEqual({ caseId: 'c1', baseStageId: 's3' });
        expect(acceptPayloadOf({ ...joining, hasAccount: false }, { vacate: '', placement, perms: all })).toEqual({ caseId: 'c1', baseStageId: 's3' });
        expect(acceptPayloadOf({ ...joining, internal: true }, { vacate: '12', placement, perms: all })).toEqual({ caseId: 'c1', baseStageId: 's3', vacatePositionId: 12 });
    });
    it("the decline's reason and line, trimmed; the line is null when left blank", () => {
        expect(declinePayloadOf(joining, '  Not a fit. ', ' ')).toEqual({ caseId: 'c1', reason: 'Not a fit.', shown: null, baseStageId: 's3' });
    });
    it('the confirm line names the probation that starts today, its end, the placement and the sponsor', () => {
        const decide = { opensTrack: true, probationDays: 30, checklist: ['Read the handbook'], sponsor: { userId: 5, name: 'Ada Kerr', carried: true, notCarried: null }, clearanceCeiling: null };
        const w = acceptConfirmWords({ name: 'Wren', subject: joining, vacateName: null, placed: { unit: 'Medical Wing', rank: 'Recruit', clearance: null }, decide, now: NOW });
        expect(w).toEqual({ lead: 'Wren becomes a member now, in Medical Wing as Recruit', sponsorCarried: true, rest: ['Their 30-day probation starts today and ends 9 Jan 2027.'] });
        expect(probationWords(1, NOW)).toBe('Their 1-day probation starts today and ends 11 Dec 2026.');
        const declined = acceptConfirmWords({ name: 'Wren', subject: joining, vacateName: null, placed: { unit: null, rank: null, clearance: null }, decide: { ...decide, sponsor: { ...decide.sponsor, carried: false, notCarried: 'declined' } }, now: NOW });
        expect(declined.sponsorCarried).toBe(false);
        expect(declined.rest).toEqual(['They declined to sponsor, so no sponsor is set.', 'Their 30-day probation starts today and ends 9 Jan 2027.']);
        expect(acceptConfirmWords({ name: 'Wren', subject: { internal: false, hasAccount: false }, vacateName: null, placed: { unit: null, rank: null, clearance: null }, decide: null, now: NOW }).rest)
            .toEqual(['They have no account here yet, so no onboarding opens and no probation starts.']);
        expect(acceptConfirmWords({ name: 'Wren', subject: { internal: true, hasAccount: true }, vacateName: 'Medic', placed: { unit: null, rank: null, clearance: null }, decide: null, now: NOW }))
            .toMatchObject({ lead: 'Wren moves into the opening now', rest: ['They leave Medic, and you are asked next whether to advertise it.'] });
    });
    it("the answer: what was done, and each part not done in words", () => {
        const a = acceptAnswerOf({ trackId: 't1', probationEndsAt: '2027-01-09T12:00:00Z', sponsorUserId: 5, placed: ['unit'], notApplied: ['rank', 'clearance', 'bogus'], sponsorNotCarried: null, backfill: null });
        expect(a.notApplied).toEqual(['rank', 'clearance']);
        expect(acceptMissedWords(a)).toEqual(['Their rank was not set.', 'Their clearance was not set.']);
        expect(acceptToastWords(a)).toBe('Accepted. Their probation started today and ends 9 Jan 2027.');
        expect(acceptMissedWords(acceptAnswerOf({ notApplied: ['track'], sponsorNotCarried: 'no_track' })))
            .toEqual(['Their onboarding was not opened, so their probation has not started.', 'No onboarding opens, so no sponsor is set.']);
        expect(acceptToastWords(acceptAnswerOf({}))).toBe('Accepted.');
        expect(declineToastWords({ data: { reapplyAfter: '2027-01-09T00:00:00Z' } })).toMatch(/^Declined\./);
    });
    it('names and keys', () => {
        expect(firstNameOf('Wren Castell')).toBe('Wren');
        expect(firstNameOf('  ')).toBe('them');
        expect(keyedLabels(['a', 'b', 'a']).map((x) => x.key)).toEqual(['a#1', 'b#1', 'a#2']);
        const lists = { units: [{ id: 4, name: 'Medical Wing' }], ranks: [{ id: 2, name: 'Recruit' }], clearances: [{ id: 1, name: 'Level 1' }] };
        expect(placementNames(lists, { unitId: '4', rankId: '2', clearanceId: '1' }, { unitRank: true, clearance: false })).toEqual({ unit: 'Medical Wing', rank: 'Recruit', clearance: null });
    });
});

describe("the read's decide facts land by allowlist", () => {
    const read = (decide: unknown) => {
        const r = landPeopleCase({
            peopleCase: {
                view: 'full', canWrite: true, entries: [], entriesNext: null, accessList: [], recused: [], recusedComplete: true, courtRef: null, appealId: null, decide,
                caseFile: { id: 'c1', kind: 'application', sensitivity: 'routine', subjectName: 'Wren', subjectHandle: null, subjectUserId: null, applicantUserId: 9, complainantUserId: null, complainantWithheld: false, ownerId: 10, ladderStage: null, courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null, allegation: null, createdAt: at(3), stageDueAt: null },
            },
        });
        return r.view === 'full' ? r.decide : 'not full';
    };
    it('keeps the facts and drops anything else', () => {
        expect(read({ opensTrack: true, probationDays: 30, checklist: ['One', '', 3], sponsor: { userId: 5, name: 'Ada', carried: true, notCarried: 'declined', email: 'x' }, extra: 1 }))
            .toEqual({ opensTrack: true, probationDays: 30, checklist: ['One'], sponsor: { userId: 5, name: 'Ada', carried: true, notCarried: null }, clearanceCeiling: null });
        expect(read({ opensTrack: false, probationDays: 30, checklist: ['One'], sponsor: null })).toEqual({ opensTrack: false, probationDays: null, checklist: [], sponsor: null, clearanceCeiling: null });
        expect(read(null)).toBeNull();
        expect(read({ probationDays: 30 })).toBeNull();
    });
});

// The review's findings (12-10): the completion line a reopen took back is no result; the confirm line says the probation
// starts whatever the facts' read did; a case read whose Decide facts could not be read lands them as 'unreadable'.
describe('What the file says about a reopen, the probation and facts it could not read', () => {
    it('a completion line stands only where no reopen came after it', async () => {
        const { latestCompletionLine } = await import('../components/views/peopleOps/caseFile/useInterviewResult');
        const done = e('c', { action: 'interview_completed', message: 'Interview complete: not recommended. Too quiet.', createdAt: at(3) });
        const reopen = e('r', { action: 'INTERVIEW', message: 'Interview reopened for editing.', createdAt: at(2) });
        const again = e('c2', { action: 'interview_completed', message: 'Interview complete: recommended. Better.', createdAt: at(1) });
        expect(latestCompletionLine([done])).toEqual({ recommended: false, sentence: 'Too quiet.' });
        expect(latestCompletionLine([reopen, done])).toBeNull();
        expect(latestCompletionLine([again, reopen, done])).toEqual({ recommended: true, sentence: 'Better.' });
        expect(latestCompletionLine([e('d', { action: 'INTERVIEW', message: 'Interview cancelled/deleted.' }), done])).toEqual({ recommended: false, sentence: 'Too quiet.' });
    });

    it('a joining member with an account: the probation is said even with the facts not read (reading, or failed)', () => {
        const joining = { internal: false, hasAccount: true };
        const none = { unit: null, rank: null, clearance: null };
        expect(acceptConfirmWords({ name: 'Wren', subject: joining, vacateName: null, placed: none, decide: null, now: NOW }).rest).toEqual(['Their probation starts today.']);
        expect(acceptConfirmWords({ name: 'Wren', subject: { internal: false, hasAccount: false }, vacateName: null, placed: none, decide: null, now: NOW }).rest)
            .toEqual(['They have no account here yet, so no onboarding opens and no probation starts.']);
        expect(acceptConfirmWords({ name: 'Wren', subject: { internal: true, hasAccount: true }, vacateName: null, placed: none, decide: null, now: NOW }).rest.join(' ')).not.toMatch(/probation/);
    });

    it("the case read's 'unreadable' Decide facts land as such; anything else that is not facts is none", () => {
        const read = (decide: unknown) => {
            const r = landPeopleCase({ peopleCase: {
                view: 'full', canWrite: true, entries: [], entriesNext: null, accessList: [], recused: [], recusedComplete: true, courtRef: null, appealId: null, decide,
                caseFile: { id: 'x', kind: 'application', createdAt: at(1) },
            } });
            return r.view === 'full' ? r.decide : 'not full';
        };
        expect(read('unreadable')).toBe('unreadable');
        expect(read('other')).toBeNull();
        expect(read(null)).toBeNull();
    });
});

// The second review (12-10, fix 2): the Clearance list offers only what the accepter may grant (the facts' ceiling), the
// answer says a clearance that was already so, and the narrow reads land.
describe('fix 2: the clearance ceiling, an unchanged clearance, the narrow reads', () => {
    const facts = (clearanceCeiling: unknown, opensTrack = true) => landDecideOnly({ peopleCaseDecide: { opensTrack, probationDays: 30, checklist: [], sponsor: null, clearanceCeiling } });

    it('the ceiling lands as sent: any, a whole level of 0 or more; anything else, or no track, is none', () => {
        expect(facts('any')).toMatchObject({ clearanceCeiling: 'any' });
        expect(facts(3)).toMatchObject({ clearanceCeiling: 3 });
        expect(facts(0)).toMatchObject({ clearanceCeiling: 0 });
        for (const bad of [-1, 2.5, '3', 'all', null, undefined, Infinity]) expect(facts(bad)).toMatchObject({ clearanceCeiling: null });
        expect(facts('any', false)).toMatchObject({ clearanceCeiling: null });
    });

    it('the facts alone land as the full read\'s do; unreadable stays so; an answer that is none throws', () => {
        expect(landDecideOnly({ peopleCaseDecide: 'unreadable' })).toBe('unreadable');
        expect(landDecideOnly({ peopleCaseDecide: null })).toBeNull();
        expect(() => landDecideOnly({ peopleCase: {} })).toThrow();
        expect(() => landDecideOnly(null)).toThrow();
    });

    it('a level is offered only at or under the ceiling: none while the facts are not read, or where none is granted', () => {
        const lists = { units: [], ranks: [], clearances: [{ id: 1, name: 'Official', level: 1 }, { id: 3, name: 'Secret', level: 3 }, { id: 5, name: 'Top Secret', level: 5 }] };
        const names = (f: Parameters<typeof offeredLists>[1]) => offeredLists(lists, f).clearances.map((c) => c.name);
        expect(names(facts(3) as never)).toEqual(['Official', 'Secret']);
        expect(names(facts('any') as never)).toEqual(['Official', 'Secret', 'Top Secret']);
        expect(names(facts(0) as never)).toEqual([]);
        expect(names(facts(null) as never)).toEqual([]);
        expect(names(null)).toEqual([]);
        expect(clearanceGrantable(3, 3)).toBe(true);
        expect(clearanceGrantable(4, 3)).toBe(false);
        expect(clearanceGrantable(NaN, 'any')).toBe(true);
        expect(clearanceGrantable(NaN, 9)).toBe(false);
        expect(clearanceGrantable(1, undefined)).toBe(false);
    });

    it('only what is offered is sent: a picked id no longer in its list is left blank', () => {
        const lists = { units: [{ id: 4, name: 'Wing' }], ranks: [], clearances: [{ id: 1, name: 'Official', level: 1 }] };
        expect(offeredPlacement(lists, { unitId: '4', rankId: '2', clearanceId: '5' })).toEqual({ unitId: '4', rankId: '', clearanceId: '' });
        expect(offeredPlacement(lists, { unitId: '', rankId: '', clearanceId: '1' })).toEqual({ unitId: '', rankId: '', clearanceId: '1' });
    });

    it('the answer lands what was already so, by allowlist, and says it in words', () => {
        const a = acceptAnswerOf({ placed: ['unit'], unchanged: ['clearance', 'bogus'], notApplied: [] });
        expect(a.placed).toEqual(['unit']);
        expect(a.unchanged).toEqual(['clearance']);
        expect(acceptAnswerOf({}).unchanged).toEqual([]);
        expect(acceptUnchangedWords(a.unchanged, { clearance: 'Secret' })).toEqual(['They already read at Secret, so their clearance was not changed.']);
        expect(acceptUnchangedWords(a.unchanged, { clearance: null })).toEqual(['They already read at that level, so their clearance was not changed.']);
        expect(acceptUnchangedWords([], { clearance: 'Secret' })).toEqual([]);
    });

    it("the case read's own track id lands: an id, 'unreadable', else none; only on an application", () => {
        const read = (trackId: unknown, kind = 'application') => {
            const r = landPeopleCase({ peopleCase: {
                view: 'full', canWrite: true, entries: [], entriesNext: null, accessList: [], recused: [], recusedComplete: true, courtRef: null, appealId: null, decide: null, trackId,
                caseFile: { id: 'x', kind, createdAt: at(1) },
            } });
            return r.view === 'full' ? r.trackId : 'not full';
        };
        expect(read('t1')).toBe('t1');
        expect(read('unreadable')).toBe('unreadable');
        for (const bad of [5, '', null, undefined, {}]) expect(read(bad)).toBeNull();
        expect(read('t1', 'conduct')).toBeNull();
    });
});
