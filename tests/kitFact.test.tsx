import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import Fact from '../components/shared/ui/surface/Fact';
import { Fact as BarrelFact } from '../components/shared/ui';

// The kit's fact: one figure and its mono label, the layouts a record draws, no card of its own unless it asks for a tile's
// frame.
const classes = (el: Element | null) => (el as Element).className.split(/\s+/);
const figureOf = (container: HTMLElement) => container.querySelector('[data-fact-figure]') as HTMLElement;

describe('kit Fact', () => {
    it('stacks the label over the figure by default, the label a faint mono label, the figure in ink', () => {
        const { container } = render(<Fact label="When">12 Nov 18:00</Fact>);
        const label = screen.getByText('When');
        const figure = figureOf(container);
        expect(figure).toHaveTextContent('12 Nov 18:00');
        expect(label.compareDocumentPosition(figure) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(classes(label)).toEqual(expect.arrayContaining(['font-mono', 'uppercase', 'text-faint', 'text-[9.5px]']));
        expect(classes(figure)).toEqual(expect.arrayContaining(['text-ink', 'text-[13px]']));
        expect(classes(figure)).not.toContain('font-mono');
        expect(BarrelFact).toBe(Fact);
    });

    it('`stat` draws the figure over its label, in mono and tabular unless told otherwise', () => {
        const { container } = render(<Fact layout="stat" size="md" label="Completed" figure="14" data-testid="done" />);
        const figure = figureOf(container);
        const label = screen.getByText('Completed');
        expect(figure.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(classes(figure)).toEqual(expect.arrayContaining(['font-mono', 'tabular-nums', 'text-[19px]', 'font-bold']));
        expect(screen.getByTestId('done')).toHaveAttribute('data-fact', 'stat');
    });

    it('`row` puts the label at the left and the figure at the right, cut rather than wrapped', () => {
        const { container } = render(<Fact layout="row" mono tone="warn" label="Prior reports">3</Fact>);
        const row = container.querySelector('[data-fact="row"]') as HTMLElement;
        expect(classes(row)).toEqual(expect.arrayContaining(['flex', 'justify-between']));
        expect(classes(figureOf(container))).toEqual(expect.arrayContaining(['text-right', 'truncate', 'text-warn', 'font-mono']));
    });

    it('`term` makes the label the dt and the figure the dd, so a <dl> of facts stays a definition list', () => {
        render(<dl><Fact term label="Scope">Platform</Fact></dl>);
        expect(screen.getByText('Scope').tagName).toBe('DT');
        expect(screen.getByText('Platform').tagName).toBe('DD');
    });

    it('a tile\'s frame is drawn only when asked, and an ok or warn frame tints the label too', () => {
        const { container, rerender } = render(<Fact label="Net">Ops 1</Fact>);
        expect(classes(container.firstElementChild)).not.toContain('border');
        rerender(<Fact frame="quiet" label="Net">Ops 1</Fact>);
        expect(classes(container.firstElementChild)).toEqual(expect.arrayContaining(['border', 'border-line', 'rounded-[11px]']));
        expect(classes(screen.getByText('Net'))).toContain('text-faint');
        rerender(<Fact frame="warn" label="Shift ends">Lapsed</Fact>);
        expect(classes(container.firstElementChild)).toContain('border-warn/35');
        expect(classes(screen.getByText('Shift ends'))).toContain('text-warn');
    });

    it('draws one line under the figure when it has one', () => {
        render(<Fact size="lg" label="Held" sub="across 4 commodities">120</Fact>);
        expect(screen.getByText('across 4 commodities')).toBeInTheDocument();
    });
});
