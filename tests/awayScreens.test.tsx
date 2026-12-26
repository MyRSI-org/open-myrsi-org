import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup, within } from '@testing-library/react';
import type { MemberChipData, RecordEvent } from '../types';

// =============================================================================
// The away screens, by rendering.
//   - the words: "Away until 3 Nov" from the stored UTC day, the year only when it is not this one, and NOTHING once the
//     last day is behind today (a roster read yesterday never says somebody is still away);
//   - the chip: a row leads its second line with the away words, the card (and so the peek) carries "Away / until …";
//     `away={false}` leaves it to a screen that states it in its own column; inline never draws it;
//   - the dialog: sends the two days and nothing else, refuses in the rule's words before any request, ends a spell
//     with an empty payload (the dispatcher forces the member), and the record reads again after each write;
//   - the record's history line: the last day only, never a start or a reason.
// =============================================================================

const h = vi.hoisted(() => ({
    rpcAction: vi.fn<(action: string, payload?: unknown) => Promise<unknown>>(),
    addToast: vi.fn(),
}));

vi.mock('../contexts/DataCoreContext', () => ({ useDataCore: () => ({ rpcAction: h.rpcAction }) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
// The dialog reads the duty mode; below Watches it asks nothing about watches.
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ dutyMode: 'availability' }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ viewMemberProfile: vi.fn() }) }));
vi.mock('../hooks/useJumpTo', () => ({
    useViewGateContext: () => ({ hasPermission: () => true, isClient: false, features: {}, governmentsEnabled: false }),
}));

const { awayDayWords, awayUntilWords, awayWords } = await import('../lib/memberChip');
const MemberChip = (await import('../components/shared/ui/surface/MemberChip')).default;
const AwayDialog = (await import('../components/views/personnel/record/AwayDialog')).default;
const { eventWords } = await import('../components/views/personnel/record/recordFormat');

const NOW = Date.parse('2026-10-16T12:00:00Z');
const DAY = 86_400_000;
const dayAhead = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

beforeEach(() => {
    h.rpcAction.mockReset();
    h.rpcAction.mockResolvedValue(null);
    h.addToast.mockReset();
});
afterEach(cleanup);

describe('the away words', () => {
    it('says the last day as stored, with the year only when it is not this one', () => {
        expect(awayWords('2026-11-03', NOW)).toBe('Away until 3 Nov');
        expect(awayUntilWords('2026-10-16', NOW)).toBe('until 16 Oct');
        expect(awayDayWords('2027-01-05', NOW)).toBe('5 Jan 2027');
    });

    it('says nothing once the last day is behind today, or for anything that is not a day', () => {
        expect(awayWords('2026-10-15', NOW)).toBeNull();
        expect(awayWords(null, NOW)).toBeNull();
        expect(awayWords('2026-02-30', NOW)).toBeNull();
        expect(awayWords('3 Nov', NOW)).toBeNull();
    });
});

describe('the chip carries it', () => {
    const away: MemberChipData = { id: 7, name: 'Mira Vaunt', rank: { name: 'CPO' }, unit: { id: 4, name: 'Salvage' }, awayUntil: dayAhead(3) };

    it('a row leads its second line with the away words, then the usual line', () => {
        render(<MemberChip person={away} density="row" shift={null} />);
        const line = document.querySelector('[data-away]') as HTMLElement;
        expect(line).toHaveTextContent(awayWords(dayAhead(3), Date.now()) as string);
        expect(line.parentElement).toHaveTextContent(/Away until .+· CPO · Salvage$/);
    });

    it('the card says Away with the last day; away={false} and inline draw none; a member not away draws none', () => {
        const card = render(<MemberChip person={away} density="card" shift={null} />);
        const line = card.container.querySelector('[data-away]') as HTMLElement;
        expect(within(line).getByText('Away')).toBeInTheDocument();
        expect(line).toHaveTextContent(awayUntilWords(dayAhead(3), Date.now()) as string);
        card.unmount();
        const off = render(<MemberChip person={away} density="row" shift={null} away={false} />);
        expect(off.container.querySelector('[data-away]')).toBeNull();
        off.unmount();
        const inline = render(<MemberChip person={away} density="inline" />);
        expect(inline.container.querySelector('[data-away]')).toBeNull();
        inline.unmount();
        render(<MemberChip person={{ ...away, awayUntil: dayAhead(-1) }} density="card" shift={null} />);
        expect(document.querySelector('[data-away]')).toBeNull();
    });
});

describe('the dialog', () => {
    const lastDay = () => screen.getByLabelText('Last day');
    const firstDay = () => screen.getByLabelText('First day');

    it('sends the two days and nothing else, then reads the record again', async () => {
        const onChanged = vi.fn();
        const onClose = vi.fn();
        render(<AwayDialog current={null} onClose={onClose} onChanged={onChanged} />);
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        fireEvent.change(firstDay(), { target: { value: dayAhead(1) } });
        fireEvent.change(lastDay(), { target: { value: dayAhead(4) } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
        expect(h.rpcAction).toHaveBeenCalledTimes(1);
        expect(h.rpcAction.mock.calls[0]).toEqual(['personnel:set_away', { startsOn: dayAhead(1), endsOn: dayAhead(4) }]);
        expect(onChanged).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole('button', { name: /end away|remove/i })).toBeNull();
    });

    it('refuses a last day before the first in the rule\'s words, before any request', async () => {
        render(<AwayDialog current={null} onClose={vi.fn()} onChanged={vi.fn()} />);
        fireEvent.change(firstDay(), { target: { value: dayAhead(5) } });
        fireEvent.change(lastDay(), { target: { value: dayAhead(2) } });
        expect(screen.getByText('The last day is before the first.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        expect(h.rpcAction).not.toHaveBeenCalled();
    });

    it('a running spell is ended with an empty payload; a server refusal is shown in its words', async () => {
        const onChanged = vi.fn();
        render(<AwayDialog current={{ startsOn: dayAhead(-2), endsOn: dayAhead(3) }} onClose={vi.fn()} onChanged={onChanged} />);
        expect(screen.getByTestId('away-status')).toHaveTextContent(/^You are away until /);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'End away' })); });
        expect(h.rpcAction.mock.calls[0]).toEqual(['personnel:end_away', {}]);
        expect(onChanged).toHaveBeenCalledTimes(1);
        cleanup();
        h.rpcAction.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'BAD', body: { message: 'Start within 365 days.' } }));
        render(<AwayDialog current={{ startsOn: dayAhead(2), endsOn: dayAhead(3) }} onClose={vi.fn()} onChanged={vi.fn()} />);
        expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument();
        fireEvent.change(lastDay(), { target: { value: dayAhead(6) } });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
        expect(screen.getByText('Start within 365 days.')).toBeInTheDocument();
    });

    it('a refused End away is said in the dialog\'s refusal line, never hidden by the Last day\'s rule words', async () => {
        render(<AwayDialog current={{ startsOn: dayAhead(-2), endsOn: dayAhead(3) }} onClose={vi.fn()} onChanged={vi.fn()} />);
        const dialog = screen.getByRole('dialog', { name: 'Away' });
        // A Last day in the past: the field says the rule, and End away is still there to press.
        fireEvent.change(lastDay(), { target: { value: dayAhead(-1) } });
        const ruleWords = within(dialog).getAllByRole('alert').map((a) => a.textContent ?? '');
        expect(ruleWords).toHaveLength(1);
        h.rpcAction.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'ORG_LOCKED', body: { message: 'Your organisation is locked.' } }));
        await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'End away' })); });
        expect(h.rpcAction.mock.calls[0]).toEqual(['personnel:end_away', {}]);
        const alerts = within(dialog).getAllByRole('alert').map((a) => a.textContent ?? '');
        expect(alerts).toEqual(expect.arrayContaining([ruleWords[0], expect.stringContaining('Your organisation is locked.')]));
        expect(h.addToast).not.toHaveBeenCalled();
    });

    it('a running spell is extended: its first day stays as it was (shown, not an input) and Save sends it unchanged', async () => {
        render(<AwayDialog current={{ startsOn: dayAhead(-10), endsOn: dayAhead(3) }} onClose={vi.fn()} onChanged={vi.fn()} />);
        expect(document.querySelectorAll('input[type="date"]')).toHaveLength(1);
        expect(screen.getByTestId('away-first-day')).toHaveTextContent(awayDayWords(dayAhead(-10), Date.now()) as string);
        fireEvent.change(lastDay(), { target: { value: dayAhead(10) } });
        expect(screen.queryByText('Start today or later.')).toBeNull();
        expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
        expect(h.rpcAction.mock.calls[0]).toEqual(['personnel:set_away', { startsOn: dayAhead(-10), endsOn: dayAhead(10) }]);
    });
});

describe('the record\'s history line', () => {
    const ev = (fromLabel: string | null, toLabel: string | null): RecordEvent => ({ id: 'e', kind: 'away', fromLabel, toLabel, by: null, at: '2026-10-16T12:00:00Z' });

    it('names the last day only: set, moved and ended', () => {
        expect(eventWords(ev(null, '2026-11-03'))).toEqual({ title: 'Away until 3 Nov 2026', detail: null });
        expect(eventWords(ev('2026-11-03', '2026-11-09'))).toEqual({ title: 'Away until 9 Nov 2026', detail: 'was until 3 Nov 2026' });
        expect(eventWords(ev('2026-11-03', null))).toEqual({ title: 'Back from away', detail: 'was until 3 Nov 2026' });
    });

    it('a spell removed before its first day is withdrawn, never "back" from an absence that did not happen', () => {
        expect(eventWords(ev(null, null))).toEqual({ title: 'Away withdrawn', detail: null });
    });
});
