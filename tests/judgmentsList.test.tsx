import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';

// =============================================================================
// Judgments over `gov_judgments`, rendered. The Finding quick row is a PARTITION counted by the server (each pill its
// exact count, All their sum; a count the page did not carry is never drawn), and a pill, the Kind facet or the search
// asks the server; the kit Pager walks the server's cursor with the partition's exact total; a read that failed is
// Unavailable with Try again, and "none" is said only on a read that succeeded. A row opens its judgment; a replaced one
// says so.
// =============================================================================

const h = vi.hoisted(() => ({
    reads: [] as string[],
    answer: (_q: string): unknown => null,
}));
vi.mock('../contexts/AuthContext', () => {
    const fmt = Object.assign((iso?: string | null) => iso ?? '', { date: (iso?: string | null) => (iso ? iso.slice(0, 10) : ''), time: () => '', prefs: {} });
    return { useAuth: () => ({ currentUser: { id: 5, name: 'T. Vance' }, hasPermission: () => true }), useFormatDate: () => fmt };
});
vi.mock('../contexts/MembersContext', () => ({ useMembers: () => ({ members: [] }) }));
vi.mock('../services/apiService', () => ({
    default: { getStateSubset: vi.fn(async (q: string) => { h.reads.push(q); return h.answer(q); }) },
}));

import { JudgmentsPage } from '../components/views/government/justice/JusticeLists';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const row = (n: number, over: Record<string, unknown> = {}) => ({
    id: uuid(n), caseId: uuid(100 + n), ref: `2026-${String(n).padStart(2, '0')}`, kind: 'contested_conduct', mode: 'court', finding: 'proven',
    appealOutcome: null, isAppeal: false, replaced: false, accused: person(10 + n, `Member ${n}`), otherParty: null, enteredAt: '2026-09-20T10:00:00Z',
    ...over,
});
const COUNTS = { not_proven: 3, proven: 4, proven_no_sanction: 2, lapsed: 1 };
const page = (rows: unknown[], next: string | null = null, counts: unknown = COUNTS) => ({
    govJudgments: rows, govJudgmentsMeta: { cap: 25, returned: rows.length, saturated: false, oldestIncludedAt: null }, govJudgmentsNext: next, govJudgmentsCounts: counts,
});
const listReads = () => h.reads.filter((r) => r.startsWith('gov_judgments&'));
const lastParams = () => new URLSearchParams(listReads().at(-1)!.slice('gov_judgments&'.length));
const onOpen = vi.fn();
const mount = () => render(<JudgmentsPage onOpenJudgment={onOpen} />);

beforeEach(() => {
    h.reads = [];
    h.answer = () => page([row(1), row(2, { finding: 'not_proven', kind: 'member_dispute', otherParty: person(40, 'Ens Park'), replaced: true })]);
    onOpen.mockReset();
});
afterEach(cleanup);

describe('the Finding partition', () => {
    it("each finding pill carries the server's exact count and All their sum; a pill asks the server for that finding", async () => {
        mount();
        await screen.findByTestId('justice-judgments-panel');
        const bar = screen.getByRole('group', { name: 'Filter by finding' });
        expect(bar).toHaveTextContent(/All\s*10/);
        expect(bar).toHaveTextContent(/Not proven\s*3/);
        expect(bar).toHaveTextContent(/Proven, no sanction\s*2/);
        expect(bar).toHaveTextContent(/Lapsed\s*1/);
        expect(lastParams().get('finding')).toBeNull();
        fireEvent.click(within(bar).getByText('Lapsed'));
        await waitFor(() => expect(lastParams().get('finding')).toBe('lapsed'));
    });

    it('a page that did not carry the counts draws none (never 0)', async () => {
        h.answer = () => page([row(1)], null, { proven: 4 });
        mount();
        await screen.findByTestId('justice-judgments-panel');
        expect(screen.getByRole('group', { name: 'Filter by finding' })).not.toHaveTextContent(/\d/);
    });

    it('the search is asked of the server', async () => {
        mount();
        await screen.findByTestId('justice-judgments-panel');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search judgments by reference or text' }), { target: { value: 'salvage' } });
        await waitFor(() => expect(lastParams().get('q')).toBe('salvage'), { timeout: 2000 });
    });
});

describe('the rows and the Pager', () => {
    it('a row says its judgment, kind, parties and finding (a replaced one says so), and opens its record', async () => {
        mount();
        const list = await screen.findByTestId('justice-judgments-panel');
        expect(list).toHaveTextContent('Judgment 2026-01');
        expect(list).toHaveTextContent('Contested conduct');
        expect(list).toHaveTextContent('Member 1');
        expect(list).toHaveTextContent('Proven');
        expect(list).toHaveTextContent('Ens Park');
        expect(list).toHaveTextContent('Replaced on appeal');
        fireEvent.click(within(list).getByText('Judgment 2026-02'));
        expect(onOpen).toHaveBeenCalledWith(uuid(2));
    });

    it("Older walks the server's cursor and the Pager says the partition's exact total", async () => {
        h.answer = (q) => (q.includes('after=') ? page([row(3)], null) : page([row(1), row(2)], 'CURSOR-1'));
        mount();
        await screen.findByTestId('justice-judgments-panel');
        expect(screen.getByRole('navigation', { name: 'Judgments pages' })).toHaveTextContent('10 judgments');
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await waitFor(() => expect(lastParams().get('after')).toBe('CURSOR-1'));
        expect(await screen.findByText('Judgment 2026-03')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Older/ })).toBeNull();
    });
});

describe('honest states', () => {
    it('a read that failed is Unavailable with Try again, never "none"', async () => {
        h.answer = () => { throw Object.assign(new Error('down'), { status: 503 }); };
        mount();
        expect(await screen.findByTestId('justice-judgments-unavailable')).toHaveTextContent("Couldn't read the judgments.");
        expect(screen.queryByTestId('justice-judgments-empty')).toBeNull();
        h.answer = () => page([row(1)]);
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText('Judgment 2026-01')).toBeInTheDocument();
    });

    it('a page in the wrong shape is a failed read, never an empty list', async () => {
        h.answer = () => ({ govJudgments: [{ id: 'nope' }], govJudgmentsNext: null });
        mount();
        await screen.findByTestId('justice-judgments-unavailable');
        expect(screen.queryByTestId('justice-judgments-empty')).toBeNull();
    });

    it('"none" only on a read that succeeded: none entered yet, or none that match', async () => {
        h.answer = () => page([], null, { not_proven: 0, proven: 0, proven_no_sanction: 0, lapsed: 0 });
        mount();
        expect(await screen.findByTestId('justice-judgments-empty')).toHaveTextContent('No judgments have been entered yet.');
        fireEvent.click(within(screen.getByRole('group', { name: 'Filter by finding' })).getByText('Proven'));
        await waitFor(() => expect(lastParams().get('finding')).toBe('proven'));
        expect(await screen.findByText('No judgments match.')).toBeInTheDocument();
    });
});
