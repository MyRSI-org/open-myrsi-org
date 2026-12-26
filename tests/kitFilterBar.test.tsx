import React, { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

import FilterBar, { type BarFacet } from '../components/shared/ui/surface/FilterBar';
import FacetMenu, { type FacetOption } from '../components/shared/ui/surface/FacetMenu';
import ActiveChips from '../components/shared/ui/surface/ActiveChips';
import FilterSheet from '../components/shared/ui/surface/FilterSheet';
import { FACET_FIND_AT, countWords, facetWord } from '../components/shared/ui/surface/filterKit';
import * as kit from '../components/shared/ui';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// WHY THIS FILE EXISTS
// --------------------
// The owner, reviewing the v16 screens: "our filtering design changes from view to view, if we're going to have
// filters they need to be uniform and done properly", and the Personnel filter row scrolled. He chose ONE bar (option
// A): search first, each facet a round menu pill that names its value, the one status-like facet as a counted quick
// row that wraps, a live "N of M", the view control at the right; on a phone a Filters button and a sheet. This file
// pins the bar's behaviour as rendered: roles and names, a set facet's own clear, Clear all only while something is
// set, a count that could not be read drawing no number, and no sideways scroll box anywhere in its markup. Each
// assertion fails if its rule is undone.

const UNITS: FacetOption[] = ['Command Staff', 'Medical Wing', 'Salvage Flight'].map((u, i) => ({ value: u, label: u, count: [6, 18, 0][i] }));
const RANKS: FacetOption[] = ['Captain', 'Lieutenant'].map((r) => ({ value: r, label: r, count: null }));
const DUTY = [
    { key: 'all', label: 'All', count: 120 },
    { key: 'available', label: 'Available', count: 38 },
    { key: 'lapsed', label: 'Lapsed', count: 0 },
];

interface F { q: string; unit: string | null; rank: string | null; duty: string }
const NONE: F = { q: '', unit: null, rank: null, duty: 'all' };

function Harness({ initial = NONE, onClear, shown = 38, unitChange }: { initial?: F; onClear?: () => void; shown?: number | null; unitChange?: (v: unknown) => void }) {
    const [f, setF] = useState<F>(initial);
    const facets: BarFacet[] = [
        { key: 'unit', name: 'Unit', icon: 'fa-sitemap', value: f.unit, anyCount: 120, options: UNITS, onChange: (v) => { unitChange?.(v); setF((s) => ({ ...s, unit: v as string | null })); } },
        { key: 'rank', name: 'Rank', value: f.rank, anyCount: null, options: RANKS, onChange: (v) => setF((s) => ({ ...s, rank: v as string | null })) },
    ];
    return (
        <>
            <FilterBar
                label="Filter personnel"
                search={{ value: f.q, onChange: (q) => setF((s) => ({ ...s, q })), placeholder: 'Name, handle or rank' }}
                facets={facets}
                quick={{ label: 'Filter by duty', options: DUTY, value: f.duty, defaultValue: 'all', onChange: (k) => setF((s) => ({ ...s, duty: k })) }}
                count={{ shown, total: 120, noun: 'members', nounOne: 'member', order: 'available first' }}
                view={<button type="button">By unit</button>}
                onClearAll={() => { onClear?.(); setF(NONE); }}
            />
            <output data-testid="state">{JSON.stringify(f)}</output>
        </>
    );
}
const state = () => JSON.parse(screen.getByTestId('state').textContent ?? '{}') as F;

describe('FilterBar: roles and names', () => {
    it('is a named search region: the search, a menu pill per facet named KEY value, the quick row, a live count, the view slot', () => {
        render(<Harness />);
        const bar = screen.getByRole('search', { name: 'Filter personnel' });
        const search = within(bar).getByRole('searchbox', { name: 'Name, handle or rank' });
        // Search first: it is the bar's first control.
        expect(bar.querySelector('input, button')).toBe(search);

        const unit = within(bar).getByRole('button', { name: 'Unit Any' });
        expect(unit).toHaveAttribute('aria-haspopup', 'menu');
        expect(unit).toHaveAttribute('aria-expanded', 'false');
        expect(within(bar).getByRole('button', { name: 'Rank Any' })).toHaveAttribute('aria-haspopup', 'menu');

        const quick = within(bar).getByRole('group', { name: 'Filter by duty' });
        expect(within(quick).getByRole('button', { name: 'All 120' })).toHaveAttribute('aria-pressed', 'true');
        // The quick row stands at the bar's height: 44px under md, 34px from md.
        expect(within(quick).getByRole('button', { name: 'Available 38' })).toHaveClass('max-md:min-h-11', 'md:min-h-[34px]', 'max-md:px-3');

        const count = bar.querySelector('[data-filter-count]') as HTMLElement;
        expect(count).toHaveAttribute('aria-live', 'polite');
        expect(count.textContent).toBe('38 of 120 · available first');
        expect(within(bar).getByRole('button', { name: 'By unit' })).toBeInTheDocument();
    });

    it('the pills are round (filters), and every bar control is 44px under md', () => {
        render(<Harness />);
        const bar = screen.getByRole('search');
        const pill = bar.querySelector('[data-facet="unit"]') as HTMLElement;
        expect(pill).toHaveClass('rounded-full');
        expect(screen.getByRole('button', { name: 'Unit Any' })).toHaveClass('max-md:min-h-11', 'min-h-[34px]');
        expect(screen.getByRole('searchbox')).toHaveClass('max-md:min-h-11', 'min-h-[34px]');
        expect(screen.getByRole('button', { name: /^Filters/ })).toHaveClass('min-h-11', 'md:hidden');
    });

    it('the count says "N members" when nothing narrows the list, and nothing when it could not be read', () => {
        const { unmount } = render(<Harness shown={120} />);
        expect(screen.getByRole('search').querySelector('[data-filter-count]')?.textContent).toBe('120 members · available first');
        unmount();
        render(<Harness shown={null} />);
        // No count is claimed; the order is a fact of the list and stays (at every width: no max-md:hidden on it).
        const line = screen.getByRole('search').querySelector('[data-filter-count]') as HTMLElement;
        expect(line.textContent).toBe('available first');
        expect(line.querySelector('.max-md\\:hidden')).toBeNull();
        expect(countWords(1, 1, 'members', 'member')).toBe('1 member');
        expect(countWords(1200, 1500, 'members')).toBe('1,200 of 1,500');
        expect(countWords(null, 10, 'members')).toBeNull();
    });

    it('narrowedOnly (a list whose Pager says the whole): "N of M" while narrowed, else the order alone; the view sits apart', () => {
        const bar = (shown: number) => (
            <FilterBar
                label="Filter personnel"
                count={{ shown, total: 120, noun: 'members', order: 'available first', narrowedOnly: true }}
                viewLabel="Arrange"
                view={<button type="button">List</button>}
            />
        );
        const { rerender } = render(bar(120));
        const line = () => screen.getByRole('search').querySelector('[data-filter-count]')?.textContent;
        expect(line()).toBe('available first');
        rerender(bar(20));
        expect(line()).toBe('20 of 120 · available first');
        // A hairline sets the view control apart from the count's sentence.
        expect(screen.getByRole('search').querySelector('[data-filter-view]')).toHaveClass('md:border-l');
    });
});

describe('FilterBar: viewBesideSearch closes the search\'s line with the count and the view (a long quick row stands no taller)', () => {
    const quick = { label: 'Lane', options: DUTY, value: 'all', onChange: () => undefined, defaultValue: 'all' };
    const view = <button type="button">Lanes</button>;
    const order = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

    it('with a quick row: under md the view after the search and the count after the quick row; from md the count and the view close line one', () => {
        render(<FilterBar label="Filter ops" search={{ value: '', onChange: () => undefined, placeholder: 'Ops' }} quick={quick} view={view} viewBesideSearch
            count={{ shown: 120, total: 120, noun: 'ops', order: 'Times in UTC', narrowedOnly: true }} />);
        const bar = screen.getByRole('search');
        const slot = bar.querySelector('[data-filter-view]') as HTMLElement;
        const pill = screen.getByRole('button', { name: 'All 120' });
        const count = bar.querySelector('[data-filter-count]') as HTMLElement;
        expect(order(screen.getByRole('searchbox'), slot)).toBe(true);
        expect(order(slot, pill)).toBe(true);
        expect(order(pill, count)).toBe(true);
        expect(slot.contains(count)).toBe(false);
        // From md the flex order: line one (0), the count (1), the view (2), the break and the quick row (3).
        expect(slot).toHaveClass('max-md:ml-auto', 'md:order-2', 'md:border-l');
        expect(count.parentElement).toHaveClass('ml-auto', 'md:order-1');
        expect(screen.getByRole('group', { name: 'Lane' }).className).toMatch(/md:order-3/);
        expect(bar.querySelector('.basis-full.h-0')).toHaveClass('md:order-3');
    });

    it('without the flag, or without a quick row, the view follows the count as ever', () => {
        const { rerender } = render(<FilterBar label="Filter ops" search={{ value: '', onChange: () => undefined, placeholder: 'Ops' }} quick={quick} view={view}
            count={{ shown: 120, total: 120, noun: 'ops', order: 'Times in UTC' }} />);
        const slot = () => screen.getByRole('search').querySelector('[data-filter-view]') as HTMLElement;
        expect(order(screen.getByRole('button', { name: 'All 120' }), slot())).toBe(true);
        rerender(<FilterBar label="Filter ops" search={{ value: '', onChange: () => undefined, placeholder: 'Ops' }} view={view} viewBesideSearch
            count={{ shown: 120, total: 120, noun: 'ops', order: 'Times in UTC' }} />);
        expect(order(screen.getByRole('search').querySelector('[data-filter-count]') as HTMLElement, slot())).toBe(true);
        expect(screen.getAllByRole('button', { name: 'Lanes' })).toHaveLength(1);
    });
});

describe('FilterBar: a set facet carries its own clear', () => {
    it('the set pill turns accent and shows its value; its x clears that facet only, and the focus stays on the facet', () => {
        const unitChange = vi.fn();
        render(<Harness initial={{ ...NONE, unit: 'Medical Wing', rank: 'Captain' }} unitChange={unitChange} />);
        const unitPill = screen.getByRole('search').querySelector('[data-facet="unit"]') as HTMLElement;
        expect(unitPill).toHaveClass('bg-accent-soft', 'text-accent', 'border-accent-line');
        const trigger = within(unitPill).getByRole('button', { name: 'Unit Medical Wing' });

        fireEvent.click(within(unitPill).getByRole('button', { name: 'Clear Unit' }));
        expect(unitChange).toHaveBeenCalledWith(null);
        expect(state()).toEqual({ ...NONE, unit: null, rank: 'Captain' });
        // The rank is untouched and still carries its own clear.
        expect(screen.getByRole('button', { name: 'Clear Rank' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Clear Unit' })).toBeNull();
        expect(document.activeElement).toBe(trigger);
        expect(trigger).toHaveAccessibleName('Unit Any');
    });

    it('a facet at rest has no clear button and no accent', () => {
        render(<Harness />);
        expect(screen.queryByRole('button', { name: /^Clear (Unit|Rank)$/ })).toBeNull();
        expect(screen.getByRole('search').querySelector('[data-facet="unit"]')).not.toHaveClass('bg-accent-soft');
    });
});

describe('FilterBar: Clear all appears only while something is set', () => {
    it('absent with nothing set', () => {
        render(<Harness />);
        expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
    });

    it.each([
        ['a facet', { ...NONE, rank: 'Captain' }],
        ['the quick row off its default', { ...NONE, duty: 'available' }],
        ['search text', { ...NONE, q: 'vance' }],
    ])('present once %s is set; it clears everything and puts the focus on the search', (_what, initial) => {
        const onClear = vi.fn();
        render(<Harness initial={initial} onClear={onClear} />);
        const buttons = screen.getAllByRole('button', { name: 'Clear all' });
        // One per width; CSS shows one: the wide bar's after the facets, the phone's after the chips.
        expect(buttons.some((b) => b.classList.contains('max-md:hidden') || b.closest('.max-md\\:hidden'))).toBe(true);
        expect(buttons.some((b) => b.classList.contains('md:hidden') || b.closest('.md\\:hidden'))).toBe(true);
        fireEvent.click(buttons[0]);
        expect(onClear).toHaveBeenCalledTimes(1);
        expect(state()).toEqual(NONE);
        expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('searchbox'));
    });
});

describe('FacetMenu: the menu', () => {
    it('opens a named menu of menuitemradio choices, Any first; a pick sets the value and closes it', () => {
        const onChange = vi.fn();
        render(<FacetMenu name="Unit" value={null} onChange={onChange} anyCount={120} options={UNITS} />);
        fireEvent.click(screen.getByRole('button', { name: 'Unit Any' }));
        const menu = screen.getByRole('menu', { name: 'Unit' });
        const items = within(menu).getAllByRole('menuitemradio');
        expect(items.map((i) => i.textContent)).toEqual(['Any120', 'Command Staff6', 'Medical Wing18', 'Salvage Flight0']);
        expect(items[0]).toHaveAttribute('aria-checked', 'true');
        fireEvent.click(items[2]);
        expect(onChange).toHaveBeenCalledWith('Medical Wing');
        expect(screen.queryByRole('menu')).toBeNull();
    });

    it('a count that could not be read draws no number (never a 0); a real 0 draws 0', () => {
        render(<FacetMenu name="Rank" value={null} onChange={() => undefined} anyCount={null} options={[...RANKS, { value: 'Crewman', label: 'Crewman', count: 0 }]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Rank Any' }));
        const items = within(screen.getByRole('menu')).getAllByRole('menuitemradio');
        expect(items[0].textContent).toBe('Any');
        expect(items[1].textContent).toBe('Captain');
        expect(items[2].textContent).not.toMatch(/\d/);
        expect(items[3].textContent).toBe('Crewman0');
    });

    it(`past ${FACET_FIND_AT} choices it opens on a find field that narrows the choices; at ${FACET_FIND_AT} it has none`, () => {
        const many = Array.from({ length: FACET_FIND_AT + 1 }, (_, i) => ({ value: `u${i}`, label: i === 7 ? 'Rescue Three' : `Wing ${i}`, count: i }));
        const { unmount } = render(<FacetMenu name="Unit" value={null} onChange={() => undefined} options={many} />);
        fireEvent.click(screen.getByRole('button', { name: 'Unit Any' }));
        const find = screen.getByRole('searchbox', { name: 'Find a unit' });
        expect(document.activeElement).toBe(find);
        fireEvent.change(find, { target: { value: 'rescue' } });
        expect(within(screen.getByRole('menu')).getAllByRole('menuitemradio').map((i) => i.textContent)).toEqual(['Any', 'Rescue Three7']);
        fireEvent.change(find, { target: { value: 'zzz' } });
        expect(screen.getByText('No unit matches that.')).toBeInTheDocument();
        unmount();

        render(<FacetMenu name="Unit" value={null} onChange={() => undefined} options={many.slice(0, FACET_FIND_AT)} />);
        fireEvent.click(screen.getByRole('button', { name: 'Unit Any' }));
        expect(screen.queryByRole('searchbox')).toBeNull();
    });

    it('names the value by its label, and the unset word by anyLabel', () => {
        expect(facetWord(UNITS, 'Medical Wing')).toBe('Medical Wing');
        expect(facetWord(UNITS, null, 'Anyone')).toBe('Anyone');
        render(<FacetMenu name="Who" anyLabel="Anyone" value={null} onChange={() => undefined} options={[{ value: 'me', label: 'Me' }]} />);
        expect(screen.getByRole('button', { name: 'Who Anyone' })).toBeInTheDocument();
    });
});

describe('FilterBar on a phone: Filters button, chips and the sheet', () => {
    it('the Filters button counts the facets set inside it, and opens the sheet', () => {
        render(<Harness initial={{ ...NONE, rank: 'Captain', duty: 'available' }} />);
        const btn = screen.getByRole('button', { name: 'Filters 1 set' });
        expect(btn).toHaveAttribute('aria-haspopup', 'dialog');
        const dialog = screen.getByRole('dialog', { hidden: true });
        expect(dialog).not.toHaveAttribute('open');
        fireEvent.click(btn);
        expect(dialog).toHaveAttribute('open');
        expect(dialog).toHaveAccessibleName('Filter personnel');
    });

    it('each set facet is a chip that removes it', () => {
        render(<Harness initial={{ ...NONE, rank: 'Captain', unit: 'Medical Wing' }} />);
        const chips = screen.getByRole('group', { name: 'Filters set' });
        expect(chips).toHaveClass('md:hidden');
        fireEvent.click(within(chips).getByRole('button', { name: 'Remove Unit Medical Wing' }));
        expect(state().unit).toBeNull();
        expect(state().rank).toBe('Captain');
        // The focus goes to the chip that took its place, never the page's top.
        expect(document.activeElement).toHaveAccessibleName('Remove Rank Captain');
        fireEvent.click(document.activeElement as HTMLElement);
        expect(state().rank).toBeNull();
    });

    it('nothing set: no chips at all', () => {
        render(<Harness />);
        expect(screen.queryByRole('group', { name: 'Filters set' })).toBeNull();
        expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument();
    });

    it('the sheet holds every facet as counted pills; a pick applies at once; it ends "Show N members" and Clear all', () => {
        const onClearAll = vi.fn();
        const onChange = vi.fn();
        const facets = [{ key: 'rank', name: 'Rank', value: null, anyCount: null, options: RANKS, onChange }];
        const { rerender } = render(<FilterSheet open onClose={() => undefined} title="Filter personnel" facets={facets} shown={6} noun="members" nounOne="member" onClearAll={onClearAll} anySet={false} />);
        const group = screen.getByRole('group', { name: 'Rank' });
        // Counts not read: no number on Any or on either rank.
        expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['Any', 'Captain', 'Lieutenant']);
        fireEvent.click(within(group).getByRole('button', { name: 'Lieutenant' }));
        expect(onChange).toHaveBeenCalledWith('Lieutenant');
        expect(screen.getByRole('button', { name: 'Show 6 members' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();

        rerender(<FilterSheet open onClose={() => undefined} title="Filter personnel" facets={facets} shown={1} noun="members" nounOne="member" onClearAll={onClearAll} anySet />);
        expect(screen.getByRole('button', { name: 'Show 1 member' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
        expect(onClearAll).toHaveBeenCalledTimes(1);
    });

    it('a facet of many choices shows eight and "N more", keeping the chosen one in view', () => {
        const many = Array.from({ length: 14 }, (_, i) => ({ value: `u${i}`, label: `Unit ${i}`, count: i }));
        render(<FilterSheet open onClose={() => undefined} title="Filter" facets={[{ key: 'unit', name: 'Unit', value: 'u12', options: many, onChange: () => undefined }]} shown={3} noun="members" anySet />);
        const group = screen.getByRole('group', { name: 'Unit' });
        // Any, eight, and the chosen twelfth.
        expect(within(group).getAllByRole('button')).toHaveLength(10);
        expect(within(group).getByRole('button', { name: 'Unit 12 12' })).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(screen.getByRole('button', { name: '5 more' }));
        expect(within(group).getAllByRole('button')).toHaveLength(15);
        expect(screen.queryByRole('button', { name: /more$/ })).toBeNull();
    });
});

describe('ActiveChips', () => {
    it('draws nothing with nothing set; Clear all follows the chips', () => {
        const { container, rerender } = render(<ActiveChips chips={[]} onRemove={() => undefined} onClearAll={() => undefined} />);
        expect(container.innerHTML).toBe('');
        const onClearAll = vi.fn();
        rerender(<ActiveChips chips={[{ key: 'm', name: 'Month', value: 'September 2026' }]} onRemove={() => undefined} onClearAll={onClearAll} />);
        const buttons = screen.getAllByRole('button');
        expect(buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual(['Remove Month September 2026', 'Clear all']);
        fireEvent.click(buttons[1]);
        expect(onClearAll).toHaveBeenCalled();
    });
});

function Bare({ initial = NONE }: { initial?: F }) {
    const [f, setF] = useState<F>(initial);
    return (
        <FilterBar
            label="Filter personnel"
            facets={[
                { key: 'unit', name: 'Unit', value: f.unit, options: UNITS, onChange: (v) => setF((s) => ({ ...s, unit: v as string | null })) },
                { key: 'rank', name: 'Rank', value: f.rank, options: RANKS, onChange: (v) => setF((s) => ({ ...s, rank: v as string | null })) },
            ]}
            count={{ shown: 38, total: 120, noun: 'members' }}
            viewLabel="Arrange"
            view={<button type="button">By unit</button>}
            onClearAll={() => setF(NONE)}
        />
    );
}

describe('the focus never drops to the page', () => {
    it('removing the last chip hands the focus to the Filters button', () => {
        render(<Harness initial={{ ...NONE, rank: 'Captain' }} />);
        fireEvent.click(screen.getByRole('button', { name: 'Remove Rank Captain' }));
        expect(state().rank).toBeNull();
        expect(screen.queryByRole('group', { name: 'Filters set' })).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filters' }));
    });

    it('from md with no search, Clear all puts the focus on the first facet menu (the Filters button is not drawn there)', () => {
        const proto = HTMLElement.prototype as HTMLElement & { checkVisibility?: () => boolean };
        const had = Object.prototype.hasOwnProperty.call(proto, 'checkVisibility');
        const before = proto.checkVisibility;
        // From md: the md:hidden Filters button is not drawn; the facet menus are.
        proto.checkVisibility = function (this: HTMLElement) { return !this.classList.contains('md:hidden'); };
        try {
            render(<Bare initial={{ ...NONE, unit: 'Medical Wing' }} />);
            const clear = screen.getAllByRole('button', { name: 'Clear all' }).find((b) => b.classList.contains('max-md:hidden')) as HTMLElement;
            fireEvent.click(clear);
            expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Unit Any' }));
        } finally {
            if (had) proto.checkVisibility = before;
            else Reflect.deleteProperty(proto, 'checkVisibility');
        }
    });

    it('under md with no search, Clear all puts the focus on the Filters button', () => {
        render(<Bare initial={{ ...NONE, unit: 'Medical Wing' }} />);
        fireEvent.click(screen.getAllByRole('button', { name: 'Clear all' })[0]);
        expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filters' }));
    });

    it('"N more" in the sheet puts the focus on the first choice it revealed, past one already in view', () => {
        const many = Array.from({ length: 14 }, (_, i) => ({ value: `u${i}`, label: `Unit ${i}`, count: null }));
        // The ninth choice is set, so it is already in view beside the first eight.
        render(<FilterSheet open onClose={() => undefined} title="Filter" facets={[{ key: 'unit', name: 'Unit', value: 'u8', options: many, onChange: () => undefined }]} shown={3} noun="members" anySet />);
        fireEvent.click(screen.getByRole('button', { name: '5 more' }));
        expect(document.activeElement).toHaveAccessibleName('Unit 9');
    });
});

describe('the view slot and the sheet are sized for a thumb', () => {
    it('the view control stands 44px under md and carries its caption from md', () => {
        const { container } = render(<Bare />);
        const slot = container.querySelector('[data-filter-view]') as HTMLElement;
        expect(slot).toBeInTheDocument();
        // The 44px rule lives in the kit stylesheet, so it holds whatever size the caller drew the control at.
        const css = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../styles/surfaces.css'), 'utf8').replace(/\s+/g, ' ');
        expect(css).toContain('@media (width < 48rem) { [data-filter-view] button { min-height: 2.75rem; } }');
        const caption = within(slot).getByText('Arrange');
        expect(caption).toHaveClass('max-md:hidden');
        expect(caption).toHaveAttribute('aria-hidden', 'true');
    });

    it('the sheet uses the phone sheet height, says more is below, and its Close is 44px on a phone', () => {
        render(<FilterSheet open onClose={() => undefined} title="Filter personnel" facets={[{ key: 'rank', name: 'Rank', value: null, options: RANKS, onChange: () => undefined }]} shown={6} noun="members" anySet={false} />);
        const close = screen.getByRole('button', { name: 'Close' });
        expect(close).toHaveClass('max-md:size-11');
        const body = screen.getByRole('group', { name: 'Rank' }).closest('.overflow-y-auto') as HTMLElement;
        expect(body).toHaveClass('max-sm:max-h-none');
        expect(body.querySelector('.sticky.bottom-0[aria-hidden="true"]')).not.toBeNull();
    });
});

describe('Nothing in the bar scrolls sideways', () => {
    it('the markup, every part and state, carries no sideways scroll box, no nowrap row and no fixed-width row', () => {
        const { container } = render(<Harness initial={{ ...NONE, rank: 'Captain', unit: 'Medical Wing', duty: 'available', q: 'a' }} />);
        fireEvent.click(screen.getByRole('button', { name: /^Filters/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Unit Medical Wing' }));
        const html = container.innerHTML + document.body.innerHTML;
        for (const bad of ['overflow-x-auto', 'overflow-x-scroll', 'overflow-auto', 'sf-pill-scroll', 'w-max', 'flex-nowrap', 'snap-x']) {
            expect(html, bad).not.toContain(bad);
        }
        // The quick row wraps.
        expect(screen.getAllByRole('group', { name: 'Filter by duty' })[0]).toHaveClass('flex-wrap');
    });
});

describe('FilterBar over a list drawing its last answer (refreshing)', () => {
    const line = (c: HTMLElement) => c.querySelector('[data-filter-count]');

    it('says Refreshing on the count\'s line, after the count, and takes it back', () => {
        const bar = (refreshing: boolean) => <FilterBar label="Filter hulls" count={{ shown: 6, total: 120, noun: 'hulls' }} refreshing={refreshing} />;
        const { container, rerender } = render(bar(true));
        expect(line(container)?.textContent).toBe('6 of 120 · Refreshing');
        expect(line(container)).toHaveAttribute('aria-live', 'polite');
        expect(container.querySelectorAll('[data-refreshing]')).toHaveLength(1);
        rerender(bar(false));
        expect(line(container)?.textContent).toBe('6 of 120');
    });

    it('with no count it is the line', () => {
        const { container, rerender } = render(<FilterBar label="Filter runs" refreshing />);
        expect(line(container)?.textContent).toBe('Refreshing');
        rerender(<FilterBar label="Filter runs" />);
        expect(line(container)).toBeNull();
    });
});

describe('the kit exports the parts', () => {
    it('FilterBar, FacetMenu, ActiveChips, FilterSheet, Pager and the two paging hooks come from the kit index', () => {
        for (const name of ['FilterBar', 'FacetMenu', 'ActiveChips', 'FilterSheet', 'Pager', 'CountedFilter', 'usePagedRows', 'usePageSize', 'useCursorPages'] as const) {
            expect(kit[name], name).toBeTypeOf('function');
        }
    });
});

describe('A facet that opens on a value of its own (the armoury\'s busiest place)', () => {
    const PLACES = [{ value: 1, label: 'Bay 1' }, { value: 2, label: 'Bay 2' }];
    function Harness() {
        const [place, setPlace] = useState<number | null>(1);
        const facets: BarFacet[] = [{ key: 'place', name: 'Place', anyLabel: 'Every place', value: place, defaultValue: 1, options: PLACES, onChange: (v) => setPlace(v === null ? null : Number(v)) }];
        return <FilterBar label="Filter" facets={facets} onClearAll={() => setPlace(1)} />;
    }

    it('rests at its opening value: no accent, no clear, no Clear all, no Filters badge; a pick sets it and its clear comes back', () => {
        const { container } = render(<Harness />);
        const facet = () => container.querySelector('[data-facet="place"]') as HTMLElement;
        expect(facet()).not.toHaveAttribute('data-set');
        expect(screen.queryByRole('button', { name: 'Clear Place' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
        expect(screen.queryByRole('button', { name: /Filters 1 set/ })).toBeNull();
        fireEvent.click(within(facet()).getByRole('button', { name: /Place/ }));
        fireEvent.click(screen.getByRole('menuitemradio', { name: /Bay 2/ }));
        expect(facet()).toHaveAttribute('data-set');
        fireEvent.click(screen.getByRole('button', { name: 'Clear Place' }));
        expect(facet()).not.toHaveAttribute('data-set');
        expect(within(facet()).getByRole('button', { name: /Place/ })).toHaveTextContent('Bay 1');
        // The unset choice is a choice of its own, and set.
        fireEvent.click(within(facet()).getByRole('button', { name: /Place/ }));
        fireEvent.click(screen.getByRole('menuitemradio', { name: /Every place/ }));
        expect(facet()).toHaveAttribute('data-set');
    });
});
