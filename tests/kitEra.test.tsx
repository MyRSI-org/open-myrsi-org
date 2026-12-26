import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, within } from '@testing-library/react';
import React from 'react';
import EraOffer, { EraMark, type EraOfferProps } from '../components/shared/ui/surface/Era';

/**
 * "Start a new era — offered, never automatic." Behaviour and the rule, proved against the DOM
 * and the clock: what the two lists say, that counts are grouped, that a zero-count line is not
 * claimed as a change, that the trigger carries its time measured against `now` when one is
 * given and the wall clock otherwise, and — the rule — that `onStart` fires from the button and
 * from nothing else. Not markup, not the source.
 */

const NOW = new Date('2026-09-19T12:00:00.000Z').getTime();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const base = (): EraOfferProps => ({
    next: 4,
    current: { number: 3, days: 142 },
    trigger: { what: 'The catalogue sync saw a major patch', at: new Date(NOW - 4 * 60 * 60 * 1000).toISOString() },
    survives: [
        'every Q-Record and issuance history',
        'places, catalogues and your minimum levels',
        'the whole treasury ledger, forever',
        'hull records, with insurance timers reset',
    ],
    changes: [
        { count: 4312, text: 'units of physical stock zeroed by one signed movement per line, reversible for 7 days' },
        { count: 37, text: 'open issuances closed as wiped' },
        { count: 3, text: 'stock-linked listings deactivated' },
        { text: 'a rebuild list is generated from your own minimum levels' },
    ],
    onStart: vi.fn(),
    onDismiss: vi.fn(),
});

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
});
afterEach(() => { vi.useRealTimers(); });

const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

const startButton = () => screen.getByRole('button', { name: /^start era 4$/i });
const dismissButton = () => screen.getByRole('button', { name: /not wiped/i });
const listNamed = (name: RegExp) => screen.getByRole('list', { name });
/** The trigger line's <time> text: "<absolute> · <relative>". */
const timeText = () => document.querySelector('time')?.textContent ?? '';

describe('EraOffer — what it says', () => {
    it('is a named region: the eyebrow says offered, never automatic; the fixed copy says nothing happens if you ignore it', () => {
        render(<EraOffer {...base()} />);
        const region = screen.getByRole('region', { name: /start a new era · offered, never automatic/i });
        expect(region).toBeInTheDocument();
        expect(within(region).getByText(/If your org was wiped, starting an era now is cleaner than correcting stock item by item\. If it wasn’t, ignore this. Nothing happens./)).toBeInTheDocument();
    });

    it('lists what survives, in order, under its own heading', () => {
        const props = base();
        render(<EraOffer {...props} />);
        const items = within(listNamed(/what survives/i)).getAllByRole('listitem').map((li) => li.textContent);
        expect(items).toHaveLength(props.survives.length);
        props.survives.forEach((line, i) => expect(items[i]).toContain(line));
        expect(items.join(' ')).not.toMatch(/zeroed|wiped|deactivated/);
    });

    it('lists what changes as signed entries, with grouped counts and count-less lines intact', () => {
        render(<EraOffer {...base()} />);
        const list = listNamed(/what changes · as signed entries, never deletions/i);
        const items = within(list).getAllByRole('listitem').map((li) => li.textContent ?? '');
        expect(items).toHaveLength(4);
        expect(items[0]).toContain('4,312 units of physical stock zeroed');
        expect(items[0]).not.toContain('4312');
        expect(items[1]).toContain('37 open issuances closed as wiped');
        expect(items[2]).toContain('3 stock-linked listings deactivated');
        expect(items[3]).toBe('a rebuild list is generated from your own minimum levels');
        // The digits sit in a tabular span so columns of them line up.
        expect(within(list).getByText('4,312').className).toContain('tabular-nums');
    });

    it('does not claim a change with a count of zero (nothing changes, so it is not a change)', () => {
        const props = base();
        props.changes = [
            { count: 0, text: 'stock-linked listings deactivated' },
            { count: 12, text: 'open issuances closed as wiped' },
        ];
        render(<EraOffer {...props} />);
        const items = within(listNamed(/what changes/i)).getAllByRole('listitem').map((li) => li.textContent ?? '');
        expect(items).toEqual(['12 open issuances closed as wiped']);
        expect(screen.queryByText(/0 stock-linked/)).not.toBeInTheDocument();
    });

    it('prints "—" rather than an empty list when a list has nothing to say', () => {
        const props = base();
        props.survives = [];
        props.changes = [{ count: 0, text: 'listings deactivated' }];
        render(<EraOffer {...props} />);
        expect(within(listNamed(/what survives/i)).getByRole('listitem')).toHaveTextContent('·');
        expect(within(listNamed(/what changes/i)).getByRole('listitem')).toHaveTextContent('·');
    });
});

describe('EraOffer — the trigger and the era line', () => {
    it('renders the trigger sentence with its time: absolute first, relative second, in a <time> that carries the ISO', () => {
        const props = base();
        const { container } = render(<EraOffer {...props} />);
        expect(screen.getByText(/The catalogue sync saw a major patch/)).toBeInTheDocument();
        const time = container.querySelector('time');
        expect(time).not.toBeNull();
        expect(time).toHaveAttribute('dateTime', new Date(NOW - 4 * 60 * 60 * 1000).toISOString());
        const text = time?.textContent ?? '';
        // Absolute (any preset renders a year) · relative — never "—" for a valid instant.
        expect(text).toMatch(/26/);
        expect(text.startsWith('·')).toBe(false);
        expect(text).toMatch(/·\s*4h ago$/);
    });

    it('honours the viewer’s prefs for the absolute time', () => {
        const props = base();
        render(<EraOffer {...props} prefs={{ timezone: 'UTC', dateFormat: 'iso_24h' }} />);
        expect(screen.getByText(/2026-09-19 08:00/)).toBeInTheDocument();
    });

    it('with no trigger there is no <time>, and the fixed copy still stands', () => {
        const props = base();
        delete props.trigger;
        const { container } = render(<EraOffer {...props} />);
        expect(container.querySelector('time')).toBeNull();
        expect(screen.getByText(/If your org was wiped/)).toBeInTheDocument();
    });

    it('closes with the current era’s run: grouped days, singular for one, never "0 days"', () => {
        const props = base();
        const { rerender } = render(<EraOffer {...props} />);
        expect(screen.getByText(/^Era 3 ran 142 days$/i)).toBeInTheDocument();

        rerender(<EraOffer {...props} current={{ number: 7, days: 1204 }} />);
        expect(screen.getByText(/^Era 7 ran 1,204 days$/i)).toBeInTheDocument();

        rerender(<EraOffer {...props} current={{ number: 1, days: 1 }} />);
        expect(screen.getByText(/^Era 1 ran 1 day$/i)).toBeInTheDocument();

        rerender(<EraOffer {...props} current={{ number: 2, days: 0 }} />);
        expect(screen.getByText(/^Era 2 ran less than a day$/i)).toBeInTheDocument();
        expect(screen.queryByText(/0 days/i)).not.toBeInTheDocument();
    });
});

describe('EraOffer — the clock: `now` when given, the wall clock otherwise', () => {
    it('with `now` pinned, the relative form is measured against it, whatever the system clock says', () => {
        const props = base(); // trigger at NOW − 4h
        vi.setSystemTime(NOW + 3 * DAY);
        const { rerender } = render(<EraOffer {...props} now={NOW} />);
        expect(timeText()).toMatch(/·\s*4h ago$/);
        expect(timeText()).not.toMatch(/3d/);

        // The other way round: the system clock says four hours, `now` says two days.
        vi.setSystemTime(NOW);
        rerender(<EraOffer {...props} now={NOW + 2 * DAY} />);
        expect(timeText()).toMatch(/·\s*2d ago$/);

        // And a `now` before the trigger keeps its sign: the helper says "in", not "ago".
        rerender(<EraOffer {...props} now={NOW - 6 * HOUR} />);
        expect(timeText()).toMatch(/·\s*in 2h$/);
    });

    it('with no `now`, the relative form comes from the wall clock at mount', () => {
        const props = base();
        vi.setSystemTime(NOW + 2 * DAY);
        render(<EraOffer {...props} />);
        expect(timeText()).toMatch(/·\s*2d ago$/);
    });

    it('`now` removed: the panel re-reads its own clock at once (deferred a tick), not the mount-time value', () => {
        const props = base(); // trigger at NOW − 4h
        const { rerender } = render(<EraOffer {...props} now={NOW} />);
        expect(timeText()).toMatch(/·\s*4h ago$/);

        // A day passes on the wall clock while the page still hands the panel `now`.
        tick(DAY);
        expect(timeText()).toMatch(/·\s*4h ago$/);

        // The page stops passing `now`. After the deferred read the line follows the wall clock.
        rerender(<EraOffer {...props} />);
        tick(0);
        expect(timeText()).toMatch(/·\s*1d ago$/);
        expect(timeText()).not.toMatch(/4h ago/);
    });

    it('a non-finite `now` is no clock at all: NaN and ±Infinity fall back to the wall clock without throwing', () => {
        const props = base();
        const { rerender } = render(<EraOffer {...props} now={NaN} />);
        expect(timeText()).toMatch(/·\s*4h ago$/);
        rerender(<EraOffer {...props} now={Infinity} />);
        expect(timeText()).toMatch(/·\s*4h ago$/);
        rerender(<EraOffer {...props} now={-Infinity} />);
        expect(timeText()).toMatch(/·\s*4h ago$/);
        expect(document.body.textContent).not.toMatch(/Infinity|NaN/);
    });

    it('an unreadable trigger time prints "—" and never a raw number, with or without `now`', () => {
        const props = base();
        const { rerender, container } = render(<EraOffer {...props} trigger={{ what: 'The catalogue sync saw a major patch', at: Infinity }} now={NOW} />);
        expect(timeText()).toBe('·');
        expect(container.querySelector('time')).not.toHaveAttribute('dateTime');
        rerender(<EraOffer {...props} trigger={{ what: 'The catalogue sync saw a major patch', at: 'not a date' }} />);
        expect(timeText()).toBe('·');
        expect(document.body.textContent).not.toMatch(/Infinity|NaN|Invalid/);
    });

    it('the deferred clock read is the only timer, and it never starts an era', () => {
        const props = base();
        const { rerender } = render(<EraOffer {...props} />);
        tick(0);
        rerender(<EraOffer {...props} now={NOW} />);
        rerender(<EraOffer {...props} />);
        tick(DAY);
        expect(props.onStart).not.toHaveBeenCalled();
        expect(props.onDismiss).not.toHaveBeenCalled();
    });
});

describe('EraOffer — offered, never automatic (the rule)', () => {
    it('the only path to onStart is the button: mount, a day on the clock, a trigger arriving and busy flipping never call it', () => {
        const props = base();
        delete props.trigger;
        const { rerender } = render(<EraOffer {...props} />);
        expect(props.onStart).not.toHaveBeenCalled();

        tick(24 * 60 * 60 * 1000);
        expect(props.onStart).not.toHaveBeenCalled();

        // Detection fires: the trigger appears. Still an offer.
        rerender(<EraOffer {...props} trigger={{ what: 'The catalogue sync saw a major patch', at: NOW }} />);
        tick(60 * 60 * 1000);
        expect(props.onStart).not.toHaveBeenCalled();

        rerender(<EraOffer {...props} trigger={{ what: 'The catalogue sync saw a major patch', at: NOW }} busy />);
        rerender(<EraOffer {...props} trigger={{ what: 'The catalogue sync saw a major patch', at: NOW }} busy={false} />);
        expect(props.onStart).not.toHaveBeenCalled();
        expect(props.onDismiss).not.toHaveBeenCalled();

        fireEvent.click(startButton());
        expect(props.onStart).toHaveBeenCalledTimes(1);
        expect(props.onDismiss).not.toHaveBeenCalled();
    });

    it('the start control is a real <button type="button"> named for the era it starts (keyboard parity is native)', () => {
        render(<EraOffer {...base()} />);
        const btn = startButton();
        expect(btn.tagName).toBe('BUTTON');
        expect(btn).toHaveAttribute('type', 'button');
        expect(btn).not.toBeDisabled();
    });

    it('dismiss calls onDismiss once and never onStart', () => {
        const props = base();
        render(<EraOffer {...props} />);
        fireEvent.click(dismissButton());
        expect(props.onDismiss).toHaveBeenCalledTimes(1);
        expect(props.onStart).not.toHaveBeenCalled();
    });

    it('nothing takes focus on mount — an offer does not interrupt', () => {
        render(<EraOffer {...base()} />);
        expect(document.activeElement).toBe(document.body);
    });
});

describe('EraOffer — busy', () => {
    it('a start in flight makes both buttons inert; a click on either does nothing', () => {
        const props = base();
        render(<EraOffer {...props} busy />);
        const start = startButton();
        expect(start).toBeDisabled();
        expect(start).toHaveAttribute('aria-busy', 'true');
        expect(dismissButton()).toBeDisabled();

        fireEvent.click(start);
        fireEvent.click(dismissButton());
        expect(props.onStart).not.toHaveBeenCalled();
        expect(props.onDismiss).not.toHaveBeenCalled();
    });

    it('when busy clears, the buttons come back', () => {
        const props = base();
        const { rerender } = render(<EraOffer {...props} busy />);
        rerender(<EraOffer {...props} busy={false} />);
        expect(startButton()).not.toBeDisabled();
        expect(startButton()).not.toHaveAttribute('aria-busy');
        expect(dismissButton()).not.toBeDisabled();
    });
});

describe('EraOffer — root attributes', () => {
    it('appends className and spreads the rest onto the section', () => {
        render(<EraOffer {...base()} className="mt-4" data-testid="era-offer" />);
        const root = screen.getByTestId('era-offer');
        expect(root.tagName).toBe('SECTION');
        expect(root.className).toContain('mt-4');
    });
});

describe('EraMark', () => {
    it('reads "ERA n" as a dim mono label, tabular, with className appended', () => {
        render(<EraMark number={4} className="ml-2" data-testid="mark" />);
        const mark = screen.getByTestId('mark');
        expect(mark).toHaveTextContent(/^Era 4$/i);
        expect(mark.className).toContain('font-mono');
        expect(mark.className).toContain('uppercase');
        expect(mark.className).toContain('text-dim');
        expect(mark.className).toContain('tabular-nums');
        expect(mark.className).toContain('ml-2');
    });

    it('is a span — a mark inside a row, not a block', () => {
        render(<EraMark number={12} data-testid="mark" />);
        expect(screen.getByTestId('mark').tagName).toBe('SPAN');
    });
});
