import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, createEvent, screen } from '@testing-library/react';
import React, { useState } from 'react';
import Switch, { SwitchProps } from '../components/shared/ui/surface/Switch';

// The kit's Switch. Behaviour, not markup: the pointer path, the two keys, the aria
// state, the label association, disabled.
//
// jsdom synthesises no click from a keyboard event on a <button> (a browser fires one on
// Space keyup / Enter keydown), so the keyboard tests drive the component's own keydown
// path — which is also what a browser runs, because that handler preventDefaults the
// native activation. The label tests rely on jsdom's real <label> activation behaviour.

const LABEL = 'Push alerts';

/** The caller's half of the contract: state lives outside the switch. */
function Controlled({ initial = false, ...rest }: { initial?: boolean } & Partial<Omit<SwitchProps, 'checked' | 'onChange'>>) {
    const [on, setOn] = useState(initial);
    return <Switch label={LABEL} checked={on} onChange={setOn} {...rest} />;
}

describe('Switch — role and state', () => {
    it('is a role=switch named by the label, with aria-checked mirroring `checked`', () => {
        const { rerender } = render(<Switch label={LABEL} checked onChange={() => undefined} />);
        const sw = screen.getByRole('switch', { name: LABEL });
        expect(sw.tagName).toBe('BUTTON');
        expect(sw).toHaveAttribute('type', 'button');
        expect(sw).toHaveAttribute('aria-checked', 'true');

        rerender(<Switch label={LABEL} checked={false} onChange={() => undefined} />);
        expect(screen.getByRole('switch', { name: LABEL })).toHaveAttribute('aria-checked', 'false');
    });

    it('never toggles itself: the same `checked` renders the same state after a click', () => {
        const onChange = vi.fn();
        render(<Switch label={LABEL} checked={false} onChange={onChange} />);
        const sw = screen.getByRole('switch');
        fireEvent.click(sw);
        expect(onChange).toHaveBeenCalledWith(true);
        // Still off — the caller did not accept the change.
        expect(sw).toHaveAttribute('aria-checked', 'false');
    });

    it('the controlled loop flips the visible state', () => {
        render(<Controlled />);
        const sw = screen.getByRole('switch');
        expect(sw).toHaveAttribute('aria-checked', 'false');
        fireEvent.click(sw);
        expect(sw).toHaveAttribute('aria-checked', 'true');
        fireEvent.keyDown(sw, { key: ' ' });
        expect(sw).toHaveAttribute('aria-checked', 'false');
    });
});

describe('Switch — pointer and keyboard', () => {
    it('a click asks for the opposite value, each way', () => {
        const onChange = vi.fn();
        const { rerender } = render(<Switch label={LABEL} checked={false} onChange={onChange} />);
        fireEvent.click(screen.getByRole('switch'));
        expect(onChange).toHaveBeenLastCalledWith(true);

        rerender(<Switch label={LABEL} checked onChange={onChange} />);
        fireEvent.click(screen.getByRole('switch'));
        expect(onChange).toHaveBeenLastCalledWith(false);
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    it('Space and Enter toggle; other keys do not', () => {
        const onChange = vi.fn();
        render(<Switch label={LABEL} checked={false} onChange={onChange} />);
        const sw = screen.getByRole('switch');

        fireEvent.keyDown(sw, { key: ' ' });
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenLastCalledWith(true);

        fireEvent.keyDown(sw, { key: 'Enter' });
        expect(onChange).toHaveBeenCalledTimes(2);

        fireEvent.keyDown(sw, { key: 'ArrowRight' });
        fireEvent.keyDown(sw, { key: 'Tab' });
        fireEvent.keyDown(sw, { key: 'Escape' });
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    it('cancels the native key activation so a browser never toggles twice (and Space never scrolls)', () => {
        render(<Switch label={LABEL} checked={false} onChange={() => undefined} />);
        const sw = screen.getByRole('switch');
        const space = createEvent.keyDown(sw, { key: ' ' });
        fireEvent(sw, space);
        expect(space.defaultPrevented).toBe(true);
        const enter = createEvent.keyDown(sw, { key: 'Enter' });
        fireEvent(sw, enter);
        expect(enter.defaultPrevented).toBe(true);
        // An unrelated key is left alone.
        const tab = createEvent.keyDown(sw, { key: 'Tab' });
        fireEvent(sw, tab);
        expect(tab.defaultPrevented).toBe(false);
    });

    it('a held key (auto-repeat) does not flap the setting', () => {
        const onChange = vi.fn();
        render(<Switch label={LABEL} checked={false} onChange={onChange} />);
        const sw = screen.getByRole('switch');
        fireEvent.keyDown(sw, { key: ' ', repeat: true });
        fireEvent.keyDown(sw, { key: 'Enter', repeat: true });
        expect(onChange).not.toHaveBeenCalled();
    });

    it('is in the tab order and takes focus', () => {
        render(<Switch label={LABEL} checked={false} onChange={() => undefined} />);
        const sw = screen.getByRole('switch');
        expect(sw).not.toHaveAttribute('tabindex');
        sw.focus();
        expect(sw).toHaveFocus();
    });
});

describe('Switch — the row is the label', () => {
    it('the platform associates the row with the button (label.control, getByLabelText)', () => {
        render(<Switch label={LABEL} checked={false} onChange={() => undefined} id="push" />);
        const sw = screen.getByRole('switch');
        expect(sw).toHaveAttribute('id', 'push');
        const row = sw.closest('label');
        expect(row).not.toBeNull();
        expect(row).toHaveAttribute('for', 'push');
        expect((row as HTMLLabelElement).control).toBe(sw);
        expect(screen.getByLabelText(LABEL)).toBe(sw);
    });

    it('clicking the label text toggles, and clicking the button itself toggles exactly once', () => {
        const onChange = vi.fn();
        render(<Switch label={LABEL} checked={false} onChange={onChange} hint="Applies to cases you own." />);
        fireEvent.click(screen.getByText(LABEL));
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenLastCalledWith(true);

        fireEvent.click(screen.getByText('Applies to cases you own.'));
        expect(onChange).toHaveBeenCalledTimes(2);

        // The click bubbles through the <label>; the label must not re-dispatch it.
        fireEvent.click(screen.getByRole('switch'));
        expect(onChange).toHaveBeenCalledTimes(3);
    });

    it('generates an id when none is given, and the label still points at it', () => {
        render(<Switch label={LABEL} checked={false} onChange={() => undefined} />);
        const sw = screen.getByRole('switch');
        expect(sw.id).not.toBe('');
        expect(sw.closest('label')).toHaveAttribute('for', sw.id);
    });
});

describe('Switch — hint and consequence', () => {
    it('renders the consequence under the hint and both describe the switch', () => {
        render(
            <Switch
                label={LABEL}
                checked
                onChange={() => undefined}
                hint="Applies to cases you own."
                consequence="Alerts start with the next case that ages past 7 days."
            />,
        );
        const sw = screen.getByRole('switch', { name: LABEL });
        const hint = screen.getByText('Applies to cases you own.');
        const consequence = screen.getByText('Alerts start with the next case that ages past 7 days.');
        // Order: label, hint, consequence — the consequence is the last line of the row.
        expect(hint.compareDocumentPosition(consequence) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(sw).toHaveAccessibleName(LABEL);
        expect(sw).toHaveAccessibleDescription('Applies to cases you own. Alerts start with the next case that ages past 7 days.');
    });

    it('consequence alone is the whole description; neither → no aria-describedby', () => {
        const { rerender } = render(
            <Switch label={LABEL} checked onChange={() => undefined} consequence="Takes effect now." />,
        );
        expect(screen.getByRole('switch')).toHaveAccessibleDescription('Takes effect now.');

        rerender(<Switch label={LABEL} checked onChange={() => undefined} />);
        expect(screen.getByRole('switch')).not.toHaveAttribute('aria-describedby');
    });
});

describe('Switch — disabled', () => {
    it('blocks click, Space, Enter and the label path, and says so on the button', () => {
        const onChange = vi.fn();
        render(<Switch label={LABEL} checked={false} onChange={onChange} disabled hint="Needs Discord linked first." />);
        const sw = screen.getByRole('switch');
        expect(sw).toBeDisabled();
        expect(sw).toHaveAttribute('aria-disabled', 'true');

        fireEvent.click(sw);
        fireEvent.keyDown(sw, { key: ' ' });
        fireEvent.keyDown(sw, { key: 'Enter' });
        fireEvent.click(screen.getByText(LABEL));
        fireEvent.click(screen.getByText('Needs Discord linked first.'));
        expect(onChange).not.toHaveBeenCalled();
    });

    it('cannot take focus while disabled', () => {
        render(<Switch label={LABEL} checked={false} onChange={() => undefined} disabled />);
        const sw = screen.getByRole('switch');
        sw.focus();
        expect(sw).not.toHaveFocus();
    });

    it('enabled again, the same element responds', () => {
        const onChange = vi.fn();
        const { rerender } = render(<Switch label={LABEL} checked={false} onChange={onChange} disabled />);
        rerender(<Switch label={LABEL} checked={false} onChange={onChange} />);
        const sw = screen.getByRole('switch');
        expect(sw).not.toBeDisabled();
        expect(sw).not.toHaveAttribute('aria-disabled');
        fireEvent.click(sw);
        expect(onChange).toHaveBeenCalledWith(true);
    });
});

describe('Switch — root props', () => {
    it('className and the remaining attributes land on the row, not the button', () => {
        render(
            <Switch label={LABEL} checked={false} onChange={() => undefined} className="mt-2" data-testid="row" />,
        );
        const row = screen.getByTestId('row');
        expect(row.tagName).toBe('LABEL');
        expect(row).toHaveClass('mt-2');
        expect(screen.getByRole('switch')).not.toHaveClass('mt-2');
        expect(row).toContainElement(screen.getByRole('switch'));
    });
});

// The compact Setting's three props (Admin 1m). Left out, the row is the row it always was.
describe('Switch — the title layout, the aside and the outside description', () => {
    it('left out, nothing changes: the centred 44px row, the 13px label, no wrapper around it', () => {
        render(<Switch label={LABEL} hint="H." checked={false} onChange={() => undefined} data-testid="row" />);
        const row = screen.getByTestId('row');
        expect(row.className).toBe('flex items-center gap-3 min-h-11 cursor-pointer select-none');
        const label = screen.getByText(LABEL);
        expect(label.className).toBe('text-[13px] leading-[1.2] text-ink');
        expect(label.parentElement?.className).toBe('min-w-0 flex flex-col gap-[3px]');
        expect(screen.getByRole('switch')).not.toHaveClass('mt-0.5');
        expect(screen.getByRole('switch')).toHaveAccessibleDescription('H.');
    });

    it('title: the label is the row title on the track\'s line; the aside sits beside it, inert, and is not part of the name', () => {
        const onChange = vi.fn();
        render(<Switch layout="title" label={LABEL} aside={<span data-testid="chip">ON · IN USE</span>} hint="H." checked={false} onChange={onChange} data-testid="row" />);
        const row = screen.getByTestId('row');
        expect(row).toHaveClass('items-start', 'min-h-11', 'md:min-h-0');
        expect(row).not.toHaveClass('items-center');
        const label = screen.getByText(LABEL);
        expect(label).toHaveClass('font-semibold', 'text-[13.5px]');
        expect(label.parentElement).toContainElement(screen.getByTestId('chip'));
        // 1m's pitch: the title line is its text's own height, and the track hangs 2px under its top.
        expect(label.parentElement).not.toHaveClass('min-h-[22px]');
        expect(screen.getByRole('switch')).toHaveClass('mt-0.5');
        expect(screen.getByRole('switch')).toHaveAccessibleName(LABEL);
        // The aside is inside the label: a tap on it flips the switch, like any of the row.
        fireEvent.click(screen.getByTestId('chip'));
        expect(onChange).toHaveBeenCalledWith(true);
    });

    it('an aside on the default row joins the label\'s line, still outside the name', () => {
        render(<Switch label={LABEL} aside={<span data-testid="chip">X</span>} checked onChange={() => undefined} />);
        expect(screen.getByText(LABEL).parentElement).toContainElement(screen.getByTestId('chip'));
        expect(screen.getByRole('switch')).toHaveAccessibleName(LABEL);
    });

    it('describedBy adds lines outside the row after the hint and the consequence', () => {
        render(
            <>
                <Switch label={LABEL} hint="H." consequence="C." describedBy="outside" checked onChange={() => undefined} />
                <p id="outside">Out.</p>
            </>,
        );
        expect(screen.getByRole('switch')).toHaveAccessibleDescription('H. C. Out.');
    });
});
