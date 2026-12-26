import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/react';
import React, { useState } from 'react';
import Slider from '../components/shared/ui/surface/Slider';

// The kit's Slider. The range is native, so arrows / Home / End / PageUp are the
// platform's contract, not ours; `fireEvent.change` on the range stands in for every one
// of those paths and for a drag alike. What is ours — the value readout, aria-valuetext,
// the paired number box, clamping and snapping, disabled — is what is tested here.

type HarnessProps = Partial<Omit<React.ComponentProps<typeof Slider>, 'value' | 'onChange'>> & {
    initial?: number;
    onChange?: (v: number) => void;
};

/** A controlled owner, as every caller is: the slider never holds the value itself. */
function Harness({ initial = 14, onChange, ...rest }: HarnessProps) {
    const [value, setValue] = useState(initial);
    return (
        <Slider
            label="Stale after"
            min={0}
            max={100}
            step={1}
            unit="days"
            value={value}
            onChange={(v) => { setValue(v); onChange?.(v); }}
            {...rest}
        />
    );
}

describe('Slider — the range', () => {
    it('is a labelled native range carrying min, max, step and the value', () => {
        render(<Harness />);
        const range = screen.getByLabelText('Stale after');
        expect(range).toBeInstanceOf(HTMLInputElement);
        expect(range).toHaveAttribute('type', 'range');
        expect(range).toBe(screen.getByRole('slider'));
        expect(range).toHaveAttribute('min', '0');
        expect(range).toHaveAttribute('max', '100');
        expect(range).toHaveAttribute('step', '1');
        expect((range as HTMLInputElement).value).toBe('14');
    });

    it('shows the value as text with the unit and mirrors it in aria-valuetext', () => {
        render(<Harness />);
        expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '14 days')).toBeInTheDocument();
        expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '14 days');
    });

    it('drops the unit from aria-valuetext when there is none', () => {
        render(<Harness unit={undefined} />);
        expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '14');
    });

    it('a keyboard or pointer move on the range calls onChange with a number and updates the readout', () => {
        const onChange = vi.fn();
        render(<Harness onChange={onChange} />);
        const range = screen.getByRole('slider');

        fireEvent.change(range, { target: { value: '30' } });

        expect(onChange).toHaveBeenCalledTimes(1);
        expect(onChange).toHaveBeenCalledWith(30);
        expect((range as HTMLInputElement).value).toBe('30');
        expect(range).toHaveAttribute('aria-valuetext', '30 days');
        expect(screen.getByText((_, el) => el?.tagName === 'SPAN' && el.textContent === '30 days')).toBeInTheDocument();
    });

    it('prints min and max at the ends for sighted users only (the range already exposes them)', () => {
        const { container } = render(<Harness />);
        const ends = container.querySelector('[aria-hidden="true"]');
        expect(ends).not.toBeNull();
        expect(ends).toHaveTextContent('0');
        expect(ends).toHaveTextContent('100');
    });

    it('renders no number box unless precise', () => {
        render(<Harness />);
        expect(screen.queryByRole('spinbutton')).toBeNull();
    });

    it('spreads rest attributes onto the root and appends className last', () => {
        const { container } = render(<Harness className="mt-4" data-testid="slider-root" />);
        const root = screen.getByTestId('slider-root');
        expect(root).toBe(container.firstElementChild);
        expect(root.className.endsWith('mt-4')).toBe(true);
        expect(root).toContainElement(screen.getByRole('slider'));
    });
});

describe('Slider — precise', () => {
    it('pairs a number box with the same min, max, step and value, named after the label', () => {
        render(<Harness precise />);
        const box = screen.getByRole('spinbutton', { name: 'Stale after, exact value' });
        expect(box).toHaveAttribute('type', 'number');
        expect(box).toHaveAttribute('inputmode', 'numeric');
        expect(box).toHaveAttribute('min', '0');
        expect(box).toHaveAttribute('max', '100');
        expect(box).toHaveAttribute('step', '1');
        expect((box as HTMLInputElement).value).toBe('14');
    });

    it('typing in the box moves the range', () => {
        const onChange = vi.fn();
        render(<Harness precise onChange={onChange} />);
        const box = screen.getByRole('spinbutton');

        fireEvent.change(box, { target: { value: '42' } });

        expect(onChange).toHaveBeenCalledWith(42);
        expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('42');
        expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', '42 days');
    });

    it('moving the range updates the box, even mid-edit', () => {
        render(<Harness precise />);
        const box = screen.getByRole('spinbutton') as HTMLInputElement;
        const range = screen.getByRole('slider');

        fireEvent.change(range, { target: { value: '61' } });
        expect(box.value).toBe('61');

        // A half-typed entry is superseded by a range move.
        fireEvent.change(box, { target: { value: '7' } });
        expect(box.value).toBe('7');
        fireEvent.change(range, { target: { value: '80' } });
        expect(box.value).toBe('80');
    });

    it('clamps a typed value above max to max, and corrects the box on blur', () => {
        const onChange = vi.fn();
        render(<Harness precise onChange={onChange} />);
        const box = screen.getByRole('spinbutton') as HTMLInputElement;

        fireEvent.change(box, { target: { value: '150' } });
        expect(onChange).toHaveBeenLastCalledWith(100);
        expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('100');
        // The keystrokes stay on screen until the user is done…
        expect(box.value).toBe('150');
        // …then the box shows what the range actually took.
        fireEvent.blur(box);
        expect(box.value).toBe('100');
    });

    it('clamps a typed value below min to min, and Enter corrects the box in place', () => {
        const onChange = vi.fn();
        render(<Harness precise initial={40} onChange={onChange} />);
        const box = screen.getByRole('spinbutton') as HTMLInputElement;

        fireEvent.change(box, { target: { value: '-5' } });
        expect(onChange).toHaveBeenLastCalledWith(0);
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(box.value).toBe('0');
    });

    it('snaps a typed value to the step grid, without float residue on a decimal step', () => {
        const onChange = vi.fn();
        render(<Harness precise initial={0.5} min={0} max={1} step={0.05} unit={undefined} onChange={onChange} />);
        const box = screen.getByRole('spinbutton') as HTMLInputElement;
        expect(box).toHaveAttribute('inputmode', 'decimal');

        fireEvent.change(box, { target: { value: '0.33' } });
        expect(onChange).toHaveBeenLastCalledWith(0.35);
        fireEvent.blur(box);
        expect(box.value).toBe('0.35');
    });

    it('a partial or empty entry does not commit anything', () => {
        const onChange = vi.fn();
        render(<Harness precise onChange={onChange} />);
        const box = screen.getByRole('spinbutton') as HTMLInputElement;

        fireEvent.change(box, { target: { value: '' } });
        expect(onChange).not.toHaveBeenCalled();
        expect((screen.getByRole('slider') as HTMLInputElement).value).toBe('14');
        expect(box.value).toBe('');

        fireEvent.blur(box);
        expect(box.value).toBe('14');
    });

    it('does not re-emit the value the caller already holds', () => {
        const onChange = vi.fn();
        render(<Harness precise onChange={onChange} />);
        fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '14' } });
        expect(onChange).not.toHaveBeenCalled();
    });
});

describe('Slider — disabled', () => {
    it('disables both inputs and ignores changes on each', () => {
        const onChange = vi.fn();
        render(<Harness precise disabled onChange={onChange} />);
        const range = screen.getByRole('slider');
        const box = screen.getByRole('spinbutton');
        expect(range).toBeDisabled();
        expect(box).toBeDisabled();

        fireEvent.change(range, { target: { value: '30' } });
        fireEvent.change(box, { target: { value: '30' } });
        expect(onChange).not.toHaveBeenCalled();
        expect(range).toHaveAttribute('aria-valuetext', '14 days');
    });
});
