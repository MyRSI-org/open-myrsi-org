import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, act, waitFor } from '@testing-library/react';

// =============================================================================
// The Treasury's checks read re-reads on the signal. `finances:checks_update` moves nothing in the finances bundle (a
// statement closed, a fault seen, cleared or repaired), so without this the line and the rail stay stale until a reload.
// DataCoreContext's relay (tests/financeChecksRelay.test.tsx) is the other half.
// =============================================================================

const h = vi.hoisted(() => ({ subset: vi.fn(async (_q: string): Promise<unknown> => null) }));
vi.mock('../services/apiService', () => ({ default: { getStateSubset: (q: string) => h.subset(q) } }));

const { FINANCE_CHECKS_RELAY_EVENT } = await import('../contexts/DataCoreContext');
const { useFinanceChecks } = await import('../components/views/finances/treasury/useFinanceChecks');

let verdict = 'agree';
const body = () => ({
    alts: { state: 'ok', data: [] },
    drift: { state: 'ok', data: { verdict, total: 1, checked: 1, lastCheckedAt: null, accounts: [] } },
    reviews: { state: 'ok', data: { count: 0, items: [] } },
});

function Probe({ bundle }: { bundle: unknown }) {
    const { read } = useFinanceChecks(bundle);
    const data = read.status === 'ok' ? read.data.drift : null;
    return <span data-testid="verdict">{read.status === 'ok' && data?.state === 'ok' ? data.data.verdict : read.status}</span>;
}
const reads = () => h.subset.mock.calls.filter((c) => c[0] === 'finance_checks').length;

beforeEach(() => {
    verdict = 'agree';
    h.subset.mockReset();
    h.subset.mockImplementation(async () => body());
});
afterEach(cleanup);

describe('the checks read', () => {
    it('a relayed signal reads it again, and what it says now is drawn', async () => {
        render(<Probe bundle={1} />);
        await waitFor(() => expect(screen.getByTestId('verdict')).toHaveTextContent('agree'));
        expect(reads()).toBe(1);
        verdict = 'drift';
        await act(async () => { window.dispatchEvent(new CustomEvent(FINANCE_CHECKS_RELAY_EVENT)); });
        await waitFor(() => expect(screen.getByTestId('verdict')).toHaveTextContent('drift'));
        expect(reads()).toBe(2);
    });

    it('a ledger or account patch in the bundle reads it again too (an alt\'s figure and its desk moved)', async () => {
        const { rerender } = render(<Probe bundle={1} />);
        await waitFor(() => expect(reads()).toBe(1));
        rerender(<Probe bundle={2} />);
        await waitFor(() => expect(reads()).toBe(2));
    });

    it('a parent render with the same bundle reads nothing', async () => {
        const { rerender } = render(<Probe bundle={1} />);
        await waitFor(() => expect(reads()).toBe(1));
        rerender(<Probe bundle={1} />);
        await act(async () => { await Promise.resolve(); });
        expect(reads()).toBe(1);
    });

    it('once the page has closed, a signal reads nothing and its ear is gone', async () => {
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        const { unmount } = render(<Probe bundle={1} />);
        await waitFor(() => expect(reads()).toBe(1));
        const ear = add.mock.calls.find((c) => c[0] === FINANCE_CHECKS_RELAY_EVENT)?.[1];
        expect(ear).toBeTypeOf('function');
        unmount();
        expect(remove.mock.calls.some((c) => c[0] === FINANCE_CHECKS_RELAY_EVENT && c[1] === ear)).toBe(true);
        await act(async () => { window.dispatchEvent(new CustomEvent(FINANCE_CHECKS_RELAY_EVENT)); });
        expect(reads()).toBe(1);
        add.mockRestore();
        remove.mockRestore();
    });
});
