import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// Intelligence directions (1 Dec): the review queue as the verifier's workbench, in TWO columns (not the three drawn),
// with the desk items the hub gave up quiet above it.
//   - two columns at lg: the report, the classification and the acts in one; what accepting will do and the subject's other
//     waiting reports in the other; nothing in a third;
//   - the server's preview drawn as the threat word moving on its scale, before and after, and no scale for a word it lacks;
//   - levels offered at or below the reader's own, whatever the ladder holds;
//   - each desk item only for who may act on it, from the reads that already exist, and no line for a read that failed;
//   - one column below lg in document order: the report, the classification, the preview, then the acts.
// =============================================================================

const h = vi.hoisted(() => ({
    reader: { id: 5, level: 2, held: [1] as number[], bypass: false, board: false },
    perms: new Set<string>(['intel:view', 'intel:create', 'intel:verify']),
    reads: {} as Record<string, unknown>,
    asked: [] as string[],
    act: vi.fn(),
    toast: vi.fn(),
    refresh: null as (() => void) | null,
}));

const LADDER = [
    { level: 0, name: 'Unrestricted' }, { level: 1, name: 'Internal' }, { level: 2, name: 'Restricted' },
    { level: 3, name: 'Confidential' }, { level: 4, name: 'Secret' }, { level: 5, name: 'Top' },
];
const MARKERS = [{ id: 1, name: 'Security branch', code: 'SEC' }];

vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => {
        h.asked.push(q);
        const key = Object.keys(h.reads).find((k) => q.startsWith(k));
        if (!key) throw new Error(`no read for ${q}`);
        const v = typeof h.reads[key] === 'function' ? (h.reads[key] as (q: string) => unknown)(q) : h.reads[key];
        if (v instanceof Error) throw v;
        return v;
    },
    intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
    statusOf: () => null,
    wordsOf: (_e: unknown, f: string) => f,
    useIntelRefresh: (fn: () => void, on?: string) => { if (on === 'intel' && h.refresh === null) h.refresh = fn; },
    useIntelReader: () => ({ reader: h.reader, ladder: LADDER, markers: MARKERS, can: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: (action: string, payload: Record<string, unknown>) => h.act(action, payload) }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.toast, confirm: async () => true }) }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="subject-chip">{subject.handle}</span> }));
vi.mock('../components/views/intel/RecordQuestions', () => ({ FilerQuestions: () => <div data-testid="filer-questions-stub" /> }));

import ReviewQueuePage from '../components/views/intel/queue/ReviewQueuePage';
import { alsoWaitingHeading, eyesLine } from '../components/views/intel/flowsModel';
import type { IntelRecordRow, IntelTaskRow } from '../lib/intelReads';

const SUBJECT = '5ab1ec70-0000-4000-8000-000000000101';
const row = (over: Partial<IntelRecordRow> = {}): IntelRecordRow => ({
    id: '4ec04d00-0000-4000-8000-000000000201', subjectId: SUBJECT, kind: 'report', origin: 'local', state: 'unverified', sureness: 'first_hand',
    level: 1, markers: [], summary: 'Interdicted our run at the L1 marker.', tags: [], evidenceUrls: [], place: null, occurredAt: null,
    createdAt: new Date(Date.now() - 6 * 3_600_000).toISOString(), filer: { id: 9, name: 'Maeve Okonkwo', avatarUrl: null }, sourceLabel: null, own: false,
    acceptedAt: null, acceptedBy: null, acceptedByFiler: false, rejectedAt: null, rejectedReason: null, withdrawnAt: null, weightless: false,
    carriedThreat: null, taskId: null, requestId: null, bulletinId: null, endsAt: null, ...over,
});
const task = (over: Partial<IntelTaskRow> = {}): IntelTaskRow => ({
    id: 't1', question: 'Is the carrier still at Grim HEX?', detail: null, subject: null, place: null, priority: 'priority',
    windowStartsAt: '2026-11-30T10:00:00.000Z', windowEndsAt: null, level: 0, postedBy: null, postedAt: '2026-11-30T10:00:00.000Z',
    closedAt: null, closedReason: null, takers: 1, takenByMe: true, takenBy: [], answers: null, ...over,
} as IntelTaskRow);
const preview = (before: string | null, after: string | null) => ({
    before: { word: before, confidence: 'single_source', pattern: false },
    after: { word: after, confidence: 'corroborated', pattern: false },
    patternTripped: false, acceptedByFiler: false,
});

const QUEUE = {
    'intel_queue_count': { intelQueueCount: 2 },
    'intel_queue': {
        intelQueue: [row(), row({ id: '4ec04d00-0000-4000-8000-000000000202', summary: 'Same pair, same lane.' })],
        intelQueueNext: null, intelQueueSubjects: [{ id: SUBJECT, kind: 'person', handle: 'DeadeyeDrayton' }],
    },
};
const DESK = {
    'intel_my_questions': { intelMyQuestions: [{ id: 1 }, { id: 2 }], intelMyQuestionsCut: false },
    'intel_tasks': { intelTasks: [task({ id: 't0', takenByMe: false, question: 'Not mine' }), task()], intelTasksNext: null },
    'intel_eyes': { intelEyes: [{ id: 'e1' }, { id: 'e2' }], intelEyesNext: null },
};

const NO_QUESTIONS = { 'intel_record&': { intelRecord: { questions: [] } } };

beforeEach(() => {
    h.reader = { id: 5, level: 2, held: [1], bypass: false, board: false };
    h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
    h.reads = { ...QUEUE, ...DESK, ...NO_QUESTIONS };
    h.asked = [];
    h.refresh = null;
    h.act.mockReset();
    h.act.mockImplementation(async (action: string) => (action === 'intel:preview_accept' ? preview('watch', 'caution') : { subjectId: SUBJECT, acceptedByFiler: false }));
});
afterEach(cleanup);

const mount = async (onCollection: (() => void) | null = vi.fn()) => {
    render(<ReviewQueuePage onRaiseBulletin={vi.fn()} onCollection={onCollection} />);
    await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
};

describe('Edit from the queue', () => {
    const edit = () => screen.queryByTestId('intel-queue-edit');

    it('is offered to intel:manage, or on the reviewer\'s own filing, and only past intel:create', async () => {
        await mount();
        expect(edit()).toBeNull();
        cleanup();
        h.reads = { ...h.reads, intel_queue: { ...QUEUE.intel_queue, intelQueue: [row({ own: true })] } };
        await mount();
        expect(edit()).not.toBeNull();
        cleanup();
        h.reads = { ...h.reads, ...QUEUE };
        h.perms = new Set([...h.perms, 'intel:manage']);
        await mount();
        expect(edit()).not.toBeNull();
        cleanup();
        h.perms = new Set(['intel:view', 'intel:verify', 'intel:manage']);
        await mount();
        expect(edit()).toBeNull();
    });

    it('names the org while the report waits, reads the queue again, and Accept starts from the level it was changed to', async () => {
        h.perms = new Set([...h.perms, 'intel:manage']);
        h.reader = { ...h.reader, bypass: true };
        await mount();
        fireEvent.click(within(screen.getByTestId('intel-queue-levels')).getByRole('radio', { name: /Unrestricted/ }));
        fireEvent.click(edit() as HTMLElement);
        fireEvent.change(screen.getByTestId('intel-edit-org-input'), { target: { value: 'Nine-Tails' } });
        fireEvent.click(within(screen.getByTestId('intel-edit-level')).getByRole('radio', { name: 'Confidential' }));
        h.reads = { ...h.reads, intel_queue: { ...QUEUE.intel_queue, intelQueue: [row({ affiliatedOrg: 'Nine-Tails', level: 3 }), QUEUE.intel_queue.intelQueue[1]] } };
        await act(async () => { fireEvent.click(screen.getByTestId('intel-edit-submit')); });
        expect(h.act).toHaveBeenCalledWith('intel:update_report', { reportId: row().id, affiliatedOrg: 'Nine-Tails', suggestedLevel: 3 });
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
        expect(screen.queryByTestId('intel-edit-modal')).toBeNull();
        expect(screen.getByTestId('intel-queue-affiliation')).toHaveTextContent('Nine-Tails');
        expect(screen.getByTestId('intel-queue-accept')).toHaveTextContent('Accept at Confidential');
        // The filer never chose it, and the row cannot say who did.
        expect(screen.getByTestId('intel-queue-suggested')).toHaveTextContent(/^Suggested: Confidential\.$/);
    });

    it('stays open with what was typed when the report is decided elsewhere, so the save has the server\'s words', async () => {
        h.perms = new Set([...h.perms, 'intel:manage']);
        await mount();
        fireEvent.click(edit() as HTMLElement);
        fireEvent.change(screen.getByTestId('intel-edit-org-input'), { target: { value: 'Nine-Tails' } });
        h.reads = { ...h.reads, intel_queue: { ...QUEUE.intel_queue, intelQueue: [] } };
        await act(async () => { h.refresh?.(); await new Promise((r) => setTimeout(r, 0)); });
        expect(screen.getByTestId('intel-queue-empty')).toBeInTheDocument();
        expect(screen.getByTestId('intel-edit-org-input')).toHaveValue('Nine-Tails');
    });

    it('its Move opens the move form in its place', async () => {
        h.perms = new Set([...h.perms, 'intel:manage']);
        await mount();
        fireEvent.click(edit() as HTMLElement);
        await act(async () => { fireEvent.click(screen.getByTestId('intel-edit-move')); });
        expect(screen.queryByTestId('intel-edit-modal')).toBeNull();
        expect(screen.getByTestId('intel-move-modal')).toBeInTheDocument();
    });
});

describe('Move to another subject', () => {
    const TO = '5ab1ec70-0000-4000-8000-000000000109';
    const openMove = async (typed: string) => {
        fireEvent.click(screen.getByTestId('intel-queue-move'));
        fireEvent.change(screen.getByTestId('intel-move-handle'), { target: { value: typed } });
        await act(async () => { fireEvent.click(screen.getByTestId('intel-move-submit')); });
    };

    it('the report stays in focus on its new subject: the preview is worked out again and a kind chosen before the move is not carried onto it', async () => {
        await mount();
        fireEvent.click(within(screen.getByTestId('intel-queue-classify')).getByRole('radio', { name: 'Org' }));
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        h.reads = { ...h.reads, intel_queue: { ...QUEUE.intel_queue, intelQueue: [row({ subjectId: TO }), QUEUE.intel_queue.intelQueue[1]], intelQueueSubjects: [...QUEUE.intel_queue.intelQueueSubjects, { id: TO, kind: 'person', handle: 'Deadeye_D' }] } };
        const previews = h.act.mock.calls.filter(([a]) => a === 'intel:preview_accept').length;
        await openMove('Deadeye_D');
        expect(h.act).toHaveBeenCalledWith('intel:move_report', { reportId: row().id, fromSubjectId: SUBJECT, handle: 'Deadeye_D', subjectKind: 'person' });
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
        expect(screen.queryByTestId('intel-move-modal')).toBeNull();
        expect(within(screen.getByTestId('intel-queue-report')).getByTestId('subject-chip')).toHaveTextContent('Deadeye_D');
        expect(h.act.mock.calls.filter(([a]) => a === 'intel:preview_accept').length).toBeGreaterThan(previews);
        await act(async () => { fireEvent.click(screen.getByTestId('intel-queue-accept')); });
        const accept = h.act.mock.calls.find(([a]) => a === 'intel:accept_report') as [string, Record<string, unknown>];
        expect(accept[1]).not.toHaveProperty('subjectKind');
    });

    it('a refusal is said in the dialog, which stays open with what was typed', async () => {
        await mount();
        h.act.mockImplementation(async (action: string) => { if (action === 'intel:move_report') throw new Error('refused'); return preview('watch', 'caution'); });
        await openMove('Deadeye_D');
        expect(screen.getByTestId('intel-move-modal')).toHaveTextContent("The report wasn't moved. Try again.");
        expect(screen.getByTestId('intel-move-handle')).toHaveValue('Deadeye_D');
    });

    it('a subject picked on file is moved to by its id, without the filing form\'s words ("Yours joins that file")', async () => {
        h.reads = { ...h.reads, intel_index: { intelIndex: [{ id: TO, kind: 'person', handle: 'Deadeye_D', word: 'hostile', confidence: null, clearsAll: false, records: 11, lastAt: null, openAdvisory: false, nextStepAt: null }] } };
        await mount();
        fireEvent.click(screen.getByTestId('intel-queue-move'));
        fireEvent.change(screen.getByTestId('intel-move-handle'), { target: { value: 'Dead' } });
        fireEvent.click(await screen.findByRole('button', { name: /Deadeye_D/ }));
        expect(screen.getByTestId('intel-move-picked')).toHaveTextContent('Deadeye_D');
        expect(screen.queryByTestId('intel-move-existing')).toBeNull();
        await act(async () => { fireEvent.click(screen.getByTestId('intel-move-submit')); });
        expect(h.act).toHaveBeenCalledWith('intel:move_report', { reportId: row().id, fromSubjectId: SUBJECT, subjectId: TO });
    });

    it('a rejection sends the subject it shows; a report moved meanwhile is refused and the queue is read again', async () => {
        await mount();
        h.act.mockImplementation(async (action: string) => {
            if (action !== 'intel:reject_report') return preview('watch', 'caution');
            h.reads = { ...h.reads, intel_queue: { ...QUEUE.intel_queue, intelQueue: [row({ subjectId: TO })], intelQueueSubjects: [{ id: TO, kind: 'person', handle: 'Deadeye_D' }] } };
            throw Object.assign(new Error('This report changed while you were reviewing it. Look again.'), { status: 409, code: 'REPORT_MOVED' });
        });
        fireEvent.click(screen.getByRole('button', { name: 'Reject with a reason' }));
        fireEvent.change(within(screen.getByTestId('intel-queue-report').closest('section') ?? document.body).getAllByRole('textbox').at(-1) as HTMLElement, { target: { value: 'No such handle.' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reject it' })); });
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(h.act).toHaveBeenCalledWith('intel:reject_report', { reportId: row().id, fromSubjectId: SUBJECT, reason: 'No such handle.' });
        expect(within(screen.getByTestId('intel-queue-report')).getByTestId('subject-chip')).toHaveTextContent('Deadeye_D');
    });
});

describe('the workbench in two columns', () => {
    it('lays out in two tracks at lg: the report, classification and acts in the first, the preview and the other waiting reports in the second', async () => {
        await mount();
        const item = screen.getByTestId('intel-queue-item');
        const tracks = /lg:grid-cols-\[([^\]]+)\]/.exec(item.className)?.[1].split('_') ?? [];
        expect(tracks).toHaveLength(2);
        const colOf = (el: Element) => /lg:col-start-(\d)/.exec(el.className)?.[1];
        expect([...item.children].map(colOf).sort()).toEqual(['1', '1', '1', '2']);
        const side = screen.getByTestId('intel-queue-side');
        expect(colOf(side)).toBe('2');
        expect(within(side).getByTestId('intel-queue-will')).toBeInTheDocument();
        expect(within(side).getByTestId('intel-queue-duplicates')).toHaveTextContent('Same pair, same lane.');
        expect(colOf(screen.getByTestId('intel-queue-report'))).toBe('1');
        expect(colOf(screen.getByRole('region', { name: 'Classification' }))).toBe('1');
        expect(side.contains(screen.getByTestId('intel-queue-acts'))).toBe(false);
    });

    it('the other waiting reports carry a figure only when every queue page is loaded; while a further page waits, none', async () => {
        await mount();
        const heading = () => within(screen.getByTestId('intel-queue-duplicates')).getByRole('heading');
        expect(heading()).toHaveTextContent('Also waiting on this subject · 1');
        cleanup();
        h.reads = {
            ...h.reads,
            'intel_queue_count': { intelQueueCount: 3 },
            'intel_queue': { ...QUEUE.intel_queue, intelQueueNext: 'eyJhdCI6IngifQ' },
        };
        await mount();
        expect(heading().textContent).toBe('Also waiting on this subject');
        expect(within(screen.getByTestId('intel-queue-duplicates')).getAllByRole('button', { name: 'Review this one' })).toHaveLength(1);
        expect(alsoWaitingHeading(4, true)).not.toMatch(/\d/);
        expect(alsoWaitingHeading(1200, false)).toBe('Also waiting on this subject · 1,200');
    });

    it('below lg, one column in document order: the report, the classification, what accepting will do, then the acts', async () => {
        await mount();
        const order = [
            screen.getByTestId('intel-queue-report'), screen.getByRole('region', { name: 'Classification' }),
            screen.getByTestId('intel-queue-will'), screen.getByTestId('intel-queue-acts'),
        ];
        for (let i = 1; i < order.length; i++) {
            expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        }
    });
});

describe('the queue read again while a report is being reviewed (16.0.7)', () => {
    const id = (n: number) => `4ec04d00-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`;
    const rows = [1, 2, 3, 4].map((n) => row({ id: id(n), summary: `Report ${n}` }));
    /** The queue two at a time, whatever it holds now. */
    const paged = (now: () => IntelRecordRow[]) => (q: string) => {
        const from = Number(/after=(\d+)/.exec(q)?.[1] ?? 0);
        const all = now();
        return { intelQueue: all.slice(from, from + 2), intelQueueNext: from + 2 < all.length ? String(from + 2) : null, intelQueueSubjects: [] };
    };
    const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 260)); });
    const next = async () => { fireEvent.click(screen.getByRole('button', { name: 'Next report' })); await settle(); };
    const writeQuestion = () => {
        fireEvent.click(screen.getByRole('button', { name: 'Ask Maeve a question' }));
        fireEvent.change(screen.getByRole('textbox', { name: /Your question/ }), { target: { value: 'Which moon' } });
    };

    it('one decided elsewhere before it: the report on the second page stays in focus with the words being written', async () => {
        let now = rows;
        h.reads = { ...h.reads, 'intel_queue_count': { intelQueueCount: 4 }, 'intel_queue': paged(() => now) };
        await mount();
        await next(); await next(); await next();
        expect(screen.getByTestId('intel-queue-report')).toHaveTextContent('Report 3');
        writeQuestion();
        now = rows.slice(1);
        await act(async () => { h.refresh?.(); });
        await settle();
        expect(screen.getByTestId('intel-queue-report')).toHaveTextContent('Report 3');
        expect(screen.getByRole('textbox', { name: /Your question/ })).toHaveValue('Which moon');
    });

    it('a read again that fails keeps the report and the words, said as out of date; Try again clears it', async () => {
        let fails = false;
        const read = paged(() => rows);
        h.reads = { ...h.reads, 'intel_queue_count': { intelQueueCount: 4 }, 'intel_queue': (q: string) => { if (fails) throw new Error('500'); return read(q); } };
        await mount();
        writeQuestion();
        fails = true;
        await act(async () => { h.refresh?.(); });
        await settle();
        expect(screen.queryByTestId('intel-queue-unavailable')).toBeNull();
        expect(screen.getByRole('textbox', { name: /Your question/ })).toHaveValue('Which moon');
        fails = false;
        fireEvent.click(within(screen.getByTestId('intel-queue-stale')).getByRole('button', { name: 'Try again' }));
        await settle();
        expect(screen.queryByTestId('intel-queue-stale')).toBeNull();
        expect(screen.getByRole('textbox', { name: /Your question/ })).toHaveValue('Which moon');
    });
});

describe('the preview as the threat word moving on its scale', () => {
    it('places the word before and after on the six-stop scale, the kit mark naming the word after', async () => {
        await mount();
        const will = screen.getByTestId('intel-queue-will');
        const scale = await within(will).findByTestId('intel-queue-scale', {}, { timeout: 2000 });
        // Trusted, Clear, Unknown, Watch, Caution, Hostile: Watch is stop 3, Caution stop 4.
        expect(scale.getAttribute('data-before-stop')).toBe('3');
        expect(scale.getAttribute('data-after-stop')).toBe('4');
        expect(scale.querySelector('[data-scale-before]')).not.toBeNull();
        expect(scale.querySelector('[data-scale-after] [data-standing]')?.getAttribute('data-standing')).toBe('caution');
        expect(will).toHaveTextContent('Threat assessment, Watch to Caution');
    });

    it('a word that does not move sits still on its stop, with no before mark', async () => {
        h.act.mockImplementation(async (action: string) => (action === 'intel:preview_accept' ? preview('hostile', 'hostile') : {}));
        await mount();
        const scale = await within(screen.getByTestId('intel-queue-will')).findByTestId('intel-queue-scale', {}, { timeout: 2000 });
        expect(scale.getAttribute('data-before-stop')).toBe('5');
        expect(scale.getAttribute('data-after-stop')).toBe('5');
        expect(scale.querySelector('[data-scale-before]')).toBeNull();
    });

    it('a word the reader is not given draws no scale: the words say it, never a guessed stop', async () => {
        h.act.mockImplementation(async (action: string) => (action === 'intel:preview_accept' ? preview(null, 'caution') : {}));
        await mount();
        const will = screen.getByTestId('intel-queue-will');
        await within(will).findByText('Threat assessment', {}, { timeout: 2000 });
        expect(within(will).queryByTestId('intel-queue-scale')).toBeNull();
        expect(will).toHaveTextContent('Threat assessment, Not checked to Caution');
    });
});

describe('levels at or below the reader\'s own', () => {
    it('a reader at Confidential is offered Unrestricted to Confidential and nothing above', async () => {
        h.reader = { id: 5, level: 3, held: [1], bypass: false, board: false };
        h.reads = { ...h.reads, 'intel_queue': { intelQueue: [row({ level: 3 })], intelQueueNext: null, intelQueueSubjects: [] } };
        await mount();
        const radios = within(screen.getByTestId('intel-queue-levels')).getAllByRole('radio');
        expect(radios.map((r) => (r.closest('label') ?? r.parentElement)?.textContent ?? '')).toEqual([
            expect.stringContaining('Unrestricted'), expect.stringContaining('Internal'), expect.stringContaining('Restricted'), expect.stringContaining('Confidential'),
        ]);
        expect(screen.queryByText(/Secret|Top/)).toBeNull();
        expect(screen.getByTestId('intel-queue-accept')).toHaveTextContent('Accept at Confidential');
    });
});

describe('the desk, each item only for who may act on it', () => {
    it('a filer who verifies sees the questions on their reports, the task they are on and the asks for eyes, linking to Collection', async () => {
        const onCollection = vi.fn();
        await mount(onCollection);
        const desk = screen.getByTestId('intel-queue-desk');
        expect(within(desk).getByTestId('intel-desk-questions')).toHaveTextContent('2 questions wait on your reports');
        expect(within(desk).getByTestId('intel-desk-task')).toHaveTextContent("You're on: Is the carrier still at Grim HEX?");
        // An unclassified task carries no marking.
        expect(within(desk).queryByTestId('intel-desk-task-level')).toBeNull();
        expect(within(desk).getByTestId('intel-desk-eyes')).toHaveTextContent('2 asks for eyes');
        fireEvent.click(within(desk).getByTestId('intel-desk-collection'));
        expect(onCollection).toHaveBeenCalledTimes(1);
        // The answer is the filer's own list, opened in place.
        expect(screen.queryByTestId('filer-questions-stub')).toBeNull();
        fireEvent.click(within(desk).getByRole('button', { name: 'Answer' }));
        expect(screen.getByTestId('filer-questions-stub')).toBeInTheDocument();
        // The queue's place and its age ride the bench's head.
        expect(screen.getByTestId('intel-queue-position')).toHaveTextContent('1 of 2');
        expect(screen.getByTestId('intel-queue-age')).toHaveTextContent('Oldest filed 6h ago');
    });

    it('a verifier who cannot file is shown no questions and no task, and neither is read', async () => {
        h.perms = new Set(['intel:view', 'intel:verify']);
        await mount();
        expect(screen.queryByTestId('intel-desk-questions')).toBeNull();
        expect(screen.queryByTestId('intel-desk-task')).toBeNull();
        expect(screen.getByTestId('intel-desk-eyes')).toHaveTextContent('2 asks for eyes');
        expect(h.asked.some((q) => q.startsWith('intel_my_questions') || q.startsWith('intel_tasks'))).toBe(false);
    });

    it('without Collection, no task and no asks for eyes are drawn or read', async () => {
        await mount(null);
        expect(screen.queryByTestId('intel-desk-task')).toBeNull();
        expect(screen.queryByTestId('intel-desk-eyes')).toBeNull();
        expect(screen.queryByTestId('intel-desk-collection')).toBeNull();
        expect(h.asked.some((q) => q.startsWith('intel_tasks') || q.startsWith('intel_eyes'))).toBe(false);
        expect(screen.getByTestId('intel-desk-questions')).toBeInTheDocument();
    });

    it('past one page of asks no number is drawn; a read that failed draws no line; none waiting draws no desk', async () => {
        h.reads = { ...h.reads, 'intel_eyes': { intelEyes: [{ id: 'e1' }], intelEyesNext: 'e1' }, 'intel_my_questions': new Error('down') };
        await mount();
        expect(screen.getByTestId('intel-desk-eyes')).toHaveTextContent('Asks for eyes wait');
        expect(screen.getByTestId('intel-desk-eyes').textContent).not.toMatch(/\d/);
        expect(screen.queryByTestId('intel-desk-questions')).toBeNull();
        cleanup();
        h.reads = {
            ...QUEUE, 'intel_my_questions': { intelMyQuestions: [], intelMyQuestionsCut: false },
            'intel_tasks': { intelTasks: [task({ takenByMe: false })] }, 'intel_eyes': { intelEyes: [], intelEyesNext: null },
        };
        await mount();
        expect(screen.queryByTestId('intel-queue-desk')).toBeNull();
    });

    it('no ask this verifier can read draws no asks-for-eyes line, whatever the cursor past withheld asks says', async () => {
        h.reads = { ...h.reads, 'intel_eyes': { intelEyes: [], intelEyesNext: 'eyJhdCI6IjIwMjYtMTAtMTQifQ' } };
        await mount();
        expect(screen.getByTestId('intel-queue-desk')).toBeInTheDocument();
        expect(screen.queryByTestId('intel-desk-eyes')).toBeNull();
        expect(eyesLine(0, true)).toBeNull();
        expect(eyesLine(0, false)).toBeNull();
        expect(eyesLine(3, false)).toBe('3 asks for eyes');
    });

    it('a classified task is never quoted without its marking: the level rides beside the question, as on its Collection card', async () => {
        h.reader = { id: 5, level: 3, held: [1], bypass: false, board: false };
        h.reads = { ...h.reads, 'intel_tasks': { intelTasks: [task({ level: 3 })], intelTasksNext: null } };
        await mount();
        const line = screen.getByTestId('intel-desk-task');
        expect(line).toHaveTextContent("You're on: Is the carrier still at Grim HEX?");
        expect(within(line).getByTestId('intel-desk-task-level')).toHaveTextContent('Confidential');
    });

    it('a parent that renders again with a new Collection opener reads nothing again; the opener it was last given is the one used', async () => {
        const deskReads = () => h.asked.filter((q) => /^intel_(my_questions|tasks|eyes)/.test(q)).length;
        const first = vi.fn();
        const { rerender } = render(<ReviewQueuePage onRaiseBulletin={vi.fn()} onCollection={() => first()} />);
        await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
        expect(deskReads()).toBe(3);
        const last = vi.fn();
        for (let i = 0; i < 4; i++) {
            rerender(<ReviewQueuePage onRaiseBulletin={vi.fn()} onCollection={() => (i === 3 ? last() : first())} />);
            await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
        }
        expect(deskReads()).toBe(3);
        fireEvent.click(screen.getByTestId('intel-desk-collection'));
        expect(last).toHaveBeenCalledTimes(1);
        expect(first).not.toHaveBeenCalled();
        // Collection taken away is a real change: its task, its asks for eyes and its link leave with it.
        rerender(<ReviewQueuePage onRaiseBulletin={vi.fn()} onCollection={null} />);
        await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
        expect(screen.queryByTestId('intel-desk-collection')).toBeNull();
        expect(screen.queryByTestId('intel-desk-task')).toBeNull();
        expect(screen.queryByTestId('intel-desk-eyes')).toBeNull();
    });
});

describe('the keyboard on the bench', () => {
    it('"Review this one" hands focus to the report it brings in; Next and Previous leave focus where it was', async () => {
        await mount();
        const button = screen.getByRole('button', { name: 'Review this one' });
        button.focus();
        await act(async () => { fireEvent.click(button); });
        expect(screen.getByTestId('intel-queue-summary')).toHaveTextContent('Same pair, same lane.');
        expect(document.activeElement).toBe(screen.getByTestId('intel-queue-report'));
        const previous = screen.getByRole('button', { name: 'Previous report' });
        previous.focus();
        await act(async () => { fireEvent.click(previous); });
        expect(screen.getByTestId('intel-queue-summary')).toHaveTextContent('Interdicted our run');
        expect(document.activeElement).not.toBe(screen.getByTestId('intel-queue-report'));
    });
});

// The raise is intel:create's on the server (intel:create_bulletin), and intel:verify does not imply it, so a verifier without it
// is never offered an accept that ends in a refused raise.
describe('Accept and raise a bulletin: only for an officer who may raise one', () => {
    it('a verifier without intel:create sees Accept, never Accept and raise', async () => {
        h.perms = new Set(['intel:view', 'intel:verify']);
        await mount();
        expect(screen.getByTestId('intel-queue-accept')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Accept and raise a bulletin/ })).toBeNull();
    });

    it('with intel:create it is there, and it accepts, then opens the raise on the subject', async () => {
        const onRaise = vi.fn();
        render(<ReviewQueuePage onRaiseBulletin={onRaise} onCollection={null} />);
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
        await act(async () => { screen.getByRole('button', { name: /Accept and raise a bulletin/ }).click(); });
        expect(h.act.mock.calls.map((c) => c[0])).toContain('intel:accept_report');
        expect(onRaise).toHaveBeenCalledWith(expect.objectContaining({ id: SUBJECT }), expect.anything());
    });

    const TO = '5ab1ec70-0000-4000-8000-000000000109';
    const acceptAndRaise = async (answer: () => unknown) => {
        const onRaise = vi.fn();
        h.act.mockImplementation(async (action: string) => (action === 'intel:preview_accept' ? preview('watch', 'caution') : answer()));
        render(<ReviewQueuePage onRaiseBulletin={onRaise} onCollection={null} />);
        await act(async () => { await new Promise((r) => setTimeout(r, 260)); });
        await act(async () => { screen.getByRole('button', { name: /Accept and raise a bulletin/ }).click(); });
        return onRaise;
    };

    it('the raise names the subject the server accepted it on, never this screen\'s name over another subject\'s id', async () => {
        const landed = { id: TO, kind: 'org', handle: 'Deadeye_D' };
        const onRaise = await acceptAndRaise(() => ({ subjectId: TO, subject: landed, acceptedByFiler: false }));
        expect(onRaise).toHaveBeenCalledWith(landed, expect.anything());
        cleanup();
        // Accepted, and the subject could not be read back: no form under a guessed name, and it says so.
        h.toast.mockReset();
        expect(await acceptAndRaise(() => ({ subjectId: TO, subject: null, acceptedByFiler: false }))).not.toHaveBeenCalled();
        expect(JSON.stringify(h.toast.mock.calls)).toContain('no bulletin was opened');
    });

    it('sends the subject it shows; a report moved meanwhile is refused, and the queue is read again with the new subject in focus', async () => {
        const onRaise = await acceptAndRaise(() => {
            h.reads = { ...h.reads, intel_queue: { ...QUEUE.intel_queue, intelQueue: [row({ subjectId: TO })], intelQueueSubjects: [{ id: TO, kind: 'person', handle: 'Deadeye_D' }] } };
            throw Object.assign(new Error('This report changed while you were reviewing it. Look again.'), { status: 409, code: 'REPORT_MOVED' });
        });
        await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
        expect(h.act).toHaveBeenCalledWith('intel:accept_report', expect.objectContaining({ reportId: row().id, fromSubjectId: SUBJECT }));
        expect(onRaise).not.toHaveBeenCalled();
        expect(within(screen.getByTestId('intel-queue-report')).getByTestId('subject-chip')).toHaveTextContent('Deadeye_D');
        expect(screen.getByTestId('intel-queue-accept')).toBeEnabled();
    });
});

// 16.0.7: an officer asked and could never read the answer; the evidence was a count nobody could open.
describe('the report in focus carries its questions and its evidence', () => {
    it('draws each question with its answer, or that it still waits, and reads them again after this officer asks', async () => {
        const q = (id: number, answer: string | null) => ({ id, question: `Question ${id}`, askedAt: '2026-12-01T10:00:00.000Z', askedBy: null, answer, answeredAt: answer ? '2026-12-01T11:00:00.000Z' : null });
        h.reads = { ...h.reads, 'intel_record&': { intelRecord: { questions: [q(1, 'Yela, twice.'), q(2, null)] } } };
        await mount();
        const list = screen.getByTestId('asked-questions');
        expect(within(list).getByTestId('asked-question-answer')).toHaveTextContent('Answer: Yela, twice.');
        expect(document.querySelector('[data-asked-question="2"]')).toHaveTextContent('Not answered yet.');
        const reads = () => h.asked.filter((r) => r.startsWith('intel_record&')).length;
        const before = reads();
        fireEvent.click(screen.getByRole('button', { name: /Ask Maeve a question/ }));
        fireEvent.change(screen.getByRole('textbox', { name: 'Your question' }), { target: { value: 'Which moon?' } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send the question' })); });
        expect(reads()).toBe(before + 1);
    });

    it('none asked draws nothing; a failed read says so', async () => {
        await mount();
        expect(screen.queryByTestId('asked-questions')).toBeNull();
        expect(screen.queryByTestId('asked-questions-unavailable')).toBeNull();
        cleanup();
        h.reads = { ...h.reads, 'intel_record&': new Error('down') };
        await mount();
        expect(screen.getByTestId('asked-questions-unavailable')).toBeInTheDocument();
    });

    it('links the evidence in a new tab with no referrer, and an address that is no web address is not a link', async () => {
        h.reads = { ...h.reads, intel_queue: { ...QUEUE.intel_queue, intelQueue: [row({ evidenceUrls: ['https://example.com/clip', 'javascript:alert(1)'] })] } };
        await mount();
        const links = within(screen.getByTestId('record-evidence')).getAllByRole('link');
        expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/clip']);
        expect(links[0]).toHaveAttribute('target', '_blank');
        expect(links[0].getAttribute('rel')).toContain('noreferrer');
    });
});
