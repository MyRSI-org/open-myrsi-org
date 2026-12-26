import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [], allUsers: [] }) }));

import CaseFileView, { type ApplicationSupport, type CaseFileProps, type InterviewKit } from '../components/views/peopleOps/caseFile/CaseFileView';
import { landPeopleCase, type CaseRead } from '../components/views/peopleOps/caseFile/caseFileModel';
import { AcceptDialog } from '../components/views/peopleOps/recruitment/RecruitmentDialogs';
import { acceptPayloadOf, placementPermsOf } from '../components/views/peopleOps/recruitment/decideModel';
import type { InterviewSheetView, RecruitmentRowView } from '../components/views/peopleOps/peopleOpsClient';
import type { CaseListRow, PeopleInterviewRow } from '../lib/peopleOpsReads';
import type { User } from '../types';

// =============================================================================
// The application case file runs every stage in place. Every stage of the org's pipeline is drawn in every state (open, held,
// declined part way, accepted, a member moving, no pipeline read); a done stage folds to its line and "N notes"; the stage it
// is on holds what it holds (the background at screening, the interviews held and their result at a conversation, the Decide
// box at the last), its acts as cards and its notes (the latest five, then Show all) with the composer. The forward act is
// named by the stage after; each act is hidden from one who may not use it. The Decide box: Accept and Decline as a real
// radio group, the placement per permission, the org's onboarding read-only, the sponsor, the confirm line with the probation
// that starts today and its end, the payload, what an accept did not do, and Decline's required reason. Recruitment's Accept
// dialog sends the same payload.
// =============================================================================

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const NOW = Date.parse('2026-12-10T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-000000000001';
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const ME = 10;
const APPLICANT = 9;
const SPONSOR = 5;

const STAGES = [
    { id: 's0', name: 'Review', stageType: 'review' },
    { id: 's1', name: 'Screening', stageType: 'screening' },
    { id: 's2', name: 'Interview', stageType: 'conversation' },
    { id: 's3', name: 'Decision', stageType: 'decision' },
].map((s, i) => ({ ...s, position: i, dueDays: null }));

const entry = (id: string, o: Record<string, unknown> = {}) => ({
    id, kind: 'note', internal: true, message: `Note ${id}`, authorId: ME, statementBy: null, named: null, link: null, action: 'entry', createdAt: ago(DAY), editedAt: null, ...o,
});
const moved = (id: string, to: string, days: number) => entry(id, { kind: 'stage', action: 'stage', message: `Moved to ${to} by Ada Kerr.`, createdAt: ago(days * DAY) });

const DECIDE = { opensTrack: true, probationDays: 30, checklist: ['Read the handbook', 'Fly with a mentor'], sponsor: { userId: SPONSOR, name: 'Ada Kerr', carried: true, notCarried: null }, clearanceCeiling: 1 };

function raw(file: Record<string, unknown> = {}, over: Record<string, unknown> = {}) {
    return {
        peopleCase: {
            view: 'full', canWrite: true,
            caseFile: {
                id: CASE_ID, kind: 'application', sensitivity: 'routine', subjectName: 'Wren Castell', subjectHandle: 'wren', subjectUserId: APPLICANT,
                applicantUserId: APPLICANT, complainantUserId: null, complainantWithheld: false, ownerId: ME, ladderStage: null,
                courtFromStage: null, outcome: null, outcomeReason: null, outcomeShown: null, decidedAt: null, decidedBy: null,
                allegation: null, createdAt: ago(10 * DAY), stageDueAt: null, ...file,
            },
            entries: [entry('e1', { createdAt: ago(9 * DAY) })], entriesNext: null,
            accessList: [{ userId: ME, canWrite: true, addedBy: ME, addedAt: ago(MIN), addedReason: null }],
            recused: [], recusedComplete: true, courtRef: null, appealId: null, decide: DECIDE, ...over,
        },
    };
}
const land = (r: unknown): CaseRead => landPeopleCase(r);

const row = (stageId: string, over: Partial<RecruitmentRowView> = {}, source = 'public_page'): RecruitmentRowView => ({
    id: CASE_ID, withheld: false, level: 'full', canWrite: true, kind: 'application', tier: 'routine',
    subject: { name: 'Wren Castell', handle: 'wren', userId: APPLICANT } as RecruitmentRowView['subject'], ladderStage: null, stageId, ownerId: ME,
    outcome: null, createdAt: ago(10 * DAY), stageDueAt: null, overdue: false,
    card: { source, vacancyId: null, matchMet: null, matchTotal: null, sponsorship: null, stageEnteredAt: null, priorBan: null } as RecruitmentRowView['card'],
    ...over,
});

const IV_OPEN = '00000000-0000-4000-8000-000000000301';
const IV_DONE = '00000000-0000-4000-8000-000000000302';
const ivRow = (id: string, over: Partial<PeopleInterviewRow> = {}): PeopleInterviewRow => ({
    id, withheld: false, applicationId: CASE_ID, candidateName: 'Wren Castell', scheduledAt: ago(-DAY), completedAt: null, status: 'Scheduled',
    templateId: 3, interviewerId: 8, panelIds: [ME], mayWrite: true, mayView: true, ...over,
} as PeopleInterviewRow);
const SHEET_OPEN: InterviewSheetView = {
    id: IV_OPEN, applicationId: CASE_ID, scheduledAt: ago(-DAY), completedAt: null, updatedAt: '2026-12-10T11:00:00.000Z',
    seat: 'panel', protocol: { id: 3, name: 'Joining chat' }, interviewerId: 8, panelIds: [ME],
    questions: [{ id: 31, text: 'Why us?', order: 0 }], answers: [], verdict: null,
};
const SHEET_DONE: InterviewSheetView = {
    ...SHEET_OPEN, id: IV_DONE, completedAt: '2026-12-06T20:00:00Z', seat: null,
    answers: [
        { questionId: 31, scorerId: 8, text: 'Cargo.', score: 5, updatedAt: '2026-12-06T20:00:00Z' },
        { questionId: 31, scorerId: ME, text: 'Cargo.', score: 4, updatedAt: '2026-12-06T20:00:00Z' },
    ],
    verdict: { recommended: true, sentence: 'Steady hands.', finalScore: null },
};
const kit = (over: Partial<InterviewKit> = {}): InterviewKit => ({
    loadSheet: vi.fn(async (id: string) => (id === IV_DONE ? SHEET_DONE : SHEET_OPEN)),
    protocolOf: () => ({ name: 'Joining chat', questions: 1 }),
    nameOf: (id: number) => ({ 8: 'Lead Officer', [ME]: 'Pilot Ten' } as Record<number, string>)[id] ?? 'A member',
    loadInterviewers: vi.fn(async () => []),
    confirm: vi.fn(async () => true),
    onReschedule: vi.fn(),
    timeZone: 'UTC',
    ...over,
});

const support = (stageId: string, over: Partial<ApplicationSupport> = {}, rowOver: Partial<RecruitmentRowView> = {}, source?: string): ApplicationSupport => ({
    readPipeline: vi.fn(async () => ({ stages: STAGES, row: row(stageId, rowOver, source) })),
    loadInterviews: vi.fn(async () => []),
    positionsOf: () => [], memberCount: 5, memberLimit: 50, cooldownDays: 30, ...over,
});
const LISTS = { units: [{ id: 4, name: 'Medical Wing', level: 0 }], ranks: [{ id: 2, name: 'Recruit', level: 0 }], clearances: [{ id: 1, name: 'Level 1', level: 1 }] };

function show(read: CaseRead | (() => CaseRead), held: string[], over: Partial<CaseFileProps> = {}) {
    const act = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({}));
    const load = vi.fn(async () => (typeof read === 'function' ? read() : read));
    const onToast = vi.fn();
    const props: CaseFileProps = {
        caseId: CASE_ID, now: NOW, selfId: ME, can: (p: string) => held.includes(p), load, act, onPeopleOps: vi.fn(), onCasework: vi.fn(),
        members: [], clearances: LISTS.clearances as never, ranks: LISTS.ranks as never, units: LISTS.units as never, finances: false, government: false, onToast, ...over,
    };
    render(<CaseFileView {...props} />);
    return { act, load, onToast };
}
const states = () => Array.from(document.querySelectorAll('[data-step]')).map((li) => li.getAttribute('data-step-state'));
const stepNames = () => Array.from(document.querySelectorAll('[data-step]')).map((li) => li.querySelector('h3')?.textContent);
const acts = () => Array.from(document.querySelectorAll('[data-decision]')).map((b) => b.getAttribute('data-decision'));
const card = (key: string) => document.querySelector(`[data-decision="${key}"]`) as HTMLElement;
const R = ['hr:recruiter'];

afterEach(cleanup);

describe('every stage drawn, in every state', () => {
    it('open at Screening: Review folds to its line and "N notes"; Screening is open (Now, since, its notes); Interview is next, Decision last', async () => {
        const entries = [entry('b', { createdAt: ago(DAY) }), moved('m1', 'Screening', 3), entry('a', { createdAt: ago(5 * DAY) })];
        show(land(raw({}, { entries })), R, { application: support('s1') });
        await waitFor(() => expect(stepNames()).toEqual(['Review', 'Screening', 'Interview', 'Decision']));
        expect(states()).toEqual(['done', 'now', 'next', 'last']);
        // The done stage: its line and its notes behind a fold.
        expect(screen.getByTestId('case-step-summary-0')).toHaveTextContent('Screening started 07 Dec');
        const fold = screen.getByTestId('case-step-fold-0');
        expect(fold).toHaveTextContent('1 note');
        expect(fold).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByTestId('case-step-log-0')).toBeNull();
        fireEvent.click(fold);
        expect(fold).toHaveAttribute('aria-expanded', 'true');
        expect(screen.getByTestId('case-step-log-0')).toHaveTextContent('Note a');
        // The stage it is on.
        expect(screen.getByTestId('case-step-tag-1')).toHaveTextContent('Now');
        expect(screen.getByTestId('case-step-since')).toHaveTextContent('Since 07 Dec');
        expect(screen.getByTestId('case-step-log-1')).toHaveTextContent('Note b');
        expect(screen.getByTestId('case-now-move')).toHaveTextContent('screen them');
        // The ones ahead, dim, each saying what happens there.
        expect(screen.getByTestId('case-step-tag-2')).toHaveTextContent('Next');
        expect(screen.getByTestId('case-step-ahead-2')).toHaveTextContent('Book the interview, hold it, then send it on.');
        expect(screen.getByTestId('case-step-tag-3')).toHaveTextContent('Last');
        expect(screen.getByTestId('case-step-ahead-3')).toHaveTextContent('Read what came before, then accept or decline.');
        // The open stage folds and opens as a button.
        const toggle = screen.getByTestId('case-step-toggle-1');
        expect(toggle).toHaveAttribute('aria-expanded', 'true');
        fireEvent.click(toggle);
        expect(toggle).toHaveAttribute('aria-expanded', 'false');
        expect(screen.queryByTestId('case-step-log-1')).toBeNull();
        expect(stepNames()).toHaveLength(4);
    });

    it('held: every stage still drawn, the hold on its stage', async () => {
        show(land(raw({ outcome: 'on_hold', outcomeReason: 'Waiting on Polaris.' })), R, { application: support('s0') });
        await waitFor(() => expect(stepNames()).toHaveLength(4));
        expect(states()).toEqual(['now', 'next', 'later', 'last']);
        expect(screen.getByTestId('case-step-tag-0')).toHaveTextContent('Held here');
        expect(screen.getByTestId('case-hold-reason')).toHaveTextContent('On hold: Waiting on Polaris.');
    });

    it('declined at Screening: the stages after it never reached, the outcome on the last with the reason and the line they read', async () => {
        const entries = [entry('d', { kind: 'decision', action: 'declined', message: 'Declined by Pilot Ten.', createdAt: ago(DAY) }), moved('m1', 'Screening', 3)];
        show(land(raw({ outcome: 'declined', outcomeReason: 'Not a fit.', outcomeShown: 'Thanks for applying.', decidedAt: '2026-12-09T10:00:00Z', decidedBy: ME }, { entries, decide: null })), R,
            { application: support('s1', {}, { outcome: 'declined' }) });
        await waitFor(() => expect(stepNames()).toHaveLength(4));
        expect(states()).toEqual(['done', 'done', 'not_reached', 'outcome']);
        expect(screen.getByTestId('case-step-summary-1')).toHaveTextContent('Declined here 09 Dec');
        expect(screen.getByTestId('case-step-ahead-2')).toHaveTextContent('It closed before this stage.');
        expect(screen.getByTestId('case-step-tag-3')).toHaveTextContent('Declined');
        expect(screen.getByTestId('case-decided-line')).toHaveTextContent('Declined 09 Dec');
        expect(screen.getByTestId('case-decided-reason')).toHaveTextContent('Not a fit.');
        expect(screen.getByTestId('case-decided-shown')).toHaveTextContent('"Thanks for applying."');
        expect(acts()).toEqual([]);
        expect(screen.queryByTestId('case-composer')).toBeNull();
        expect(screen.queryByTestId('case-decide')).toBeNull();
    });

    it('accepted: "Accepted <date> by", their unit and rank, the probation day, and Open their onboarding', async () => {
        const onOpenOnboarding = vi.fn();
        const loadTrack = vi.fn(async () => ({
            track: { id: 't1', userId: APPLICANT, caseId: CASE_ID, acceptedAt: ago(2 * DAY), startedAt: ago(2 * DAY), endsAt: new Date(NOW + 28 * DAY).toISOString(), sponsorUserId: SPONSOR, extendedAt: null, extensionReason: null, tickedItemIds: ['i1'] },
            checklist: 2,
        }));
        show(land(raw({ outcome: 'accepted', decidedAt: ago(2 * DAY), decidedBy: ME }, { decide: null, trackId: 't1' })), R, {
            application: support('s3', { loadTrack, onOpenOnboarding, memberLine: () => 'Medical Wing · Recruit' }, { outcome: 'accepted' }),
        });
        await waitFor(() => expect(states()).toEqual(['done', 'done', 'done', 'outcome']));
        expect(screen.getByTestId('case-decided-line')).toHaveTextContent('Accepted 08 Dec');
        expect(screen.getByTestId('case-decided-line')).toHaveTextContent('by');
        await waitFor(() => expect(screen.getByTestId('case-decided-placement')).toHaveTextContent('Medical Wing · Recruit · Probation day 3 of 30 · checklist 1 of 2'));
        // The one track the case read names, read by its id: no scan of the open tracks.
        expect(loadTrack).toHaveBeenCalledTimes(1);
        expect(loadTrack).toHaveBeenCalledWith('t1');
        fireEvent.click(screen.getByTestId('case-decided-open-onboarding'));
        expect(onOpenOnboarding).toHaveBeenCalledTimes(1);
    });

    it('a member moving: Screening is drawn, "Not needed", and the stage after it is next', async () => {
        show(land(raw({}, { decide: { opensTrack: false, probationDays: null, checklist: [], sponsor: null } })), R, { application: support('s0', {}, {}, 'member') });
        await waitFor(() => expect(stepNames()).toHaveLength(4));
        expect(states()).toEqual(['now', 'skipped', 'next', 'last']);
        expect(screen.getByTestId('case-step-tag-1')).toHaveTextContent('Not needed');
        expect(card('application_next')).toHaveTextContent('Invite to interview');
    });

    it('many notes: the latest five a page on the kit Pager, Newer and Older (no inner scroll box); the composer sits at the stage it is on', async () => {
        const entries = Array.from({ length: 8 }, (_, i) => entry(`n${i}`, { createdAt: ago((i + 1) * MIN) }));
        show(land(raw({}, { entries })), R, { application: support('s0') });
        const log = await screen.findByTestId('case-step-log-0');
        expect(within(log).getAllByRole('listitem')).toHaveLength(5);
        expect(log.className).not.toMatch(/overflow/);
        const pages = screen.getByTestId('case-step-pages-0');
        expect(within(pages).queryByRole('button', { name: /Show all/ })).toBeNull();
        fireEvent.click(within(pages).getByRole('button', { name: /Older/ }));
        expect(within(screen.getByTestId('case-step-log-0')).getAllByRole('listitem')).toHaveLength(3);
        expect(document.getElementById('case-step-0')).toContainElement(screen.getByTestId('case-composer'));
    });

    it('with no pipeline read (no recruiter), the file is one step, Application', async () => {
        show(land(raw()), [], { application: support('s0') });
        await screen.findByTestId('case-header');
        expect(stepNames()).toEqual(['Application']);
        expect(acts()).toEqual([]);
    });
});

describe('the acts: a card each, named by the stage after, hidden from one who may not', () => {
    it('before a screening stage: "Move to Screening", the filled card with its icon and line; Decline under "Other ways it ends"', async () => {
        show(land(raw()), R, { application: support('s0') });
        await waitFor(() => expect(acts()).toContain('application_next'));
        const next = card('application_next');
        expect(next).toHaveTextContent('Move to Screening');
        expect(next.className).toMatch(/border-accent/);
        expect(next.querySelector('i.fa-arrow-right')).not.toBeNull();
        expect(next.querySelector('[data-consequence]')).toHaveTextContent('Moves the application on a stage');
        expect(screen.getByTestId('case-step-acts-0')).toContainElement(next);
        expect(screen.getByTestId('case-ends')).toContainElement(card('application_decline'));
    });

    it('before a conversation: "Invite to interview" moves it and opens the booking form', async () => {
        const onSchedule = vi.fn();
        const { act } = show(land(raw()), R, { application: support('s1', { onSchedule }) });
        await waitFor(() => expect(acts()).toContain('application_next'));
        expect(card('application_next')).toHaveTextContent('Invite to interview');
        expect(card('application_next').querySelector('i.fa-calendar-plus')).not.toBeNull();
        fireEvent.click(card('application_next'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:move_stage', { caseId: CASE_ID, toStageId: 's2', baseStageId: 's1' }));
        await waitFor(() => expect(onSchedule).toHaveBeenCalledTimes(1));
    });

    it('before the last stage: "Ready to decide"', async () => {
        show(land(raw()), R, { application: support('s2') });
        await waitFor(() => expect(acts()).toContain('application_next'));
        expect(card('application_next')).toHaveTextContent('Ready to decide');
        expect(card('application_next').querySelector('i.fa-scale-balanced')).not.toBeNull();
    });

    it('none without hr:recruiter or without write, and no Decide box', async () => {
        show(land(raw()), [], { application: support('s3') });
        await screen.findByTestId('case-header');
        expect(acts()).toEqual([]);
        expect(screen.queryByTestId('case-decide')).toBeNull();
        cleanup();
        show(land(raw({}, { canWrite: false })), R, { application: support('s3') });
        await waitFor(() => expect(stepNames()).toHaveLength(4));
        expect(acts()).toEqual([]);
        expect(screen.queryByTestId('case-decide')).toBeNull();
    });
});

describe('the stage holds what it holds', () => {
    it('Screening: their background with this org (standing, earlier and open cases); Intelligence only for intel:view', async () => {
        const user = { id: APPLICANT, name: 'Wren Castell', reputation: 42, createdAt: '2026-03-01T00:00:00Z', certifications: [{ id: 1, name: 'Medic I' }], commendations: [] } as unknown as User;
        const earlier: CaseListRow = { id: 'other', withheld: false, level: 'row', canWrite: false, kind: 'conduct', tier: 'routine', subject: {} as never, ladderStage: null, stageId: null, ownerId: null, outcome: 'not_upheld', createdAt: '2026-06-01T00:00:00Z', stageDueAt: null, overdue: false };
        const loadDetail = vi.fn(async () => user);
        const loadCasework = vi.fn(async () => [earlier]);
        const screening = vi.fn(() => <p>Intel standing</p>);
        show(land(raw()), R, { application: support('s1', { loadDetail, loadCasework }), screening });
        await waitFor(() => expect(screen.getByTestId('case-background-reputation')).toHaveTextContent('42'));
        expect(loadDetail).toHaveBeenCalledWith(APPLICANT);
        expect(screen.getByTestId('case-background-standing')).toHaveTextContent('Medic I');
        await waitFor(() => expect(screen.getByTestId('case-background-cases')).toHaveTextContent('Earlier cases · 1'));
        expect(screen.getByTestId('case-background-open')).toHaveTextContent('No other open case about them.');
        expect(screen.queryByTestId('case-background-intel')).toBeNull();
        cleanup();
        show(land(raw()), [...R, 'intel:view'], { application: support('s1', { loadDetail, loadCasework }), screening });
        expect(await screen.findByTestId('case-background-intel')).toHaveTextContent('Intel standing');
    });

    it('Interview: the interviews held in place (Conduct opens the sheet there, each answer saved) and the result', async () => {
        const rows = [ivRow(IV_OPEN), ivRow(IV_DONE, { completedAt: '2026-12-06T20:00:00Z', status: 'Completed', panelIds: [8] })];
        const k = kit();
        const { act } = show(land(raw()), R, { application: support('s2', { interviewKit: k, loadInterviews: vi.fn(async () => rows) }) });
        await waitFor(() => expect(document.querySelector('[data-case-interviews]')).not.toBeNull());
        expect(document.getElementById('case-step-2')).toContainElement(document.querySelector('[data-case-interviews]') as HTMLElement);
        // The result of the one held: the verdict, the mean of every score, the sentence, each scorer's mean.
        await waitFor(() => expect(screen.getByTestId('case-interview-verdict')).toHaveTextContent('Recommended · 4.5 of 5'));
        expect(screen.getByTestId('case-interview-sentence')).toHaveTextContent('"Steady hands."');
        expect(screen.getByTestId('case-interview-scorers')).toHaveTextContent('5.0');
        // Conduct, in place.
        const conduct = await waitFor(() => {
            const el = document.querySelector(`[data-case-interview="${IV_OPEN}"] [data-verb="conduct"]`);
            expect(el).not.toBeNull();
            return el as HTMLElement;
        });
        fireEvent.click(conduct);
        const answer = await screen.findByTestId('interview-answer');
        fireEvent.change(answer, { target: { value: 'Flies cargo.' } });
        fireEvent.blur(answer);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:save_interview_answer', { interviewId: IV_OPEN, questionId: 31, text: 'Flies cargo.' }));
    });

    it('Decision: "The interview" above the Decide box, and the Interview stage\'s line says how it went', async () => {
        const rows = [ivRow(IV_DONE, { completedAt: '2026-12-06T20:00:00Z', status: 'Completed', panelIds: [8] })];
        show(land(raw()), R, { application: support('s3', { interviewKit: kit(), loadInterviews: vi.fn(async () => rows) }) });
        await screen.findByTestId('case-decide');
        await waitFor(() => expect(screen.getByTestId('case-decided-interview')).toHaveTextContent('Recommended · 4.5 of 5'));
        expect(screen.getByTestId('case-step-summary-2')).toHaveTextContent('Interview held 06 Dec · Recommended · 4.5 of 5');
    });
});

describe('the Decide box', () => {
    const ALL = [...R, 'admin:user:update', 'admin:user:manage_clearance'];

    it('Accept and Decline are a real radio group; neither form shows until one is chosen', async () => {
        show(land(raw()), R, { application: support('s3') });
        const group = await screen.findByRole('radiogroup', { name: 'Your decision' });
        expect(within(group).getAllByRole('radio')).toHaveLength(2);
        expect(group).toHaveTextContent('They join as a member.');
        expect(group).toHaveTextContent('It closes. You write the line they read.');
        expect(screen.queryByTestId('case-decide-accept')).toBeNull();
        expect(screen.queryByTestId('case-decide-decline')).toBeNull();
        // The box holds Accept and Decline: neither is a card as well.
        expect(acts()).toEqual([]);
    });

    it('Accept: Unit and Rank only with admin:user:update, Clearance only with admin:user:manage_clearance; the onboarding read-only; the sponsor', async () => {
        show(land(raw()), R, { application: support('s3') });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        expect(screen.queryByTestId('case-decide-unit')).toBeNull();
        expect(screen.queryByTestId('case-decide-clearance')).toBeNull();
        expect(screen.getByTestId('case-decide-probation')).toHaveTextContent('30 days');
        expect(screen.getByTestId('case-decide-checklist')).toHaveTextContent('Read the handbook');
        expect(screen.getByTestId('case-decide-sponsor')).toHaveTextContent('Ada Kerr');
        expect(screen.queryByTestId('case-decide-change-onboarding')).toBeNull();
        cleanup();
        show(land(raw()), [...R, 'admin:user:update'], { application: support('s3') });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        expect(screen.getByTestId('case-decide-unit')).toBeInTheDocument();
        expect(screen.getByTestId('case-decide-rank')).toBeInTheDocument();
        expect(screen.queryByTestId('case-decide-clearance')).toBeNull();
        expect(screen.getByTestId('case-decide-place')).toHaveTextContent('Leave any blank to set it later on their record.');
        cleanup();
        const onChangeOnboarding = vi.fn();
        show(land(raw()), [...R, 'admin:user:manage_clearance'], { application: support('s3', { onChangeOnboarding }) });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        expect(screen.queryByTestId('case-decide-unit')).toBeNull();
        expect(screen.getByTestId('case-decide-clearance')).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('case-decide-change-onboarding'));
        expect(onChangeOnboarding).toHaveBeenCalledTimes(1);
    });

    it('no sponsor named says so', async () => {
        show(land(raw({}, { decide: { ...DECIDE, sponsor: null } })), R, { application: support('s3') });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        expect(screen.getByTestId('case-decide-sponsor')).toHaveTextContent('No sponsor named.');
    });

    it('the confirm line names the placement, the sponsor and the probation that starts today and its end; Accept sends what was chosen', async () => {
        const { act } = show(land(raw()), ALL, { application: support('s3') });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        fireEvent.change(screen.getByTestId('case-decide-unit'), { target: { value: '4' } });
        fireEvent.change(screen.getByTestId('case-decide-rank'), { target: { value: '2' } });
        const confirm = screen.getByTestId('case-decide-confirm');
        expect(confirm).toHaveTextContent(/^Wren becomes a member now, in Medical Wing as Recruit, with .*Ada Kerr.* as sponsor\./);
        expect(confirm).toHaveTextContent('Their 30-day probation starts today and ends 9 Jan 2027.');
        expect(screen.getByTestId('case-decide-accept')).toHaveTextContent('Accept Wren');
        fireEvent.click(screen.getByTestId('case-decide-accept'));
        const expected = { caseId: CASE_ID, baseStageId: 's3', unitId: 4, rankId: 2 };
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:accept_application', expected));
        expect(acceptPayloadOf({ caseId: CASE_ID, stageId: 's3', internal: false, hasAccount: true }, {
            vacate: '', placement: { unitId: '4', rankId: '2', clearanceId: '' }, perms: placementPermsOf((p) => ALL.includes(p)),
        })).toEqual(expected);
    });

    it('after accepting: the toast says the probation, the outcome says what was done and names each part not done; focus lands on it', async () => {
        let decided = false;
        const accepted = land(raw({ outcome: 'accepted', decidedAt: ago(MIN), decidedBy: ME }, { decide: null }));
        const open = land(raw());
        const { act, onToast } = show(() => (decided ? accepted : open), ALL, { application: support('s3') });
        act.mockImplementation(async (action: unknown) => {
            if (action === 'hr:accept_application') decided = true;
            return { success: true, data: { trackId: 't1', probationEndsAt: '2027-01-09T12:00:00Z', sponsorUserId: SPONSOR, placed: ['unit'], notApplied: ['rank'], sponsorNotCarried: null, backfill: null } };
        });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        fireEvent.change(screen.getByTestId('case-decide-unit'), { target: { value: '4' } });
        fireEvent.change(screen.getByTestId('case-decide-rank'), { target: { value: '2' } });
        fireEvent.click(screen.getByTestId('case-decide-accept'));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith('Accepted. Their probation started today and ends 9 Jan 2027.', 'success'));
        const missed = await screen.findByTestId('case-decide-not-applied');
        expect(missed).toHaveTextContent('Their rank was not set.');
        expect(screen.getByTestId('case-decide-result')).toHaveTextContent('Medical Wing');
        expect(screen.getByTestId('case-decide-result-sponsor')).toHaveTextContent('Ada Kerr');
        expect(screen.queryByTestId('case-decide')).toBeNull();
        await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('case-decided-line')));
    });

    it('Decline: the reason is required (500), the line they read optional (280), the date they may apply again; it sends both', async () => {
        const { act } = show(land(raw()), R, { application: support('s3') });
        fireEvent.click(await screen.findByTestId('case-decide-choice-decline'));
        expect(screen.getByTestId('case-decide-reason')).toHaveAttribute('maxLength', '500');
        expect(screen.getByTestId('case-decide-shown')).toHaveAttribute('maxLength', '280');
        expect(screen.getByTestId('case-decide-cooldown')).toHaveTextContent('They may apply again from 9 Jan 2027.');
        const send = screen.getByTestId('case-decide-decline');
        expect(send).toHaveTextContent('Decline Wren');
        expect(send).toBeDisabled();
        fireEvent.change(screen.getByTestId('case-decide-reason'), { target: { value: '   ' } });
        expect(send).toBeDisabled();
        fireEvent.change(screen.getByTestId('case-decide-reason'), { target: { value: 'Not a fit.' } });
        fireEvent.click(send);
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:decline_application', { caseId: CASE_ID, reason: 'Not a fit.', shown: null, baseStageId: 's3' }));
    });
});

describe("Recruitment's Accept dialog sends the same payload", () => {
    it('the same parts, per the same permissions, as the case file\'s Decide box', async () => {
        const act = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ success: true, data: {} }));
        const can = (p: string) => p === 'admin:user:update';
        render(<AcceptDialog
            open applicant={{ caseId: CASE_ID, name: 'Wren Castell', stageId: 's3', internal: false, hasAccount: true, positions: [] }}
            memberCount={5} memberLimit={50} act={act} onDone={vi.fn()} onClose={vi.fn()} can={can} lists={LISTS}
            loadDecide={async () => DECIDE} now={NOW}
        />);
        expect(screen.queryByTestId('accept-dialog-clearance')).toBeNull();
        fireEvent.change(screen.getByTestId('accept-dialog-unit'), { target: { value: '4' } });
        fireEvent.change(screen.getByTestId('accept-dialog-rank'), { target: { value: '2' } });
        await waitFor(() => expect(screen.getByTestId('accept-dialog-confirm')).toHaveTextContent('Their 30-day probation starts today and ends 9 Jan 2027.'));
        expect(screen.getByTestId('accept-dialog-sponsor')).toHaveTextContent('Ada Kerr');
        fireEvent.click(screen.getByTestId('accept-dialog-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:accept_application', { caseId: CASE_ID, baseStageId: 's3', unitId: 4, rankId: 2 }));
    });
});

// =============================================================================
// The review's findings (12-10): the interviews worked wherever the case has them (v15 held them at every stage, decided
// too: Reopen and Reassign live nowhere else); "The interview" never says a verdict an interview reopened or deleted took
// back; their record opens from the screening background; the Decide facts that could not be read are said, and the accept
// still says the probation starts.
// =============================================================================

describe('the interviews are worked wherever the case has them', () => {
    const RM = ['hr:recruiter', 'hr:manager'];
    const verb = (id: string, v: string) => document.querySelector(`[data-case-interview="${id}"] [data-verb="${v}"]`);

    it('at Screening, an interview booked there: the list on the stage (Conduct, Reassign), Schedule in it and not a card as well', async () => {
        const onSchedule = vi.fn();
        show(land(raw()), RM, { application: support('s1', { interviewKit: kit(), onSchedule, loadInterviews: vi.fn(async () => [ivRow(IV_OPEN)]) }) });
        await waitFor(() => expect(document.querySelector('[data-case-interviews]')).not.toBeNull());
        expect(document.getElementById('case-step-1')).toContainElement(document.querySelector('[data-case-interviews]') as HTMLElement);
        await waitFor(() => expect(verb(IV_OPEN, 'conduct')).not.toBeNull());
        expect(verb(IV_OPEN, 'reassign')).not.toBeNull();
        expect(screen.getByTestId('case-background')).toBeInTheDocument();
        expect(acts()).not.toContain('application_schedule');
        expect(document.querySelector('[data-case-interviews] [data-verb="schedule"]')).not.toBeNull();
        expect(screen.queryByTestId('case-interviews-line')).toBeNull();
    });

    // Screening drew both "Invite to interview" and "Schedule an interview". One act books it: the invitation (it moves
    // the application and opens the booking form); scheduling lives with the interviews' list.
    it('at Screening with none booked: no list, and one act books the interview, the invitation', async () => {
        show(land(raw()), RM, { application: support('s1', { interviewKit: kit(), onSchedule: vi.fn() }) });
        await waitFor(() => expect(acts()).toContain('application_next'));
        expect(screen.getByText('Invite to interview')).toBeInTheDocument();
        expect(acts()).not.toContain('application_schedule');
        expect(screen.queryByText('Schedule an interview')).toBeNull();
        expect(document.querySelector('[data-case-interviews]')).toBeNull();
    });

    it('at Decision, a completed interview: the list beside the Decide box, with Reopen and Delete', async () => {
        const rows = [ivRow(IV_DONE, { completedAt: '2026-12-06T20:00:00Z', status: 'Completed', panelIds: [8] })];
        show(land(raw()), RM, { application: support('s3', { interviewKit: kit(), loadInterviews: vi.fn(async () => rows) }) });
        await screen.findByTestId('case-decide');
        await waitFor(() => expect(verb(IV_DONE, 'reopen')).not.toBeNull());
        expect(document.getElementById('case-step-3')).toContainElement(document.querySelector('[data-case-interviews]') as HTMLElement);
        expect(verb(IV_DONE, 'delete')).not.toBeNull();
    });

    it('a minimal pipeline (Applied, then Decided): an interview booked at Applied is conducted on the file', async () => {
        const MINIMAL = [{ id: 'a0', name: 'Applied', stageType: 'review', position: 0, dueDays: null }, { id: 'a1', name: 'Decided', stageType: 'decision', position: 1, dueDays: null }];
        show(land(raw()), RM, { application: { ...support('a0', { interviewKit: kit(), loadInterviews: vi.fn(async () => [ivRow(IV_OPEN)]) }), readPipeline: vi.fn(async () => ({ stages: MINIMAL, row: row('a0') })) } });
        await waitFor(() => expect(verb(IV_OPEN, 'conduct')).not.toBeNull());
        expect(document.getElementById('case-step-0')).toContainElement(document.querySelector('[data-case-interviews]') as HTMLElement);
    });

    it('decided: the list under the outcome, decided (Reopen and Delete; no Reschedule, Reassign or Schedule)', async () => {
        const rows = [ivRow(IV_DONE, { completedAt: '2026-12-06T20:00:00Z', status: 'Completed', panelIds: [8] }), ivRow(IV_OPEN)];
        show(land(raw({ outcome: 'accepted', decidedAt: ago(DAY), decidedBy: ME }, { decide: null })), RM, {
            application: support('s3', { interviewKit: kit(), onSchedule: vi.fn(), loadInterviews: vi.fn(async () => rows) }, { outcome: 'accepted' }),
        });
        await waitFor(() => expect(verb(IV_DONE, 'reopen')).not.toBeNull());
        expect(screen.getByTestId('case-decided')).toContainElement(document.querySelector('[data-case-interviews]') as HTMLElement);
        expect(verb(IV_DONE, 'delete')).not.toBeNull();
        expect(verb(IV_OPEN, 'reschedule')).toBeNull();
        expect(verb(IV_OPEN, 'reassign')).toBeNull();
        expect(document.querySelector('[data-case-interviews] [data-verb="schedule"]')).toBeNull();
    });

    it('decided with none held: no list', async () => {
        show(land(raw({ outcome: 'declined', decidedAt: ago(DAY), decidedBy: ME }, { decide: null })), RM, {
            application: support('s3', { interviewKit: kit() }, { outcome: 'declined' }),
        });
        await screen.findByTestId('case-decided');
        expect(document.querySelector('[data-case-interviews]')).toBeNull();
    });
});

describe('"The interview" never says a verdict that was taken back', () => {
    const completion = entry('c', { kind: 'note', action: 'interview_completed', message: 'Interview complete: recommended. Steady hands.', createdAt: ago(3 * DAY) });
    const reopened = entry('r', { kind: 'note', action: 'INTERVIEW', message: 'Interview reopened for editing.', createdAt: ago(DAY) });

    it('an interview reopened (scheduled again): at Decision, no verdict from the old completion line', async () => {
        show(land(raw({}, { entries: [reopened, completion] })), R, { application: support('s3', { interviewKit: kit(), loadInterviews: vi.fn(async () => [ivRow(IV_OPEN)]) }) });
        await screen.findByTestId('case-decide');
        await waitFor(() => expect(document.querySelector('[data-case-interviews]')).not.toBeNull());
        expect(screen.queryByTestId('case-interview-verdict')).toBeNull();
    });

    it('an interview deleted (the read answers none): no verdict from its completion line', async () => {
        show(land(raw({}, { entries: [completion] })), R, { application: support('s3', { interviewKit: kit(), loadInterviews: vi.fn(async () => []) }) });
        await screen.findByTestId('case-decide');
        await waitFor(() => expect(screen.getByTestId('case-interviews-line')).toHaveTextContent('none scheduled'));
        expect(screen.queryByTestId('case-interview-verdict')).toBeNull();
    });

    it('where the interviews are not read, the completion line still stands, unless a reopen came after it', async () => {
        show(land(raw({}, { entries: [completion] })), R, { application: support('s3', { loadInterviews: undefined }) });
        await waitFor(() => expect(screen.getByTestId('case-interview-verdict')).toHaveTextContent('Recommended'));
        cleanup();
        show(land(raw({}, { entries: [reopened, completion] })), R, { application: support('s3', { loadInterviews: undefined }) });
        await screen.findByTestId('case-decide');
        expect(screen.queryByTestId('case-interview-verdict')).toBeNull();
    });
});

describe('their record opens from the screening background', () => {
    it('lent (the record opens for this viewer, not a Client): "Open their record" opens it', async () => {
        const open = vi.fn();
        const openRecordOf = vi.fn(() => open);
        show(land(raw()), R, { application: support('s1', { openRecordOf, loadDetail: vi.fn(async () => ({ id: APPLICANT, reputation: 1 } as unknown as User)) }) });
        fireEvent.click(await screen.findByTestId('case-background-open-record'));
        expect(openRecordOf).toHaveBeenCalledWith(APPLICANT);
        expect(open).toHaveBeenCalledTimes(1);
    });

    it('not lent, or not for this applicant: no link', async () => {
        show(land(raw()), R, { application: support('s1', { openRecordOf: () => undefined }) });
        await screen.findByTestId('case-background');
        expect(screen.queryByTestId('case-background-open-record')).toBeNull();
    });
});

describe('the Decide facts that could not be read', () => {
    it('the box says so with Try again (the file read again); the confirm line still says the probation starts today', async () => {
        const { load } = show(land(raw({}, { decide: 'unreadable' })), R, { application: support('s3') });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        expect(screen.getByTestId('case-decide-confirm')).toHaveTextContent('Their probation starts today.');
        expect(screen.queryByTestId('case-decide-sponsor')).toBeNull();
        const calls = load.mock.calls.length;
        fireEvent.click(within(screen.getByTestId('case-decide')).getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(load.mock.calls.length).toBeGreaterThan(calls));
        expect(screen.getByTestId('case-decide-accept')).toBeEnabled();
    });
});

describe("Recruitment's Accept dialog says the probation before the facts are read", () => {
    const applicant = { caseId: CASE_ID, name: 'Wren Castell', stageId: 's3', internal: false, hasAccount: true, positions: [] };

    it('while the facts are read: Accept waits, and the confirm line already says the probation starts today', async () => {
        const act = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ success: true, data: {} }));
        render(<AcceptDialog open applicant={applicant} memberCount={5} memberLimit={50} act={act} onDone={vi.fn()} onClose={vi.fn()} loadDecide={() => new Promise(() => {})} now={NOW} />);
        expect(screen.getByTestId('accept-dialog-confirm')).toHaveTextContent('Their probation starts today.');
        expect(screen.getByTestId('accept-dialog-submit')).toBeDisabled();
        fireEvent.click(screen.getByTestId('accept-dialog-submit'));
        expect(act).not.toHaveBeenCalled();
    });

    it('a failed read: said with Try again; Accept may go on, and its line says the probation starts today', async () => {
        const act = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ success: true, data: {} }));
        render(<AcceptDialog open applicant={applicant} memberCount={5} memberLimit={50} act={act} onDone={vi.fn()} onClose={vi.fn()} loadDecide={async () => { throw new Error('down'); }} now={NOW} />);
        await waitFor(() => expect(screen.getByTestId('accept-dialog-submit')).toBeEnabled());
        expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
        expect(screen.getByTestId('accept-dialog-confirm')).toHaveTextContent('Their probation starts today.');
    });
});

// =============================================================================
// The second review (12-10, fix 2): the Clearance list offers only the levels the accepter may grant (the Decide facts'
// ceiling, the server's clamp): hidden, never offered and refused; a clearance the member already reads at is said as
// unchanged, never as placed; the outcome reads the one track the case read names.
// =============================================================================

describe('fix 2: the Clearance offered is what the accepter may grant; an unchanged clearance is said so', () => {
    const LEVELS = [{ id: 1, name: 'Official', level: 1 }, { id: 3, name: 'Secret', level: 3 }, { id: 5, name: 'Top Secret', level: 5 }];
    const CL = [...R, 'admin:user:manage_clearance'];
    const options = (id: string) => Array.from((screen.getByTestId(id) as HTMLSelectElement).options).filter((o) => o.value !== '').map((o) => o.textContent);
    const decideWith = (ceiling: unknown) => land(raw({}, { decide: { ...DECIDE, clearanceCeiling: ceiling } }));

    it('the Decide box lists the levels at or under the ceiling only; any lists all', async () => {
        show(decideWith(3), CL, { application: support('s3'), clearances: LEVELS });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        expect(options('case-decide-clearance')).toEqual(['Official', 'Secret']);
        cleanup();
        show(decideWith('any'), CL, { application: support('s3'), clearances: LEVELS });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        expect(options('case-decide-clearance')).toEqual(['Official', 'Secret', 'Top Secret']);
    });

    it('no level to grant, no ceiling, or facts not read: no Clearance field at all', async () => {
        for (const decide of [{ ...DECIDE, clearanceCeiling: 0 }, { ...DECIDE, clearanceCeiling: null }, 'unreadable']) {
            show(land(raw({}, { decide })), CL, { application: support('s3'), clearances: LEVELS });
            fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
            expect(screen.queryByTestId('case-decide-clearance')).toBeNull();
            cleanup();
        }
    });

    it('a clearance already held: the result says so, and never as placed', async () => {
        let decided = false;
        const accepted = land(raw({ outcome: 'accepted', decidedAt: ago(MIN), decidedBy: ME }, { decide: null }));
        const { act } = show(() => (decided ? accepted : decideWith(3)), CL, { application: support('s3'), clearances: LEVELS });
        act.mockImplementation(async (action: unknown) => {
            if (action === 'hr:accept_application') decided = true;
            return { success: true, data: { trackId: 't1', probationEndsAt: '2027-01-09T12:00:00Z', sponsorUserId: SPONSOR, placed: [], unchanged: ['clearance'], notApplied: [], sponsorNotCarried: null, backfill: null } };
        });
        fireEvent.click(await screen.findByTestId('case-decide-choice-accept'));
        fireEvent.change(screen.getByTestId('case-decide-clearance'), { target: { value: '3' } });
        fireEvent.click(screen.getByTestId('case-decide-accept'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:accept_application', { caseId: CASE_ID, baseStageId: 's3', clearanceLevelId: 3 }));
        expect(await screen.findByTestId('case-decide-result-unchanged')).toHaveTextContent('They already read at Secret, so their clearance was not changed.');
        expect(screen.getByTestId('case-decide-result')).not.toHaveTextContent(/^Placed|Placed /);
    });

    it("the outcome: a track id the server could not read says so; none read where the case names none", async () => {
        const loadTrack = vi.fn(async () => null);
        show(land(raw({ outcome: 'accepted', decidedAt: ago(DAY), decidedBy: ME }, { decide: null, trackId: 'unreadable' })), R, {
            application: support('s3', { loadTrack }, { outcome: 'accepted' }),
        });
        expect(await screen.findByText(/their onboarding/i)).toBeInTheDocument();
        expect(document.querySelector('[data-read-failed]')).not.toBeNull();
        cleanup();
        show(land(raw({ outcome: 'accepted', decidedAt: ago(DAY), decidedBy: ME }, { decide: null, trackId: null })), R, {
            application: support('s3', { loadTrack }, { outcome: 'accepted' }),
        });
        await waitFor(() => expect(screen.getByTestId('case-decided-line')).toBeInTheDocument());
        expect(document.querySelector('[data-read-failed]')).toBeNull();
        expect(loadTrack).not.toHaveBeenCalled();
    });

    it("Recruitment's Accept dialog lists the same levels, hides the field without a ceiling, and says an unchanged clearance", async () => {
        const act = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ success: true, data: { placed: [], unchanged: ['clearance'], notApplied: [] } }));
        const can = (p: string) => p === 'admin:user:manage_clearance';
        const dialog = (ceiling: unknown) => render(<AcceptDialog
            open applicant={{ caseId: CASE_ID, name: 'Wren Castell', stageId: 's3', internal: false, hasAccount: true, positions: [] }}
            memberCount={5} memberLimit={50} act={act} onDone={vi.fn()} onClose={vi.fn()} can={can} lists={{ ...LISTS, clearances: LEVELS }}
            loadDecide={async () => ({ ...DECIDE, clearanceCeiling: ceiling }) as never} now={NOW}
        />);
        dialog(null);
        await waitFor(() => expect(screen.getByTestId('accept-dialog-confirm')).toHaveTextContent('probation starts today'));
        expect(screen.queryByTestId('accept-dialog-clearance')).toBeNull();
        cleanup();
        dialog(1);
        await waitFor(() => expect(screen.getByTestId('accept-dialog-clearance')).toBeInTheDocument());
        expect(options('accept-dialog-clearance')).toEqual(['Official']);
        fireEvent.change(screen.getByTestId('accept-dialog-clearance'), { target: { value: '1' } });
        fireEvent.click(screen.getByTestId('accept-dialog-submit'));
        await waitFor(() => expect(act).toHaveBeenCalledWith('hr:accept_application', { caseId: CASE_ID, baseStageId: 's3', clearanceLevelId: 1 }));
        expect(await screen.findByTestId('accept-dialog-result-unchanged')).toHaveTextContent('They already read at Official, so their clearance was not changed.');
    });
});
