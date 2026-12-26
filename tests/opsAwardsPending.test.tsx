import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup, act } from '@testing-library/react';
import { OPERATION_DETAIL_REFRESH_EVENT } from '../components/views/operations/debrief/debriefClient';

// =============================================================================
// AWARDS PENDING on the centre's rail, behaviour
// =============================================================================
// On `ops_awards_pending`, for a holder of the award permission (the rail's prop says so: no prop, no read). Nothing waiting draws
// nothing, never a 0; a failed read says Unavailable.

const h = vi.hoisted(() => ({ subset: vi.fn() }));
// Partners' operations in the rail: tests/partnerOperationsRail.test.tsx.
vi.mock('../components/views/alliances/operations/PartnerOperationsRail', () => ({ default: () => null }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (...a: unknown[]) => h.subset(...a) } }));
vi.mock('../hooks/useNow', () => ({ useNow: () => new Date(Date.parse('2026-11-05T12:00:00Z')) }));
vi.mock('../contexts/OperationsContext', () => ({ useOperations: () => ({}) }));
vi.mock('../contexts/NotificationContext', () => ({ useNotification: () => ({ addToast: vi.fn() }) }));

const { default: CentreRail } = await import('../components/views/operations/centre/CentreRail');

const CLOCK = { nowMs: Date.parse('2026-11-05T12:00:00Z'), timeZone: 'UTC' } as never;
const row = (over: Record<string, unknown> = {}) => ({ operationId: 'op-1', name: 'THRESHER', nominations: 2, locksAt: '2026-11-15T00:00:00Z', closedAt: '2026-11-01T12:00:00Z', ...over });
const rail = (onReview?: (id: string) => void) => render(<CentreRail ops={[]} clock={CLOCK} orgId="org-1" onOpen={vi.fn()} onReviewAwards={onReview} />);

beforeEach(() => {
    h.subset.mockReset();
    h.subset.mockResolvedValue({ rows: [row()], more: false });
});
afterEach(cleanup);

describe('AWARDS PENDING', () => {
    it("says what is waiting, counts it, and REVIEW NOMINATIONS names that operation", async () => {
        const onReview = vi.fn();
        rail(onReview);
        const card = await screen.findByTestId('awards-pending');
        expect(h.subset).toHaveBeenCalledWith('ops_awards_pending');
        expect(within(card).getByTestId('awards-pending-count')).toHaveTextContent('2');
        expect(card).toHaveTextContent('THRESHER closed 4d ago and 2 crew were nominated.');
        expect(card).toHaveTextContent('Issue or drop them before the debrief locks.');
        fireEvent.click(within(card).getByRole('button', { name: 'Review nominations: THRESHER' }));
        expect(onReview).toHaveBeenCalledWith('op-1');
    });

    it('its header is the accent', async () => {
        rail(vi.fn());
        const head = await screen.findByRole('heading', { name: 'Awards pending' });
        expect(head.className).toMatch(/\btext-accent\b/);
    });

    it('sums several operations, one line each; a cut list says the count is a floor', async () => {
        h.subset.mockResolvedValue({ rows: [row(), row({ operationId: 'op-2', name: 'LANTERN', nominations: 1 })], more: true });
        rail(vi.fn());
        const card = await screen.findByTestId('awards-pending');
        expect(within(card).getAllByTestId('awards-pending-row')).toHaveLength(2);
        expect(within(card).getByTestId('awards-pending-count')).toHaveTextContent('3+');
        expect(card).toHaveTextContent('1 crew member was nominated');
        expect(card).toHaveTextContent('More are waiting.');
    });

    it('without the permission (no prop) there is no card and no read', async () => {
        rail(undefined);
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('awards-pending')).toBeNull();
        expect(h.subset).not.toHaveBeenCalled();
    });

    it('nothing waiting draws nothing, never a 0', async () => {
        h.subset.mockResolvedValue({ rows: [], more: false });
        rail(vi.fn());
        await waitFor(() => expect(h.subset).toHaveBeenCalled());
        await act(async () => { await Promise.resolve(); });
        expect(screen.queryByTestId('awards-pending')).toBeNull();
    });

    it('a failed read says Unavailable, with no count', async () => {
        h.subset.mockRejectedValue(new Error('500'));
        rail(vi.fn());
        expect(await screen.findByTestId('awards-pending-unavailable')).toHaveTextContent('Unavailable');
        expect(screen.queryByTestId('awards-pending-count')).toBeNull();
    });

    it('an operation signal reads again, at most once in its window; a failed refresh keeps what landed', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
            rail(vi.fn());
            await act(async () => { await Promise.resolve(); await Promise.resolve(); });
            expect(screen.getByTestId('awards-pending')).toBeInTheDocument();
            expect(h.subset).toHaveBeenCalledTimes(1);
            h.subset.mockRejectedValue(new Error('500'));
            act(() => {
                window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: 'x' } }));
                window.dispatchEvent(new CustomEvent(OPERATION_DETAIL_REFRESH_EVENT, { detail: { operationId: 'y' } }));
            });
            await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
            expect(h.subset).toHaveBeenCalledTimes(2);
            expect(screen.getByTestId('awards-pending-count')).toHaveTextContent('2');
        } finally {
            vi.useRealTimers();
        }
    });
});
