import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// v16 release smalls: Intelligence's owed work gets its screen. The filer answers an officer's question on their own waiting
// record on the subject file (`intel:answer_question` with the question's numeric id, then the tab reads its own inbox
// again: the resolve signals nobody); nobody else is offered an answer, nor is the question read for them. intel:manage
// deletes one record behind the confirm; a closed task's poster (intel:verify) reopens it, a priority task past its window
// with a new end. Each control is hidden from a viewer the server would refuse. The server half (the answer resolves the
// owed row; only the filer answers) is tests/intelResolvePairs.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({
    answers: {} as Record<string, unknown>,
    calls: [] as string[],
    rpc: vi.fn(),
    act: vi.fn(),
    addToast: vi.fn(),
    confirm: vi.fn(),
    perms: new Set<string>(),
    reader: { id: 7, level: 3, held: [] as number[], bypass: false, board: false },
}));

vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (q: string) => {
            h.calls.push(q);
            const a = h.answers[q.split('&')[0]];
            return typeof a === 'function' ? (a as (q: string) => unknown)(q) : a;
        },
    },
}));
vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => {
        h.calls.push(q);
        const a = h.answers[q.split('&')[0]];
        if (a === undefined) throw new Error(`no read for ${q}`);
        return typeof a === 'function' ? (a as (q: string) => unknown)(q) : a;
    },
    intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
    statusOf: () => null,
    wordsOf: (_e: unknown, f: string) => f,
    useIntelRefresh: () => undefined,
    useIntelReader: () => ({ reader: h.reader, ladder: [{ level: 0, name: 'Unrestricted' }], markers: [], can: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ securityClearances: [{ level: 0, name: 'Unrestricted' }] }) }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => `D:${String(iso ?? '').slice(0, 10)}`, time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt, useAuth: () => ({ hasPermission: (p: string) => h.perms.has(p) }) };
});
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ rpcAction: h.rpc }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast, confirm: h.confirm }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({
    default: ({ person }: { person?: { name: string } }) => <span data-member-chip="">{person?.name}</span>,
    MemberAvatar: () => null,
}));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span>{subject.handle}</span> }));
vi.mock('../hooks/useJumpTo', () => ({ useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: { intel: { enabled: true } } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openIntel: vi.fn() }) }));

import SubjectFile from '../components/views/intel/SubjectFile';
import CollectionPage from '../components/views/intel/collection/CollectionPage';
import { FilerQuestions } from '../components/views/intel/RecordQuestions';
import { INBOX_REFRESH_EVENT } from '../lib/inboxRefresh';
import { INTEL_ANSWER_MAX } from '../lib/intelVocab';
import type { IntelRecordRow, IntelSubjectFile, IntelTaskRow } from '../lib/intelReads';

const SUBJ = '3f2a1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const REC = '9b1e2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();
const meta = { cap: 50, returned: 0, saturated: false, oldestIncludedAt: null };

const record = (over: Partial<IntelRecordRow> = {}): IntelRecordRow => ({
    id: REC, subjectId: SUBJ, kind: 'report', origin: 'local', state: 'unverified', sureness: 'first_hand', level: 0, markers: [], summary: 'Interdicted us at the L1 marker.',
    tags: [], evidenceUrls: [], place: null, occurredAt: iso(3_600_000), createdAt: iso(3_600_000), filer: { id: 7, name: 'Rin Calloway', avatarUrl: null },
    sourceLabel: null, own: true, acceptedAt: null, acceptedBy: null, acceptedByFiler: false, rejectedAt: null, rejectedReason: null, withdrawnAt: null, weightless: false,
    carriedThreat: null, taskId: null, requestId: null, bulletinId: null, endsAt: null, ...over,
});
const file = (): IntelSubjectFile => ({
    subject: { id: SUBJ, kind: 'person', handle: 'DeadeyeDrayton', createdAt: iso(70 * 86_400_000) },
    assessment: { state: 'not_checked' } as unknown as IntelSubjectFile['assessment'], overrideBy: null, records: 1, above: 0,
    withheld: [], withheldMeta: meta, advisories: [], advisoriesMeta: meta, bulletins: [], bulletinsMeta: meta, tasks: [], tasksMeta: meta, watching: false, changes: [], aiRead: null, citedBy: null,
});
const question = (over: Record<string, unknown> = {}) => ({
    id: 41, question: 'Which pad were they holding?', askedAt: iso(600_000), askedBy: { id: 3, name: 'Officer Vale', avatarUrl: null }, answer: null, answeredAt: null, ...over,
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const renderFile = (canManage = false) => render(
    <SubjectFile id={SUBJ} tab="record" onTab={() => undefined} onIndex={() => undefined} onTag={() => undefined} canWatch={false} canManage={canManage} />,
);

beforeEach(() => {
    h.answers = {
        intel_subject: { intelSubject: file() },
        intel_subject_records: { intelSubjectRecords: [record()], intelSubjectRecordsNext: null },
        intel_record: { intelRecord: { record: record(), questions: [question()] } },
    };
    h.calls = [];
    h.perms = new Set();
    for (const f of [h.rpc, h.act, h.addToast, h.confirm]) f.mockReset();
});
afterEach(cleanup);

describe('the filer answers an officer\'s question on their own waiting record', () => {
    it('sends the answer to intel:answer_question by the question\'s id, then reads the inbox and the questions again', async () => {
        h.rpc.mockResolvedValue({ id: 41 });
        const inbox = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, inbox);
        renderFile();
        await settle();
        const entry = screen.getByTestId('record-questions');
        expect(entry).toHaveTextContent('Which pad were they holding?');
        const send = within(entry).getByRole('button', { name: 'Send the answer' });
        expect(send).toBeDisabled();
        fireEvent.change(within(entry).getByRole('textbox'), { target: { value: '  Pad 3, Port Olisar.  ' } });
        const before = h.calls.filter((q) => q.startsWith('intel_record&')).length;
        h.answers.intel_record = { intelRecord: { record: record(), questions: [question({ answer: 'Pad 3, Port Olisar.', answeredAt: iso(0) })] } };
        fireEvent.click(within(entry).getByRole('button', { name: 'Send the answer' }));
        await settle();
        window.removeEventListener(INBOX_REFRESH_EVENT, inbox);
        expect(h.rpc).toHaveBeenCalledWith('intel:answer_question', { questionId: 41, answer: 'Pad 3, Port Olisar.' });
        expect(inbox).toHaveBeenCalledTimes(1);
        expect(h.calls.filter((q) => q.startsWith('intel_record&')).length).toBe(before + 1);
        expect(screen.getByTestId('record-question-answer')).toHaveTextContent('Pad 3, Port Olisar.');
        expect(screen.queryByTestId('record-question-form')).toBeNull();
    });

    it('a refused answer keeps the field and says so; the inbox is not asked again', async () => {
        h.rpc.mockRejectedValue(new Error('That question is no longer available.'));
        const inbox = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, inbox);
        renderFile();
        await settle();
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Pad 3.' } });
        fireEvent.click(screen.getByRole('button', { name: 'Send the answer' }));
        await settle();
        window.removeEventListener(INBOX_REFRESH_EVENT, inbox);
        expect(inbox).not.toHaveBeenCalled();
        expect(screen.getByTestId('record-question-form')).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent("Your answer wasn't sent. Try again.");
    });

    it('is hidden for anyone who is not its filer: the questions are not even read', async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ own: false, filer: { id: 9, name: 'Someone Else', avatarUrl: null } })], intelSubjectRecordsNext: null };
        renderFile();
        await settle();
        expect(screen.getByText('Interdicted us at the L1 marker.')).toBeInTheDocument();
        expect(screen.queryByTestId('record-questions')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Send the answer' })).toBeNull();
        expect(h.calls.some((q) => q.startsWith('intel_record&'))).toBe(false);
    });

    it('a decided record is not asked: once accepted or rejected its questions are closed', async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ state: 'accepted' })], intelSubjectRecordsNext: null };
        renderFile();
        await settle();
        expect(h.calls.some((q) => q.startsWith('intel_record&'))).toBe(false);
        expect(screen.queryByTestId('record-questions')).toBeNull();
    });
});

describe('the filer who opens no file (intel:create alone) answers on the filer\'s page', () => {
    const mine = (over: Record<string, unknown> = {}) => ({ ...question(), report: { id: REC, summary: 'Interdicted us at the L1 marker.', filedAt: iso(3_600_000) }, ...over });
    const renderFiler = () => render(<FilerQuestions />);

    it('draws each waiting question under its report, sends the answer by the question\'s id, then reads the inbox and the questions again', async () => {
        h.answers.intel_my_questions = { intelMyQuestions: [mine()], intelMyQuestionsCut: false };
        h.rpc.mockResolvedValue({ id: 41 });
        const inbox = vi.fn();
        window.addEventListener(INBOX_REFRESH_EVENT, inbox);
        renderFiler();
        await settle();
        const list = screen.getByTestId('filer-questions');
        expect(within(list).getByTestId('filer-question-report')).toHaveTextContent('Interdicted us at the L1 marker.');
        expect(list).toHaveTextContent('Which pad were they holding?');
        expect(screen.queryByTestId('filer-questions-more')).toBeNull();
        fireEvent.change(within(list).getByRole('textbox'), { target: { value: ' Pad 3. ' } });
        h.answers.intel_my_questions = { intelMyQuestions: [], intelMyQuestionsCut: false };
        fireEvent.click(within(list).getByRole('button', { name: 'Send the answer' }));
        await settle();
        window.removeEventListener(INBOX_REFRESH_EVENT, inbox);
        expect(h.rpc).toHaveBeenCalledWith('intel:answer_question', { questionId: 41, answer: 'Pad 3.' });
        expect(inbox).toHaveBeenCalledTimes(1);
        expect(h.calls.filter((q) => q === 'intel_my_questions')).toHaveLength(2);
        // Answered, it leaves the list: none waiting draws nothing.
        expect(screen.queryByTestId('filer-questions')).toBeNull();
    });

    it('a report whose text is not sent says so, its question still answerable', async () => {
        h.answers.intel_my_questions = { intelMyQuestions: [mine({ report: { id: REC, summary: null, filedAt: iso(3_600_000) } })], intelMyQuestionsCut: false };
        renderFiler();
        await settle();
        expect(screen.getByTestId('filer-question-report')).toHaveTextContent('What you wrote is not shown here.');
        expect(within(screen.getByTestId('filer-questions')).getByRole('textbox')).toBeInTheDocument();
    });

    it('a failed read says so, never an empty; more waiting than one read holds is said', async () => {
        h.answers.intel_my_questions = () => { throw Object.assign(new Error('down'), { status: 500 }); };
        renderFiler();
        await settle();
        expect(screen.getByTestId('filer-questions-unavailable')).toBeInTheDocument();
        expect(screen.queryByTestId('filer-questions')).toBeNull();
        cleanup();
        h.answers.intel_my_questions = { intelMyQuestions: [mine()], intelMyQuestionsCut: true };
        renderFiler();
        await settle();
        expect(screen.getByTestId('filer-questions-more')).toHaveTextContent('More questions are waiting.');
    });
});

describe('a long reason or answer is refused in words, never cut by the field (no maxlength)', () => {
    it('the answer field has no maxlength: a long answer is sent whole, for the server to refuse in its words', async () => {
        const long = 'x'.repeat(INTEL_ANSWER_MAX + 1);
        h.rpc.mockRejectedValue(new Error(`An answer is ${INTEL_ANSWER_MAX} characters at most.`));
        renderFile();
        await settle();
        const field = within(screen.getByTestId('record-questions')).getByRole('textbox');
        expect(field).not.toHaveAttribute('maxlength');
        fireEvent.change(field, { target: { value: long } });
        fireEvent.click(screen.getByRole('button', { name: 'Send the answer' }));
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:answer_question', { questionId: 41, answer: long });
        expect(screen.getByRole('alert')).toBeInTheDocument();
        cleanup();
        h.answers.intel_my_questions = { intelMyQuestions: [{ ...question(), report: { id: REC, summary: 'S', filedAt: iso(0) } }], intelMyQuestionsCut: false };
        render(<FilerQuestions />);
        await settle();
        expect(within(screen.getByTestId('filer-questions')).getByRole('textbox')).not.toHaveAttribute('maxlength');
    });
});

describe('one record deleted (intel:manage), behind the confirm', () => {
    it('is hidden without intel:manage', async () => {
        renderFile(false);
        await settle();
        expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    });

    it('asks first; a no sends nothing, a yes sends intel:delete_report for that record', async () => {
        h.answers.intel_subject_records = { intelSubjectRecords: [record({ own: false, state: 'accepted' })], intelSubjectRecordsNext: null };
        renderFile(true);
        await settle();
        h.confirm.mockResolvedValueOnce(false);
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        await settle();
        expect(h.confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete this record?', variant: 'danger', confirmText: 'Delete' }));
        expect(h.rpc).not.toHaveBeenCalled();
        h.confirm.mockResolvedValueOnce(true);
        h.rpc.mockResolvedValue({ id: REC });
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        await settle();
        expect(h.rpc).toHaveBeenCalledWith('intel:delete_report', { reportId: REC });
    });
});

describe('Not me after all takes the member\'s own name off an open task', () => {
    const TASK = '7a5c0000-0000-4000-8000-000000009101';
    const task = (over: Partial<IntelTaskRow> = {}): IntelTaskRow => ({
        id: TASK, question: 'Who flies with Red-Wake?', detail: null, subject: null, place: null, priority: 'standing',
        windowStartsAt: iso(86_400_000), windowEndsAt: null, level: 0, postedBy: { id: 12, name: 'An Officer', avatarUrl: null },
        postedAt: iso(86_400_000), closedAt: null, closedReason: null, takers: 1, takenByMe: true, takenBy: [{ id: 7, name: 'Rin Calloway', avatarUrl: null }], answers: { in: 0, rejected: 0 }, ...over,
    });
    const show = async (t: IntelTaskRow) => {
        h.answers.intel_tasks = { intelTasks: [t], intelTasksNext: null, intelTasksCount: null };
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await settle();
    };

    it("beside You're on it, it sends intel:leave_task with the task alone", async () => {
        h.perms = new Set(['intel:view', 'intel:create']);
        h.act.mockResolvedValue({ id: TASK });
        await show(task());
        expect(screen.getByText("You're on it")).toBeInTheDocument();
        fireEvent.click(screen.getByTestId('intel-task-leave'));
        await settle();
        expect(h.act).toHaveBeenCalledWith('intel:leave_task', { taskId: TASK });
    });

    it('is hidden on a task the member has not taken, on a closed one, and without intel:create', async () => {
        h.perms = new Set(['intel:view', 'intel:create']);
        await show(task({ takenByMe: false }));
        expect(screen.queryByTestId('intel-task-leave')).toBeNull();
        cleanup();
        await show(task({ closedAt: iso(3_600_000), closedReason: 'answered' }));
        expect(screen.queryByTestId('intel-task-leave')).toBeNull();
        cleanup();
        h.perms = new Set(['intel:view']);
        await show(task());
        expect(screen.queryByTestId('intel-task-leave')).toBeNull();
    });
});

describe('A verifier reaches every open ask for eyes, a page at a time', () => {
    const ask = (n: number, note: string) => ({ id: `e7e50000-0000-4000-8000-${String(n).padStart(12, '0')}`, subject: { id: '5ab1ec70-0000-4000-8000-000000000001', kind: 'person', handle: `Subject${n}` }, note, askedBy: null, askedAt: iso(n * 60_000) });

    it('Older reads the asks before the last one shown (intel_eyes&before=); the page never says it shows only the newest', async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
        h.answers.intel_tasks = { intelTasks: [], intelTasksNext: null, intelTasksCount: 0 };
        h.answers.intel_eyes = (q: string) => (q.includes('before=')
            ? { intelEyes: [ask(2, 'The older ask')], intelEyesNext: null }
            : { intelEyes: [ask(1, 'The newest ask')], intelEyesNext: 'E1' });
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await settle();
        const eyes = screen.getByTestId('intel-eyes');
        expect(eyes).toHaveTextContent('The newest ask');
        expect(eyes).not.toHaveTextContent('Showing the newest asks');
        fireEvent.click(within(screen.getByRole('navigation', { name: 'Asks for eyes pages' })).getByRole('button', { name: /Older/ }));
        await settle();
        expect(h.calls).toContain('intel_eyes&before=E1');
        expect(screen.getByTestId('intel-eyes')).toHaveTextContent('The older ask');
    });

    it('no open ask draws no section; one page draws no pager; a member without intel:verify never reads them', async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
        h.answers.intel_tasks = { intelTasks: [], intelTasksNext: null, intelTasksCount: 0 };
        h.answers.intel_eyes = { intelEyes: [], intelEyesNext: null };
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await settle();
        expect(screen.queryByTestId('intel-eyes')).toBeNull();
        cleanup();
        h.answers.intel_eyes = { intelEyes: [ask(1, 'Only one')], intelEyesNext: null };
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await settle();
        expect(screen.getByTestId('intel-eyes')).toHaveTextContent('Only one');
        expect(screen.queryByRole('navigation', { name: 'Asks for eyes pages' })).toBeNull();
        cleanup();
        h.calls = [];
        h.perms = new Set(['intel:view', 'intel:create']);
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await settle();
        expect(h.calls.some((c) => c.startsWith('intel_eyes'))).toBe(false);
    });
});

describe('a closed task reopened by its poster (intel:verify)', () => {
    const TASK = '7a5c0000-0000-4000-8000-000000009001';
    const task = (over: Partial<IntelTaskRow> = {}): IntelTaskRow => ({
        id: TASK, question: 'Is the L1 pair still on station?', detail: null, subject: null, place: null, priority: 'standing',
        windowStartsAt: iso(86_400_000), windowEndsAt: null, level: 0, postedBy: { id: 7, name: 'Rin Calloway', avatarUrl: null },
        postedAt: iso(86_400_000), closedAt: iso(3_600_000), closedReason: 'withdrawn', takers: 0, takenByMe: false, takenBy: [], answers: { in: 0, rejected: 0 }, ...over,
    });
    const show = async (t: IntelTaskRow) => {
        h.answers.intel_tasks = { intelTasks: [t], intelTasksNext: null, intelTasksCount: null };
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await settle();
    };

    it('the poster with intel:verify reopens it', async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
        h.act.mockResolvedValue({ id: TASK });
        await show(task());
        fireEvent.click(screen.getByTestId('intel-task-reopen'));
        await settle();
        expect(h.act).toHaveBeenCalledWith('intel:reopen_task', { taskId: TASK });
    });

    it('is hidden without intel:verify, and from an officer who did not post it (unless intel:manage)', async () => {
        h.perms = new Set(['intel:view', 'intel:create']);
        await show(task());
        expect(screen.queryByTestId('intel-task-reopen')).toBeNull();
        cleanup();
        h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
        await show(task({ postedBy: { id: 12, name: 'Another Officer', avatarUrl: null } }));
        expect(screen.queryByTestId('intel-task-reopen')).toBeNull();
        cleanup();
        h.perms = new Set(['intel:view', 'intel:create', 'intel:verify', 'intel:manage']);
        await show(task({ postedBy: { id: 12, name: 'Another Officer', avatarUrl: null } }));
        expect(screen.getByTestId('intel-task-reopen')).toBeInTheDocument();
    });

    it('an open task offers no Reopen', async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'intel:verify', 'intel:manage']);
        await show(task({ closedAt: null, closedReason: null }));
        expect(screen.queryByTestId('intel-task-reopen')).toBeNull();
    });

    it('a priority task past its window asks for a new end first and sends it', async () => {
        h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
        h.act.mockResolvedValue({ id: TASK });
        await show(task({ priority: 'priority', windowEndsAt: iso(7_200_000), closedReason: 'expired' }));
        fireEvent.click(screen.getByTestId('intel-task-reopen'));
        await settle();
        expect(h.act).not.toHaveBeenCalled();
        const form = screen.getByTestId('intel-task-reopen-form');
        const submit = within(form).getByRole('button', { name: 'Reopen' });
        expect(submit).toBeDisabled();
        fireEvent.change(form.querySelector('input[type="datetime-local"]') as HTMLInputElement, { target: { value: '2099-01-02T20:00' } });
        fireEvent.click(within(form).getByRole('button', { name: 'Reopen' }));
        await settle();
        expect(h.act).toHaveBeenCalledWith('intel:reopen_task', { taskId: TASK, windowEndsAt: expect.stringMatching(/^2099-01-02T/) });
    });
});
