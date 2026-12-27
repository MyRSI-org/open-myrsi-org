import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';

// =============================================================================
// No one is owed work they cannot act on, and a row that waits on someone says why they cannot. Action required: a row owed on a
// case the viewer is recused from NOW (the server's `recused`) says so, never why, and offers the Override only where it would
// lift it (hr:override_recusal by the handle the server sealed), then opens the case it named. A seat on an interview that recusal
// now refuses: the member's own row says they can no longer sit on it, with no act.
// =============================================================================

vi.mock('../contexts/NotificationContext', async (orig) => ({ ...(await orig<typeof import('../contexts/NotificationContext')>()), useNotification: () => ({ addToast: vi.fn(), confirm: vi.fn(async () => true) }) }));
vi.mock('../services/apiService', () => ({ default: { rpc: vi.fn(), getStateSubset: vi.fn() } }));

import NeedsYouPage, { type NeedsYouPageProps } from '../components/views/peopleOps/needsYou/NeedsYouPage';
import { OWED_RECUSED_WORDS, interviewItem, needsYouModel } from '../components/views/peopleOps/needsYou/needsYouModel';
import { landNeedsYou, type NeedsYouRead } from '../components/views/peopleOps/peopleOpsClient';
import { SEAT_RECUSED_WORDS } from '../lib/recusalWords';

const NOW = Date.parse('2026-12-12T12:00:00Z');
const CASE_ID = '0181aaaa-0000-4000-8000-0000000000e1';
const HANDLE = `h1_${'a'.repeat(48)}`;
const at = new Date(NOW - 86_400_000).toISOString();
const band = (rows: unknown[]) => ({ rows, meta: null, more: false });
const readOf = (owed: unknown[], interviews: unknown[] = []) =>
    landNeedsYou({ peopleNeedsYou: { owed: band(owed), interviews: band(interviews), owned: null, unclaimed: null, month: null } });
const referral = (recused?: unknown) => ({
    id: 8, type: 'hr_case_referral', source: 'hr_case_referral', sourceId: CASE_ID, title: 'A case was referred to command',
    link: `?view=people-ops&case=${CASE_ID}`, createdAt: at, ...(recused === undefined ? {} : { recused }),
});
const acts = () => ({ act: vi.fn(async (..._a: unknown[]) => ({ success: true, data: { caseId: CASE_ID } })), onAnswered: vi.fn(), onToast: vi.fn() });
const page = (read: NeedsYouRead, o: Partial<NeedsYouPageProps> = {}) => render(<NeedsYouPage {...{
    status: 'ready', read, now: NOW, canClaim: false, officers: 3, onOpenLink: vi.fn(), onOpenCase: vi.fn(), onOpenInterviews: vi.fn(),
    onClaim: vi.fn(async () => undefined), onRetry: vi.fn(), ...o,
} as NeedsYouPageProps} />);

afterEach(cleanup);

describe('Action required: a row owed on a case the viewer is recused from now', () => {
    it('lands the mark: a sealed handle for the Override, else null; nothing on a row without it', () => {
        expect(readOf([referral({ override: HANDLE })]).owed.rows[0].recused).toEqual({ override: HANDLE });
        expect(readOf([referral({ override: CASE_ID })]).owed.rows[0].recused).toEqual({ override: null });
        expect(readOf([referral()]).owed.rows[0]).not.toHaveProperty('recused');
    });

    it('with the Override: says they are recused and offers Override, which sends the handle and opens the case it names', async () => {
        const a = acts();
        const onOpenCase = vi.fn();
        const onOpenLink = vi.fn();
        page(readOf([referral({ override: HANDLE })]), { owedActs: a, onOpenCase, onOpenLink });
        expect(screen.getByText(OWED_RECUSED_WORDS.override)).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Decide/ })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: /Override: / }));
        fireEvent.change(await screen.findByLabelText(/Reason/), { target: { value: 'Needed to decide it' } });
        fireEvent.click(screen.getByRole('button', { name: 'Override' }));
        await waitFor(() => expect(a.act).toHaveBeenCalledWith('hr:override_recusal', { caseId: HANDLE, reason: 'Needed to decide it' }));
        await waitFor(() => expect(onOpenCase).toHaveBeenCalledWith(CASE_ID));
        expect(onOpenLink).not.toHaveBeenCalled();
    });

    it('without it: says they cannot act on it, and draws no act at all', () => {
        page(readOf([referral({ override: null })]), { owedActs: acts() });
        expect(screen.getByText(OWED_RECUSED_WORDS.cannot)).toBeInTheDocument();
        expect(screen.queryAllByRole('button').filter((b) => b.closest('[data-needs-you-row]'))).toEqual([]);
    });

    it('a free holder reads today\'s row and its act', () => {
        page(readOf([referral()]), { owedActs: acts() });
        expect(screen.getByRole('button', { name: /Decide: / })).toBeInTheDocument();
        expect(screen.queryByText(OWED_RECUSED_WORDS.cannot)).toBeNull();
    });
});

describe('a seat recusal now refuses, as its own member reads it', () => {
    it('Action required lands it and says they can no longer sit on it, with no candidate and no act', () => {
        const read = readOf([], [{ handle: HANDLE, withheld: true, scheduledAt: '2026-12-13T19:00:00Z', seatRecused: true }]);
        const row = read.interviews.rows[0];
        expect(row).toEqual({ handle: HANDLE, withheld: true, scheduledAt: '2026-12-13T19:00:00Z', seatRecused: true });
        const item = interviewItem(row, NOW);
        expect(item).toMatchObject({ subject: 'Interview', blocks: SEAT_RECUSED_WORDS, verb: null });
        page(read);
        expect(screen.getByText(SEAT_RECUSED_WORDS, { exact: false })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Conduct/ })).toBeNull();
    });

    it('is drawn but never counted as work waiting on them: the model\'s `waiting` leaves it out', () => {
        const seat = { handle: HANDLE, withheld: true, scheduledAt: '2026-12-13T19:00:00Z', seatRecused: true };
        const alone = needsYouModel(readOf([], [seat]), NOW, false);
        expect(alone.yours).toHaveLength(1);
        expect(alone.waiting).toBe(0);
        const withWork = needsYouModel(readOf([referral()], [seat]), NOW, false);
        expect(withWork.yours).toHaveLength(2);
        expect(withWork.waiting).toBe(1);
    });
});

// An owed row whose case recusal now withholds, with no Override to offer, is drawn (it says why) but nothing of theirs moves
// it, so the section's pill and Home's "waiting" leave it out, as they do a seat. One the Override lifts counts.
describe('Action required: an owed row recusal now stops them acting on', () => {
    it('is drawn but never counted as waiting without the Override; with it, it counts', () => {
        const cannot = needsYouModel(readOf([referral({ override: null })]), NOW, false);
        expect(cannot.yours).toHaveLength(1);
        expect(cannot.yours[0].blocks).toBe(OWED_RECUSED_WORDS.cannot);
        expect(cannot.waiting).toBe(0);
        const lifts = needsYouModel(readOf([referral({ override: HANDLE })]), NOW, false);
        expect(lifts.waiting).toBe(1);
        expect(needsYouModel(readOf([referral()]), NOW, false).waiting).toBe(1);
    });
});
