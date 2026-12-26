import React from 'react';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import type { GovDivision } from '../lib/governmentReads';
import { MOTION_ATTR } from '../lib/motion';

// =============================================================================
// The government chamber on a bill's record: the division grouped into each chamber (the branch its offices sit in), each
// drawn in the layout the console saved for it (read back off the government bundle; hemicycle when none), the viewer's own
// seat ringed, the tally and its sentences beside it, and the colouring switch.
// =============================================================================

const h = vi.hoisted(() => ({
    layouts: {} as Record<string, string> | undefined,
}));

vi.mock('../contexts/GovernmentContext', () => ({
    useGovernment: () => ({
        governmentBranches: [{ id: 11, name: 'The Council' }, { id: 12, name: 'Wing Board' }],
        governmentPositions: [{ id: 1, branchId: 11 }, { id: 2, branchId: 11 }, { id: 3, branchId: 12 }],
        governmentChamberLayouts: h.layouts,
    }),
}));

const { default: ChamberDivision } = await import('../components/views/government/legislation/ChamberDivision');

const office = (id: number, name: string) => ({ id, name, abolished: false });
const person = (id: number, name: string) => ({ id, name, avatarUrl: null });

// The drawn case: 9 for, 4 against, 2 abstained, 5 not yet voted, 1 vacant over two chambers; the viewer (7) yet to vote.
const DIVISION: GovDivision = {
    seats: [
        ...Array.from({ length: 6 }, (_, i) => ({ office: office(1, 'Councillor'), holder: person(100 + i, `C${i}`), vote: 'for' as const })),
        ...Array.from({ length: 3 }, (_, i) => ({ office: office(2, 'Founding seat'), holder: person(200 + i, `F${i}`), vote: 'against' as const })),
        { office: office(1, 'Councillor'), holder: person(7, 'Kestrel'), vote: null },
        { office: office(1, 'Councillor'), holder: person(8, 'Ines'), vote: null },
        { office: office(1, 'Councillor'), holder: null, vote: null },
        { office: office(1, 'Councillor'), holder: person(9, 'Wren'), vote: 'abstain' },
        ...Array.from({ length: 3 }, (_, i) => ({ office: office(3, 'Wing delegate'), holder: person(300 + i, `W${i}`), vote: 'for' as const })),
        { office: office(3, 'Wing delegate'), holder: person(310, 'Sable'), vote: 'against' },
        { office: office(3, 'Wing delegate'), holder: person(311, 'Corvo'), vote: 'abstain' },
        ...Array.from({ length: 3 }, (_, i) => ({ office: office(3, 'Wing delegate'), holder: person(320 + i, `T${i}`), vote: null })),
    ],
    formerSeats: [],
};

beforeEach(() => { h.layouts = {}; });

describe('the chamber on the bill page', () => {
    it('draws each chamber in the layout the console saved for it, hemicycle where none was', () => {
        h.layouts = { 12: 'round' };
        render(<ChamberDivision division={DIVISION} status="Voting" meId={7} />);
        const council = screen.getByTestId('bill-chamber-11');
        const wing = screen.getByTestId('bill-chamber-12');
        expect(council.getAttribute('data-chamber-layout')).toBe('hemicycle');
        expect(wing.getAttribute('data-chamber-layout')).toBe('round');
        expect(council.querySelectorAll('[data-seat]')).toHaveLength(13);
        expect(wing.querySelectorAll('[data-seat]')).toHaveLength(8);
        expect(within(council).getByText('13 seats')).toBeInTheDocument();
        expect(within(wing).getByText('Round table')).toBeInTheDocument();
    });

    it('names the chambers, and draws voting offices in no branch together after them', () => {
        const loose: GovDivision = { ...DIVISION, seats: [...DIVISION.seats, { office: office(9, 'Envoy'), holder: person(900, 'Ash'), vote: 'for' }] };
        render(<ChamberDivision division={loose} status="Voting" meId={7} />);
        expect(screen.getByTestId('bill-chamber-names').textContent).toBe('The Council, Wing Board and Other seats');
        expect(screen.getByTestId('bill-chamber-none').querySelectorAll('[data-seat]')).toHaveLength(1);
        expect(screen.getByTestId('bill-chamber-none').getAttribute('data-chamber-layout')).toBe('hemicycle');
    });

    it('with no layouts read (an older bundle), every chamber is a hemicycle', () => {
        h.layouts = undefined;
        render(<ChamberDivision division={DIVISION} status="Voting" meId={7} />);
        expect(screen.getByTestId('bill-chamber-11').getAttribute('data-chamber-layout')).toBe('hemicycle');
        expect(screen.getByTestId('bill-chamber-12').getAttribute('data-chamber-layout')).toBe('hemicycle');
    });

    it("rings the viewer's own seat only, and says it", () => {
        render(<ChamberDivision division={DIVISION} status="Voting" meId={7} />);
        const rings = screen.getByTestId('bill-chamber').querySelectorAll('[data-ring]');
        expect(rings).toHaveLength(1);
        expect(screen.getByTestId('bill-chamber-11').querySelector('[data-chamber-text]')?.textContent).toContain('Councillor, Kestrel: Not yet voted (your seat)');
        expect(within(screen.getByTestId('bill-chamber-key')).getByText('Your seat')).toBeInTheDocument();
    });

    it('says the tally and what concluding now would do, from the division alone', () => {
        render(<ChamberDivision division={DIVISION} status="Voting" meId={7} />);
        expect(screen.getByTestId('bill-tally-for').textContent).toBe('9');
        expect(screen.getByTestId('bill-tally-against').textContent).toBe('4');
        expect(screen.getByTestId('bill-tally').textContent).toContain('15 of 21seats have voted');
        const lines = [...screen.getByTestId('bill-outlook').querySelectorAll('li')].map((li) => li.textContent);
        expect(lines).toEqual([
            'Passes if concluded nowMore for than against passes it.',
            'Not settledThe 5 seats yet to vote could tie it, and a tie fails.',
            'One more vote for settles it.',
        ]);
        expect(screen.queryByTestId('bill-tally-former')).toBeNull();
    });

    // The key counts the seats drawn; the tally also counts seats since left, and says how many and how they went.
    it('a tally that counts votes from seats since left says so beside the key that does not', () => {
        const office = DIVISION.seats[0].office;
        const left = { ...DIVISION, formerSeats: [{ office, person: null, vote: 'for' as const }, { office, person: null, vote: 'abstain' as const }] };
        render(<ChamberDivision division={left} status="Voting" meId={7} />);
        expect(screen.getByTestId('bill-tally-for').textContent).toBe('10');
        expect(screen.getByTestId('bill-tally-former').textContent).toBe('Also counts 2 votes from seats since left: 1 for, 0 against, 1 abstained.');
    });

    it('a decided bill keeps its tally and says nothing of concluding', () => {
        render(<ChamberDivision division={DIVISION} status="Passed" meId={7} />);
        expect(screen.getByTestId('bill-tally-for').textContent).toBe('9');
        expect(screen.queryByTestId('bill-outlook')).toBeNull();
    });

    it('recolours every chamber by who sits and by office', () => {
        render(<ChamberDivision division={DIVISION} status="Voting" meId={7} />);
        fireEvent.click(screen.getByRole('radio', { name: 'Who sits' }));
        expect(screen.getByTestId('bill-chamber-11').getAttribute('data-colouring')).toBe('holder');
        expect(screen.getByTestId('bill-chamber-12').getAttribute('data-colouring')).toBe('holder');
        expect(screen.getByTestId('bill-chamber-11').querySelectorAll('[data-seat="vacant"]')).toHaveLength(1);
        fireEvent.click(screen.getByRole('radio', { name: 'Office' }));
        expect(screen.getByTestId('bill-chamber-11').querySelectorAll('[data-seat="office:Founding seat"]')).toHaveLength(3);
    });
});

// Review fixes (w6-gov): with two chambers coloured by office, each chamber numbers its offices with the key beside them,
// and the division is laid out as drawn: the key a wrapping row under the chambers, the tally beside them only when the
// division's own width has room (a container, never the viewport).
describe('the chamber on the bill page: office colours and the layout', () => {
    const tokenOf = (cls: string | null | undefined, prefix: 'fill' | 'bg') => (cls ?? '').split(/\s+/).find((c) => c.startsWith(`${prefix}-`))?.slice(prefix.length + 1);

    it('every seat in both chambers wears its own key row\'s swatch', () => {
        document.documentElement.setAttribute(MOTION_ATTR, 'reduce');
        try {
            render(<ChamberDivision division={DIVISION} status="Voting" meId={7} />);
            fireEvent.click(screen.getByRole('radio', { name: 'Office' }));
            const key = screen.getByTestId('bill-chamber-key');
            for (const chamber of ['bill-chamber-11', 'bill-chamber-12']) {
                const seats = [...screen.getByTestId(chamber).querySelectorAll('[data-seat^="office:"]')];
                expect(seats.length).toBeGreaterThan(0);
                for (const g of seats) {
                    const office = g.getAttribute('data-seat');
                    const fill = tokenOf(g.querySelector('circle')?.getAttribute('class'), 'fill');
                    expect(fill, `${chamber} ${office}`).toBe(tokenOf(key.querySelector(`[data-key="${office}"] [data-swatch]`)?.getAttribute('class'), 'bg'));
                }
            }
            // The Wing Board's one office is not drawn in the Council's first colour.
            const wing = tokenOf(screen.getByTestId('bill-chamber-12').querySelector('[data-seat="office:Wing delegate"] circle')?.getAttribute('class'), 'fill');
            const councillor = tokenOf(screen.getByTestId('bill-chamber-11').querySelector('[data-seat="office:Councillor"] circle')?.getAttribute('class'), 'fill');
            expect(wing).not.toBe(councillor);
        } finally {
            document.documentElement.removeAttribute(MOTION_ATTR);
        }
    });

    it('the key wraps under the chambers, and the tally follows them in the division\'s own container', () => {
        render(<ChamberDivision division={DIVISION} status="Voting" meId={7} />);
        const seats = screen.getByTestId('bill-chamber-seats');
        const key = screen.getByTestId('bill-chamber-key');
        // Under the chambers, in their column, as a row; never a fixed column beside them.
        expect(key.parentElement).toBe(seats);
        expect(seats.firstElementChild?.contains(screen.getByTestId('bill-chamber-11'))).toBe(true);
        expect(key.getAttribute('data-orientation')).toBe('row');
        // The tally beside them is decided by the division's width: the hero's columns are a container query, not lg.
        const hero = screen.getByTestId('bill-chamber-hero');
        expect(screen.getByTestId('bill-chamber').className.split(/\s+/)).toContain('@container');
        expect(hero.className).not.toMatch(/(^|\s)(sm|md|lg|xl):grid-cols/);
        expect(hero.className).toMatch(/@3xl:grid-cols-\[minmax\(0,1fr\)_340px\]/);
        expect(hero.lastElementChild).toBe(screen.getByTestId('bill-tally'));
    });
});
