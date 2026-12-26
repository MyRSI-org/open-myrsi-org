import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, createEvent, act, within } from '@testing-library/react';
import React from 'react';
import OwedRow, { OwedRowProps } from '../components/shared/ui/surface/OwedRow';
import { formatUserDateTime } from '../lib/time';

/** Behaviour and the rule, not markup. */

const NOW = Date.parse('2026-09-19T12:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

// `satisfies`, not an annotation: the fixture stays a concrete ACTION row, so every spread
// below is checked against the union on `kind` exactly as a caller's would be.
const base = {
    kind: 'action',
    title: "Holt's deposit of 2.4M aUEC is waiting on an approver",
    detail: 'Three people can clear this. Whoever does, it closes for all three.',
    at: NOW - 4 * HOUR,
    now: NOW,
} satisfies OwedRowProps;

const chip = (word: string) => document.querySelector(`[data-status="${word}"]`);

describe('OwedRow — the three headers', () => {
    it('action: the Action chip and YOURS when nobody else can clear it', () => {
        render(<OwedRow {...base} />);
        expect(chip('Action')).not.toBeNull();
        expect(screen.getByText('YOURS')).toBeInTheDocument();
        expect(screen.getByText(base.title)).toBeInTheDocument();
        expect(screen.getByText(base.detail)).toBeInTheDocument();
        // Never the other kinds' words.
        expect(chip('Resolved')).toBeNull();
        expect(chip('FYI')).toBeNull();
        expect(screen.queryByText('NOT DELETED')).toBeNull();
        expect(screen.queryByText(/GROUPED/)).toBeNull();
    });

    it("action: YOURS AND 2 OTHERS' when two others can clear it — never AND 0 OTHERS'", () => {
        const { rerender } = render(<OwedRow {...base} others={2} />);
        expect(screen.getByText("YOURS AND 2 OTHERS'")).toBeInTheDocument();

        rerender(<OwedRow {...base} others={0} />);
        expect(screen.getByText('YOURS')).toBeInTheDocument();
        expect(screen.queryByText(/0 OTHERS/)).toBeNull();
    });

    it("action: one other is possessive singular, and a large count is grouped", () => {
        const { rerender } = render(<OwedRow {...base} others={1} />);
        expect(screen.getByText("YOURS AND 1 OTHER'S")).toBeInTheDocument();
        rerender(<OwedRow {...base} others={1200} />);
        expect(screen.getByText("YOURS AND 1,200 OTHERS'")).toBeInTheDocument();
    });

    it('resolved: the Resolved chip, NOT DELETED, the fade, and who acted with the delay', () => {
        render(
            <OwedRow
                {...base}
                kind="resolved"
                title="A kit request for 4 medigel was waiting on a quartermaster"
                resolvedBy={{ name: 'Mara Voss', after: 'issued it 40 minutes after you were told' }}
                data-testid="row"
            />,
        );
        expect(chip('Resolved')).not.toBeNull();
        expect(screen.getByText('NOT DELETED')).toBeInTheDocument();
        expect(screen.getByText('Mara Voss issued it 40 minutes after you were told')).toBeInTheDocument();
        expect(screen.getByTestId('row')).toHaveClass('opacity-(--sf-fade)');
        expect(screen.getByText('A kit request for 4 medigel was waiting on a quartermaster')).toHaveClass('text-ink-2');
        expect(chip('Action')).toBeNull();
        expect(screen.queryByText(/YOURS/)).toBeNull();
    });

    it('resolved: without `after` the line still names who acted ("cleared it")', () => {
        render(<OwedRow {...base} kind="resolved" resolvedBy={{ name: 'Mara Voss' }} />);
        expect(screen.getByText('Mara Voss cleared it')).toBeInTheDocument();
    });

    it('an action row is not faded and its title is ink, not ink-2', () => {
        render(<OwedRow {...base} data-testid="row" />);
        expect(screen.getByTestId('row')).not.toHaveClass('opacity-(--sf-fade)');
        expect(screen.getByText(base.title)).toHaveClass('text-ink');
        expect(screen.getByText(base.title)).not.toHaveClass('text-ink-2');
    });

    it('fyi: the FYI chip, and GROUPED · n only when more than one row was folded in', () => {
        const { rerender } = render(<OwedRow {...base} kind="fyi" title="4 wiki pages were edited in Doctrine" grouped={4} />);
        expect(chip('FYI')).not.toBeNull();
        expect(screen.getByText('GROUPED · 4')).toBeInTheDocument();
        expect(screen.queryByText(/YOURS/)).toBeNull();
        expect(screen.queryByText('NOT DELETED')).toBeNull();

        rerender(<OwedRow {...base} kind="fyi" title="One page was edited" grouped={1} />);
        expect(screen.queryByText(/GROUPED/)).toBeNull();

        rerender(<OwedRow {...base} kind="fyi" title="One page was edited" grouped={0} />);
        expect(screen.queryByText(/GROUPED/)).toBeNull();

        rerender(<OwedRow {...base} kind="fyi" title="One page was edited" />);
        expect(screen.queryByText(/GROUPED/)).toBeNull();
    });

    it('fyi: a grouped count is grouped in digits', () => {
        render(<OwedRow {...base} kind="fyi" title="Many" grouped={1500} />);
        expect(screen.getByText('GROUPED · 1,500')).toBeInTheDocument();
    });
});

describe('OwedRow — the props are a union on kind', () => {
    it('the type refuses a resolved row that names nobody, others on fyi, and grouped on action', () => {
        // Built, not rendered: the point is the compile error each directive pins.
        const elements = [
            // @ts-expect-error "Resolved fades and names who acted"; resolvedBy is required
            <OwedRow key="a" kind="resolved" title="t" at={NOW} now={NOW} />,
            // @ts-expect-error `others` is the action row's clearer count; an fyi row has no clearers
            <OwedRow key="b" kind="fyi" title="t" at={NOW} now={NOW} others={2} />,
            // @ts-expect-error `grouped` is the fyi row's fold count; nothing personal is grouped
            <OwedRow key="c" kind="action" title="t" at={NOW} now={NOW} grouped={3} />,
        ];
        expect(elements).toHaveLength(3);
    });

    it('a resolved row smuggled in without resolvedBy names nobody and does not throw', () => {
        // The type is the guard; at runtime a loose spread can still arrive naming nobody, and
        // the row must not claim an actor it was not given — nor crash the list it sits in.
        const smuggled = { kind: 'resolved', title: 'A kit request was waiting', at: NOW - HOUR, now: NOW } as unknown as OwedRowProps;
        const { container } = render(<OwedRow {...smuggled} data-testid="row" />);
        expect(chip('Resolved')).not.toBeNull();
        expect(screen.getByText('NOT DELETED')).toBeInTheDocument();
        expect(screen.getByTestId('row')).toHaveClass('opacity-(--sf-fade)');
        // The chip is `text-ok` too; the actor line is the only `div` in that tone.
        expect(container.querySelector('div.text-ok')).toBeNull();
        expect(screen.queryByText(/cleared it/)).toBeNull();
        expect(container.textContent ?? '').not.toMatch(/undefined/);
    });

    it('a companion field smuggled onto the wrong kind is neither rendered nor written to the DOM root', () => {
        // Typed as the shared props only, so the spread carries no `kind` of its own and the
        // explicit literal after it is what the union narrows on — as it would at a real call site.
        const foreign = { others: 2, grouped: 4, resolvedBy: { name: 'Mara Voss' } } as unknown as Partial<Pick<OwedRowProps, 'className'>>;
        const { rerender } = render(<OwedRow {...base} {...foreign} kind="fyi" title="t" data-testid="row" />);
        // fyi: no clearers, nobody acted — `grouped` is its own field and still renders.
        expect(screen.queryByText(/YOURS/)).toBeNull();
        expect(screen.queryByText(/Mara Voss/)).toBeNull();
        expect(screen.getByText('GROUPED · 4')).toBeInTheDocument();
        let root = screen.getByTestId('row');
        for (const attr of ['others', 'grouped', 'resolvedby', 'resolvedBy', 'kind']) {
            expect(root).not.toHaveAttribute(attr);
        }

        rerender(<OwedRow {...base} {...foreign} kind="action" title="t" data-testid="row" />);
        // action: its own `others` renders; nothing is grouped and nobody acted.
        expect(screen.getByText("YOURS AND 2 OTHERS'")).toBeInTheDocument();
        expect(screen.queryByText(/GROUPED/)).toBeNull();
        expect(screen.queryByText(/Mara Voss/)).toBeNull();
        root = screen.getByTestId('row');
        for (const attr of ['others', 'grouped', 'resolvedby', 'resolvedBy', 'kind']) {
            expect(root).not.toHaveAttribute(attr);
        }
    });
});

describe('OwedRow — the age', () => {
    it.each([
        [NOW - 30_000, '<1m'],
        [NOW - 40 * MIN, '40m'],
        [NOW - 59 * MIN - 59_000, '59m'],
        [NOW - HOUR, '1h'],
        [NOW - 4 * HOUR, '4h'],
        [NOW - 23 * HOUR - 59 * MIN, '23h'],
        [NOW - DAY, '1d'],
        [NOW - 11 * DAY, '11d'],
        [NOW - 364 * DAY, '364d'],
        [NOW - 2 * 365 * DAY, '2y'],
    ])('at %d reads "%s"', (at, expected) => {
        render(<OwedRow {...base} at={at} />);
        const time = document.querySelector('time');
        expect(time).not.toBeNull();
        expect(time).toHaveTextContent(expected);
    });

    it('accepts an ISO string or a Date and carries the absolute time as dateTime + title', () => {
        const iso = new Date(NOW - 4 * HOUR).toISOString();
        const { rerender } = render(<OwedRow {...base} at={iso} />);
        let time = document.querySelector('time') as HTMLTimeElement;
        expect(time).toHaveTextContent('4h');
        expect(time.dateTime).toBe(iso);
        expect(time.title).toBe(formatUserDateTime(iso));

        rerender(<OwedRow {...base} at={new Date(NOW - 4 * HOUR)} />);
        time = document.querySelector('time') as HTMLTimeElement;
        expect(time).toHaveTextContent('4h');
        expect(time.dateTime).toBe(iso);
    });

    it('the absolute follows the viewer prefs', () => {
        const iso = new Date(NOW - 4 * HOUR).toISOString();
        const prefs = { timezone: 'UTC', dateFormat: 'iso_24h' as const };
        render(<OwedRow {...base} at={iso} prefs={prefs} />);
        const time = document.querySelector('time') as HTMLTimeElement;
        expect(time.title).toBe('2026-09-19 08:00');
    });

    it('a clock ahead of `at` (skew) reads "<1m", never a negative', () => {
        render(<OwedRow {...base} at={NOW + 5 * MIN} />);
        expect(document.querySelector('time')).toHaveTextContent('<1m');
    });

    it('an unparseable `at` is "—" (no value), never a zero, with no dateTime', () => {
        render(<OwedRow {...base} at="not a date" />);
        const time = document.querySelector('time') as HTMLTimeElement;
        expect(time).toHaveTextContent('·');
        expect(time).not.toHaveTextContent('0');
        expect(time.dateTime).toBe('');
        expect(time.title).toBe('');
    });

    it('the age is lower-case: 4h, never 4H', () => {
        render(<OwedRow {...base} />);
        const time = document.querySelector('time') as HTMLTimeElement;
        expect(time.textContent).toBe('4h');
        expect(time.className).not.toMatch(/uppercase/);
    });
});

describe('OwedRow — the clock', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(NOW)); });
    afterEach(() => { vi.useRealTimers(); });

    it('without `now` it reads the real clock and re-reads it once a minute while mounted', () => {
        const { unmount } = render(<OwedRow kind="fyi" title="t" at={NOW - 59 * MIN - 30_000} />);
        expect(document.querySelector('time')).toHaveTextContent('59m');
        act(() => { vi.advanceTimersByTime(60_000); });
        expect(document.querySelector('time')).toHaveTextContent('1h');
        // The tick is cleared with the row.
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('a supplied `now` pins the age and nothing ticks', () => {
        render(<OwedRow kind="fyi" title="t" at={NOW - 59 * MIN - 30_000} now={NOW} />);
        expect(document.querySelector('time')).toHaveTextContent('59m');
        expect(vi.getTimerCount()).toBe(0);
        act(() => { vi.advanceTimersByTime(10 * MIN); });
        expect(document.querySelector('time')).toHaveTextContent('59m');
    });

    it('`now` supplied then removed re-reads the clock at once, not at the next minute tick', () => {
        const at = NOW - 59 * MIN - 30_000;
        // Pinned at mount; the system clock then moves on ten minutes while the pin holds.
        const { rerender } = render(<OwedRow kind="fyi" title="t" at={at} now={NOW} />);
        expect(document.querySelector('time')).toHaveTextContent('59m');
        act(() => { vi.advanceTimersByTime(10 * MIN); });
        expect(document.querySelector('time')).toHaveTextContent('59m');

        // The pin comes off. The clock the row seeded at mount still says NOW, and would read
        // "59m" for a whole minute; the row must read the wall clock now.
        rerender(<OwedRow kind="fyi" title="t" at={at} />);
        act(() => { vi.advanceTimersByTime(0); });
        expect(document.querySelector('time')).toHaveTextContent('1h');
        expect(document.querySelector('time')).not.toHaveTextContent('59m');
        // …and then keeps ticking on the minute.
        act(() => { vi.advanceTimersByTime(51 * MIN); });
        expect(document.querySelector('time')).toHaveTextContent('2h');
    });

    it('re-pinning `now` after a live spell stops the tick and clears the deferred read', () => {
        const at = NOW - 59 * MIN - 30_000;
        const { rerender, unmount } = render(<OwedRow kind="fyi" title="t" at={at} />);
        expect(vi.getTimerCount()).toBeGreaterThan(0);
        rerender(<OwedRow kind="fyi" title="t" at={at} now={NOW} />);
        expect(vi.getTimerCount()).toBe(0);
        expect(document.querySelector('time')).toHaveTextContent('59m');
        unmount();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('OwedRow — opening the record', () => {
    it('with onOpen the row is a type=button that opens on click, Enter and Space — once each', () => {
        const onOpen = vi.fn();
        render(<OwedRow {...base} onOpen={onOpen} />);
        const row = screen.getByRole('button', { name: /Holt's deposit/ });
        expect(row.tagName).toBe('BUTTON');
        expect(row).toHaveAttribute('type', 'button');

        fireEvent.click(row);
        expect(onOpen).toHaveBeenCalledTimes(1);
        fireEvent.keyDown(row, { key: 'Enter' });
        expect(onOpen).toHaveBeenCalledTimes(2);
        fireEvent.keyDown(row, { key: ' ' });
        expect(onOpen).toHaveBeenCalledTimes(3);

        fireEvent.keyDown(row, { key: 'Tab' });
        fireEvent.keyDown(row, { key: 'Escape' });
        fireEvent.keyDown(row, { key: 'ArrowDown' });
        expect(onOpen).toHaveBeenCalledTimes(3);
    });

    it('cancels the native key activation so a browser never opens twice, and a held key does not repeat', () => {
        const onOpen = vi.fn();
        render(<OwedRow {...base} onOpen={onOpen} />);
        const row = screen.getByRole('button', { name: /Holt's deposit/ });
        const enter = createEvent.keyDown(row, { key: 'Enter' });
        fireEvent(row, enter);
        expect(enter.defaultPrevented).toBe(true);
        const space = createEvent.keyDown(row, { key: ' ' });
        fireEvent(row, space);
        expect(space.defaultPrevented).toBe(true);
        const tab = createEvent.keyDown(row, { key: 'Tab' });
        fireEvent(row, tab);
        expect(tab.defaultPrevented).toBe(false);
        expect(onOpen).toHaveBeenCalledTimes(2);

        fireEvent.keyDown(row, { key: 'Enter', repeat: true });
        fireEvent.keyDown(row, { key: ' ', repeat: true });
        expect(onOpen).toHaveBeenCalledTimes(2);
    });

    it('the open button is in the tab order and takes focus', () => {
        render(<OwedRow {...base} onOpen={() => undefined} />);
        const row = screen.getByRole('button', { name: /Holt's deposit/ });
        row.focus();
        expect(row).toHaveFocus();
    });

    it('without onOpen there is no button at all — the row is information, not a disabled control', () => {
        render(<OwedRow {...base} />);
        expect(screen.queryByRole('button')).toBeNull();
        expect(screen.getByText(base.title)).toBeInTheDocument();
    });
});

describe('OwedRow — removing the notice', () => {
    it('fyi with onDelete: a "Remove" button that removes without opening the row', () => {
        const onOpen = vi.fn();
        const onDelete = vi.fn();
        render(<OwedRow {...base} kind="fyi" title="4 wiki pages were edited" grouped={4} onOpen={onOpen} onDelete={onDelete} />);
        const remove = screen.getByRole('button', { name: 'Remove' });
        expect(remove).toHaveAttribute('type', 'button');
        fireEvent.click(remove);
        expect(onDelete).toHaveBeenCalledTimes(1);
        expect(onOpen).not.toHaveBeenCalled();
    });

    it('the remove button is a sibling of the open button, never nested inside it', () => {
        render(<OwedRow {...base} kind="resolved" resolvedBy={{ name: 'Mara Voss' }} onOpen={() => undefined} onDelete={() => undefined} />);
        const open = screen.getByRole('button', { name: /Holt's deposit/ });
        const remove = screen.getByRole('button', { name: 'Remove' });
        expect(open).not.toContainElement(remove);
        expect(within(open).queryByRole('button')).toBeNull();
    });

    it('a remove click stops at the row: a handler on the container never sees it as an open', () => {
        const outer = vi.fn();
        const onDelete = vi.fn();
        render(
            <div onClick={outer}>
                <OwedRow {...base} kind="resolved" resolvedBy={{ name: 'Mara Voss' }} onDelete={onDelete} />
            </div>,
        );
        fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
        expect(onDelete).toHaveBeenCalledTimes(1);
        expect(outer).not.toHaveBeenCalled();
    });

    it('resolved with onDelete offers Remove; the label is the caller\'s', () => {
        const onDelete = vi.fn();
        render(<OwedRow {...base} kind="resolved" resolvedBy={{ name: 'Mara Voss' }} onDelete={onDelete} deleteLabel="Clear notice" />);
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Clear notice' }));
        expect(onDelete).toHaveBeenCalledTimes(1);
    });

    it('an action row NEVER offers Remove, even when onDelete is passed (unresolved survives)', () => {
        const onDelete = vi.fn();
        render(<OwedRow {...base} kind="action" others={2} onDelete={onDelete} deleteLabel="Remove" />);
        expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('an action row with onOpen and onDelete has exactly one button: the open', () => {
        render(<OwedRow {...base} kind="action" onOpen={() => undefined} onDelete={() => undefined} />);
        expect(screen.getAllByRole('button')).toHaveLength(1);
        expect(screen.getByRole('button')).toHaveTextContent(/Holt's deposit/);
    });

    it('without onDelete no remove control is rendered on any kind', () => {
        const { rerender } = render(<OwedRow {...base} kind="fyi" title="t" />);
        expect(screen.queryByRole('button')).toBeNull();
        rerender(<OwedRow {...base} kind="resolved" title="t" resolvedBy={{ name: 'X' }} />);
        expect(screen.queryByRole('button')).toBeNull();
    });
});

describe('OwedRow — density and root props', () => {
    it('house density is the 56px floor, compact the 44px floor', () => {
        const { rerender } = render(<OwedRow {...base} data-testid="row" />);
        expect(screen.getByTestId('row')).toHaveClass('min-h-14');
        rerender(<OwedRow {...base} data-testid="row" density="compact" />);
        expect(screen.getByTestId('row')).toHaveClass('min-h-11');
        expect(screen.getByTestId('row')).not.toHaveClass('min-h-14');
    });

    it('className and the remaining attributes land on the root, not on the open button', () => {
        render(<OwedRow {...base} onOpen={() => undefined} className="mt-2" data-testid="row" id="n1" />);
        const root = screen.getByTestId('row');
        expect(root).toHaveClass('mt-2');
        expect(root).toHaveAttribute('id', 'n1');
        const open = screen.getByRole('button');
        expect(root).toContainElement(open);
        expect(open).not.toHaveClass('mt-2');
    });

    it('the row never carries a status/alert role: it is a row, the list announces', () => {
        render(<OwedRow {...base} data-testid="row" />);
        expect(screen.queryByRole('status')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });
});

// The voice word on the bell's and the rail's rows: who is speaking, as the kit VoiceMark. The bell (house) draws it
// first on the kind line; the rail folds it into the start of its one meta line.
describe('OwedRow — the voice', () => {
    it('house: the mark first on the kind line, before the kind chip, with its word and its label', () => {
        render(<OwedRow {...base} voice="org" data-testid="row" />);
        const row = screen.getByTestId('row');
        const mark = row.querySelector('[data-voice]');
        expect(mark).toHaveAttribute('data-voice', 'org');
        expect(mark).toHaveTextContent('EAM');
        expect(within(row).getByText('Emergency message from your org')).toHaveClass('sr-only');
        const kindLine = chip('Action')?.parentElement;
        expect(kindLine?.firstElementChild).toBe(mark);
        expect(mark?.nextElementSibling).toBe(chip('Action'));
    });

    it('rail: no kind line, the mark at the start of the one meta line, before the detail', () => {
        render(<OwedRow {...base} kind="fyi" voice="build" variant="rail" data-testid="row" />);
        const meta = screen.getByTestId('row').querySelector('[data-owed-meta]');
        expect(chip('FYI')).toBeNull();
        expect(meta?.firstElementChild).toHaveAttribute('data-voice', 'build');
        expect(meta?.firstElementChild).toHaveTextContent('RELEASE');
        expect(meta).toHaveTextContent(/RELEASE.*Three people can clear this/);
    });

    it('rail: a voiced row with no detail still gets its meta line, holding the mark alone', () => {
        render(<OwedRow kind="fyi" title="v16.0 is live" at={NOW} now={NOW} voice="platform" variant="rail" data-testid="row" />);
        const meta = screen.getByTestId('row').querySelector('[data-owed-meta]');
        expect(meta).not.toBeNull();
        expect(meta?.querySelectorAll('[data-voice]')).toHaveLength(1);
        expect(meta?.querySelector('[data-voice]')).toHaveAttribute('data-voice', 'platform');
    });

    it('no voice: no mark on either variant, and an unvoiced rail row with nothing to say has no meta line', () => {
        const { container, rerender } = render(<OwedRow {...base} />);
        expect(container.querySelector('[data-voice]')).toBeNull();
        rerender(<OwedRow kind="fyi" title="t" at={NOW} now={NOW} variant="rail" />);
        expect(container.querySelector('[data-voice]')).toBeNull();
        expect(container.querySelector('[data-owed-meta]')).toBeNull();
    });

    it('the voice never lands on the row\'s root as an attribute', () => {
        render(<OwedRow {...base} voice="org" data-testid="row" />);
        expect(screen.getByTestId('row')).not.toHaveAttribute('voice');
    });
});
