import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import React from 'react';
// Both parts are read through the kit index, as every screen takes them.
import { CoverGrid, CrewCard, coverGapCount, crewCardFacts, type CoverLine } from '../components/shared/ui';
import { resolveStatus } from '../lib/statusVocabulary';

// =============================================================================
// The duty kit parts
// =============================================================================
// CrewCard: a solo and a crew are ONE shape: name, one line of facts, Free or Tasked in words. A fact the viewer may
// not see is left out, never guessed (no hull part at all), and the card carries the capture marking. CoverGrid: Monday
// to Sunday with the zone named in the head, a cell per day in three states: Covered (the holder, or You, which drops
// in one tap), Nobody yet (the loudest, with its Take) and Not run; the soonest gap offered under the grid; a cover
// that could not be read says Unavailable in words and draws no cell; below 640px each line stacks.

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

/** A ResizeObserver that reports the grid's own box at this width (jsdom has none: the wide grid stands). */
function boxWidth(width: number) {
    vi.stubGlobal('ResizeObserver', class {
        private readonly cb: ResizeObserverCallback;
        constructor(cb: ResizeObserverCallback) { this.cb = cb; }
        observe(target: Element) { this.cb([{ target, contentRect: { width } as DOMRectReadOnly } as ResizeObserverEntry], this as unknown as ResizeObserver); }
        unobserve() {}
        disconnect() {}
    });
}

describe('CrewCard — one shape for a crew and a solo (10b)', () => {
    it('a free crew: callsign, count, hull and net, Free in the ok tint', () => {
        render(<CrewCard kind="crew" name="Rescue 1" crewCount={3} hull="Cutlass Red" net="MED-NET" state="free" data-testid="c" />);
        const card = screen.getByTestId('c');
        expect(card).toHaveAttribute('data-crew-card', 'crew');
        expect(card).toHaveAttribute('data-state', 'free');
        expect(card).toHaveTextContent('Rescue 1');
        expect(card.querySelector('[data-crew-facts]')).toHaveTextContent('3 crew · Cutlass Red · MED-NET');
        expect(card.querySelector('[data-crew-state]')).toHaveTextContent('Free');
        expect(card).toHaveClass('border-ok/30');
        expect(card).toHaveAttribute('data-capture', 'classified');
    });

    it('a tasked crew says where, Tasked in the status word\'s own tone (10b\'s amber); the net the board gave this viewer is drawn as given', () => {
        render(<CrewCard kind="crew" name="Salvage 2" crewCount={2} hull="Reclaimer" net="a net" state="tasked" taskedOn="Req #4471" data-testid="c" />);
        const card = screen.getByTestId('c');
        expect(card.querySelector('[data-crew-facts]')).toHaveTextContent('2 crew · Reclaimer · a net · On Req #4471');
        expect(card.querySelector('[data-crew-state]')).toHaveTextContent('Tasked');
        // One Tasked tone wherever it is said; the registry's (a unit card's StatusChip) is warn.
        expect(resolveStatus('Tasked').tone).toBe('warn');
        expect(card.querySelector('[data-crew-state]')).toHaveClass('text-warn');
        expect(card).toHaveClass('border-warn/40');
        expect(card.outerHTML).not.toMatch(/accent/);
    });

    it('a solo: the member, Alone, the capability and No hull, in the same shape', () => {
        render(<CrewCard kind="solo" name="T. Vance" capability="Escort" hull={null} state="free" data-testid="s" />);
        const card = screen.getByTestId('s');
        expect(card).toHaveAttribute('data-crew-card', 'solo');
        expect(card.querySelector('[data-crew-facts]')).toHaveTextContent('Alone · Escort · No hull');
        expect(card.querySelector('[data-crew-state]')).toHaveTextContent('Free');
        expect(card).toHaveClass('border-line-strong');
    });

    it('a hull the viewer may not see is left out, never said as No hull; a free card names no request', () => {
        expect(crewCardFacts({ kind: 'solo', capability: 'Medical', state: 'free' })).toEqual(['Alone', 'Medical']);
        expect(crewCardFacts({ kind: 'crew', crewCount: 4, hull: undefined, net: null, state: 'free', taskedOn: 'Req #1' })).toEqual(['4 crew']);
        expect(crewCardFacts({ kind: 'solo', hull: 'Cutlass Red', state: 'tasked', taskedOn: 'Req #9' })).toEqual(['Alone', 'Cutlass Red', 'On Req #9']);
        // A solo carries no net of its own.
        expect(crewCardFacts({ kind: 'solo', net: 'MED-NET', state: 'free' })).toEqual(['Alone']);
    });
});

const DAYS = ['2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22', '2026-10-23', '2026-10-24', '2026-10-25'];

const makeLines = (spy: Record<string, () => void>): CoverLine[] => [
    {
        key: 'med', label: 'Medical', window: '19:00 to 23:00',
        cells: [
            { state: 'covered', holder: <span>Doc</span> }, { state: 'covered', holder: <span>Doc</span> },
            { state: 'gap', onTake: spy.takeWed }, { state: 'covered', holder: <span>Kestrel</span> },
            { state: 'not-run' }, { state: 'covered', you: true, onDrop: spy.drop }, { state: 'gap', onTake: spy.takeSun },
        ],
    },
    {
        key: 'sal', label: 'Salvage', window: '20:00 to 00:00',
        cells: [
            { state: 'gap', onTake: spy.takeMonSal }, { state: 'covered', you: true }, { state: 'gap' },
            { state: 'not-run' }, { state: 'not-run' }, { state: 'not-run' }, { state: 'not-run' },
        ],
    },
];

const spies = () => ({ takeWed: vi.fn(), takeSun: vi.fn(), takeMonSal: vi.fn(), drop: vi.fn() });

describe('CoverGrid — the week, three cell states (2e)', () => {
    it('names the seven days Monday first with their dates, and the viewer’s zone in the head', () => {
        render(<CoverGrid days={DAYS} zone="Europe/London" caption="Cover, week of 19 Oct" lines={makeLines(spies())} />);
        const table = screen.getByRole('table', { name: 'Cover, week of 19 Oct' });
        const heads = within(table).getAllByRole('columnheader');
        expect(heads).toHaveLength(8);
        expect(heads[0]).toHaveTextContent('Europe/London');
        expect(heads.slice(1).map((h) => h.getAttribute('aria-label'))).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
        expect(heads[1]).toHaveTextContent('Mon 19');
        expect(within(table).getAllByRole('rowheader').map((r) => r.textContent)).toEqual(['Medical19:00 to 23:00', 'Salvage20:00 to 00:00']);
        expect(within(table).getAllByRole('cell')).toHaveLength(14);
    });

    it('Covered draws the holder, or You for the viewer; You drops in one tap, with no reason asked', () => {
        const spy = spies();
        const { container } = render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spy)} />);
        const covered = Array.from(container.querySelectorAll('[data-cover-cell="covered"]'));
        expect(covered).toHaveLength(5);
        expect(covered[0]).toHaveTextContent('Covered: Doc');
        expect(container.querySelectorAll('[data-cover-cell="covered"][data-you]')).toHaveLength(2);
        fireEvent.click(screen.getByRole('button', { name: 'Drop Saturday, Medical 19:00 to 23:00' }));
        expect(spy.drop).toHaveBeenCalledTimes(1);
        // A You cell with no drop offered is a reading, not a control.
        expect(screen.queryByRole('button', { name: /^Drop Tuesday/ })).toBeNull();
        expect(screen.getAllByRole('button', { name: /^Drop / })).toHaveLength(1);
    });

    it('You is amber (the warn tone, as 2e draws it), with or without its Drop; another holder stays ok', () => {
        const { container } = render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spies())} />);
        const yours = Array.from(container.querySelectorAll('[data-cover-cell="covered"][data-you]'));
        expect(yours).toHaveLength(2);
        for (const cell of yours) {
            const box = cell.lastElementChild as HTMLElement;
            expect(box).toHaveClass('border-warn/45', 'bg-warn/10');
            expect(within(box).getByText('You')).toHaveClass('text-warn');
            expect(cell.outerHTML).not.toMatch(/border-accent|bg-accent|text-accent/);
        }
        const theirs = container.querySelector('[data-cover-cell="covered"]:not([data-you])')?.lastElementChild;
        expect(theirs).toHaveClass('border-ok/30');
    });

    it('Nobody yet is the loudest cell and carries its Take; a gap the viewer may not take offers nothing', () => {
        const spy = spies();
        const { container } = render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spy)} />);
        const gaps = Array.from(container.querySelectorAll('[data-cover-cell="gap"]'));
        expect(gaps).toHaveLength(4);
        for (const g of gaps) expect(g).toHaveTextContent(/Nobody yet/);
        expect((gaps[0].firstElementChild as HTMLElement).className).toMatch(/border-dashed/);
        expect((gaps[0].firstElementChild as HTMLElement).className).toMatch(/border-risk/);
        fireEvent.click(screen.getByRole('button', { name: 'Take Wednesday, Medical 19:00 to 23:00' }));
        expect(spy.takeWed).toHaveBeenCalledTimes(1);
        // Salvage's Wednesday gap has no Take: no button, no Take word.
        const salWed = container.querySelectorAll('[data-cover-cell="gap"]')[3];
        expect(salWed.querySelector('button')).toBeNull();
        expect(salWed).not.toHaveTextContent('Take');
    });

    it('Not run is an empty cell, said to a screen reader', () => {
        const { container } = render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spies())} />);
        const off = Array.from(container.querySelectorAll('[data-cover-cell="not-run"]'));
        expect(off).toHaveLength(5);
        for (const c of off) {
            expect(c).toHaveTextContent('Not run');
            expect(c.querySelector('.sr-only')).toHaveTextContent('Not run');
            expect(c.querySelector('button')).toBeNull();
        }
    });

    it('the soonest gap the viewer may take is one tap under the grid, by day, then by line', () => {
        const spy = spies();
        render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spy)} />);
        fireEvent.click(screen.getByRole('button', { name: 'Take Monday' }));
        expect(spy.takeMonSal).toHaveBeenCalledTimes(1);
        cleanup();
        render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={[makeLines(spy)[0]]} />);
        expect(screen.getByRole('button', { name: 'Take Wednesday' })).toBeInTheDocument();
        cleanup();
        // No gap to take: no offer.
        render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={[{ key: 'x', label: 'Medical', window: '19:00 to 23:00', cells: Array.from({ length: 7 }, () => ({ state: 'gap' as const })) }]} />);
        expect(screen.queryByRole('button', { name: /^Take / })).toBeNull();
    });

    it('the legend names the three states; the gap count is the grid’s own', () => {
        render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spies())} />);
        const grid = document.querySelector('[data-cover-grid]') as HTMLElement;
        expect(grid).toHaveTextContent(/Covered.*Nobody yet.*Not run/);
        expect(coverGapCount(makeLines(spies()))).toBe(4);
        expect(grid).not.toHaveTextContent(/%/);
    });

    it('a cover that could not be read says Unavailable in words and draws no cell, never "no gaps"', () => {
        const { container } = render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spies())} unavailable />);
        expect(screen.getByRole('status')).toHaveTextContent('Unavailable');
        expect(screen.getByRole('status')).toHaveTextContent('The cover couldn’t be read.');
        expect(container.querySelector('[data-cover-cell]')).toBeNull();
        expect(screen.queryByRole('button')).toBeNull();
        expect(container).not.toHaveTextContent(/gap|Nobody yet|No watches/i);
    });

    it('below 640px of its own box each line stacks its seven days, so nothing scrolls sideways', () => {
        boxWidth(390);
        render(<CoverGrid days={DAYS} zone="Europe/London" caption="Cover" lines={makeLines(spies())} />);
        expect(document.querySelector('[data-cover-grid]')).toHaveAttribute('data-narrow', 'true');
        const med = screen.getByRole('table', { name: 'Cover: Medical 19:00 to 23:00' });
        expect(within(med).getAllByRole('row')).toHaveLength(7);
        expect(within(med).getAllByRole('rowheader')[2]).toHaveTextContent('Wed 21');
        expect(screen.getByRole('table', { name: 'Cover: Salvage 20:00 to 00:00' })).toBeInTheDocument();
        expect(screen.getByText('Europe/London')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Take Wednesday, Medical 19:00 to 23:00' })).toBeInTheDocument();
    });
});

describe('CoverGrid reads its own box, not the viewport', () => {
    it('a narrow box in a wide window stacks; a wide box in a narrow window does not', () => {
        // The viewport says wide (no max-width query matches) while the grid sits in a 500px column.
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} }));
        boxWidth(500);
        const { unmount } = render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spies())} />);
        expect(document.querySelector('[data-cover-grid]')).toHaveAttribute('data-narrow', 'true');
        unmount();
        // The viewport says narrow while the grid's own box is 900px.
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width'), media: q, addEventListener: () => {}, removeEventListener: () => {} }));
        boxWidth(900);
        render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spies())} />);
        expect(document.querySelector('[data-cover-grid]')).not.toHaveAttribute('data-narrow');
        expect(screen.getByRole('table', { name: 'Cover' })).toBeInTheDocument();
    });

    it('every wide cell is one height (2e: 38px), whatever it holds; a gap keeps Nobody yet on one line', () => {
        const { container } = render(<CoverGrid days={DAYS} zone="UTC" caption="Cover" lines={makeLines(spies())} />);
        const boxes = Array.from(container.querySelectorAll('[data-cover-cell]')).map((c) => (c.matches('.h-\\[38px\\]') ? c : c.querySelector('.h-\\[38px\\]')));
        expect(boxes).toHaveLength(14);
        expect(boxes.every((b) => b !== null)).toBe(true);
        const gaps = Array.from(container.querySelectorAll('[data-cover-cell="gap"]'));
        expect(gaps).toHaveLength(4);
        for (const cell of gaps) expect(within(cell as HTMLElement).getByText('Nobody yet')).toHaveClass('whitespace-nowrap');
    });
});

describe('the kit preview carries both parts', () => {
    it('KitPreview shows the duty rows: three cards in one shape and the week’s cover', async () => {
        const KitPreview = (await import('../components/shared/ui/surface/KitPreview')).default;
        render(<KitPreview />);
        const duty = screen.getByTestId('kit-duty');
        expect(duty.querySelectorAll('[data-crew-card]')).toHaveLength(3);
        expect(duty.querySelectorAll('[data-crew-card="solo"]')).toHaveLength(1);
        expect(duty.querySelectorAll('[data-cover-grid]')).toHaveLength(2);
        expect(within(duty).getByRole('status')).toHaveTextContent('Unavailable');
    });
});
