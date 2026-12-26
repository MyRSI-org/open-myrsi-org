import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, within, fireEvent, waitFor } from '@testing-library/react';
import type { FinanceChecks, FinanceDriftAccount, FinanceDriftSummary } from '../lib/treasuryStatements';

// =============================================================================
// The drift line under the accounts and its card; "no drift" and "4 of 4 accounts agree" only when every account was
// checked in the last 26 hours, else the checked count or when it last ran; a fault's card with its three figures and no
// repair control; Unavailable, never a green line, when it could not be read.
// =============================================================================

const fmt = vi.hoisted(() => Object.assign((s: string) => s, { date: (s: string) => `d(${s})`, time: (s: string) => `t(${s})` }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => fmt }));

const DriftLine = (await import('../components/views/finances/treasury/DriftLine')).default;

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const stamp = (accountId: number, over: Partial<FinanceDriftAccount> = {}): FinanceDriftAccount => ({ accountId, name: `A${accountId}`, checkedAt: hoursAgo(3), seenAt: null, cached: null, computed: null, ...over });
const read = (data: FinanceDriftSummary) => ({ status: 'ok' as const, refreshing: false, data: { alts: { state: 'unavailable' }, reviews: { state: 'unavailable' }, drift: { state: 'ok', data } } as FinanceChecks });
const draw = (r: Parameters<typeof DriftLine>[0]['read'], onRetry = vi.fn(async () => undefined)) => render(<DriftLine read={r} onRetry={onRetry} />);
const AT = hoursAgo(3);

afterEach(cleanup);

describe('the line', () => {
    it('agree: reconciled at its time, no drift, every account named agreeing', () => {
        const accounts = [1, 2, 3, 4].map((id) => stamp(id, { checkedAt: AT }));
        draw(read({ verdict: 'agree', total: 4, checked: 4, lastCheckedAt: AT, accounts }));
        const line = document.querySelector('[data-drift-line="agree"]') as HTMLElement;
        expect(line).toHaveTextContent(`Reconciled t(${AT}) · no drift ·`);
        expect(line).toHaveTextContent('4 of 4 accounts agree');
    });

    it('a page left open past 26 hours judges "agree" again from its stamps, and stops saying no drift', () => {
        const old = hoursAgo(27);
        draw(read({ verdict: 'agree', total: 2, checked: 2, lastCheckedAt: old, accounts: [stamp(1, { checkedAt: old }), stamp(2, { checkedAt: old })] }));
        expect(document.querySelector('[data-drift-line="agree"]')).toBeNull();
        expect(document.querySelector('[data-drift-line="unchecked"]')).toHaveTextContent(`Not checked since d(${old})`);
    });

    it('some checked: the count, never "agree"', () => {
        draw(read({ verdict: 'unchecked', total: 4, checked: 3, lastCheckedAt: AT, accounts: [] }));
        expect(document.querySelector('[data-drift-line="unchecked"]')).toHaveTextContent('3 of 4 checked');
        expect(screen.queryByText(/no drift/)).toBeNull();
    });

    it('none checked lately: since when; never checked: says that', () => {
        draw(read({ verdict: 'unchecked', total: 4, checked: 0, lastCheckedAt: '2026-11-02T04:00:00Z', accounts: [] }));
        expect(document.querySelector('[data-drift-line="unchecked"]')).toHaveTextContent('Not checked since d(2026-11-02T04:00:00Z)');
        cleanup();
        draw(read({ verdict: 'unchecked', total: 4, checked: 0, lastCheckedAt: null, accounts: [] }));
        expect(document.querySelector('[data-drift-line="unchecked"]')).toHaveTextContent('Not checked yet');
    });

    it('nothing read yet: no words at all, never a green line', () => {
        draw({ status: 'loading' });
        expect(document.querySelector('[data-drift-line]')).toBeNull();
        expect(screen.queryByText(/no drift|agree/i)).toBeNull();
    });

    it('the block unavailable, or the read failed: Unavailable and Try again, no line', async () => {
        const onRetry = vi.fn(async () => undefined);
        draw({ status: 'ok', refreshing: false, data: { alts: { state: 'unavailable' }, reviews: { state: 'unavailable' }, drift: { state: 'unavailable' } } }, onRetry);
        expect(screen.getByText("Couldn't read the nightly check.")).toBeInTheDocument();
        expect(document.querySelector('[data-drift-line]')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await waitFor(() => expect(onRetry).toHaveBeenCalledTimes(1));
        cleanup();
        draw({ status: 'error' });
        expect(screen.getByText("Couldn't read the nightly check.")).toBeInTheDocument();
    });
});

describe('an account in drift', () => {
    const faulty = stamp(2, { name: 'General', seenAt: AT, cached: 5_120_000, computed: 5_120_400 });

    it('the count, one card per fault with Cached, Computed and Delta as drawn, and what happens next', () => {
        draw(read({ verdict: 'drift', total: 4, checked: 4, lastCheckedAt: AT, accounts: [stamp(1), faulty, stamp(3), stamp(4)] }));
        const line = document.querySelector('[data-drift-line="drift"]') as HTMLElement;
        expect(line).toHaveTextContent('1 of 4 accounts in drift');
        const cards = line.querySelectorAll('[data-drift-card]');
        expect(cards).toHaveLength(1);
        const card = within(cards[0] as HTMLElement);
        expect(card.getByRole('heading', { name: 'General' })).toBeInTheDocument();
        expect(card.getByText('Cached').parentElement).toHaveTextContent('5,120,000');
        expect(card.getByText('Computed').parentElement).toHaveTextContent('5,120,400');
        expect(card.getByText('Delta').parentElement).toHaveTextContent('−400');
        expect(line).toHaveTextContent('Someone with the Admin role puts it right in the Admin console, under Data & maintenance.');
    });

    it('a tenant is offered no repair: the card holds no control', () => {
        draw(read({ verdict: 'drift', total: 1, checked: 1, lastCheckedAt: AT, accounts: [faulty] }));
        expect(within(document.querySelector('[data-drift-line="drift"]') as HTMLElement).queryByRole('button')).toBeNull();
    });

    it('two figures the read could not hold say so, and no delta is made up', () => {
        draw(read({ verdict: 'drift', total: 1, checked: 1, lastCheckedAt: AT, accounts: [stamp(2, { name: 'General', seenAt: AT })] }));
        expect(screen.getAllByText('Not recorded')).toHaveLength(2);
        expect(screen.queryByText('Delta')).toBeNull();
    });
});
