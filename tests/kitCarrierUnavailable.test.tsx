import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import CarrierUnavailable from '../components/shared/ui/surface/CarrierUnavailable';
import { CarrierUnavailable as FromIndex } from '../components/shared/ui';
import KitPreview from '../components/shared/ui/surface/KitPreview';

// What it must do, whichever surface draws it.
//   - announce itself (role="status": one line per column or panel, not a cell per row);
//   - carry the registered "Unavailable" chip and the caller's sentence, and nothing else — there
//     is no value slot, so no count, zero or last-known figure can ride along;
//   - keep the chip whole and let the sentence wrap under it (a 360 px column);
//   - be the kit's, so no surface hand-builds one.

const SENTENCE = 'LiveKit may be down or having problems right now.';

describe('CarrierUnavailable', () => {
    it('is one announced line: the Unavailable chip and the sentence', () => {
        render(<CarrierUnavailable sentence={SENTENCE} data-testid="line" />);
        const line = screen.getByTestId('line');
        expect(screen.getByRole('status')).toBe(line);
        const chip = line.querySelector('[data-status]');
        expect(chip).toHaveAttribute('data-status', 'Unavailable');
        expect(chip).toHaveTextContent(/^Unavailable$/);
        expect(within(line).getByText(SENTENCE)).toBeInTheDocument();
        expect(line.textContent).toBe(`Unavailable${SENTENCE}`);
    });

    it('has no slot for a figure: nothing but the chip and the sentence is rendered', () => {
        const { container } = render(<CarrierUnavailable sentence="Couldn't reach MyRSI. Retrying." />);
        expect(container.querySelector('[data-slot="value"]')).toBeNull();
        expect(container.querySelector('[data-freshness]')).toBeNull();
        expect(container.textContent).not.toMatch(/\d/);
        const line = screen.getByRole('status');
        expect(line.children).toHaveLength(2);
    });

    it('the chip never shrinks and the sentence is its own element, so it wraps under the chip', () => {
        render(<CarrierUnavailable sentence={SENTENCE} />);
        const line = screen.getByRole('status');
        const [chip, sentence] = Array.from(line.children);
        expect(line).toHaveClass('flex-wrap', 'min-w-0');
        expect(chip).toHaveClass('shrink-0');
        expect(sentence).toHaveTextContent(SENTENCE);
        expect(sentence).toHaveClass('min-w-0');
    });

    it('takes a className and a test id without losing its own', () => {
        render(<CarrierUnavailable sentence={SENTENCE} className="mt-2" data-testid="x" />);
        const line = screen.getByTestId('x');
        expect(line).toHaveClass('mt-2', 'flex-wrap');
        expect(line).toHaveAttribute('role', 'status');
    });

    it('is the kit\'s: exported from the index and shown on /__kit 4', () => {
        expect(FromIndex).toBe(CarrierUnavailable);
        render(<KitPreview />);
        const demo = screen.getByTestId('kit-carrier-unavailable');
        expect(demo).toHaveAttribute('role', 'status');
        expect(demo.querySelector('[data-status="Unavailable"]')).not.toBeNull();
        expect(demo).toHaveTextContent(SENTENCE);
        const section = demo.closest('section');
        expect(section).not.toBeNull();
        expect((section as HTMLElement).textContent).toContain('Freshness');
        expect((section as HTMLElement).querySelectorAll('[data-freshness]')).toHaveLength(4);
    });
});
