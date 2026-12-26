import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

// =============================================================================
// The away dialog's watch line
// =============================================================================
// In Watches mode, before Save, the dialog says how many of the member's own held watches the days would open
// (`personnel:away_watch_count`, asked with the two days and nothing else: the dispatcher forces the member):
//   - on a new spell and on a change ("Your 2 watches in that time will be opened.");
//   - "Couldn't check your watches" when the count fails or answers nothing it can read (never "none");
//   - nothing at zero, nothing below Watches (and nothing asked), nothing asked for days that cannot be saved;
//   - an answer is drawn only for the days it was asked about.

const h = vi.hoisted(() => ({
    rpcAction: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    dutyMode: 'watches',
}));

vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ dutyMode: h.dutyMode }) }));

const AwayDialog = (await import('../components/views/personnel/record/AwayDialog')).default;

const DAY = 86_400_000;
const dayAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const lastDay = () => screen.getByLabelText('Last day');
const firstDay = () => screen.getByLabelText('First day');
const line = () => screen.queryByTestId('away-watches');
const countCalls = () => h.rpcAction.mock.calls.filter(([a]) => a === 'personnel:away_watch_count');
/** Past the dialog's wait after the last change, and the answer landed. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
const answer = (count: unknown) => h.rpcAction.mockImplementation(async (a) => (a === 'personnel:away_watch_count' ? { count } : null));

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    h.rpcAction.mockReset();
    h.dutyMode = 'watches';
    answer(2);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the line before Save', () => {
    it('a new spell: asked with the two days alone, and "Your 2 watches in that time will be opened." before Save', async () => {
        render(<AwayDialog current={null} onClose={vi.fn()} onChanged={vi.fn()} />);
        fireEvent.change(firstDay(), { target: { value: dayAhead(1) } });
        fireEvent.change(lastDay(), { target: { value: dayAhead(4) } });
        await settle();
        expect(countCalls()).toEqual([['personnel:away_watch_count', { startsOn: dayAhead(1), endsOn: dayAhead(4) }]]);
        expect(line()).toHaveTextContent('Your 2 watches in that time will be opened.');
        // Before Save: in the dialog's body, which the footer follows.
        const save = screen.getByRole('button', { name: 'Save' });
        expect(line()!.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('a change: asked about the changed days; one watch reads in the singular; the spell as it stands asks nothing', async () => {
        answer(1);
        render(<AwayDialog current={{ startsOn: dayAhead(1), endsOn: dayAhead(3) }} onClose={vi.fn()} onChanged={vi.fn()} />);
        await settle();
        expect(countCalls()).toEqual([]);
        expect(line()).toBeNull();
        fireEvent.change(lastDay(), { target: { value: dayAhead(6) } });
        await settle();
        expect(countCalls()).toEqual([['personnel:away_watch_count', { startsOn: dayAhead(1), endsOn: dayAhead(6) }]]);
        expect(line()).toHaveTextContent('Your watch in that time will be opened.');
    });

    it('a failed count, or one it cannot read, says "Couldn\'t check your watches", never nothing', async () => {
        h.rpcAction.mockRejectedValue(new Error('500'));
        render(<AwayDialog current={null} onClose={vi.fn()} onChanged={vi.fn()} />);
        fireEvent.change(lastDay(), { target: { value: dayAhead(2) } });
        await settle();
        expect(line()).toHaveTextContent('Couldn’t check your watches');
        cleanup();
        for (const unreadable of [null, -1, 1.5, '2']) {
            answer(unreadable);
            render(<AwayDialog current={null} onClose={vi.fn()} onChanged={vi.fn()} />);
            fireEvent.change(lastDay(), { target: { value: dayAhead(2) } });
            await settle();
            expect(line(), String(unreadable)).toHaveTextContent('Couldn’t check your watches');
            cleanup();
        }
    });
});

describe('nothing said', () => {
    it('at zero', async () => {
        answer(0);
        render(<AwayDialog current={null} onClose={vi.fn()} onChanged={vi.fn()} />);
        fireEvent.change(lastDay(), { target: { value: dayAhead(2) } });
        await settle();
        expect(countCalls()).toHaveLength(1);
        expect(line()).toBeNull();
    });

    it.each(['elements', 'availability', 'off'])('below Watches (%s): nothing asked and nothing said', async (mode) => {
        h.dutyMode = mode;
        render(<AwayDialog current={null} onClose={vi.fn()} onChanged={vi.fn()} />);
        fireEvent.change(lastDay(), { target: { value: dayAhead(2) } });
        await settle();
        expect(countCalls()).toEqual([]);
        expect(line()).toBeNull();
    });

    it('days that cannot be saved are not asked about', async () => {
        render(<AwayDialog current={null} onClose={vi.fn()} onChanged={vi.fn()} />);
        fireEvent.change(firstDay(), { target: { value: dayAhead(5) } });
        fireEvent.change(lastDay(), { target: { value: dayAhead(2) } });
        await settle();
        expect(countCalls()).toEqual([]);
        expect(line()).toBeNull();
    });

    it('an answer is drawn only for the days it was asked about; a typed run of changes is asked once', async () => {
        render(<AwayDialog current={null} onClose={vi.fn()} onChanged={vi.fn()} />);
        fireEvent.change(lastDay(), { target: { value: dayAhead(2) } });
        await settle();
        expect(line()).toHaveTextContent('Your 2 watches');
        let release: (v: unknown) => void = () => {};
        h.rpcAction.mockImplementation((a) => (a === 'personnel:away_watch_count' ? new Promise((r) => { release = r; }) : Promise.resolve(null)));
        fireEvent.change(lastDay(), { target: { value: dayAhead(3) } });
        fireEvent.change(lastDay(), { target: { value: dayAhead(4) } });
        // The new days are not yet answered: the old days' count is not theirs.
        expect(line()).toBeNull();
        await settle();
        expect(countCalls().slice(1)).toEqual([['personnel:away_watch_count', { startsOn: dayAhead(0), endsOn: dayAhead(4) }]]);
        await act(async () => { release({ count: 3 }); });
        expect(line()).toHaveTextContent('Your 3 watches in that time will be opened.');
    });
});
