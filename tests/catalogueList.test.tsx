import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, waitFor, act, fireEvent } from '@testing-library/react';

// =============================================================================
// The Catalogue: `academy_catalogue` on the kit FilterBar (the title search, How you take it as the quick row, both sent
// to the server, which filters in SQL) and the kit Pager on the server's cursor. Each card says how long, what it awards,
// whether you meet its bar (advice, never a bar) and who may take a seat; a card opens its course. Unavailable on a failed
// read, "none" only on a read that succeeded; a page is never more than the server's 50.
// =============================================================================

const h = vi.hoisted(() => ({
    reads: [] as string[],
    answer: null as null | ((q: URLSearchParams) => unknown),
    openAcademy: vi.fn(),
}));
vi.mock('../services/apiService', () => ({
    default: {
        getStateSubset: async (subset: string) => {
            h.reads.push(subset);
            const q = new URLSearchParams(subset.slice(subset.indexOf('&') + 1));
            const r = h.answer ? h.answer(q) : null;
            if (r instanceof Error) throw r;
            return structuredClone(r);
        },
    },
}));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ openAcademy: h.openAcademy }) }));

import CataloguePage from '../components/views/academy/learning/CataloguePage';

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const course = (n: number, more: Record<string, unknown> = {}) => ({
    id: uuid(n), title: `Course ${n}`, description: null, icon: null, imageUrl: null, delivery: 'cohort', access: 'open',
    duration: { kind: 'summed', minutes: 160 }, award: null, ...more,
});
const page = (rows: unknown[], next: string | null = null) => ({
    academyCatalogue: rows, academyCatalogueMeta: { cap: 25, returned: rows.length, saturated: false, oldestIncludedAt: null }, academyCatalogueNext: next,
});
const cards = () => screen.queryAllByTestId('catalogue-card');
const quick = () => within(screen.getByRole('group', { name: 'How you take it' }));
const settle = () => waitFor(() => expect(screen.queryByRole('status', { name: 'Loading the catalogue' })).toBeNull());

beforeEach(() => {
    h.reads = [];
    h.openAcademy.mockReset();
    try { localStorage.clear(); } catch { /* jsdom without storage */ }
    h.answer = () => page([
        course(1, { title: 'Field Medic', award: { id: 5, name: 'Field Medic' }, meets: { met: 2, of: 3, gaps: [] } }),
        course(2, { title: 'Solo Flight', delivery: 'self_paced', access: 'gated', duration: { kind: 'partial', minutes: 40, untimed: 1 }, meets: { met: 1, of: 1, gaps: [] } }),
        course(3, { title: 'Check Ride', delivery: 'assessment', duration: { kind: 'assessment' } }),
    ]);
});

describe('the Catalogue', () => {
    it('each card: how you take it, how long, what it awards, whether you meet it, who may take a seat; a card opens its course', async () => {
        render(<CataloguePage />);
        await settle();
        const [medic, solo, ride] = cards();
        expect(medic).toHaveTextContent('Together');
        expect(within(medic).getByTestId('card-duration')).toHaveTextContent('2h 40m');
        expect(within(medic).getByTestId('card-award')).toHaveTextContent('Awards Field Medic');
        expect(within(medic).getByTestId('card-meets')).toHaveTextContent('You meet 2 of 3');
        expect(within(medic).getByTestId('card-access')).toHaveTextContent('Anyone can take a seat');
        expect(within(solo).getByTestId('card-delivery')).toHaveTextContent('Alone');
        expect(within(solo).getByTestId('card-duration')).toHaveTextContent('At least 40m');
        expect(within(solo).getByTestId('card-access')).toHaveTextContent('We pick who goes on it');
        // A course that asks nothing draws no meets line (never "You meet 0 of 0").
        expect(within(ride).queryByTestId('card-meets')).toBeNull();
        expect(within(ride).getByTestId('card-delivery')).toHaveTextContent('Just an assessment');
        await act(async () => { within(medic).getByRole('button').click(); });
        expect(h.openAcademy).toHaveBeenCalledWith(null, { record: { kind: 'course', id: uuid(1) } });
        expect(screen.getAllByTestId('catalogue-foot')).toHaveLength(1);
        expect(screen.getByTestId('catalogue-foot')).toHaveTextContent('The Academy trains members.');
    });

    it('How you take it and the search go to the server; a page is 25 by default and never more than 50', async () => {
        render(<CataloguePage />);
        await settle();
        expect(new URLSearchParams(h.reads[0].slice(h.reads[0].indexOf('&') + 1)).get('limit')).toBe('25');
        await act(async () => { quick().getByRole('button', { name: /Together/ }).click(); });
        await waitFor(() => expect(h.reads.at(-1)).toContain('delivery=cohort'));
        fireEvent.change(screen.getByRole('searchbox', { name: 'Search the catalogue by course title' }), { target: { value: 'medic' } });
        await waitFor(() => expect(h.reads.at(-1)).toContain('q=medic'), { timeout: 2000 });
        expect(h.reads.at(-1)).toContain('delivery=cohort');
        for (const r of h.reads) expect(Number(new URLSearchParams(r.slice(r.indexOf('&') + 1)).get('limit'))).toBeLessThanOrEqual(50);
    });

    it('the Pager walks the server\'s cursor: Next asks for the page after it', async () => {
        h.answer = (q) => (q.get('after') ? page([course(9)]) : page([course(1), course(2)], 'CUR-1'));
        render(<CataloguePage />);
        await settle();
        await act(async () => { screen.getByRole('button', { name: /Next/ }).click(); });
        await waitFor(() => expect(cards()).toHaveLength(1));
        expect(h.reads.at(-1)).toContain('after=CUR-1');
        expect(cards()[0]).toHaveTextContent('Course 9');
    });

    it('a failed read is Unavailable with Try again, never "no courses"; an answer not in its shape is a failed read', async () => {
        h.answer = () => Object.assign(new Error('down'), { status: 500 });
        render(<CataloguePage />);
        await waitFor(() => expect(screen.getByTestId('catalogue-unavailable')).toBeInTheDocument());
        expect(screen.queryByTestId('catalogue-empty')).toBeNull();
        expect(screen.queryByTestId('catalogue-foot')).toBeNull();
        h.answer = () => ({ academyCatalogue: [{ id: 'x' }] });
        await act(async () => { screen.getByRole('button', { name: 'Try again' }).click(); });
        await waitFor(() => expect(screen.getByTestId('catalogue-unavailable')).toBeInTheDocument());
        expect(cards()).toHaveLength(0);
    });

    it('none only on a read that succeeded: unfiltered says none are published, filtered says none match', async () => {
        h.answer = () => page([]);
        render(<CataloguePage />);
        await waitFor(() => expect(screen.getByTestId('catalogue-empty')).toHaveTextContent('No courses are published yet.'));
        await act(async () => { quick().getByRole('button', { name: /Alone/ }).click(); });
        await waitFor(() => expect(screen.getByTestId('catalogue-empty')).toHaveTextContent('No courses match.'));
    });
});
