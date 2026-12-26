import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, within, act, cleanup } from '@testing-library/react';

// =============================================================================
// "Your reports" on the filer's page (intel:create without intel:view): each filing with its handle, when, what came of it in
// words and, when rejected, the officer's reason. Read again when they file one, on a notice naming them and when the stream
// returns (their stream carries no intel_update). A failed read is said, never an empty; a later page is asked for by the
// server's cursor. The server half is tests/intelFilerReports.test.ts.
// =============================================================================

const h = vi.hoisted(() => ({ answer: (() => ({})) as (q: string) => unknown, calls: [] as string[] }));

vi.mock('../components/views/intel/intelClient', () => ({
    readIntel: async (q: string) => { h.calls.push(q); return h.answer(q); },
}));
vi.mock('../contexts/DataCoreContext', () => ({ REALTIME_RECONNECTED_EVENT: 'app:realtime:reconnected' }));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => String(iso ?? ''), { date: (iso?: string | null) => `D:${String(iso ?? '').slice(0, 10)}`, time: () => '02:41', prefs: {} });
    return { useFormatDate: () => fmt };
});

import FilerReports from '../components/views/intel/FilerReports';
import type { IntelMyReport } from '../lib/intelReads';

const row = (id: string, over: Partial<IntelMyReport> = {}): IntelMyReport => ({
    id, kind: 'report', filedAt: '2026-12-01T10:00:00.000Z', state: 'unverified', handle: 'DeadeyeDrayton', reason: null, ...over,
});
const page = (rows: IntelMyReport[], next: string | null = null) => ({ intelMyReports: rows, intelMyReportsNext: next });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const item = (id: string) => document.querySelector(`[data-my-report="${id}"]`) as HTMLElement;

beforeEach(() => { h.calls = []; h.answer = () => page([]); });
afterEach(cleanup);

describe('the filer\'s own reports', () => {
    it('each with the handle it was filed under, when, and its state in words; the reason under a rejected one alone', async () => {
        h.answer = () => page([
            row('a'), row('b', { state: 'accepted', kind: 'encounter' }),
            row('c', { state: 'rejected', reason: 'We have that ship at Lorville all day.' }), row('d', { state: 'withdrawn' }),
        ]);
        render(<FilerReports moved={0} />);
        await settle();
        expect(item('a')).toHaveTextContent('Waiting for an officer');
        expect(item('a')).toHaveTextContent('Filed D:2026-12-01');
        expect(item('a')).toHaveTextContent('DeadeyeDrayton');
        expect(item('b')).toHaveTextContent(/Sighting.*Accepted/);
        expect(item('c')).toHaveTextContent('Rejected');
        expect(within(item('c')).getByTestId('filer-report-reason')).toHaveTextContent('Why it was rejected: We have that ship at Lorville all day.');
        expect(item('d')).toHaveTextContent('Withdrawn');
        expect(screen.getAllByTestId('filer-report-reason')).toHaveLength(1);
        // Nothing here opens a file: this reader opens none.
        expect(document.querySelectorAll('[data-my-report] a, [data-my-report] button')).toHaveLength(0);
    });

    it('none filed is said once the read answered; a failed or misshapen read says so with Try again, never an empty', async () => {
        render(<FilerReports moved={0} />);
        expect(screen.queryByTestId('filer-reports-empty')).toBeNull();
        await settle();
        expect(screen.getByTestId('filer-reports-empty')).toBeInTheDocument();
        cleanup();
        for (const bad of [() => { throw new Error('down'); }, () => ({})]) {
            h.answer = bad;
            const { unmount } = render(<FilerReports moved={0} />);
            await settle();
            expect(screen.getByTestId('filer-reports-unavailable')).toBeInTheDocument();
            expect(screen.queryByTestId('filer-reports-empty')).toBeNull();
            unmount();
        }
        render(<FilerReports moved={0} />);
        await settle();
        h.answer = () => page([row('a')]);
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        await settle();
        expect(item('a')).toBeInTheDocument();
    });

    it('reads again after a filing, on a notice naming them and when the stream returns: a decision shows without a reload', async () => {
        h.answer = () => page([row('a')]);
        const { rerender } = render(<FilerReports moved={0} />);
        await settle();
        expect(h.calls).toEqual(['intel_my_reports&limit=25']);
        h.answer = () => page([row('b'), row('a')]);
        rerender(<FilerReports moved={1} />);
        await settle();
        expect(item('b')).toBeInTheDocument();
        h.answer = () => page([row('b', { state: 'rejected', reason: 'Not enough.' }), row('a')]);
        act(() => { window.dispatchEvent(new CustomEvent('app:realtime:notification-update', { detail: {} })); });
        await settle();
        expect(item('b')).toHaveTextContent('Why it was rejected: Not enough.');
        act(() => { window.dispatchEvent(new Event('app:realtime:reconnected')); });
        await settle();
        expect(h.calls).toHaveLength(4);
    });

    it('Older asks for the page after the server\'s cursor', async () => {
        h.answer = (q) => (q.includes('before=') ? page([row('old')]) : page([row('new')], 'CUR+1'));
        render(<FilerReports moved={0} />);
        await settle();
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await settle();
        expect(h.calls.at(-1)).toBe('intel_my_reports&limit=25&before=CUR%2B1');
        expect(item('old')).toBeInTheDocument();
        expect(item('new')).toBeNull();
    });
});
