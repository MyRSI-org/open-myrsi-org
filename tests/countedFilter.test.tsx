import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

import CountedFilter, { type CountedFilterClasses, type CountedFilterOption, type CountedFilterTone } from '../components/shared/ui/surface/CountedFilter';

// WHY THIS FILE EXISTS
// --------------------
// CountedFilter is the kit's counted filter, promoted out of the News page so the public
// News feed and the Roadmap board share ONE control. The page suites (tests/publicNewsFeed,
// tests/publicRoadmap) prove each page wires it up; this file pins the CONTROL's own
// contract, rendered directly, so a change to the kit cannot pass through two page suites
// that each only look at their own corner of it.
//
//   - every option is a real <button aria-pressed> — a filter narrows a list that is still
//     the same list, so a screen reader hears "Release, 2, pressed", never a tab — and a
//     zero-count chip still renders and still works ("nothing under Notices" is information;
//     a chip that vanishes is a filter you cannot trust);
//   - the accessible name is "<Label> <count>" with a LITERAL space (JSX drops the whitespace
//     at a line break, and "Release2" is what you get otherwise);
//   - colour: by default only the PRESSED chip takes a hue (`tone`, a status tone or the
//     accent), and rest chips stay neutral; when the filter IS a status the caller's
//     `optionClasses` wins outright.
//   - the row wraps by default; `wrap={false}` is one row that scrolls sideways inside the
//     caller's overflow container (the roadmap's stage strip);
//   - an icon is decorative (aria-hidden), and the group is named for assistive tech.
//
// Every assertion is on what RENDERS — roles, names, attributes, classes, calls — never on
// the component's source text.

const OPTIONS: readonly CountedFilterOption[] = [
    { key: 'a', label: 'All', count: 3 },
    { key: 'b', label: 'Release', count: 3 },
    { key: 'c', label: 'Notices', count: 0 },
];

type FilterProps = React.ComponentProps<typeof CountedFilter>;

/** A controlled owner, so a press actually moves the pressed chip the way a page would. */
function Harness({ initial, ...rest }: { initial: string } & Omit<FilterProps, 'value' | 'onChange'>) {
    const [value, setValue] = useState(initial);
    return <CountedFilter {...rest} value={value} onChange={setValue} />;
}

/** The chip's count pill: the only <span> inside the button. */
const pill$ = (chip: HTMLElement) => chip.querySelector('span') as HTMLElement;

describe('Every option is a real, counted button', () => {
    it('every option is a real button with aria-pressed, named <Label> <count>, and a 0-count chip still renders and still fires onChange', () => {
        const onChange = vi.fn();
        render(<CountedFilter label="Filter posts by category" options={OPTIONS} value="a" onChange={onChange} />);

        const chips = screen.getAllByRole('button');
        expect(chips).toHaveLength(3);
        for (const chip of chips) {
            // A real button that never submits a surrounding form, and always announces its state.
            expect(chip.tagName).toBe('BUTTON');
            expect(chip).toHaveAttribute('type', 'button');
            expect(chip).toHaveAttribute('aria-pressed');
        }
        expect(screen.getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: 'Release 3' })).toHaveAttribute('aria-pressed', 'false');

        // The zero-count chip is there, named with a LITERAL space between the word and the
        // count — "Notices 0", never "Notices0" — and it is the DOM text too, not just the
        // computed name.
        const notices = screen.getByRole('button', { name: 'Notices 0' });
        expect(notices).toHaveAttribute('aria-pressed', 'false');
        expect(notices.textContent).toBe('Notices 0');
        expect(pill$(notices).textContent).toBe('0');

        // …and it is a working filter, not a decoration.
        fireEvent.click(notices);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith('c');
    });

    it('a chip speaks the kit\'s microlabel language: a mono, uppercase, bold pill', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="a" onChange={() => undefined} />);
        const chip = screen.getByRole('button', { name: 'Release 3' });
        expect(chip).toHaveClass('rounded-full', 'border', 'px-3.5', 'py-[9px]', 'font-mono', 'text-[10px]', 'font-bold', 'uppercase', 'tracking-[0.12em]');
        // The capitals are CSS, never the string: the accessible name stays 'Release 3'.
        expect(chip.textContent).toMatch(/^Release/);
    });
});

describe('The pressed chip takes the tone; rest chips do not', () => {
    it('tone=accent: the pressed chip is the accent, the rest chips stay neutral', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="a" onChange={() => undefined} tone="accent" />);

        const pressed = screen.getByRole('button', { name: 'All 3' });
        expect(pressed).toHaveClass('border-accent', 'bg-accent', 'text-on-accent');
        expect(pressed).not.toHaveClass('bg-panel', 'text-mute');
        expect(pill$(pressed)).toHaveClass('bg-on-accent/15', 'text-on-accent');

        for (const name of ['Release 3', 'Notices 0']) {
            const rest = screen.getByRole('button', { name });
            expect(rest, name).toHaveClass('border-line', 'bg-panel', 'text-mute');
            expect(rest, name).not.toHaveClass('bg-accent');
            expect(rest, name).not.toHaveClass('text-on-accent');
            expect(pill$(rest), name).toHaveClass('bg-well', 'text-dim');
            expect(pill$(rest), name).not.toHaveClass('bg-on-accent/15');
        }
    });

    it('the accent is the default tone', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="b" onChange={() => undefined} />);
        expect(screen.getByRole('button', { name: 'Release 3' })).toHaveClass('bg-accent', 'text-on-accent');
        expect(screen.getByRole('button', { name: 'All 3' })).toHaveClass('bg-panel', 'text-mute');
    });

    it('tone=neutral: the pressed chip is ink on ink with a ground count pill; the rest stay neutral', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="a" onChange={() => undefined} tone="neutral" />);

        const pressed = screen.getByRole('button', { name: 'All 3' });
        expect(pressed).toHaveClass('border-ink', 'bg-ink', 'text-ground');
        expect(pressed).not.toHaveClass('bg-accent');
        expect(pill$(pressed)).toHaveClass('bg-ground/20', 'text-ground');

        const rest = screen.getByRole('button', { name: 'Release 3' });
        expect(rest).toHaveClass('border-line', 'bg-panel', 'text-mute');
        expect(rest).not.toHaveClass('bg-ink');
        expect(rest).not.toHaveClass('text-ground');
        expect(pill$(rest)).toHaveClass('bg-well', 'text-dim');
    });

    it('tone as a function is asked per key', () => {
        const tone = vi.fn((k: string): CountedFilterTone => (k === 'b' ? 'ok' : 'accent'));
        render(<Harness initial="a" label="Filter" options={OPTIONS} tone={tone} />);

        // Asked for every option, each by its own key.
        for (const o of OPTIONS) expect(tone).toHaveBeenCalledWith(o.key);

        // Pressing b yields the ok status hue…
        fireEvent.click(screen.getByRole('button', { name: 'Release 3' }));
        const b = screen.getByRole('button', { name: 'Release 3' });
        expect(b).toHaveAttribute('aria-pressed', 'true');
        expect(b).toHaveClass('border-ok/40', 'bg-ok/15', 'text-ok');
        expect(b).not.toHaveClass('bg-accent');
        // Its count is a second wash on the chip's (the surface's step: 15% on dark, none on light; tests/lightKitControls).
        expect(pill$(b)).toHaveClass('bg-ok/(--sf-second-wash)', 'text-ok');
        // …and a, now at rest, has let go of the accent.
        expect(screen.getByRole('button', { name: 'All 3' })).not.toHaveClass('bg-accent');

        // Pressing a yields the accent.
        fireEvent.click(screen.getByRole('button', { name: 'All 3' }));
        const a = screen.getByRole('button', { name: 'All 3' });
        expect(a).toHaveAttribute('aria-pressed', 'true');
        expect(a).toHaveClass('bg-accent', 'text-on-accent');
        expect(screen.getByRole('button', { name: 'Release 3' })).not.toHaveClass('bg-ok/15');
    });
});

describe('optionClasses wins over tone', () => {
    const classesFor = (k: string): CountedFilterClasses => ({
        rest: `REST-${k}`,
        pressed: `PRESSED-${k}`,
        count: `COUNT-${k}`,
        countPressed: `COUNTP-${k}`,
    });

    it('draws the caller\'s classes on the right elements and none of the tone\'s', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="a" onChange={() => undefined} tone="accent" optionClasses={classesFor} />);

        const pressed = screen.getByRole('button', { name: 'All 3' });
        expect(pressed).toHaveClass('PRESSED-a');
        expect(pressed).not.toHaveClass('REST-a');
        expect(pressed).not.toHaveClass('bg-accent');
        expect(pressed).not.toHaveClass('text-on-accent');
        expect(pill$(pressed)).toHaveClass('COUNTP-a');
        expect(pill$(pressed)).not.toHaveClass('COUNT-a');
        expect(pill$(pressed)).not.toHaveClass('bg-on-accent/15');

        const rest = screen.getByRole('button', { name: 'Release 3' });
        expect(rest).toHaveClass('REST-b');
        expect(rest).not.toHaveClass('PRESSED-b');
        expect(rest).not.toHaveClass('bg-panel');
        expect(rest).not.toHaveClass('text-mute');
        expect(pill$(rest)).toHaveClass('COUNT-b');
        expect(pill$(rest)).not.toHaveClass('COUNTP-b');
        expect(pill$(rest)).not.toHaveClass('bg-well');
    });

    it('moves the pressed set with the press', () => {
        render(<Harness initial="a" label="Filter" options={OPTIONS} optionClasses={classesFor} />);
        fireEvent.click(screen.getByRole('button', { name: 'Notices 0' }));

        const c = screen.getByRole('button', { name: 'Notices 0' });
        expect(c).toHaveClass('PRESSED-c');
        expect(pill$(c)).toHaveClass('COUNTP-c');
        const a = screen.getByRole('button', { name: 'All 3' });
        expect(a).toHaveClass('REST-a');
        expect(pill$(a)).toHaveClass('COUNT-a');
    });
});

describe('wrap: the default wraps, wrap=false is one row that scrolls', () => {
    it('wraps by default', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="a" onChange={() => undefined} />);
        const group = screen.getByRole('group', { name: 'Filter' });
        expect(group).toHaveClass('flex', 'flex-wrap');
        expect(group).not.toHaveClass('w-max');
        expect(group).not.toHaveClass('flex-nowrap');
    });

    it('wrap=false is a single row sized to its content, never wrapping', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="a" onChange={() => undefined} wrap={false} />);
        const group = screen.getByRole('group', { name: 'Filter' });
        expect(group).toHaveClass('flex', 'w-max', 'flex-nowrap');
        expect(group).not.toHaveClass('flex-wrap');
    });
});

describe('An icon is decorative', () => {
    it('draws a solid FontAwesome glyph, hidden from assistive tech, and leaves the name alone', () => {
        const withIcon: readonly CountedFilterOption[] = [
            { key: 'all', label: 'All', count: 5 },
            { key: 'shipped', label: 'Shipped', count: 2, icon: 'fa-check' },
        ];
        render(<CountedFilter label="Filter roadmap by stage" options={withIcon} value="all" onChange={() => undefined} />);

        // The name is still "<Label> <count>" — the glyph contributes nothing to it.
        const shipped = screen.getByRole('button', { name: 'Shipped 2' });
        const glyph = shipped.querySelector('i') as HTMLElement;
        expect(glyph).not.toBeNull();
        expect(glyph).toHaveClass('fa-solid', 'fa-check');
        expect(glyph).toHaveAttribute('aria-hidden', 'true');
        // Drawn BEFORE the label, as a lane icon is.
        expect(glyph.compareDocumentPosition(pill$(shipped)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

        // An option without an icon draws no glyph at all — no empty <i>.
        expect(screen.getByRole('button', { name: 'All 5' }).querySelector('i')).toBeNull();
    });
});

describe('The group is named for assistive tech', () => {
    it('is role=group carrying the given label, and takes the caller\'s className', () => {
        render(<CountedFilter label="Filter posts by category" options={OPTIONS} value="a" onChange={() => undefined} className="mt-4" />);

        const group = screen.getByRole('group', { name: 'Filter posts by category' });
        expect(group).toHaveClass('mt-4');
        // Every chip lives inside the named group, so "Filter posts by category, group" is what
        // a screen reader announces on entering the row.
        expect(within(group).getAllByRole('button')).toHaveLength(OPTIONS.length);
        // It is NOT a tablist: a filter narrows a list that is still the same list.
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.queryByRole('tab')).toBeNull();
    });
});

describe('CountedFilter, a count that could not be read', () => {
    it('null draws the label and no number; the chip still works', () => {
        const onChange = vi.fn();
        render(<CountedFilter label="Filter" options={[{ key: 'a', label: 'Alpha', count: null }, { key: 'b', label: 'Beta', count: 0 }]} value="b" onChange={onChange} />);
        const alpha = screen.getByRole('button', { name: 'Alpha' });
        expect(alpha).not.toHaveTextContent(/\d/);
        expect(screen.getByRole('button', { name: 'Beta 0' })).toBeInTheDocument();
        fireEvent.click(alpha);
        expect(onChange).toHaveBeenCalledWith('a');
    });
});

describe('a count that is a floor (a search group cut at its cap)', () => {
    it('draws "20+" and is named so; a count it could not read is still no number', () => {
        render(<CountedFilter label="Show results from" options={[{ key: 'r', label: 'Requests', count: 20, more: true }, { key: 'w', label: 'Wiki', count: null, more: true }, { key: 'p', label: 'People', count: 0 }]} value="r" onChange={() => undefined} />);
        expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Requests 20+', 'Wiki', 'People 0']);
    });
});

describe('CountedFilter in the filter bar (2026-10-05)', () => {
    it('size="bar" stands the pills 44px under md and 34px from md, and still wraps', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="a" onChange={() => undefined} size="bar" />);
        const group = screen.getByRole('group', { name: 'Filter' });
        expect(group).toHaveClass('flex-wrap');
        expect(group).not.toHaveClass('w-max', 'flex-nowrap', 'sf-pill-scroll');
        for (const chip of screen.getAllByRole('button')) expect(chip).toHaveClass('max-md:min-h-11', 'md:min-h-[34px]');
    });

    it('the house size adds no heights: every screen that does not ask for the bar draws exactly as before', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="a" onChange={() => undefined} />);
        for (const chip of screen.getAllByRole('button')) {
            expect(chip).not.toHaveClass('max-md:min-h-11');
            expect(chip).not.toHaveClass('md:min-h-[34px]');
            expect(chip).not.toHaveClass('shrink-0');
        }
    });

    it('scrollNarrow (deprecated, frozen by tests/filterRowRatchet) still draws as it did until its screens move', () => {
        render(<CountedFilter label="Filter" options={OPTIONS} value="a" onChange={() => undefined} scrollNarrow />);
        const group = screen.getByRole('group', { name: 'Filter' });
        expect(group).toHaveClass('sf-pill-scroll', 'min-w-0', 'max-md:flex-nowrap', 'md:flex-wrap');
        for (const chip of screen.getAllByRole('button')) expect(chip).toHaveClass('shrink-0', 'max-md:min-h-11', 'md:min-h-[34px]');
    });
});
