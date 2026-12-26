import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, fireEvent, within, screen } from '@testing-library/react';
import React, { useState } from 'react';
import Segmented, { SegOption } from '../components/shared/ui/surface/Segmented';

// Segmented. A radio group, not tabs: these tests prove the radio contract (roving
// tabindex, arrows move AND select, Space / Enter select), the pointer path, and
// the 2–3 option bound at runtime.

const THREE: readonly [SegOption, SegOption, SegOption] = [
    { value: 'yours', label: 'Yours' },
    { value: 'unclaimed', label: 'Unclaimed' },
    { value: 'all', label: 'All' },
];

const TWO: readonly [SegOption, SegOption] = [
    { value: 'list', label: 'List', icon: <i className="fa-solid fa-list" /> },
    { value: 'map', label: 'Map', icon: <i className="fa-solid fa-map" /> },
];

/** Controlled host: the component owns no selection state, so the tests drive it as a caller would. */
function Host({ initial = 'yours', onChange, options = THREE }: {
    initial?: string;
    onChange?: (v: string) => void;
    options?: readonly [SegOption, SegOption] | readonly [SegOption, SegOption, SegOption];
}) {
    const [value, setValue] = useState(initial);
    return (
        <Segmented
            label="Queue view"
            options={options}
            value={value}
            onChange={(v) => { setValue(v); onChange?.(v); }}
        />
    );
}

const radios = () => within(screen.getByRole('radiogroup', { name: 'Queue view' })).getAllByRole('radio');
const checkedValues = () => radios().map((r) => r.getAttribute('aria-checked'));
const tabStops = () => radios().map((r) => r.getAttribute('tabindex'));

afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

describe('Segmented — roles', () => {
    it('is a named radiogroup of type="button" radios, never a tablist', () => {
        render(<Host />);
        const group = screen.getByRole('radiogroup', { name: 'Queue view' });
        expect(group).toBeInTheDocument();
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.queryByRole('tab')).toBeNull();

        const items = radios();
        expect(items).toHaveLength(3);
        for (const r of items) {
            expect(r.tagName).toBe('BUTTON');
            expect(r).toHaveAttribute('type', 'button');
        }
        expect(items.map((r) => r.textContent)).toEqual(['Yours', 'Unclaimed', 'All']);
    });

    it('marks exactly the current value aria-checked', () => {
        render(<Host initial="unclaimed" />);
        expect(checkedValues()).toEqual(['false', 'true', 'false']);
    });

    it('hides the icon from assistive tech; the label carries the name', () => {
        render(<Host options={TWO} initial="list" />);
        const [list] = radios();
        expect(list).toHaveAccessibleName('List');
        const glyph = list.querySelector('i');
        expect(glyph).not.toBeNull();
        expect(glyph?.closest('[aria-hidden="true"]')).not.toBeNull();
    });
});

describe('Segmented — roving tabindex', () => {
    it('puts only the checked segment in the tab order', () => {
        render(<Host initial="all" />);
        expect(tabStops()).toEqual(['-1', '-1', '0']);
    });

    it('moves the single tab stop with the selection', () => {
        render(<Host initial="yours" />);
        fireEvent.click(radios()[1]);
        expect(checkedValues()).toEqual(['false', 'true', 'false']);
        expect(tabStops()).toEqual(['-1', '0', '-1']);
    });

    it('keeps one tab stop (the first) and nothing checked when value matches no option', () => {
        render(<Host initial="gone" />);
        expect(checkedValues()).toEqual(['false', 'false', 'false']);
        expect(tabStops()).toEqual(['0', '-1', '-1']);
    });
});

describe('Segmented — keyboard', () => {
    it('ArrowRight moves selection and focus to the next segment', () => {
        const onChange = vi.fn();
        render(<Host initial="yours" onChange={onChange} />);
        const [first] = radios();
        first.focus();
        fireEvent.keyDown(first, { key: 'ArrowRight' });

        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith('unclaimed');
        expect(checkedValues()).toEqual(['false', 'true', 'false']);
        expect(document.activeElement).toBe(radios()[1]);
    });

    it('ArrowLeft wraps from the first segment to the last, ArrowRight from the last to the first', () => {
        const onChange = vi.fn();
        render(<Host initial="yours" onChange={onChange} />);
        fireEvent.keyDown(radios()[0], { key: 'ArrowLeft' });
        expect(onChange).toHaveBeenLastCalledWith('all');
        expect(checkedValues()).toEqual(['false', 'false', 'true']);
        expect(document.activeElement).toBe(radios()[2]);

        fireEvent.keyDown(radios()[2], { key: 'ArrowRight' });
        expect(onChange).toHaveBeenLastCalledWith('yours');
        expect(checkedValues()).toEqual(['true', 'false', 'false']);
        expect(document.activeElement).toBe(radios()[0]);
    });

    it('ArrowDown / ArrowUp behave as ArrowRight / ArrowLeft (the native radio contract)', () => {
        const onChange = vi.fn();
        render(<Host initial="unclaimed" onChange={onChange} />);
        fireEvent.keyDown(radios()[1], { key: 'ArrowDown' });
        expect(onChange).toHaveBeenLastCalledWith('all');
        fireEvent.keyDown(radios()[2], { key: 'ArrowUp' });
        expect(onChange).toHaveBeenLastCalledWith('unclaimed');
        expect(document.activeElement).toBe(radios()[1]);
    });

    it('Home and End jump to the first and last segment', () => {
        const onChange = vi.fn();
        render(<Host initial="unclaimed" onChange={onChange} />);
        fireEvent.keyDown(radios()[1], { key: 'End' });
        expect(onChange).toHaveBeenLastCalledWith('all');
        expect(document.activeElement).toBe(radios()[2]);

        fireEvent.keyDown(radios()[2], { key: 'Home' });
        expect(onChange).toHaveBeenLastCalledWith('yours');
        expect(document.activeElement).toBe(radios()[0]);
        expect(tabStops()).toEqual(['0', '-1', '-1']);
    });

    it('Space and Enter select the focused segment', () => {
        const onChange = vi.fn();
        render(<Host initial="yours" onChange={onChange} />);

        // A -1 tabindex keeps it out of the tab order but it is still focusable by script,
        // which is what a screen reader's virtual cursor does.
        radios()[2].focus();
        fireEvent.keyDown(radios()[2], { key: ' ' });
        expect(onChange).toHaveBeenLastCalledWith('all');
        expect(checkedValues()).toEqual(['false', 'false', 'true']);

        radios()[1].focus();
        fireEvent.keyDown(radios()[1], { key: 'Enter' });
        expect(onChange).toHaveBeenLastCalledWith('unclaimed');
        expect(checkedValues()).toEqual(['false', 'true', 'false']);
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    it('preventDefault()s the keys it handles and leaves the rest alone (Tab still tabs)', () => {
        render(<Host initial="yours" />);
        const [first] = radios();
        for (const key of ['ArrowRight', 'ArrowLeft', 'Home', 'End', ' ', 'Enter']) {
            const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
            radios()[0].dispatchEvent(e);
            expect(e.defaultPrevented, key).toBe(true);
        }
        const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        first.dispatchEvent(tab);
        expect(tab.defaultPrevented).toBe(false);
    });
});

describe('Segmented — pointer', () => {
    it('click selects and calls onChange with the option value', () => {
        const onChange = vi.fn();
        render(<Host initial="yours" onChange={onChange} />);
        fireEvent.click(radios()[2]);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith('all');
        expect(checkedValues()).toEqual(['false', 'false', 'true']);
    });

    it('clicking the already-checked segment still reports it (a radio never unchecks)', () => {
        const onChange = vi.fn();
        render(<Host initial="yours" onChange={onChange} />);
        fireEvent.click(radios()[0]);
        expect(onChange).toHaveBeenCalledWith('yours');
        expect(checkedValues()).toEqual(['true', 'false', 'false']);
    });
});

describe('Segmented — option bound', () => {
    // The tuple type refuses a fourth option at compile time; the cast below is the
    // runtime shape a JS caller or a data-built list would produce.
    const FOUR = [
        { value: 'a', label: 'A' },
        { value: 'b', label: 'B' },
        { value: 'c', label: 'C' },
        { value: 'd', label: 'D' },
    ] as unknown as readonly [SegOption, SegOption, SegOption];

    it('throws in dev when given more than three options', () => {
        vi.stubEnv('DEV', true);
        // React re-logs a render throw to console.error; the assertion is the throw itself.
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        expect(() => render(<Segmented label="Too many" options={FOUR} value="a" onChange={() => undefined} />))
            .toThrow(/2 or 3 options, got 4/);
    });

    it('clamps to three in prod instead of throwing', () => {
        vi.stubEnv('DEV', false);
        render(<Segmented label="Too many" options={FOUR} value="a" onChange={() => undefined} />);
        const items = within(screen.getByRole('radiogroup', { name: 'Too many' })).getAllByRole('radio');
        expect(items.map((r) => r.textContent)).toEqual(['A', 'B', 'C']);
    });

    it('accepts exactly two', () => {
        render(<Host options={TWO} initial="map" />);
        expect(radios()).toHaveLength(2);
        expect(checkedValues()).toEqual(['false', 'true']);
    });
});

describe('Segmented — root props', () => {
    it('spreads native attributes onto the radiogroup and appends className last', () => {
        render(
            <Segmented
                label="Queue view"
                options={TWO}
                value="list"
                onChange={() => undefined}
                className="ml-auto"
                data-testid="seg"
            />,
        );
        const group = screen.getByTestId('seg');
        expect(group).toHaveAttribute('role', 'radiogroup');
        expect(group).toHaveAttribute('aria-label', 'Queue view');
        expect(group.className.endsWith('ml-auto')).toBe(true);
    });
});
