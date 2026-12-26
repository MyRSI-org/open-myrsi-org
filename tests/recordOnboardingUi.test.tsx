import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import type { RecordOnboarding, RecordRead } from '../types';

// =============================================================================
// The onboarding card on the member's record
// =============================================================================
// The sponsor's notice points at the member's record, so the card is where the sponsor ticks: a checkbox per item that
// sends hr:tick_checklist for this track and reads the record again; the member reads their own checklist, their sponsor
// and their probation end, and never ticks; a read that failed says so with Try again, never an empty checklist.

const h = vi.hoisted(() => ({
    act: vi.fn(async (_action: string, _payload: Record<string, unknown>): Promise<unknown> => ({})),
    addToast: vi.fn(),
}));

vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: h.addToast }) }));
vi.mock('../components/shared/ui/surface/MemberChip', () => ({ MemberAvatar: () => <span />, default: ({ userId }: { userId?: number }) => <span data-chip={userId}>{`member ${userId}`}</span> }));
vi.mock('../components/views/peopleOps/peopleOpsClient', async (orig) => ({
    ...(await orig<typeof import('../components/views/peopleOps/peopleOpsClient')>()),
    peopleOpsAct: h.act,
}));

const OnboardingSection = (await import('../components/views/personnel/record/OnboardingSection')).default;

const PREFS = { timezone: 'UTC', dateFormat: 'iso_24h' } as const;
const TRACK: RecordOnboarding = {
    trackId: 't-1', started: true, endsAt: null, sponsorUserId: 7,
    checklist: [{ id: 'i1', label: 'RSI handle verified' }, { id: 'i2', label: 'Comms check with sponsor' }],
    tickedItemIds: ['i1'], mayTick: true,
};
const ok = (over: Partial<RecordOnboarding> = {}): RecordRead<RecordOnboarding> => ({ state: 'ok', data: { ...TRACK, ...over } });

beforeEach(() => { h.act.mockClear(); h.addToast.mockClear(); });
afterEach(() => { cleanup(); });

describe('the onboarding card on a record', () => {
    it('the sponsor ticks an item: hr:tick_checklist on this track, then the record is read again', async () => {
        const retry = vi.fn();
        render(<OnboardingSection read={ok()} isSelf={false} prefs={PREFS} onRetry={retry} />);
        const card = screen.getByTestId('record-onboarding');
        expect(card).toHaveTextContent('Checklist, set by the org · 1 of 2');
        expect(within(card).getByRole('checkbox', { name: 'RSI handle verified' })).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(within(card).getByRole('checkbox', { name: 'Comms check with sponsor' }));
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:tick_checklist', { trackId: 't-1', itemId: 'i2', ticked: true }));
        await waitFor(() => expect(retry).toHaveBeenCalled());
        expect(within(card).getByRole('checkbox', { name: 'Comms check with sponsor' })).toHaveAttribute('aria-checked', 'true');
    });

    it('a tick the server refuses is said in its words, and nothing changes', async () => {
        h.act.mockRejectedValueOnce(Object.assign(new Error('That onboarding is not open.'), { renderable: true }));
        render(<OnboardingSection read={ok()} isSelf={false} prefs={PREFS} onRetry={() => undefined} />);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Comms check with sponsor' }));
        await waitFor(() => expect(h.addToast).toHaveBeenCalled());
        expect(screen.getByRole('checkbox', { name: 'Comms check with sponsor' })).toHaveAttribute('aria-checked', 'false');
    });

    it('the member reads their checklist, their sponsor and their end, and has no checkbox', () => {
        render(<OnboardingSection read={ok({ mayTick: false, endsAt: '2026-10-30T00:00:00.000Z' })} isSelf prefs={PREFS} onRetry={() => undefined} />);
        const card = screen.getByTestId('record-onboarding');
        expect(within(card).queryAllByRole('checkbox')).toHaveLength(0);
        expect(card).toHaveTextContent('Probation ends');
        expect(card).toHaveTextContent('Your sponsor');
        expect(within(card).getByText('member 7')).toBeInTheDocument();
        expect(card).toHaveTextContent('RSI handle verified');
    });

    it('not started yet is said, not drawn as a running clock', () => {
        render(<OnboardingSection read={ok({ started: false, mayTick: false })} isSelf prefs={PREFS} onRetry={() => undefined} />);
        expect(screen.getByTestId('record-onboarding')).toHaveTextContent('Your onboarding has not started yet.');
    });

    it('a read that failed says so with Try again, never an empty checklist', () => {
        const retry = vi.fn();
        render(<OnboardingSection read={{ state: 'unavailable' }} isSelf prefs={PREFS} onRetry={retry} />);
        expect(screen.queryByTestId('record-onboarding')).toBeNull();
        expect(screen.queryByTestId('onboarding-checklist')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Try again/i }));
        expect(retry).toHaveBeenCalled();
    });
});

describe("the sponsor's word on the record", () => {
    it('the sponsor writes it here: their word shown to edit, hr:write_sponsor_word for this track as they leave the field', async () => {
        render(<OnboardingSection read={ok({ sponsorWord: { text: 'Good first week.', at: '2026-10-13T09:00:00.000Z' } })} isSelf={false} prefs={PREFS} onRetry={() => undefined} />);
        const box = within(screen.getByTestId('sponsor-word-editor')).getByRole('textbox');
        expect(box).toHaveValue('Good first week.');
        fireEvent.change(box, { target: { value: 'Good first week. Ready.' } });
        fireEvent.blur(box);
        await waitFor(() => expect(h.act).toHaveBeenCalledWith('hr:write_sponsor_word', { trackId: 't-1', text: 'Good first week. Ready.' }));
    });

    it('the member never sees a word or its editor, even were one sent', () => {
        render(<OnboardingSection read={ok({ mayTick: false, sponsorWord: { text: 'Good first week.', at: '2026-10-13T09:00:00.000Z' } })} isSelf prefs={PREFS} onRetry={() => undefined} />);
        expect(screen.queryByTestId('sponsor-word-editor')).toBeNull();
        expect(document.body.textContent).not.toContain('Good first week.');
    });
});
