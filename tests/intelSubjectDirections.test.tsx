import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, within, act, cleanup, fireEvent } from '@testing-library/react';

// =============================================================================
// The Intelligence directions (owner, 1 Dec 2026): the subject file. The threat assessment is the header's hero (each
// word, and an assessment the reader cannot read said in words, never a 0); the reader's marking closes the file; the AI
// read keeps its own tab and is never in the overview; the record is one timeline, records, withheld rows and the word's
// moves newest first; nothing withheld is named; the acts sit by who may use them; and the head holds on a phone. Each rule
// fails if it is undone.
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    user: null as unknown,
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            const a = h.answers[q.split('&')[0]];
            return typeof a === 'function' ? (a as (q: string) => unknown)(q) : a;
        },
    },
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Unrestricted' }, { level: 3, name: 'Confidential' }, { level: 4, name: 'Secret' }] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => `D:${String(iso ?? '').slice(0, 10)}`, time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: () => true, currentUser: h.user }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: vi.fn() }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-member-chip="">{person?.name}</span>,
    MemberAvatar: () => null,
}));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

import SubjectFile from '../components/views/intel/SubjectFile';
import { SubjectChipGateContext } from '../components/shared/ui/surface/subjectChipGate';
import { readingMarking } from '../components/views/intel/shell/intelShellModel';
import { stepChart, withMoves, heroDetail, lastMoveLine, pageLower, type WordChange } from '../components/views/intel/subjectFileModel';
import { chronology } from '../components/views/intel/intelScreensModel';
import { INTEL_CHANGES_SHOWN, type IntelRecordRow, type IntelSubjectFile, type IntelWithheldRow } from '../lib/intelReads';
import type { IntelAssessment } from '../lib/intelAssessment';
import type { IntelWord } from '../lib/intelVocab';

const SUBJ = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 86_400_000;
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();

const checked = (over: Partial<Extract<IntelAssessment, { state: 'checked' }>> = {}): IntelAssessment => ({
    state: 'checked', word: 'hostile', clearsAll: true, score: 7, confidence: 'confirmed', reporters: 4, nextStepAt: null, clockAt: iso(6 * DAY), held: false,
    path: null, override: null, computedAt: iso(60_000),
    lines: [{ kind: 'corroboration', value: 3, level: 0, markers: [], members: 4, reports: 5 }],
    ...over,
});
const record = (over: Partial<IntelRecordRow> = {}): IntelRecordRow => ({
    id: 'r1', subjectId: SUBJ, kind: 'report', origin: 'local', state: 'accepted', sureness: 'first_hand', level: 0, markers: [], summary: 'Holding at the inner ring.',
    tags: [], evidenceUrls: [], place: null, occurredAt: iso(2 * HOUR), createdAt: iso(2 * HOUR), filer: { id: 7, name: 'Rin Calloway', avatarUrl: null },
    sourceLabel: null, own: false, acceptedAt: null, acceptedBy: null, acceptedByFiler: false, rejectedAt: null, rejectedReason: null, withdrawnAt: null, weightless: false,
    carriedThreat: null, taskId: null, requestId: null, bulletinId: null, endsAt: null, ...over,
});
const withheld = (over: Partial<IntelWithheldRow> = {}): IntelWithheldRow => ({ kind: 'report', level: 4, at: iso(30 * HOUR), reason: 'clearance', grantor: 'intel_officer', ...over });
const meta = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };
const file = (over: Partial<IntelSubjectFile> = {}): IntelSubjectFile => ({
    subject: { id: SUBJ, kind: 'org', handle: 'VANTAREACH', createdAt: iso(70 * DAY) }, assessment: checked(), overrideBy: null, records: 3, above: 0,
    withheld: [], withheldMeta: meta, advisories: [], advisoriesMeta: meta, bulletins: [], bulletinsMeta: meta, tasks: [], tasksMeta: meta, watching: false, changes: [], aiRead: null, citedBy: null,
    ...over,
});
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

type Props = Partial<React.ComponentProps<typeof SubjectFile>>;
const renderFile = (over: Props = {}) => render(
    <SubjectChipGateContext value={{ canOpen: true, open: () => undefined }}>
        <SubjectFile id={SUBJ} tab="assessment" onTab={() => undefined} onIndex={() => undefined} onTag={() => undefined} canWatch canManage={false} {...over} />
    </SubjectChipGateContext>,
);

beforeEach(() => {
    h.answers = {
        intel_subject: { intelSubject: file() },
        intel_subject_records: { intelSubjectRecords: [record()], intelSubjectRecordsNext: null },
    };
    h.user = { clearanceLevel: { level: 4, name: 'Secret' }, limitingMarkers: [{ code: 'MED', name: 'Medical' }] };
});
afterEach(cleanup);

describe('the hero: the threat assessment in the header', () => {
    const cases: Array<[IntelWord, number, string]> = [
        ['hostile', 7, 'Computed · score 7, the threshold is 6'],
        ['caution', 4, 'Computed · score 4, the threshold is 4'],
        ['watch', 2, 'Computed · score 2, the threshold is 2'],
        ['unknown', 1, 'Computed · score 1'],
        ['clear', -1, 'Computed · score -1'],
        ['trusted', -3, 'Computed · score -3'],
    ];
    for (const [word, score, detail] of cases) {
        it(`${word}: the word, its score against the word's threshold, the confidence, under the Threat assessment heading`, async () => {
            h.answers.intel_subject = { intelSubject: file({ assessment: checked({ word, score }) }) };
            renderFile();
            await settle();
            const hero = screen.getByRole('region', { name: 'Threat assessment' });
            expect(within(hero).getByTestId('subject-standing')).toHaveAttribute('data-standing', word);
            expect(within(hero).getByTestId('subject-standing')).toHaveTextContent(detail);
            expect(within(hero).getByText('Confidence')).toBeInTheDocument();
            expect(within(hero).getByText('Recomputed 02:41')).toBeInTheDocument();
        });
    }

    it('an assessment not on file reads Not checked in words: no score, no dial, no 0 anywhere in the hero', async () => {
        h.answers.intel_subject = { intelSubject: file({ assessment: { state: 'not_checked' } }) };
        renderFile();
        await settle();
        const hero = screen.getByRole('region', { name: 'Threat assessment' });
        expect(within(hero).getByTestId('subject-standing')).toHaveAttribute('data-standing', 'not-checked');
        expect(hero).toHaveTextContent('Not checked');
        expect(hero).toHaveTextContent('No assessment on file yet');
        expect(hero.querySelector('[role="meter"], [data-size]')).toBeNull();
        expect(hero.textContent).not.toMatch(/\b0\b/);
        expect(screen.queryByTestId('subject-word-over-time')).toBeNull();
    });

    it('a score withheld from the reader is said as withheld, never drawn as 0 on a dial', async () => {
        h.answers.intel_subject = { intelSubject: file({ assessment: checked({ score: null, confidence: null, computedAt: null, path: null }) }) };
        renderFile();
        await settle();
        const hero = screen.getByRole('region', { name: 'Threat assessment' });
        expect(hero).toHaveTextContent('Computed · the score is above your clearance');
        expect(hero.querySelector('[data-size]')).toBeNull();
        expect(hero.textContent).not.toMatch(/\b0\b/);
        expect(heroDetail(checked({ score: null }))).not.toMatch(/\d/);
    });

    it('the newest move the reader may see is said under the word, and the word over time is drawn from the moves', async () => {
        h.answers.intel_subject = { intelSubject: file({ changes: [
            { from: 'caution', to: 'hostile', cause: 'accept', at: iso(4 * DAY) },
            { from: 'watch', to: 'caution', cause: 'accept', at: iso(12 * DAY) },
        ] }) };
        renderFile();
        await settle();
        expect(screen.getByTestId('subject-moved')).toHaveTextContent(`Up from Caution on D:${iso(4 * DAY).slice(0, 10)}`);
        const chart = screen.getByTestId('subject-word-over-time');
        expect(within(chart).getByRole('img').getAttribute('aria-label')).toMatch(/^Over the last 30 days: Watch to Caution on .*, Caution to Hostile on /);
        expect([...chart.querySelectorAll('[data-step-move]')].map((e) => e.getAttribute('data-step-move'))).toEqual(['caution', 'hostile']);
    });

    it('no line under the word when the newest move the reader may see did not end on it (a later move, or an override, above them)', async () => {
        // A later move to Hostile is withheld: the newest visible one went Watch to Caution, so no "Up from Watch" under HOSTILE.
        h.answers.intel_subject = { intelSubject: file({ assessment: checked({ word: 'hostile' }), changes: [
            { from: 'watch', to: 'caution', cause: 'accept', at: iso(10 * DAY) },
        ] }) };
        renderFile();
        await settle();
        expect(screen.getByTestId('subject-standing')).toHaveAttribute('data-standing', 'hostile');
        expect(screen.queryByTestId('subject-moved')).toBeNull();
        cleanup();
        // An override the reader does not clear: its word is shown, its change is not; the decay below it says nothing here.
        h.answers.intel_subject = { intelSubject: file({ assessment: checked({ word: 'hostile', clearsAll: false }), changes: [
            { from: 'caution', to: 'watch', cause: 'decay', at: iso(10 * DAY) },
        ] }) };
        renderFile();
        await settle();
        expect(screen.queryByTestId('subject-moved')).toBeNull();
        const day = (x: string) => x.slice(0, 10);
        expect(lastMoveLine([{ from: 'caution', to: 'watch', cause: 'decay', at: iso(DAY) }], 'hostile', day)).toBeNull();
        expect(lastMoveLine([{ from: 'caution', to: 'watch', cause: 'decay', at: iso(DAY) }], 'watch', day)).toEqual({ text: `Down from Caution on ${day(iso(DAY))}`, way: 'down' });
        expect(lastMoveLine([{ from: null, to: 'watch', cause: 'override', at: iso(DAY) }], 'watch', day)).toEqual({ text: `Assessed on ${day(iso(DAY))}`, way: 'set' });
    });
});

describe('the marking closes the file', () => {
    it("the reader's own marking, as the shell writes it, at the file's foot", async () => {
        renderFile();
        await settle();
        const foot = screen.getByTestId('subject-marking-foot');
        expect(within(foot).getByRole('note', { name: 'Your clearance' })).toHaveTextContent(readingMarking(h.user as never));
        expect(foot).toHaveTextContent('MED');
        // It closes the file: after the page's tabs and their panel.
        expect(foot.compareDocumentPosition(screen.getByRole('tabpanel')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    });
});

describe('the AI read keeps its own tab', () => {
    const read = { summary: 'Runs the Yela belt as a toll lane.', model: 'gemini-2.5-flash', generatedAt: iso(HOUR) };

    it('never in the overview: the assessment tab holds no AI summary, the tab strip offers it', async () => {
        h.answers.intel_subject = { intelSubject: file({ aiRead: read }) };
        renderFile({ canManage: true });
        await settle();
        expect(screen.getByRole('tab', { name: 'AI summary' })).toHaveAttribute('aria-selected', 'false');
        expect(screen.queryByText(read.summary)).toBeNull();
        expect(document.querySelector('[data-ai-read]')).toBeNull();
    });

    it('on its own tab it is the page: no timeline, no working beside it', async () => {
        h.answers.intel_subject = { intelSubject: file({ aiRead: read }) };
        renderFile({ tab: 'ai' });
        await settle();
        const panel = screen.getByRole('tabpanel');
        expect(within(panel).getByText(read.summary)).toBeInTheDocument();
        expect(within(panel).queryByRole('heading', { name: 'Reporting timeline' })).toBeNull();
        expect(panel.querySelector('[data-verdict-working]')).toBeNull();
    });
});

describe('the record: one timeline', () => {
    it('records, withheld rows and the word\'s moves in one line, newest first; a move at a record\'s instant comes before it', async () => {
        h.answers.intel_subject = { intelSubject: file({
            above: 1,
            withheld: [withheld({ at: iso(2 * DAY) })],
            changes: [
                { from: 'caution', to: 'hostile', cause: 'accept', at: iso(5 * HOUR) },
                { from: 'watch', to: 'caution', cause: 'decay', at: iso(2.5 * DAY) },
            ],
        }) };
        h.answers.intel_subject_records = { intelSubjectRecords: [
            record({ id: 'new', occurredAt: iso(HOUR), createdAt: iso(HOUR) }),
            record({ id: 'mid', state: 'unverified', occurredAt: iso(5 * HOUR), createdAt: iso(5 * HOUR) }),
            record({ id: 'old', occurredAt: iso(3 * DAY), createdAt: iso(3 * DAY), origin: 'ext', filer: null, sourceLabel: 'Lighthouse feed' }),
        ], intelSubjectRecordsNext: null };
        renderFile({ tab: 'record' });
        await settle();
        const order = [...document.querySelectorAll('[data-record], [data-move], [data-withheld-entry]')].map((e) => e.getAttribute('data-record') ?? (e.hasAttribute('data-move') ? `move:${e.getAttribute('data-move')}` : 'withheld'));
        expect(order).toEqual(['new', 'move:up', 'mid', 'withheld', 'move:up', 'old']);
        // Each record with its source and its state: our member's chip, a partner's label.
        expect(document.querySelector('[data-record="mid"]')).toHaveTextContent('Rin Calloway');
        expect(document.querySelector('[data-record="mid"]')).toHaveTextContent('Unverified');
        expect(document.querySelector('[data-record="old"]')).toHaveTextContent('Lighthouse feed');
        expect(document.querySelector('[data-record="old"]')).toHaveTextContent('Accepted');
    });

    it('a move dated between two pages is drawn once, on the page its date falls in', () => {
        const at = (d: string) => `2026-10-${d}T12:00:00.000Z`;
        const move: WordChange = { from: null, to: 'caution', cause: 'accept', at: at('07') };
        const rows1 = [record({ id: 'a', occurredAt: at('10') }), record({ id: 'b', occurredAt: at('08') })];
        const rows2 = [record({ id: 'c', occurredAt: at('05') })];
        const page1 = chronology(rows1, [], { upper: null, last: false });
        const page2 = chronology(rows2, [], { upper: at('08'), last: true });
        expect(withMoves(page1, [move], { upper: null, lower: pageLower(rows1), last: false }).filter((e) => e.kind === 'move')).toHaveLength(0);
        expect(withMoves(page2, [move], { upper: at('08'), lower: pageLower(rows2), last: true }).map((e) => e.kind)).toEqual(['move', 'record']);
    });

    // The server pages the record by filing; the timeline places a record by when it happened, and a filer or an editor sets that.
    const day = (d: string) => `2026-10-${d}T12:00:00.000Z`;
    const drawn = () => [...document.querySelectorAll('[data-record], li[data-move], [data-withheld-entry]')]
        .map((e) => e.getAttribute('data-record') ?? (e.hasAttribute('data-move') ? 'move' : 'withheld'));

    it('a record filed late: a page is bounded below by its last row in the server\'s order, so a move is drawn once, beside the withheld row of its date', async () => {
        h.answers.intel_subject = { intelSubject: file({ records: 3, above: 1, withheld: [withheld({ at: day('06') })], changes: [{ from: 'watch', to: 'caution', cause: 'accept', at: day('06') }] }) };
        h.answers.intel_subject_records = (q: string) => (q.includes('before=c1')
            ? { intelSubjectRecords: [record({ id: 'c', occurredAt: day('04'), createdAt: day('04') })], intelSubjectRecordsNext: null }
            : { intelSubjectRecords: [record({ id: 'a', occurredAt: day('01'), createdAt: day('10') }), record({ id: 'b', occurredAt: day('08'), createdAt: day('08') })], intelSubjectRecordsNext: 'c1' });
        renderFile({ tab: 'record' });
        await settle();
        // Page 1 is the 8th and later (its last row, b): the move and the withheld row of the 6th are not on it.
        expect(drawn()).toEqual(['b', 'a']);
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await settle();
        expect(drawn()).toEqual(['move', 'withheld', 'c']);
    });

    it('a later page whose last row is newer than the page before\'s hands on the lower bound, so nothing is drawn twice', async () => {
        h.answers.intel_subject = { intelSubject: file({ records: 4, above: 1, withheld: [withheld({ at: day('02') })], changes: [{ from: 'watch', to: 'caution', cause: 'accept', at: day('02') }] }) };
        h.answers.intel_subject_records = (q: string) => (q.includes('before=c2')
            ? { intelSubjectRecords: [record({ id: 'd', occurredAt: day('03'), createdAt: day('03') })], intelSubjectRecordsNext: null }
            : q.includes('before=c1')
            ? { intelSubjectRecords: [record({ id: 'c', occurredAt: day('05'), createdAt: day('05') })], intelSubjectRecordsNext: 'c2' }
            : { intelSubjectRecords: [record({ id: 'x', occurredAt: day('09'), createdAt: day('10') }), record({ id: 'a', occurredAt: day('01'), createdAt: day('09') })], intelSubjectRecordsNext: 'c1' });
        renderFile({ tab: 'record' });
        await settle();
        // Page 1 runs down to the 1st (its last row, a, filed late): the move and the withheld row of the 2nd are on it.
        expect(drawn()).toEqual(['x', 'move', 'withheld', 'a']);
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await settle();
        expect(drawn()).toEqual(['c']);
        // Page 3 is bounded above by the 1st (the lowest so far), not by the 5th (page 2's own last row).
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await settle();
        expect(drawn()).toEqual(['d']);
    });

    it('a file with moves and no record row (an officer\'s word, an advisory alone, every record removed) draws its moves on The record, the one timeline', async () => {
        h.answers.intel_subject = { intelSubject: file({ records: 0, changes: [{ from: null, to: 'hostile', cause: 'advisory', at: iso(45 * DAY) }] }) };
        h.answers.intel_subject_records = { intelSubjectRecords: [], intelSubjectRecordsNext: null };
        renderFile({ tab: 'record' });
        await settle();
        expect([...document.querySelectorAll('[data-move]')].map((e) => e.getAttribute('data-move'))).toEqual(['set']);
        expect(document.querySelector('[data-move]')).toHaveTextContent('On an advisory');
        expect(screen.queryByText('Nothing on this file is yours to read yet.')).toBeNull();
        cleanup();
        // The assessment draws no timeline at all (owner, 7 Dec): no move, no record, no withheld row; the newest record is
        // named in words, here none yet, and leads to The record.
        renderFile();
        await settle();
        expect(document.querySelector('[data-move], [data-record], [data-withheld-entry], [data-timeline]')).toBeNull();
        expect(screen.getByTestId('subject-newest')).toHaveTextContent('None yet');
        expect(screen.getByTestId('subject-open-record')).toBeInTheDocument();
        cleanup();
        // No record, no withheld row and no move: The record says so.
        h.answers.intel_subject = { intelSubject: file({ records: 0 }) };
        renderFile({ tab: 'record' });
        await settle();
        expect(screen.getByText('Nothing on this file is yours to read yet.')).toBeInTheDocument();
    });

    it('the record and the assessment are apart: the timeline is The record\'s alone, the assessment holds the working and the advisories', async () => {
        h.answers.intel_subject = { intelSubject: file({ above: 1, withheld: [withheld()], changes: [{ from: 'watch', to: 'hostile', cause: 'accept', at: iso(5 * HOUR) }] }) };
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ id: 'ra' })], intelSubjectRecordsNext: null };
        renderFile();
        await settle();
        const panel = screen.getByRole('tabpanel');
        expect(panel.querySelector('[data-timeline]')).toBeNull();
        expect(panel.querySelector('[data-record], [data-move], [data-withheld-entry]')).toBeNull();
        expect(panel.querySelector('[data-verdict-working]')).not.toBeNull();
        expect(within(panel).getByTestId('subject-advisories')).toBeInTheDocument();
        expect(screen.getByTestId('subject-newest')).toHaveTextContent(/^Newest recordReport, /);
        cleanup();
        renderFile({ tab: 'record' });
        await settle();
        const recordTab = screen.getByRole('tabpanel');
        expect(recordTab.querySelectorAll('[data-timeline]')).toHaveLength(1);
        expect(recordTab.querySelector('[data-record="ra"]')).not.toBeNull();
        expect(recordTab.querySelector('[data-move]')).not.toBeNull();
        expect(recordTab.querySelector('[data-withheld-entry]')).not.toBeNull();
        expect(recordTab.querySelector('[data-verdict-working]')).toBeNull();
        expect(within(recordTab).queryByTestId('subject-advisories')).toBeNull();
    });

    it('the oldest move sent is not the first assessment: below it, the timeline says earlier moves are not shown', async () => {
        const full = Array.from({ length: INTEL_CHANGES_SHOWN }, (_, i): WordChange => ({ from: i % 2 ? 'caution' : 'watch', to: i % 2 ? 'watch' : 'caution', cause: 'accept', at: iso((i + 1) * DAY) }));
        h.answers.intel_subject = { intelSubject: file({ records: 2, changes: full }) };
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ id: 'old1', occurredAt: iso(60 * DAY), createdAt: iso(60 * DAY) }), record({ id: 'old2', occurredAt: iso(90 * DAY), createdAt: iso(90 * DAY) })], intelSubjectRecordsNext: null };
        renderFile({ tab: 'record' });
        await settle();
        const order = [...document.querySelectorAll('[data-record], [data-move], [data-moves-cut]')].map((e) => e.getAttribute('data-record') ?? (e.hasAttribute('data-moves-cut') ? 'cut' : 'move'));
        expect(order).toEqual([...Array<string>(INTEL_CHANGES_SHOWN).fill('move'), 'cut', 'old1', 'old2']);
        expect(document.querySelector('[data-moves-cut]')).toHaveTextContent('Earlier moves of the threat assessment are not shown');
        cleanup();
        // Fewer than the most the file sends, the oldest moving from a word: changes above the reader filled the read's window,
        // or hid the move before it. The words are said all the same.
        h.answers.intel_subject = { intelSubject: file({ records: 2, changes: full.slice(0, 10) }) };
        renderFile({ tab: 'record' });
        await settle();
        const ten = [...document.querySelectorAll('[data-record], li[data-move], [data-moves-cut]')].map((e) => e.getAttribute('data-record') ?? (e.hasAttribute('data-moves-cut') ? 'cut' : 'move'));
        expect(ten).toEqual([...Array<string>(10).fill('move'), 'cut', 'old1', 'old2']);
        cleanup();
        // The oldest move sent is the first assessment: the read reached it, so the history is whole, full list or not.
        for (const n of [INTEL_CHANGES_SHOWN, INTEL_CHANGES_SHOWN - 1, 1]) {
            const whole = full.slice(0, n).map((c, i): WordChange => (i === n - 1 ? { ...c, from: null } : c));
            h.answers.intel_subject = { intelSubject: file({ records: 2, changes: whole }) };
            renderFile({ tab: 'record' });
            await settle();
            expect(document.querySelectorAll('li[data-move]')).toHaveLength(n);
            expect(document.querySelector('[data-moves-cut]')).toBeNull();
            cleanup();
        }
    });

    it('the words sit on the page that holds the oldest move sent, at the top of a page wholly older, and nowhere on a page wholly newer', () => {
        const at = (d: string) => `2026-10-${d}T12:00:00.000Z`;
        const full = Array.from({ length: INTEL_CHANGES_SHOWN }, (_, i): WordChange => ({ from: 'watch', to: 'caution', cause: 'accept', at: `2026-10-${String(30 - i).padStart(2, '0')}T06:00:00.000Z` }));
        const edge = full[full.length - 1].at; // 11 Oct, 06:00
        // Page 1 (the 25th to the 12th): wholly newer than the oldest move sent.
        const rows1 = [record({ id: 'a', occurredAt: at('25') }), record({ id: 'b', occurredAt: at('12') })];
        const page1 = chronology(rows1, [], { upper: null, last: false });
        expect(withMoves(page1, full, { upper: null, lower: pageLower(rows1), last: false }).some((e) => e.kind === 'moves-cut')).toBe(false);
        // Page 2 (below the 12th's noon, down to the 9th): holds the oldest move; the words come straight below it.
        const rows2 = [record({ id: 'c', occurredAt: at('11') }), record({ id: 'd', occurredAt: at('09') })];
        const page2 = chronology(rows2, [], { upper: at('12'), last: false });
        const two = withMoves(page2, full, { upper: at('12'), lower: pageLower(rows2), last: false });
        expect(two.map((e) => (e.kind === 'record' ? e.row.id : e.kind))).toEqual(['move', 'c', 'move', 'moves-cut', 'd']);
        expect(two.find((e) => e.kind === 'moves-cut')?.at).toBe(edge);
        // Page 3 (the 8th and older): wholly older; the words open it.
        const rows3 = [record({ id: 'e', occurredAt: at('05') })];
        const page3 = chronology(rows3, [], { upper: at('09'), last: true });
        expect(withMoves(page3, full, { upper: at('09'), lower: pageLower(rows3), last: true }).map((e) => (e.kind === 'record' ? e.row.id : e.kind))).toEqual(['moves-cut', 'e']);
    });
});

describe('nothing withheld is named', () => {
    it('a withheld row says its kind, level, date and reason; never the record, its filer or an id; associates withheld are a count', async () => {
        h.answers.intel_subject = { intelSubject: file({ above: 1, withheld: [withheld({ at: iso(30 * HOUR), reason: 'caveat' })] }) };
        renderFile({ tab: 'record' });
        await settle();
        const held = document.querySelector('[data-withheld-entry]') as HTMLElement;
        expect(held).toHaveTextContent('Under a caveat you do not hold');
        expect(held).toHaveTextContent('Secret');
        for (const s of ['Holding at the inner ring', 'Rin Calloway', 'VANTAREACH', 'r1', SUBJ]) expect(held.outerHTML).not.toContain(s);
        cleanup();
        const associate = (n: number, handle: string, records: number) => ({ subject: { id: `a55c0000-0000-4000-8000-00000000000${n}`, kind: 'person', handle }, word: 'caution', records });
        h.answers.intel_subject_associates = { intelAssociates: [associate(1, 'corvane_x', 6), associate(2, 'tessaly', 3), associate(3, 'brann_o', 2)], intelAssociatesNext: null, intelAssociatesTotal: 3, intelAssociatesWithheld: 3 };
        renderFile({ tab: 'associates' });
        await settle();
        expect(screen.getByTestId('associates-withheld')).toHaveTextContent(/^3 more are withheld from you\.$/);
        expect(screen.getByTestId('associates-total')).toHaveTextContent('3 you can open');
        // The weight rule is each row's own records against the page's strongest: full, half and a third.
        expect(document.querySelector('[data-associate-weight="6"]')).toHaveStyle({ width: '100%' });
        expect(document.querySelector('[data-associate-weight="3"]')).toHaveStyle({ width: '50%' });
        expect(document.querySelector('[data-associate-weight="2"]')).toHaveStyle({ width: '33%' });
    });
});

describe('the acts, by who may use them', () => {
    const bar = () => document.querySelector('[data-page-bar-actions]') as HTMLElement;
    const names = (el: HTMLElement) => within(el).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());

    it('a reader: Copy handle and Watch in the bar; no Override, Reopen, Delete or record tools anywhere', async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ id: 'ra', state: 'accepted' })], intelSubjectRecordsNext: null };
        renderFile();
        await settle();
        expect(names(bar())).toEqual(['Copy handle', 'Watch']);
        expect(document.querySelector('[data-verdict-working]')).not.toBeNull();
        expect(screen.queryByTestId('verdict-override')).toBeNull();
        cleanup();
        renderFile({ tab: 'record' });
        await settle();
        expect(document.querySelector('[data-record="ra"]')).not.toBeNull();
        expect(document.querySelector('[data-record-reopen], [data-record-delete], [data-record-edit], [data-record-pick]')).toBeNull();
    });

    it('the shell\'s two acts join the bar where it offers them, the primary last; an officer has Override in the working and Reopen on a decided record', async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ id: 'ra', state: 'accepted' }), record({ id: 'ru', state: 'unverified', occurredAt: iso(HOUR) })], intelSubjectRecordsNext: null };
        renderFile({ onFile: () => undefined, onBulletin: () => undefined, override: { maxLevel: 3 }, canReopen: true });
        await settle();
        expect(names(bar())).toEqual(['Copy handle', 'Watch', 'Raise bulletin', 'File report']);
        const working = document.querySelector('[data-verdict-working]') as HTMLElement;
        expect(within(working).getByTestId('verdict-override')).toBeInTheDocument();
        expect(bar().querySelector('[data-testid="verdict-override"]')).toBeNull();
        cleanup();
        // The record rows are The record's: Reopen sits there.
        renderFile({ tab: 'record', canReopen: true });
        await settle();
        expect([...document.querySelectorAll('[data-record-reopen]')].map((e) => e.getAttribute('data-record-reopen'))).toEqual(['ra']);
    });

    it('intel:manage: Delete on each record and the record tools on The record', async () => {
        renderFile({ tab: 'record', canManage: true });
        await settle();
        expect(document.querySelector('[data-record-delete="r1"]')).not.toBeNull();
        expect(document.querySelector('[data-record-pick="r1"]')).not.toBeNull();
    });
});

describe('on a phone', () => {
    it('the identity and the hero stack in one column, the hero\'s parts too; the chart scales with its box', async () => {
        h.answers.intel_subject = { intelSubject: file({ changes: [{ from: 'caution', to: 'hostile', cause: 'accept', at: iso(4 * DAY) }] }) };
        renderFile();
        await settle();
        const head = screen.getByTestId('subject-head');
        expect(head).toHaveClass('grid-cols-1');
        expect([...head.classList].filter((c) => c.startsWith('grid-cols-[')).length).toBe(0);
        const inner = screen.getByTestId('subject-hero').parentElement as HTMLElement;
        expect(inner).toHaveClass('grid-cols-1');
        const svg = within(screen.getByTestId('subject-word-over-time')).getByRole('img');
        expect(svg).toHaveAttribute('preserveAspectRatio', 'none');
        expect(svg).toHaveClass('w-full');
        expect(svg.getAttribute('width')).toBeNull();
        // Copy handle is an icon with its name, so the bar's acts fit a phone's width.
        expect(screen.getByTestId('subject-copy-handle')).toHaveAccessibleName('Copy handle');
        expect(screen.getByTestId('subject-copy-handle').textContent?.trim()).toBe('');
    });

    /**
     * The axis as a browser lays it out: the chart `px` wide, the labels in MonoLabel xs (9.5px mono, 0.6em a glyph and 0.06em
     * of tracking), Now centred on its line and the end's date at the right edge.
     */
    const layAxis = (px: number) => vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const glyph = 9.5 * 0.66;
        const box = (left: number, width: number) => ({ left, right: left + width, width, top: 0, bottom: 14, height: 14, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
        if (this.hasAttribute('data-step-now')) return box((parseFloat(this.style.left) / 100) * px - 1.5 * glyph, 3 * glyph);
        if (this.hasAttribute('data-step-end')) { const w = (this.textContent ?? '').length * glyph; return box(px - w, w); }
        return box(0, 0);
    });
    const endDate = async (aheadDays: number, px: number) => {
        const path = [{ word: 'hostile' as const, at: iso(6 * DAY) }, { word: 'caution' as const, at: new Date(NOW + aheadDays * DAY).toISOString() }];
        h.answers.intel_subject = { intelSubject: file({ assessment: checked({ path, nextStepAt: path[1].at }) }) };
        const spy = layAxis(px);
        renderFile();
        await settle();
        const end = screen.getByTestId('subject-word-over-time').querySelector('[data-step-end]') as HTMLElement;
        spy.mockRestore();
        cleanup();
        return { state: end.getAttribute('data-step-end'), hidden: end.classList.contains('invisible') };
    };

    it('the axis hides the end date where it would run into Now, judged in pixels: a 390 phone a week ahead, never by a share of the width', async () => {
        // 390 wide: a 248px chart. A last step seven days ahead puts Now at 77% of the width, where the end date runs into it.
        expect(await endDate(7, 248)).toEqual({ state: 'hidden', hidden: true });
        expect(await endDate(2, 248)).toEqual({ state: 'hidden', hidden: true });
        // 320 wide: a 178px chart, still within reach a fortnight ahead.
        expect(await endDate(14, 178)).toEqual({ state: 'hidden', hidden: true });
        // The same week ahead on a wide chart has room; and on a phone a step far enough ahead does too.
        expect(await endDate(7, 700)).toEqual({ state: 'shown', hidden: false });
        expect(await endDate(20, 248)).toEqual({ state: 'shown', hidden: false });
    });
});

describe('the word over time, drawn only from what the file read', () => {
    const a = (over: Partial<Extract<IntelAssessment, { state: 'checked' }>> = {}) => checked(over);

    it('a stretch is known from the word the window opened on, between moves whose words meet, and to now on today\'s word', () => {
        const c = stepChart([
            { from: 'unknown', to: 'watch', cause: 'accept', at: iso(40 * DAY) },
            { from: 'watch', to: 'caution', cause: 'accept', at: iso(20 * DAY) },
            { from: 'caution', to: 'hostile', cause: 'accept', at: iso(5 * DAY) },
        ], a(), NOW)!;
        expect(c.segments.map((s) => s.word)).toEqual(['watch', 'caution', 'hostile']);
        expect(c.segments[0].from).toBe(NOW - 30 * DAY);
        expect(c.segments[2].to).toBe(NOW);
        expect(c.rows).toEqual(['hostile', 'caution', 'watch']);
        expect(c.moves.map((m) => m.to)).toEqual(['caution', 'hostile']);
    });

    it('a move the reader does not clear leaves its stretch blank, never filled with a guess', () => {
        // Watch to Caution is hidden: the next visible move starts from Caution, so Watch's stretch does not run up to it.
        const c = stepChart([
            { from: 'unknown', to: 'watch', cause: 'accept', at: iso(25 * DAY) },
            { from: 'caution', to: 'hostile', cause: 'accept', at: iso(5 * DAY) },
        ], a(), NOW)!;
        expect(c.segments.map((s) => s.word)).toEqual(['hostile']);
        expect(c.segments.some((s) => s.word === 'watch' && s.to === NOW - 5 * DAY)).toBe(false);
    });

    it('the path ahead is dashed, from now; nothing to draw is no chart at all', () => {
        const ahead = stepChart([], a({ path: [{ word: 'hostile', at: iso(3 * DAY) }, { word: 'caution', at: new Date(NOW + 4 * DAY).toISOString() }] }), NOW)!;
        expect(ahead.segments.every((s) => s.ahead && s.from >= NOW)).toBe(true);
        expect(ahead.segments.map((s) => s.word)).toEqual(['hostile', 'caution']);
        expect(stepChart([], a(), NOW)).toBeNull();
        expect(stepChart([{ from: 'watch', to: 'hostile', cause: 'accept', at: iso(40 * DAY) }], a(), NOW)).toBeNull();
        expect(stepChart([{ from: 'watch', to: 'hostile', cause: 'accept', at: iso(4 * DAY) }], { state: 'not_checked' }, NOW)).toBeNull();
    });
});
