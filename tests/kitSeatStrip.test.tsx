// Signature touch 05, seats you can count: ONE kit strip of seat cells wherever an operation's seats are drawn, the
// viewer's own seat in the accent; past 24 seats a bar ticked every four. The lane row and Live now draw it in place of
// their own bars, and Tonight's ribbon at its smallest.
import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { OperationStatus, OperationType, type HydratedOperation } from '../types';
import { SEAT_CELLS_MAX, SEAT_CELLS_MAX_ROW, SeatStrip } from '../components/shared/ui';

vi.mock('../hooks/useNow', () => ({ useNow: () => new Date('2026-09-15T18:00:00Z') }));

const { default: LaneRow } = await import('../components/views/operations/centre/LaneRow');
const { LiveNowCard } = await import('../components/views/operations/centre/PinnedCards');

const iso = (s: string) => new Date(s).toISOString();
const op = (p: Partial<HydratedOperation>): HydratedOperation => ({
    id: '00000001-0000-4000-8000-000000000000', name: 'OP LANTERN', ownerId: 7, owner: { id: 7, name: 'Rhea Voss' } as HydratedOperation['owner'],
    organizationId: 'org-1', status: OperationStatus.Scheduled, type: OperationType.PvE, description: 'x', tracksUec: false, totalUec: 0, totalCosts: 0,
    payoutMode: 'equal', createdAt: iso('2026-09-10T10:00:00Z'), updatedAt: iso('2026-09-10T10:00:00Z'), isSpecial: false, clearanceLevel: 0,
    isTraining: false, limitingMarkers: [], participants: [], log: [], isJoint: false, commsPlan: [{ label: 'MED-NET' }],
    viewer: { staff: false, deputy: false, onRoster: true }, scheduledStart: iso('2026-09-15T21:00:00Z'),
    ...p,
} as HydratedOperation);

const seats = (root: ParentNode, kind?: string) => root.querySelectorAll(kind ? `[data-seat="${kind}"]` : '[data-seat]');

describe('SeatStrip: one cell a seat, the viewer\'s own in the accent', () => {
    it('draws a cell for every seat, held ones filled, the viewer\'s seat marked, and says so', () => {
        const { container } = render(<SeatStrip total={8} claimed={7} mine={{ label: 'Medic', element: 'Cutlass Red' }} />);
        expect(seats(container)).toHaveLength(8);
        expect(seats(container, 'held')).toHaveLength(6);
        expect(seats(container, 'mine')).toHaveLength(1);
        expect(seats(container, 'open')).toHaveLength(1);
        expect(seats(container, 'mine')[0].className).toContain('bg-accent');
        expect(screen.getByRole('img', { name: '7 of 8 seats crewed, one of them yours' })).toBeInTheDocument();
        expect(container.querySelector('[data-seat-mine-line]')).toHaveTextContent('Your seat: Medic, Cutlass Red');
        expect(container.querySelector('[data-seat-figure]')).toHaveTextContent('7');
    });

    it('marks no seat without one, and a full claim count never runs past the seats', () => {
        const { container } = render(<SeatStrip total={4} claimed={9} />);
        expect(seats(container, 'held')).toHaveLength(4);
        expect(seats(container, 'mine')).toHaveLength(0);
        expect(screen.getByRole('img', { name: '4 of 4 seats crewed' })).toBeInTheDocument();
        expect(container.querySelector('[data-seat-open]')).toBeNull();
        expect(container.querySelector('[data-seat-mine-line]')).toBeNull();
    });

    it('says the open seats in the warn tone only near launch', () => {
        const { container, rerender } = render(<SeatStrip total={8} claimed={6} urgent />);
        expect(container.querySelector('[data-seat-open="urgent"]')).toHaveTextContent('2 open');
        rerender(<SeatStrip total={8} claimed={6} />);
        expect(container.querySelector('[data-seat-open="urgent"]')).toBeNull();
        expect(container.querySelector('[data-seat-open=""]')).toHaveTextContent('2 open');
    });

    it('past 24 seats is a bar filled to the held share with a tick every four seats', () => {
        const { container } = render(<SeatStrip total={40} claimed={31} />);
        const bar = container.querySelector('[data-seat-strip="bar"]') as HTMLElement;
        expect(bar).not.toBeNull();
        expect(seats(container, 'held')).toHaveLength(0);
        expect((bar.firstElementChild as HTMLElement).style.width).toBe('77.5%');
        expect(bar.querySelectorAll('[aria-hidden="true"]')).toHaveLength(9);
        expect(screen.getByRole('img', { name: '31 of 40 seats crewed' })).toBeInTheDocument();
        cleanupAnd(() => render(<SeatStrip total={24} claimed={3} />));
        expect(document.querySelector('[data-seat-strip="cells"]')).not.toBeNull();
    });

    it('review fix 4: a list row (sm) draws cells to 12 seats, then the bar; the card (md) and xs keep cells to 24', () => {
        expect(SEAT_CELLS_MAX_ROW).toBe(12);
        expect(SEAT_CELLS_MAX).toBe(24);
        const kind = (el: React.ReactElement) => {
            document.body.innerHTML = '';
            const { container } = render(el);
            return container.querySelector('[data-seat-strip]')?.getAttribute('data-seat-strip');
        };
        expect(kind(<SeatStrip size="sm" total={12} claimed={9} />)).toBe('cells');
        expect(kind(<SeatStrip size="sm" total={13} claimed={9} />)).toBe('bar');
        expect(kind(<SeatStrip size="sm" total={16} claimed={12} mine={{ label: 'Medic' }} />)).toBe('bar');
        expect(document.querySelectorAll('[data-seat="mine"]')).toHaveLength(1);
        expect(screen.getByRole('img', { name: '12 of 16 seats crewed, one of them yours' })).toBeInTheDocument();
        expect(kind(<SeatStrip size="md" total={24} claimed={9} />)).toBe('cells');
        expect(kind(<SeatStrip size="xs" total={16} claimed={9} />)).toBe('cells');
    });

    it('fills left to right, 30ms apart and never past 300ms', () => {
        const delays = (total: number) => Array.from(render(<SeatStrip total={total} claimed={total} />).container.querySelectorAll<HTMLElement>('[data-seat]'), (el) => parseInt(el.style.animationDelay, 10));
        const eight = delays(8);
        expect(eight).toEqual([0, 30, 60, 90, 120, 150, 180, 210]);
        const many = delays(24);
        expect(many[23]).toBeLessThanOrEqual(300);
        expect([...many].sort((a, b) => a - b)).toEqual(many);
    });

    it('seats that are no seats draw nothing', () => {
        const { container } = render(<SeatStrip total={0} claimed={0} />);
        expect(container).toBeEmptyDOMElement();
    });
});

function cleanupAnd(fn: () => void) {
    document.body.innerHTML = '';
    fn();
}

describe('the operations centre draws the kit strip, never its own bars', () => {
    it('a near lane row: the strip with the viewer\'s seat marked; a far row keeps its words', () => {
        const o = op({ seatSummary: { total: 8, claimed: 6, mine: { slotId: 1, label: 'Medic', element: 'Cutlass Red' } } });
        const { unmount } = render(<LaneRow op={o} lane="tonight" now={Date.parse('2026-09-15T18:00:00Z')} onOpen={() => {}} onCta={() => {}} />);
        const strip = screen.getByTestId('row-seats');
        expect(seats(strip)).toHaveLength(8);
        expect(seats(strip, 'mine')).toHaveLength(1);
        expect(strip).toHaveAttribute('title', '6 of 8 seats crewed, one of them yours');
        unmount();
        render(<LaneRow op={o} lane="week" now={Date.parse('2026-09-15T18:00:00Z')} onOpen={() => {}} onCta={() => {}} />);
        expect(screen.queryByTestId('row-seats')).toBeNull();
    });

    it('a near row of 16 to 24 seats draws the ticked bar, never cells too thin to count', () => {
        render(<LaneRow op={op({ seatSummary: { total: 20, claimed: 14, mine: null } })} lane="tonight" now={Date.parse('2026-09-15T18:00:00Z')} onOpen={() => {}} onCta={() => {}} />);
        const strip = screen.getByTestId('row-seats');
        expect(strip.querySelector('[data-seat-strip="bar"]')).not.toBeNull();
        expect(seats(strip, 'open')).toHaveLength(0);
        expect(strip).toHaveTextContent('14 of 20');
    });

    it('a row whose seats could not be read draws no strip', () => {
        render(<LaneRow op={op({ seatSummary: null })} lane="tonight" now={Date.parse('2026-09-15T18:00:00Z')} onOpen={() => {}} onCta={() => {}} />);
        expect(screen.queryByTestId('row-seats')).toBeNull();
        expect(document.querySelector('[data-seat]')).toBeNull();
    });

    it('Live now: the strip, open seats in the warn tone, the viewer\'s seat marked and said once', () => {
        const live = op({ status: OperationStatus.Active, activeStartTime: iso('2026-09-15T17:00:00Z'), seatSummary: { total: 8, claimed: 7, mine: { slotId: 1, label: 'Medic', element: 'Cutlass Red' } } });
        render(<LiveNowCard op={live} onEnter={() => {}} />);
        const strip = screen.getByTestId('pinned-live-seats');
        expect(seats(strip, 'mine')).toHaveLength(1);
        expect(within(strip).getByRole('img', { name: '7 of 8 seats crewed, one of them yours' })).toBeInTheDocument();
        expect(strip.querySelector('[data-seat-open="urgent"]')).toHaveTextContent('1 open');
        expect(strip.querySelector('[data-seat-mine-line]')).toBeNull();
        expect(screen.getByTestId('pinned-live')).toHaveTextContent('Your seat: Cutlass Red · Medic');
    });
});
