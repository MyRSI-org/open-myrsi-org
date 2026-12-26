import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, act } from '@testing-library/react';
import React from 'react';
import Field from '../components/shared/ui/surface/Field';

// =============================================================================
// LocationInput — the platform-location search box, on the kit
// =============================================================================
// Rendered real, with the tenant RPC mocked. What is pinned:
//   - the input is the kit's Field recipe (bg-well / border-line / text-ink) with the canvas's
//     accent location-dot before the value, and no v15 hue anywhere in it;
//   - its accessible name is the enclosing Field's label (the id is adopted), or an aria-label
//     a caller passes — never the placeholder alone;
//   - the search: nothing under two characters, then one debounced `system:search_locations`
//     call with the query and the cap; "Searching…" while it is out; the results as a listbox
//     of options, deduped, the path preferred over the bare name;
//   - the keyboard: ArrowDown / ArrowUp walk the highlight (wrapping) through
//     aria-activedescendant, Enter takes the highlighted one (and only then is Enter kept from
//     the form), Escape closes the list (and is kept from the dialog around it), Tab leaves;
//   - a pointer pick fills the value, closes the list and leaves the caret in the input;
//   - a pick does not fire a second search; a mousedown outside closes the list.

const h = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../services/apiService', () => ({
    default: { rpc: (...args: unknown[]) => h.rpc(...args) },
}));

const LocationInput = (await import('../components/ui/LocationInput')).default;

const row = (path: string | null, name: string, id = 1) => ({ id, name, path });
const DEBOUNCE = 300;

const Harness: React.FC<{ onChange?: (v: string) => void; label?: string; ariaLabel?: string }> = ({ onChange, label = 'Where are you?', ariaLabel }) => {
    const [value, setValue] = React.useState('');
    const change = (v: string) => { setValue(v); onChange?.(v); };
    return ariaLabel
        ? <LocationInput value={value} onChange={change} aria-label={ariaLabel} />
        : <Field label={label}><LocationInput value={value} onChange={change} /></Field>;
};

const box = () => screen.getByRole('combobox') as HTMLInputElement;
const options = () => within(screen.getByRole('listbox')).getAllByRole('option');
const type = (text: string) => fireEvent.change(box(), { target: { value: text } });

/** Let the debounce fire (and whatever the RPC then resolves) inside one act. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(DEBOUNCE); });

/** Type a query and let the debounce and the RPC settle. */
async function search(text: string) {
    type(text);
    await settle();
    expect(screen.queryByRole('listbox')).not.toBeNull();
}

/**
 * A v15 hue in a class string: slate / sky / amber as a colour family (the character before is a
 * separator or a dash — `-translate-y` carries "slate-" inside a word and is not one), or the
 * white text / border pair.
 */
const V15_HUE = /(?<![a-z])(?:slate|sky|amber)-|text-white|border-white/;

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.clearAllMocks();
    h.rpc.mockResolvedValue({ success: true, data: [
        row('Stanton > Crusader > Daymar', 'Daymar', 1),
        row('Stanton > Crusader > Daymar > Shubin SCD-1', 'Shubin SCD-1', 2),
        row('Stanton > Crusader > Daymar', 'Daymar (dupe)', 3),
        row(null, 'Daymar Outpost', 4),
    ] });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('the kit chrome', () => {
    it('is the Field recipe with the accent location-dot, and carries no v15 hue', () => {
        const { container } = render(<Harness />);
        const input = box();
        expect(input).toHaveClass('bg-well', 'border-line', 'text-ink', 'pl-9');
        const glyph = container.querySelector('i.fa-location-dot');
        expect(glyph).not.toBeNull();
        expect(glyph).toHaveClass('text-accent');
        expect(glyph).toHaveAttribute('aria-hidden', 'true');
        expect(container.innerHTML).not.toMatch(V15_HUE);
    });

    it('the list is a panel of option rows on the tokens', async () => {
        const { container } = render(<Harness />);
        await search('Da');
        expect(container.innerHTML).not.toMatch(V15_HUE);
        const list = screen.getByRole('listbox');
        expect(list.parentElement).toHaveClass('bg-panel', 'border-line');
        for (const o of options()) expect(o).toHaveClass('text-mute');
    });
});

describe('the accessible name', () => {
    it('is the Field\'s label: the label points at the input and the input is the combobox', () => {
        render(<Harness />);
        const input = screen.getByLabelText('Where are you?');
        expect(input).toBe(box());
        expect(screen.getByText('Where are you?')).toHaveAttribute('for', input.id);
        expect(input).toHaveAttribute('aria-autocomplete', 'list');
        expect(input).toHaveAttribute('aria-expanded', 'false');
        expect(input).toBeRequired();
    });

    it('is an aria-label when no Field labels it', () => {
        render(<Harness ariaLabel="Location" />);
        expect(screen.getByRole('combobox', { name: 'Location' })).toBe(box());
    });
});

describe('the search', () => {
    it('does nothing under two characters, then one debounced RPC with the query and the cap', async () => {
        const onChange = vi.fn();
        render(<Harness onChange={onChange} />);
        type('D');
        await settle();
        expect(h.rpc).not.toHaveBeenCalled();
        expect(onChange).toHaveBeenCalledWith('D');
        expect(screen.queryByRole('listbox')).toBeNull();

        type('Da');
        expect(h.rpc).not.toHaveBeenCalled();
        await settle();
        expect(h.rpc).toHaveBeenCalledTimes(1);
        expect(h.rpc).toHaveBeenCalledWith('system:search_locations', { query: 'Da', limit: 10 });
        expect(onChange).toHaveBeenLastCalledWith('Da');
    });

    it('says "Searching…" while the RPC is out, then lists the results as options — deduped, path over name', async () => {
        let resolve: (v: unknown) => void = () => {};
        h.rpc.mockImplementation(() => new Promise((r) => { resolve = r; }));
        render(<Harness />);
        type('Da');
        await settle();
        expect(screen.getByRole('status')).toHaveTextContent('Searching…');
        expect(box()).toHaveAttribute('aria-expanded', 'true');
        expect(screen.queryByRole('listbox')).toBeNull();

        await act(async () => {
            resolve({ success: true, data: [
                row('Stanton > Crusader > Daymar', 'Daymar', 1),
                row('Stanton > Crusader > Daymar', 'Daymar again', 2),
                row(null, 'Daymar Outpost', 3),
            ] });
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.queryByRole('listbox')).not.toBeNull();
        expect(screen.queryByRole('status')).toBeNull();
        expect(options().map((o) => o.textContent)).toEqual(['Stanton > Crusader > Daymar', 'Daymar Outpost']);
        expect(box()).toHaveAttribute('aria-controls', screen.getByRole('listbox').id);
        // Nothing is highlighted until the keyboard moves onto one.
        expect(box()).not.toHaveAttribute('aria-activedescendant');
        for (const o of options()) expect(o).toHaveAttribute('aria-selected', 'false');
    });

    it('a mousedown outside closes the list', async () => {
        render(<Harness />);
        await search('Da');
        fireEvent.mouseDown(document.body);
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(box()).toHaveAttribute('aria-expanded', 'false');
    });
});

describe('the keyboard', () => {
    it('ArrowDown / ArrowUp walk the highlight with wrap, through aria-activedescendant', async () => {
        render(<Harness />);
        await search('Da');
        const [first, second, third] = options();
        expect(options()).toHaveLength(3);

        fireEvent.keyDown(box(), { key: 'ArrowDown' });
        expect(box()).toHaveAttribute('aria-activedescendant', first.id);
        expect(first).toHaveAttribute('aria-selected', 'true');
        fireEvent.keyDown(box(), { key: 'ArrowDown' });
        expect(box()).toHaveAttribute('aria-activedescendant', second.id);
        fireEvent.keyDown(box(), { key: 'ArrowDown' });
        expect(box()).toHaveAttribute('aria-activedescendant', third.id);
        // Off the end wraps to the top; off the top wraps to the end.
        fireEvent.keyDown(box(), { key: 'ArrowDown' });
        expect(box()).toHaveAttribute('aria-activedescendant', first.id);
        fireEvent.keyDown(box(), { key: 'ArrowUp' });
        expect(box()).toHaveAttribute('aria-activedescendant', third.id);
        expect(options().filter((o) => o.getAttribute('aria-selected') === 'true')).toHaveLength(1);
        // Focus never leaves the input: the options are not tab stops.
        for (const o of options()) expect(o).toHaveAttribute('tabindex', '-1');
    });

    it('Enter takes the highlighted suggestion and is kept from the form; with none highlighted it is the form\'s', async () => {
        const onChange = vi.fn();
        render(<Harness onChange={onChange} />);
        await search('Da');
        // No highlight: Enter is not ours.
        expect(fireEvent.keyDown(box(), { key: 'Enter' })).toBe(true);
        expect(screen.queryByRole('listbox')).not.toBeNull();

        fireEvent.keyDown(box(), { key: 'ArrowDown' });
        fireEvent.keyDown(box(), { key: 'ArrowDown' });
        expect(fireEvent.keyDown(box(), { key: 'Enter' })).toBe(false);
        expect(onChange).toHaveBeenLastCalledWith('Stanton > Crusader > Daymar > Shubin SCD-1');
        expect(box().value).toBe('Stanton > Crusader > Daymar > Shubin SCD-1');
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(box()).toHaveAttribute('aria-expanded', 'false');
        expect(box()).not.toHaveAttribute('aria-activedescendant');

        // The pick is not a new query: no second search fires for the value it set.
        await settle();
        expect(h.rpc).toHaveBeenCalledTimes(1);
    });

    it('Escape closes the list and is kept from the dialog around it; with the list closed it passes through', async () => {
        render(<Harness />);
        await search('Da');
        expect(fireEvent.keyDown(box(), { key: 'Escape' })).toBe(false);
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(box().value).toBe('Da');
        expect(fireEvent.keyDown(box(), { key: 'Escape' })).toBe(true);
    });

    it('Tab leaves: the list closes and the key is not taken', async () => {
        render(<Harness />);
        await search('Da');
        expect(fireEvent.keyDown(box(), { key: 'Tab' })).toBe(true);
        expect(screen.queryByRole('listbox')).toBeNull();
    });

    it('ArrowDown reopens a closed list with the first suggestion highlighted', async () => {
        render(<Harness />);
        await search('Da');
        fireEvent.keyDown(box(), { key: 'Escape' });
        expect(screen.queryByRole('listbox')).toBeNull();
        fireEvent.keyDown(box(), { key: 'ArrowDown' });
        expect(screen.queryByRole('listbox')).not.toBeNull();
        expect(box()).toHaveAttribute('aria-activedescendant', options()[0].id);
    });
});

describe('the pointer', () => {
    it('a click on an option fills the value, closes the list and leaves the caret in the input', async () => {
        const onChange = vi.fn();
        render(<Harness onChange={onChange} />);
        await search('Da');
        box().focus();
        const [first] = options();
        // The press does not steal the caret.
        expect(fireEvent.mouseDown(first)).toBe(false);
        fireEvent.click(first);
        expect(onChange).toHaveBeenLastCalledWith('Stanton > Crusader > Daymar');
        expect(box().value).toBe('Stanton > Crusader > Daymar');
        expect(screen.queryByRole('listbox')).toBeNull();
        expect(document.activeElement).toBe(box());
    });
});
