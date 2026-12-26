import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// Intelligence directions (1 Dec 2026), builder 2: Collection with the sighting card docked, and filing in four calmer
// steps. Surface only: every act here is one that already ships (intel:log_encounter, intel:withdraw_report,
// intel:file_report, the task acts). Each test fails if its rule is undone:
//   - the sighting card is docked beside the tasks only for a member who may log one (intel:create), after them in order;
//   - filed from the card it goes through the one writer with no level, folds to a receipt with Undo, then opens empty;
//   - a refusal is said in the card, which keeps what was typed;
//   - an open priority task's window is the kit rail; who is on it and who posted it are MemberChips;
//   - the asks for eyes sit under their subjects, each naming who asked;
//   - a priority task's one-tap answers sit beside a full report against it;
//   - the filing's strip waits on the next required step; Start with leads what happened and a second word replaces it;
//   - the honest note: no threat assessment moves until accepted; a picked subject's word stays until then;
//   - the officer's copy carries the suggested level as its marking; a refusal is said inside the dialog; Ctrl+Enter files.
// =============================================================================

const h = vi.hoisted(() => ({
    reader: { id: 5, level: 2, held: [1] as number[], bypass: false, board: false },
    perms: new Set<string>(['intel:view', 'intel:create', 'intel:verify']),
    reads: {} as Record<string, unknown>,
    act: vi.fn(),
}));

const LADDER = [
    { level: 0, name: 'Unrestricted' }, { level: 1, name: 'Internal' }, { level: 2, name: 'Restricted' }, { level: 3, name: 'Confidential' },
];

vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => {
        const key = Object.keys(h.reads).find((k) => q.startsWith(k));
        if (!key) throw new Error(`no read for ${q}`);
        return h.reads[key];
    },
    intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
    statusOf: () => null,
    wordsOf: (_e: unknown, f: string) => f,
    useIntelRefresh: () => undefined,
    useIntelReader: () => ({ reader: h.reader, ladder: LADDER, markers: [], can: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="subject-chip">{subject.handle}</span> }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ person }: { person: { name: string } }) => <span data-testid="member-chip">{person.name}</span> }));
vi.mock('../components/views/logistics/places/CatalogueSearch', () => ({
    default: ({ onQuery, onPick }: { onQuery?: (t: string) => void; onPick: (loc: { id: number; name: string }) => void }) => (
        <div data-testid="catalogue-search">
            <input aria-label="Where" onChange={(e) => onQuery?.(e.target.value)} />
            <button type="button" onClick={() => onPick({ id: 41, name: 'Grim HEX' })}>Pick Grim HEX</button>
        </div>
    ),
}));

import CollectionPage from '../components/views/intel/collection/CollectionPage';
import { SIGHTING_RECEIPT_MS } from '../components/views/intel/collection/LogSightingModal';
import FileReportModal from '../components/views/intel/file/FileReportModal';
import { eyesBySubject, filingSteps, startWith, staysLine } from '../components/views/intel/flowsModel';
import type { IntelEyesRow, IntelTaskRow } from '../lib/intelReads';

const SUBJECT = '5ab1ec70-0000-4000-8000-000000000101';
const OTHER = '5ab1ec70-0000-4000-8000-000000000102';
const task = (over: Partial<IntelTaskRow> = {}): IntelTaskRow => ({
    id: '7a5c0000-0000-4000-8000-000000009001', question: 'Is the carrier still at Grim HEX?', detail: null,
    subject: { id: SUBJECT, kind: 'org', handle: 'VANTAREACH' }, place: null, priority: 'priority',
    windowStartsAt: '2026-11-30T00:00:00.000Z', windowEndsAt: '2099-01-01T00:00:00.000Z', level: 0, postedBy: null,
    postedAt: '2026-11-30T00:00:00.000Z', closedAt: null, closedReason: null, takers: 0, takenByMe: false, takenBy: [],
    answers: { in: 0, rejected: 0 }, ...over,
});
const eyes = (id: string, subjectId: string, handle: string, note: string, asker: string): IntelEyesRow => ({
    id, subject: { id: subjectId, kind: 'person', handle }, note, askedBy: { id: Number(id.slice(-1)) + 10, name: asker, avatarUrl: null }, askedAt: '2026-12-01T08:00:00.000Z',
});
const tasksRead = (rows: IntelTaskRow[]) => ({ intel_tasks: { intelTasksCount: rows.length, intelTasksNext: null, intelTasks: rows } });

beforeEach(() => {
    h.reader = { id: 5, level: 2, held: [1], bypass: false, board: false };
    h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
    h.reads = {};
    h.act.mockReset();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const fillCard = () => {
    const card = screen.getByTestId('intel-sighting-card');
    fireEvent.change(within(card).getByTestId('intel-sighting-card-subject-handle'), { target: { value: 'Pirate_Pete' } });
    fireEvent.click(within(card).getByRole('radio', { name: 'Just sighted' }));
    return card;
};

describe('Collection: the sighting card docked', () => {
    it('is docked beside the tasks for a member who may log one, after them in order, and not drawn for one who may not', async () => {
        h.reads = tasksRead([task()]);
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const main = screen.getByTestId('intel-collection-main');
        const side = screen.getByTestId('intel-collection-side');
        expect(within(side).getByTestId('intel-sighting-card')).toBeInTheDocument();
        // Two tracks at lg, the page and the card beside it; one column below lg reads in document order: the tasks, the card.
        const tracksOf = () => /(?:^|\s)lg:grid-cols-\[([^\]]+)\]/.exec(screen.getByTestId('intel-collection').className)?.[1].split('_') ?? [];
        expect(tracksOf()).toHaveLength(2);
        expect([main.parentElement, side.parentElement]).toEqual([screen.getByTestId('intel-collection'), screen.getByTestId('intel-collection')]);
        expect(main.compareDocumentPosition(side) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        cleanup();

        h.perms = new Set(['intel:view']);
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        expect(screen.queryByTestId('intel-collection-side')).toBeNull();
        expect(screen.queryByTestId('intel-sighting-card')).toBeNull();
        // Nothing to dock, no second track: the page keeps its full width.
        expect(tracksOf()).toEqual([]);
    });

    it('the keyboard\'s focus follows the card: filed, to Undo; taken back or folded, to the empty form\'s first field', async () => {
        vi.useFakeTimers();
        h.reads = tasksRead([]);
        h.act.mockImplementation(async (action: string) => (action === 'intel:log_encounter' ? { id: 'rec-9' } : {}));
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        let card = fillCard();
        within(card).getByTestId('intel-sighting-card-submit').focus();
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-card-submit')); });
        expect(document.activeElement).toBe(within(card).getByTestId('intel-sighting-undo'));
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-undo')); });
        expect(document.activeElement).toBe(within(card).getByTestId('intel-sighting-card-subject-handle'));

        // Folded by its eight seconds while Undo holds focus: back to the first field.
        card = fillCard();
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-card-submit')); });
        expect(document.activeElement).toBe(within(card).getByTestId('intel-sighting-undo'));
        act(() => { vi.advanceTimersByTime(SIGHTING_RECEIPT_MS); });
        expect(document.activeElement).toBe(within(card).getByTestId('intel-sighting-card-subject-handle'));

        // Focus the member took elsewhere on the page stays there when the receipt folds.
        card = fillCard();
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-card-submit')); });
        const elsewhere = screen.getByTestId('intel-collection-head');
        elsewhere.focus();
        act(() => { vi.advanceTimersByTime(SIGHTING_RECEIPT_MS); });
        expect(within(card).queryByTestId('intel-sighting-receipt')).toBeNull();
        expect(document.activeElement).toBe(elsewhere);
    });

    it('files through the one writer with no level, folds to a receipt whose Undo is the filer\'s take-back, then opens empty', async () => {
        h.reads = tasksRead([]);
        h.act.mockImplementation(async (action: string) => (action === 'intel:log_encounter' ? { id: 'rec-9' } : {}));
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const card = fillCard();
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-card-submit')); });
        const [action, payload] = h.act.mock.calls[0] as [string, Record<string, unknown>];
        expect(action).toBe('intel:log_encounter');
        expect(payload).toEqual(expect.objectContaining({ handle: 'Pirate_Pete', subjectKind: 'person', what: 'Just sighted' }));
        expect(Object.keys(payload).filter((k) => /level|marker|caveat/i.test(k))).toEqual([]);
        expect(within(card).getByTestId('intel-sighting-receipt')).toHaveTextContent('Logged on Pirate_Pete.');
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-undo')); });
        expect(h.act).toHaveBeenLastCalledWith('intel:withdraw_report', { reportId: 'rec-9' });
        expect(within(card).queryByTestId('intel-sighting-receipt')).toBeNull();
        expect(within(card).getByTestId('intel-sighting-card-subject-handle')).toHaveValue('');
    });

    it('the receipt stands for its eight seconds, then the card opens empty', async () => {
        vi.useFakeTimers();
        h.reads = tasksRead([]);
        h.act.mockImplementation(async () => ({ id: 'rec-9' }));
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const card = fillCard();
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-card-submit')); });
        expect(within(card).getByTestId('intel-sighting-receipt')).toBeInTheDocument();
        act(() => { vi.advanceTimersByTime(SIGHTING_RECEIPT_MS - 1); });
        expect(within(card).getByTestId('intel-sighting-receipt')).toBeInTheDocument();
        act(() => { vi.advanceTimersByTime(1); });
        expect(within(card).queryByTestId('intel-sighting-receipt')).toBeNull();
        expect(within(card).getByTestId('intel-sighting-card-subject-handle')).toHaveValue('');
    });

    it('a refusal is said in the card, which keeps what was typed', async () => {
        h.reads = tasksRead([]);
        h.act.mockRejectedValue(new Error('refused'));
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const card = fillCard();
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-card-submit')); });
        expect(within(card).getByRole('alert')).toHaveTextContent("It wasn't logged. Try again.");
        expect(within(card).getByTestId('intel-sighting-card-subject-handle')).toHaveValue('Pirate_Pete');
        expect(within(card).queryByTestId('intel-sighting-receipt')).toBeNull();
    });
});

describe('Collection: the task and the asks for eyes', () => {
    it('an open priority task\'s window is the kit rail; a standing question and a closed task have none; people are MemberChips', async () => {
        h.reads = tasksRead([
            task({ postedBy: { id: 4, name: 'Sable', avatarUrl: null }, takers: 2, takenBy: [{ id: 3, name: 'Arden', avatarUrl: null }] }),
            // Even one carrying an end: a standing question is never drawn with a window.
            task({ id: '7a5c0000-0000-4000-8000-000000009002', priority: 'standing' }),
            task({ id: '7a5c0000-0000-4000-8000-000000009003', closedAt: '2026-11-30T10:00:00.000Z', closedReason: 'answered' }),
        ]);
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const [priority, standing, closed] = screen.getAllByTestId('intel-task');
        expect(within(priority).getByTestId('intel-task-window')).toBeInTheDocument();
        expect(within(standing).queryByTestId('intel-task-window')).toBeNull();
        expect(within(closed).queryByTestId('intel-task-window')).toBeNull();
        expect(within(priority).getAllByTestId('member-chip').map((c) => c.textContent)).toEqual(['Sable', 'Arden']);
        expect(within(priority).getByTestId('intel-task-takers')).toHaveTextContent('Arden+1');
    });

    it('a priority task\'s one-tap answers sit beside a full report against it', async () => {
        const onFile = vi.fn();
        h.reads = tasksRead([task()]);
        render(<CollectionPage onFile={onFile} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const card = screen.getByTestId('intel-task');
        expect(within(card).getByRole('button', { name: /They're still there/ })).toBeInTheDocument();
        fireEvent.click(within(card).getByTestId('intel-task-full-report'));
        expect(onFile).toHaveBeenCalledWith({ id: '7a5c0000-0000-4000-8000-000000009001', question: 'Is the carrier still at Grim HEX?', level: 0, subject: { id: SUBJECT, kind: 'org', handle: 'VANTAREACH' }, place: null });
    });

    // 16.0.7: a filing against a task opened empty, so the member found the subject and the place again by hand.
    it('a task, classified or not, hands its subject and place to the form and its place to a one-tap answer, each at the task\'s level', async () => {
        const place = { key: 41, name: 'Grim HEX', path: 'Stanton › Grim HEX', text: null };
        const onFile = vi.fn();
        h.act.mockResolvedValue({ id: 'r1' });
        h.reads = tasksRead([task({ place })]);
        render(<CollectionPage onFile={onFile} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /They're still there/ })); });
        expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({ handle: 'VANTAREACH', subjectKind: 'org', placeKey: 41 }));
        fireEvent.click(screen.getByTestId('intel-task-full-report'));
        cleanup();
        h.act.mockClear();
        render(<FileReportModal open onClose={vi.fn()} task={onFile.mock.calls[0][0]} />);
        // By handle, never the id: a reader who can open nothing on the subject still files onto it.
        expect(screen.getByTestId('intel-file-handle')).toHaveValue('VANTAREACH');
        expect(screen.getByTestId('intel-file-modal')).toHaveTextContent('Grim HEX');
        fireEvent.change(screen.getByTestId('intel-file-what'), { target: { value: 'Still docked.' } });
        fireEvent.click(screen.getByRole('radio', { name: /I was there/ }));
        await act(async () => { fireEvent.click(screen.getByTestId('intel-file-submit')); });
        expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({ handle: 'VANTAREACH', subjectKind: 'org', placeKey: 41 }));
        cleanup();
        onFile.mockClear();
        h.act.mockClear();
        h.reader = { id: 5, level: 3, held: [1], bypass: false, board: false };
        h.reads = tasksRead([task({ place, level: 2 })]);
        render(<CollectionPage onFile={onFile} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /They're still there/ })); });
        expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({ handle: 'VANTAREACH', placeKey: 41, suggestedLevel: 2, taskId: task().id }));
        fireEvent.click(screen.getByTestId('intel-task-full-report'));
        expect(onFile.mock.calls[0][0]).toEqual({ id: task().id, question: task().question, level: 2, subject: { id: SUBJECT, kind: 'org', handle: 'VANTAREACH' }, place });
    });

    it('an answer to a classified task opens at the task\'s level, says so, and is sent at it; the filer may choose another', async () => {
        h.act.mockResolvedValue({ id: 'r1' });
        const fill = async () => {
            fireEvent.change(screen.getByTestId('intel-file-what'), { target: { value: 'Still docked.' } });
            fireEvent.click(screen.getByRole('radio', { name: /I was there/ }));
            await act(async () => { fireEvent.click(screen.getByTestId('intel-file-submit')); });
        };
        const from = { id: 't-2', question: 'Is it still there?', level: 2, subject: { id: SUBJECT, kind: 'org' as const, handle: 'VANTAREACH' }, place: null };
        // The reader's own ladder not in yet (level 0): the task's level is still what is shown and sent.
        for (const reader of [{ id: 5, level: 3, held: [1], bypass: false, board: false }, { id: 5, level: 0, held: [], bypass: false, board: false }]) {
            h.reader = reader;
            h.act.mockClear();
            render(<FileReportModal open onClose={vi.fn()} task={from} />);
            expect(screen.getByTestId('intel-file-level-task')).toHaveTextContent(/^Same as the task\./);
            await fill();
            expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({ suggestedLevel: 2, taskId: 't-2' }));
            cleanup();
        }
        h.act.mockClear();
        render(<FileReportModal open onClose={vi.fn()} task={from} />);
        fireEvent.click(within(screen.getByTestId('intel-file-level')).getAllByRole('radio')[0]);
        expect(screen.getByTestId('intel-file-level-task')).toHaveTextContent(/^The task is /);
        await fill();
        expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({ suggestedLevel: 0 }));
    });

    it('a classified task is never quoted without its marking: both doors hand on its level and the dialog head draws it beside the question', async () => {
        h.reader = { id: 5, level: 3, held: [1], bypass: false, board: false };
        const onFile = vi.fn();
        h.reads = tasksRead([task({ level: 3 }), task({ id: '7a5c0000-0000-4000-8000-000000009002', priority: 'standing', windowEndsAt: null, question: 'Who is behind Red-Wake?', level: 2 })]);
        render(<CollectionPage onFile={onFile} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const [priority, standing] = screen.getAllByTestId('intel-task');
        fireEvent.click(within(priority).getByTestId('intel-task-full-report'));
        fireEvent.click(within(standing).getByRole('button', { name: /File against this task/ }));
        expect(onFile.mock.calls.map((c) => (c[0] as { level: number }).level)).toEqual([3, 2]);
        cleanup();
        render(<FileReportModal open onClose={vi.fn()} task={onFile.mock.calls[0][0]} />);
        const head = screen.getByText('Is the carrier still at Grim HEX?').parentElement as HTMLElement;
        expect(within(head).getByTestId('intel-file-task-level')).toHaveTextContent('Confidential');
        expect(head).toHaveAttribute('data-capture', 'classified');
        cleanup();
        render(<FileReportModal open onClose={vi.fn()} task={{ id: 't-open', question: 'Anyone seen the Polaris?', level: 0 }} />);
        expect(screen.queryByTestId('intel-file-task-level')).toBeNull();
        expect(screen.getByText('Anyone seen the Polaris?').parentElement).not.toHaveAttribute('data-capture');
    });

    it('the asks for eyes sit under their subjects, newest first, each naming who asked', async () => {
        h.reads = {
            ...tasksRead([]),
            intel_eyes: {
                intelEyesNext: null,
                intelEyes: [
                    eyes('e0000000-0000-4000-8000-000000000001', SUBJECT, 'halloway', 'Asked about med-pens in bulk.', 'Tal'),
                    eyes('e0000000-0000-4000-8000-000000000002', OTHER, 'corvane_x', 'Back at Lorville.', 'Moss'),
                    eyes('e0000000-0000-4000-8000-000000000003', SUBJECT, 'halloway', 'Loitering by the hangars.', 'Kade'),
                ],
            },
        };
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const groups = screen.getAllByTestId('intel-eyes-group');
        expect(groups).toHaveLength(2);
        expect(within(groups[0]).getAllByTestId('subject-chip').map((c) => c.textContent)).toEqual(['halloway']);
        expect(within(groups[0]).getAllByTestId('intel-eyes-row').map((r) => within(r).getByTestId('member-chip').textContent)).toEqual(['Tal', 'Kade']);
        expect(within(groups[1]).getAllByTestId('intel-eyes-row')).toHaveLength(1);
        expect(eyesBySubject([]).length).toBe(0);
    });
});

describe('filing in four calmer steps', () => {
    const current = () => screen.getByTestId('intel-file-steps').querySelector('[aria-current="step"]')?.textContent ?? null;

    it('the strip waits on the next required step, never on the optional where and when', () => {
        render(<FileReportModal open onClose={vi.fn()} />);
        expect(current()).toBe('Who');
        fireEvent.change(screen.getByTestId('intel-file-handle'), { target: { value: 'Pirate_Pete' } });
        expect(current()).toBe('What');
        fireEvent.change(screen.getByTestId('intel-file-what'), { target: { value: 'Shot at us.' } });
        expect(current()).toBe('How sure');
        fireEvent.click(screen.getByRole('radio', { name: /I was there/ }));
        expect(current()).toBeNull();
        expect(filingSteps([true, true, false, true]).map((s) => s.done)).toEqual([true, true, false, true]);
    });

    it('Start with leads what happened with a word; a second word replaces the first and keeps the rest', () => {
        render(<FileReportModal open onClose={vi.fn()} />);
        const start = screen.getByTestId('intel-file-start');
        const what = screen.getByTestId('intel-file-what');
        fireEvent.click(within(start).getByRole('button', { name: 'Shot at us' }));
        expect(what).toHaveValue('Shot at us. ');
        fireEvent.change(what, { target: { value: 'Shot at us. Two Cutlasses, transponders off.' } });
        fireEvent.click(within(start).getByRole('button', { name: 'Interdicted us' }));
        expect(what).toHaveValue('Interdicted us. Two Cutlasses, transponders off.');
        expect(startWith('Helped us', 'A medevac', 40)).toBe('Helped us. A medevac');
        expect(startWith('Helped us', 'x'.repeat(50), 20)).toHaveLength(20);
    });

    it('the note: no threat assessment moves until accepted; a picked subject\'s word stays until then, a typed handle says none', async () => {
        h.reads = { intel_index: { intelIndex: [{ id: SUBJECT, kind: 'org', handle: 'VANTAREACH', word: 'hostile', confidence: null, clearsAll: false, records: 23, lastAt: null, openAdvisory: false, nextStepAt: null }] } };
        render(<FileReportModal open onClose={vi.fn()} />);
        const note = screen.getByTestId('intel-file-note');
        expect(note).toHaveTextContent('It moves no threat assessment until an officer accepts it.');
        fireEvent.change(screen.getByTestId('intel-file-handle'), { target: { value: 'Vanta' } });
        expect(note).not.toHaveTextContent('stays');
        await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
        fireEvent.click(within(screen.getByTestId('intel-file-matches')).getByRole('button', { name: /VANTAREACH/ }));
        expect(screen.getByTestId('intel-file-note')).toHaveTextContent('VANTAREACH stays Hostile until then.');
        expect(staysLine({ handle: 'x', word: null })).toBeNull();
        expect(staysLine(null)).toBeNull();
    });

    it('the officer\'s copy carries the suggested level as its marking and what was written', () => {
        render(<FileReportModal open onClose={vi.fn()} />);
        const preview = screen.getByTestId('intel-file-preview');
        expect(within(preview).getByTestId('intel-file-preview-marking')).toHaveTextContent('UNRESTRICTED');
        fireEvent.click(within(screen.getByTestId('intel-file-level')).getByRole('radio', { name: 'Internal' }));
        fireEvent.change(screen.getByTestId('intel-file-what'), { target: { value: 'Shadowed our medevac.' } });
        expect(within(preview).getByTestId('intel-file-preview-marking')).toHaveTextContent('INTERNAL');
        expect(preview).toHaveTextContent('Shadowed our medevac.');
        expect(preview).toHaveTextContent('Unverified');
    });

    // Below lg the preview is hidden (max-lg:hidden), so the marking is said under the level chips there (lg:hidden).
    it('below lg the marking is said under the level chips, as the preview would read it', () => {
        render(<FileReportModal open onClose={vi.fn()} />);
        const small = within(screen.getByTestId('intel-file-level')).getByTestId('intel-file-marking-small');
        expect(small).toHaveClass('lg:hidden');
        expect(screen.getByTestId('intel-file-preview')).toHaveClass('max-lg:hidden');
        expect(small).toHaveTextContent('Will read as UNRESTRICTED');
        fireEvent.click(within(screen.getByTestId('intel-file-level')).getByRole('radio', { name: 'Internal' }));
        expect(small).toHaveTextContent('Will read as INTERNAL');
    });

    const fillReport = () => {
        fireEvent.change(screen.getByTestId('intel-file-handle'), { target: { value: 'Pirate_Pete' } });
        fireEvent.change(screen.getByTestId('intel-file-what'), { target: { value: 'Shot at us.' } });
        fireEvent.click(screen.getByRole('radio', { name: /I was there/ }));
    };

    it('a refusal is said inside the dialog, which stays open and files on the next try', async () => {
        const onClose = vi.fn();
        h.act.mockRejectedValueOnce(new Error('refused')).mockResolvedValueOnce({ id: 'r1' });
        render(<FileReportModal open onClose={onClose} />);
        fillReport();
        await act(async () => { fireEvent.click(screen.getByTestId('intel-file-submit')); });
        const dialog = screen.getByTestId('intel-file-modal');
        expect(within(dialog).getByRole('alert')).toHaveTextContent("Your report wasn't filed. Try again.");
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByTestId('intel-file-submit')).not.toBeDisabled();
        await act(async () => { fireEvent.click(screen.getByTestId('intel-file-submit')); });
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('a place typed in the search and not picked goes with the report as typed, said so; one picked replaces it', async () => {
        h.act.mockResolvedValue({ id: 'r1' });
        render(<FileReportModal open onClose={vi.fn()} />);
        fillReport();
        expect(screen.queryByTestId('intel-file-place-typed')).toBeNull();
        const where = screen.getByRole('textbox', { name: 'Where' });
        fireEvent.change(where, { target: { value: 'Behind the L1 marker' } });
        expect(screen.getByRole('textbox', { name: 'Where' })).toBe(where);
        expect(screen.getByTestId('intel-file-place-typed')).toHaveTextContent('Kept as typed unless you pick a place.');
        await act(async () => { fireEvent.keyDown(where, { key: 'Enter', ctrlKey: true }); });
        expect(h.act).toHaveBeenLastCalledWith('intel:file_report', expect.objectContaining({ placeText: 'Behind the L1 marker' }));
        cleanup();
        render(<FileReportModal open onClose={vi.fn()} />);
        fillReport();
        fireEvent.change(screen.getByRole('textbox', { name: 'Where' }), { target: { value: 'grim' } });
        fireEvent.click(screen.getByRole('button', { name: 'Pick Grim HEX' }));
        expect(screen.getByTestId('intel-file-place')).toHaveTextContent('Grim HEX');
        await act(async () => { fireEvent.click(screen.getByTestId('intel-file-submit')); });
        expect(h.act.mock.calls.at(-1)?.[1]).toMatchObject({ placeKey: 41 });
        expect(h.act.mock.calls.at(-1)?.[1]).not.toHaveProperty('placeText');
    });

    it('opened to add an affiliation, the keyboard is in the org field', async () => {
        const about = { subject: { id: SUBJECT, kind: 'person' as const, handle: 'DeadeyeDrayton' }, onAffiliation: true };
        const Doors = ({ open }: { open: boolean }) => <FileReportModal open={open} onClose={vi.fn()} about={about} />;
        const { rerender } = render(<Doors open={false} />);
        rerender(<Doors open />);
        await act(async () => undefined);
        expect(document.activeElement).toBe(screen.getByTestId('intel-file-org-input'));
    });

    it('Ctrl+Enter files it from the text, and only once the steps are ready', async () => {
        h.act.mockResolvedValue({ id: 'r1' });
        render(<FileReportModal open onClose={vi.fn()} />);
        fireEvent.keyDown(screen.getByTestId('intel-file-what'), { key: 'Enter', ctrlKey: true });
        expect(h.act).not.toHaveBeenCalled();
        fillReport();
        await act(async () => { fireEvent.keyDown(screen.getByTestId('intel-file-what'), { key: 'Enter', ctrlKey: true }); });
        expect(h.act).toHaveBeenCalledWith('intel:file_report', expect.objectContaining({ handle: 'Pirate_Pete', what: 'Shot at us.', sureness: 'first_hand' }));
    });
});
