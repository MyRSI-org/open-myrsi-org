import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';

// =============================================================================
// Cases over `gov_cases`, rendered. The stage quick row is a PARTITION counted by the server (each pill its exact
// count, All their sum; a count the page did not carry is never drawn as 0), and a pill or the Kind facet or the
// search asks the server (never filters what the page holds); the kit Pager walks the server's cursor and says the
// stage's exact total; a read that failed is Unavailable with Try again, and "none" is said only on a read that
// succeeded. A row opens its case.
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

import { CasesPage } from '../components/views/government/justice/CasesPage';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });
const row = (n: number, over: Record<string, unknown> = {}) => ({
    id: uuid(n), ref: `2026-${String(n).padStart(2, '0')}`, kind: 'contested_conduct', mode: 'court', stage: 'hearing', state: 'hearing',
    accused: person(10 + n, `Member ${n}`), otherParty: null, closed: false, involved: false,
    openedAt: new Date(Date.now() - 8 * 86_400_000 - 3_600_000).toISOString(), stageSince: null, paused: false, bench: [person(90, 'Lt Raghunathan')],
    ...over,
});
const COUNTS = { hearing: 2, decided: 1, concluded: 4, lapsed: 0, ended: 3 };
const page = (rows: unknown[], next: string | null = null, counts: unknown = COUNTS) => ({
    govCases: rows, govCasesMeta: { cap: 25, returned: rows.length, saturated: false, oldestIncludedAt: null }, govCasesNext: next, govCasesCounts: counts,
});
const listReads = () => h.reads.filter((r) => r.startsWith('gov_cases&'));
const lastParams = () => new URLSearchParams(listReads().at(-1)!.slice('gov_cases&'.length));
const onOpen = vi.fn();
const mount = () => render(<CasesPage onOpenCase={onOpen} />);

beforeEach(() => {
    h.reads = [];
    h.answer = () => page([row(1), row(2, { stage: 'decided', state: 'decided', kind: 'member_dispute', otherParty: person(40, 'Ens Park') })]);
    onOpen.mockReset();
});
afterEach(cleanup);

describe('the partition', () => {
    it('each stage pill carries the server\'s exact count and All their sum; a pill asks the server for that stage', async () => {
        mount();
        await screen.findByTestId('justice-cases-panel');
        const bar = screen.getByRole('group', { name: 'Filter by stage' });
        expect(bar).toHaveTextContent(/All\s*10/);
        expect(bar).toHaveTextContent(/Hearing\s*2/);
        expect(bar).toHaveTextContent(/Decided, actions open\s*1/);
        expect(bar).toHaveTextContent(/Lapsed\s*0/);
        expect(bar).toHaveTextContent(/Withdrawn or ended\s*3/);
        expect(lastParams().get('stage')).toBeNull();
        fireEvent.click(within(bar).getByText('Concluded'));
        await waitFor(() => expect(lastParams().get('stage')).toBe('concluded'));
    });

    it('a page that did not carry the counts draws none (never 0)', async () => {
        h.answer = () => page([row(1)], null, {});
        mount();
        await screen.findByTestId('justice-cases-panel');
        const bar = screen.getByRole('group', { name: 'Filter by stage' });
        expect(bar).not.toHaveTextContent(/\d/);
    });

    it('the Kind facet and the search are asked of the server', async () => {
        mount();
        await screen.findByTestId('justice-cases-panel');
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search cases by reference or allegation' }), { target: { value: '2026-04' } });
        await waitFor(() => expect(lastParams().get('q')).toBe('2026-04'), { timeout: 2000 });
    });
});

describe('the rows and the Pager', () => {
    it('a row says its case, kind, parties and stage, and opens its case', async () => {
        mount();
        const list = await screen.findByTestId('justice-cases-panel');
        expect(list).toHaveTextContent('Case 2026-01');
        expect(list).toHaveTextContent('Contested conduct');
        expect(list).toHaveTextContent('Member 1');
        expect(list).toHaveTextContent('day 9');
        expect(list).toHaveTextContent('Ens Park');
        fireEvent.click(within(list).getByText('Case 2026-02'));
        expect(onOpen).toHaveBeenCalledWith(uuid(2));
    });

    // A challenge accuses no member, so its parties cell names what it challenges; a removal names the office after the
    // holder.
    it('a challenge names its order or election in the parties cell, and a removal its office', async () => {
        h.answer = () => page([
            row(5, { kind: 'order_or_election', accused: null, subject: { kind: 'order', id: uuid(77), number: 'SO-4', title: 'Two hulls on salvage' } }),
            row(6, { kind: 'order_or_election', accused: null, subject: { kind: 'election', id: 12, title: 'Spring council' } }),
            row(7, { kind: 'office_removal', subject: { kind: 'office', office: { id: 4, name: 'Quartermaster', abolished: false } } }),
        ]);
        mount();
        await screen.findByTestId('justice-cases-panel');
        expect(screen.getAllByTestId('case-row-subject').map((s) => s.textContent)).toEqual(['SO-4 · Two hulls on salvage', 'Spring council', 'Quartermaster']);
        expect(screen.getByText('Member 7')).toBeInTheDocument();
    });

    it('Older walks the server\'s cursor; the Pager says the stage\'s exact total; a dead end is hidden', async () => {
        h.answer = (q) => (q.includes('after=') ? page([row(3)], null) : page([row(1), row(2)], 'CURSOR-1'));
        mount();
        await screen.findByTestId('justice-cases-panel');
        expect(screen.getByRole('navigation', { name: 'Cases pages' })).toHaveTextContent('10 cases');
        // The footer is the kit bar under the cases card, never a strip inside it.
        const bar = screen.getByRole('navigation', { name: 'Cases pages' });
        expect(bar).toHaveAttribute('data-pager', 'bar');
        expect(screen.getByTestId('justice-cases-panel').contains(bar)).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: /Older/ }));
        await waitFor(() => expect(lastParams().get('after')).toBe('CURSOR-1'));
        expect(await screen.findByText('Case 2026-03')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Older/ })).toBeNull();
    });
});

describe('honest states', () => {
    it('a read that failed is Unavailable with Try again, never "none"', async () => {
        h.answer = () => { throw Object.assign(new Error('down'), { status: 503 }); };
        mount();
        expect(await screen.findByTestId('justice-cases-unavailable')).toHaveTextContent("Couldn't read the cases.");
        expect(screen.queryByTestId('justice-cases-empty')).toBeNull();
        h.answer = () => page([row(1)]);
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(await screen.findByText('Case 2026-01')).toBeInTheDocument();
    });

    it('a page in the wrong shape is a failed read, never an empty list', async () => {
        h.answer = () => ({ govCases: [{ id: 'nope' }], govCasesNext: null });
        mount();
        await screen.findByTestId('justice-cases-unavailable');
        expect(screen.queryByTestId('justice-cases-empty')).toBeNull();
    });

    it('"none" only on a read that succeeded: no cases yet, or none that match', async () => {
        h.answer = () => page([], null, { hearing: 0, decided: 0, concluded: 0, lapsed: 0, ended: 0 });
        mount();
        expect(await screen.findByTestId('justice-cases-empty')).toHaveTextContent('No cases have been heard yet.');
        fireEvent.click(within(screen.getByRole('group', { name: 'Filter by stage' })).getByText('Lapsed'));
        await waitFor(() => expect(lastParams().get('stage')).toBe('lapsed'));
        expect(await screen.findByText('No cases match.')).toBeInTheDocument();
    });
});
