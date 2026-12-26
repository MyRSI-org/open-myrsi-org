import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';

// =============================================================================
// Each test fails if its rule is undone.
//   - Past page 1 the list is not read again (the kit's rule), so a task card answers its own take and leave: taken, it
//     says You're on it with Not me after all; left, I'll take a look again.
//   - Enter in a field of the sighting form never files (the button does); the docked card keeps an unfiled draft when
//     it leaves the screen, for the member who typed it; a refused Undo is said in the receipt, in words by permission,
//     and the receipt stays (the fold waits) until the member moves on.
//   - The task and the asks-for-eyes Pagers are not drawn beside a failed read (a list that could not be read has no pages).
// =============================================================================

const h = vi.hoisted(() => ({
    reader: { id: 5, level: 2, held: [1] as number[], bypass: false, board: false },
    perms: new Set<string>(['intel:view', 'intel:create', 'intel:verify']),
    read: (_q: string): unknown => { throw new Error('no read'); },
    act: vi.fn(),
}));

vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => h.read(q),
    intelAct: (action: string, payload: Record<string, unknown>) => h.act(action, payload),
    statusOf: () => null,
    wordsOf: (e: unknown, f: string) => (e instanceof Error && e.message !== 'refused' ? e.message : f),
    useIntelRefresh: () => undefined,
    useIntelReader: () => ({ reader: h.reader, ladder: [{ level: 0, name: 'Unrestricted' }], markers: [], can: (p: string) => h.perms.has(p) }),
}));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn(), confirm: async () => true }) }));
vi.mock('../components/shared/ui/surface/SubjectChip', () => ({ default: ({ subject }: { subject: { handle: string } }) => <span data-testid="subject-chip">{subject.handle}</span> }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ default: ({ person }: { person: { name: string } }) => <span data-testid="member-chip">{person.name}</span> }));
vi.mock('../components/views/logistics/places/CatalogueSearch', () => ({ default: () => <div data-testid="catalogue-search" /> }));

import CollectionPage from '../components/views/intel/collection/CollectionPage';
import LogSightingModal, { SIGHTING_RECEIPT_MS } from '../components/views/intel/collection/LogSightingModal';
import { forgetSightingDraft } from '../components/views/intel/collection/sightingDraft';
import type { IntelEyesRow, IntelTaskRow } from '../lib/intelReads';

const task = (id: string, over: Partial<IntelTaskRow> = {}): IntelTaskRow => ({
    id, question: `Question ${id}`, detail: null, subject: null, place: null, priority: 'standing',
    windowStartsAt: '2026-11-30T00:00:00.000Z', windowEndsAt: null, level: 0, postedBy: null,
    postedAt: '2026-11-30T00:00:00.000Z', closedAt: null, closedReason: null, takers: 0, takenByMe: false, takenBy: [],
    answers: { in: 0, rejected: 0 }, ...over,
});
const eyes = (id: string): IntelEyesRow => ({
    id, subject: { id: `5ab1ec70-0000-4000-8000-00000000010${id.slice(-1)}`, kind: 'person', handle: `Subject ${id}` }, note: `Note ${id}`,
    askedBy: null, askedAt: '2026-12-01T08:00:00.000Z',
});
/** Two task pages (page 2 behind the cursor `c1`); the asks for eyes one page (or two, `e1`). */
const pagedReads = (over: { task2?: IntelTaskRow; tasks2Fail?: boolean; eyes2Fail?: boolean } = {}) => (q: string): unknown => {
    if (q.startsWith('intel_tasks')) {
        if (q.includes('before=c1')) {
            if (over.tasks2Fail) throw new Error('read failed');
            return { intelTasks: [over.task2 ?? task('t2')], intelTasksNext: null };
        }
        return { intelTasks: [task('t1')], intelTasksNext: 'c1', intelTasksCount: 2 };
    }
    if (q.startsWith('intel_eyes')) {
        if (q.includes('before=e1')) {
            if (over.eyes2Fail) throw new Error('read failed');
            return { intelEyes: [eyes('e2')], intelEyesNext: null };
        }
        return { intelEyes: [eyes('e1')], intelEyesNext: 'e1' };
    }
    throw new Error(`no read for ${q}`);
};
const older = async (label: string) => {
    await act(async () => { fireEvent.click(within(screen.getByRole('navigation', { name: label })).getByRole('button', { name: /Older/ })); });
};

beforeEach(() => {
    h.reader = { id: 5, level: 2, held: [1], bypass: false, board: false };
    h.perms = new Set(['intel:view', 'intel:create', 'intel:verify']);
    h.read = pagedReads();
    h.act.mockReset();
    h.act.mockResolvedValue({});
    forgetSightingDraft();
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Take and leave answer on the card past page 1', () => {
    it("on page 2, I'll take a look turns the card to You're on it with Not me after all, and leaving turns it back", async () => {
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        await older('Task pages');
        const card = () => screen.getByTestId('intel-task');
        expect(card()).toHaveAttribute('data-task', 't2');
        await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: "I'll take a look" })); });
        expect(h.act).toHaveBeenLastCalledWith('intel:take_task', { taskId: 't2' });
        expect(within(card()).getByText("You're on it")).toBeInTheDocument();
        expect(within(card()).getByTestId('intel-task-leave')).toBeInTheDocument();
        expect(within(card()).queryByRole('button', { name: "I'll take a look" })).toBeNull();
        await act(async () => { fireEvent.click(within(card()).getByTestId('intel-task-leave')); });
        expect(h.act).toHaveBeenLastCalledWith('intel:leave_task', { taskId: 't2' });
        expect(within(card()).getByRole('button', { name: "I'll take a look" })).toBeInTheDocument();
        expect(within(card()).queryByTestId('intel-task-leave')).toBeNull();
    });

    it('a leave on page 2 takes the reader\'s own name off who is on it, and a refused act changes nothing', async () => {
        h.read = pagedReads({ task2: task('t2', { takenByMe: true, takers: 2, takenBy: [{ id: 5, name: 'Me', avatarUrl: null }, { id: 9, name: 'Other', avatarUrl: null }] }) });
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        await older('Task pages');
        const card = () => screen.getByTestId('intel-task');
        h.act.mockRejectedValueOnce(new Error('refused'));
        await act(async () => { fireEvent.click(within(card()).getByTestId('intel-task-leave')); });
        expect(within(card()).getByTestId('intel-task-takers')).toHaveTextContent('MeOther');
        await act(async () => { fireEvent.click(within(card()).getByTestId('intel-task-leave')); });
        expect(within(card()).getByTestId('intel-task-takers').textContent).toBe('Other');
    });

    it('the answer outlives a page change: Newer then Older (a held page, no read) still shows what the take and the leave did', async () => {
        const reads: string[] = [];
        const base = pagedReads();
        h.read = (q) => { reads.push(q); return base(q); };
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        await older('Task pages');
        const card = () => screen.getByTestId('intel-task');
        const away = async () => {
            await act(async () => { fireEvent.click(within(screen.getByRole('navigation', { name: 'Task pages' })).getByRole('button', { name: /Newer/ })); });
            expect(card()).toHaveAttribute('data-task', 't1');
            await older('Task pages');
            expect(card()).toHaveAttribute('data-task', 't2');
        };
        await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: "I'll take a look" })); });
        const taskReads = reads.filter((q) => q.startsWith('intel_tasks')).length;
        await away();
        expect(reads.filter((q) => q.startsWith('intel_tasks')).length).toBe(taskReads);
        expect(within(card()).getByText("You're on it")).toBeInTheDocument();
        expect(within(card()).getByTestId('intel-task-leave')).toBeInTheDocument();
        await act(async () => { fireEvent.click(within(card()).getByTestId('intel-task-leave')); });
        await away();
        expect(within(card()).getByRole('button', { name: "I'll take a look" })).toBeInTheDocument();
        expect(within(card()).queryByTestId('intel-task-leave')).toBeNull();
    });

    it("on page 1 the re-read row is the server's word: the answer held for the old row is dropped", async () => {
        h.read = pagedReads();
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const card = () => screen.getByTestId('intel-task');
        expect(card()).toHaveAttribute('data-task', 't1');
        // The server read after the take still says nobody is on it (a new row object): that, not the held answer, is drawn.
        await act(async () => { fireEvent.click(within(card()).getByRole('button', { name: "I'll take a look" })); });
        await act(async () => undefined);
        expect(within(card()).getByRole('button', { name: "I'll take a look" })).toBeInTheDocument();
        expect(within(card()).queryByText("You're on it")).toBeNull();
    });
});

describe('No Pager beside a failed read', () => {
    it('the tasks: an older page that could not be read says so, and the Pager is gone', async () => {
        h.read = pagedReads({ tasks2Fail: true });
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        expect(screen.getByRole('navigation', { name: 'Task pages' })).toBeInTheDocument();
        await older('Task pages');
        expect(screen.getByText(/the next page/)).toBeInTheDocument();
        expect(screen.queryByRole('navigation', { name: 'Task pages' })).toBeNull();
    });

    it('the asks for eyes: the same', async () => {
        h.read = pagedReads({ eyes2Fail: true });
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        expect(screen.getByRole('navigation', { name: 'Asks for eyes pages' })).toBeInTheDocument();
        await older('Asks for eyes pages');
        expect(within(screen.getByTestId('intel-eyes')).getByText(/the next page/)).toBeInTheDocument();
        expect(screen.queryByRole('navigation', { name: 'Asks for eyes pages' })).toBeNull();
    });
});

const fillCard = (handle = 'Pirate_Pete') => {
    const card = screen.getByTestId('intel-sighting-card');
    fireEvent.change(within(card).getByTestId('intel-sighting-card-subject-handle'), { target: { value: handle } });
    fireEvent.click(within(card).getByRole('radio', { name: 'Just sighted' }));
    return card;
};

describe('The sighting form', () => {
    it('Enter in the Who field never files, on the docked card or in the sheet; the button does', async () => {
        h.read = () => ({ intelTasks: [], intelTasksNext: null, intelTasksCount: 0 });
        h.act.mockResolvedValue({ id: 'rec-9' });
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const card = fillCard();
        const who = within(card).getByTestId('intel-sighting-card-subject-handle');
        const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        act(() => { who.dispatchEvent(enter); });
        expect(enter.defaultPrevented).toBe(true);
        await act(async () => { fireEvent.submit(who.closest('form') as HTMLFormElement); });
        expect(h.act.mock.calls.filter((c) => c[0] === 'intel:log_encounter')).toHaveLength(1);
        cleanup();

        render(<LogSightingModal open onClose={vi.fn()} />);
        const sheetWho = screen.getByTestId('intel-sighting-subject-handle');
        const again = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        act(() => { sheetWho.dispatchEvent(again); });
        expect(again.defaultPrevented).toBe(true);
        // A text box keeps its new line.
        const line = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
        act(() => { screen.getByRole('textbox', { name: 'Add a line' }).dispatchEvent(line); });
        expect(line.defaultPrevented).toBe(false);
    });

    it('the docked card keeps an unfiled draft when it leaves the screen, for the member who typed it, and not once filed', async () => {
        h.read = () => ({ intelTasks: [], intelTasksNext: null, intelTasksCount: 0 });
        h.act.mockResolvedValue({ id: 'rec-9' });
        const mountPage = async () => {
            render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
            await act(async () => undefined);
            return screen.getByTestId('intel-sighting-card');
        };
        await mountPage();
        fillCard('Half_Typed');
        cleanup();

        let card = await mountPage();
        expect(within(card).getByTestId('intel-sighting-card-subject-handle')).toHaveValue('Half_Typed');
        expect(within(card).getByRole('radio', { name: 'Just sighted' })).toBeChecked();
        // Filed, nothing is kept.
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-card-submit')); });
        expect(h.act).toHaveBeenCalledWith('intel:log_encounter', expect.objectContaining({ handle: 'Half_Typed' }));
        cleanup();
        card = await mountPage();
        expect(within(card).getByTestId('intel-sighting-card-subject-handle')).toHaveValue('');

        // Another member on this tab never sees it, and it is gone once they have had the card.
        fillCard('Mine_Alone');
        cleanup();
        h.reader = { ...h.reader, id: 6 };
        card = await mountPage();
        expect(within(card).getByTestId('intel-sighting-card-subject-handle')).toHaveValue('');
        cleanup();
        h.reader = { ...h.reader, id: 5 };
        card = await mountPage();
        expect(within(card).getByTestId('intel-sighting-card-subject-handle')).toHaveValue('');
    });

    it('a refused Undo is said in the receipt, which stays past its eight seconds until the member moves on', async () => {
        vi.useFakeTimers();
        h.read = () => ({ intelTasks: [], intelTasksNext: null, intelTasksCount: 0 });
        h.act.mockImplementation(async (action: string) => {
            if (action === 'intel:withdraw_report') throw new Error('refused');
            return { id: 'rec-9' };
        });
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const card = fillCard();
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-card-submit')); });
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-undo')); });
        expect(within(card).getByTestId('intel-sighting-undo-refused')).toHaveTextContent("It was not taken back. Try again, or withdraw it from the subject's file.");
        expect(within(card).getByTestId('intel-sighting-undo')).toHaveTextContent('Try again');
        act(() => { vi.advanceTimersByTime(SIGHTING_RECEIPT_MS * 2); });
        expect(within(card).getByTestId('intel-sighting-receipt')).toBeInTheDocument();
        fireEvent.click(within(card).getByTestId('intel-sighting-next'));
        expect(within(card).queryByTestId('intel-sighting-receipt')).toBeNull();
        expect(within(card).getByTestId('intel-sighting-card-subject-handle')).toHaveValue('');
    });

    it('to a member who cannot open the subject\'s file, the words name no file', async () => {
        h.perms = new Set(['intel:create']);
        h.read = () => ({ intelTasks: [], intelTasksNext: null, intelTasksCount: 0 });
        h.act.mockImplementation(async (action: string) => {
            if (action === 'intel:withdraw_report') throw new Error('refused');
            return { id: 'rec-9' };
        });
        render(<CollectionPage onFile={vi.fn()} onPostTask={vi.fn()} />);
        await act(async () => undefined);
        const card = fillCard();
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-card-submit')); });
        await act(async () => { fireEvent.click(within(card).getByTestId('intel-sighting-undo')); });
        expect(within(card).getByTestId('intel-sighting-undo-refused').textContent).toBe('It was not taken back. Try again.');
    });
});
