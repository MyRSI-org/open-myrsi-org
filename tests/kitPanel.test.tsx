import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import React from 'react';
import Panel, { type PanelTone } from '../components/shared/ui/surface/Panel';

/**
 * The kit's card. The three slots (header / body / footer) with their hairline dividers, the
 * body paddings, and the five skins — proved against the classes the DOM carries, since a skin
 * IS its border + fill pair. `outline`, the accent on the frame only over a plain body, for
 * the storefront's form (canvas 4a draws the card `border accentBorder; background panel` with
 * only its header band tinted), beside `accent`, which tints the whole card for the one rating
 * ask.
 */

const root = (label: string) => screen.getByRole('region', { name: label });

describe('Panel — the slots', () => {
    it('renders header, body and footer in order with a hairline under the header and over the footer', () => {
        render(
            <Panel as="section" aria-label="Card" header={<span>Head</span>} footer={<button type="button">Save</button>}>
                <p>Body</p>
            </Panel>,
        );
        const card = root('Card');
        expect(card.tagName).toBe('SECTION');
        expect(card).toHaveClass('border', 'rounded-card', 'overflow-hidden');
        const [head, body, foot] = Array.from(card.children);
        expect(head).toHaveTextContent('Head');
        expect(head).toHaveClass('border-b', 'border-line-2');
        expect(body).toHaveTextContent('Body');
        expect(foot).toHaveClass('border-t', 'border-line-2', 'flex-wrap');
        expect(within(foot as HTMLElement).getByRole('button', { name: 'Save' })).toBeInTheDocument();
    });

    it('draws no header or footer row when the slot is not given, and the body wears the padding asked for', () => {
        const { rerender } = render(<Panel as="section" aria-label="Card"><p>Body</p></Panel>);
        let card = root('Card');
        expect(card.children).toHaveLength(1);
        expect(card.firstElementChild).toHaveClass('px-6', 'py-5');
        rerender(<Panel as="section" aria-label="Card" padding="none"><p>Body</p></Panel>);
        card = root('Card');
        expect(card.firstElementChild?.className).toBe('');
        rerender(<Panel as="section" aria-label="Card" padding="sm"><p>Body</p></Panel>);
        expect(root('Card').firstElementChild).toHaveClass('px-[18px]', 'py-4');
    });

    it('the accent wash sits on the header alone, whatever the tone', () => {
        render(<Panel as="section" aria-label="Card" tone="outline" wash="accent" header={<span>Head</span>}><p>Body</p></Panel>);
        const card = root('Card');
        expect(card.firstElementChild).toHaveClass('from-accent-soft');
        expect(card).not.toHaveClass('from-accent-soft');
    });
});

describe('Panel — the skins (border + fill pairs)', () => {
    const SKINS: ReadonlyArray<[PanelTone, string, string]> = [
        ['default', 'border-line', 'bg-panel'],
        ['danger', 'border-risk/30', 'bg-risk/5'],
        ['ghost', 'border-line-2', 'bg-chrome'],
        ['accent', 'border-accent-line', 'bg-accent-soft'],
        ['outline', 'border-accent-line', 'bg-panel'],
    ];

    it.each(SKINS)('%s wears %s + %s', (tone, border, fill) => {
        render(<Panel as="section" aria-label="Card" tone={tone}><p>Body</p></Panel>);
        expect(root('Card')).toHaveClass(border, fill);
    });

    it('default is the skin when no tone is given', () => {
        render(<Panel as="section" aria-label="Card"><p>Body</p></Panel>);
        expect(root('Card')).toHaveClass('border-line', 'bg-panel');
        expect(root('Card')).not.toHaveClass('border-accent-line');
    });

    // The two accent skins differ in exactly one thing — whether the body is tinted. `outline`
    // is the accent on the frame only (the storefront's form, whose own header band carries
    // the tint); `accent` tints the body too (the rating ask, tinted whole on the canvas).
    it('outline is the accent frame over a PLAIN body — never the tint accent paints', () => {
        const { rerender } = render(<Panel as="section" aria-label="Card" tone="outline"><p>Body</p></Panel>);
        let card = root('Card');
        expect(card).toHaveClass('border-accent-line', 'bg-panel');
        expect(card).not.toHaveClass('bg-accent-soft');
        expect(card).not.toHaveClass('border-line');
        rerender(<Panel as="section" aria-label="Card" tone="accent"><p>Body</p></Panel>);
        card = root('Card');
        expect(card).toHaveClass('border-accent-line', 'bg-accent-soft');
        expect(card).not.toHaveClass('bg-panel');
    });

    it('the caller\'s className is appended after the skin', () => {
        render(<Panel as="section" aria-label="Card" tone="outline" className="mt-4"><p>Body</p></Panel>);
        const classes = root('Card').className.split(' ');
        expect(classes.indexOf('mt-4')).toBeGreaterThan(classes.indexOf('bg-panel'));
    });
});

// The row-list preset and the clip opt-out.
describe('Panel — rows and clip', () => {
    it('padding="rows" pads nothing and rules the inner hairline between the rows', () => {
        render(
            <Panel as="section" aria-label="Card" padding="rows">
                <div>One</div>
                <div>Two</div>
            </Panel>,
        );
        const body = root('Card').firstElementChild as HTMLElement;
        expect(body.className.split(' ').sort()).toEqual(['divide-line-2', 'divide-y']);
        expect(body.children).toHaveLength(2);
    });

    it('clips by default; clip={false} lets a menu inside leave the card, and the corner stays', () => {
        const { rerender } = render(<Panel as="section" aria-label="Card"><p>Body</p></Panel>);
        expect(root('Card')).toHaveClass('overflow-hidden');
        rerender(<Panel as="section" aria-label="Card" clip={false}><p>Body</p></Panel>);
        expect(root('Card')).not.toHaveClass('overflow-hidden');
        expect(root('Card')).toHaveClass('rounded-card', 'border');
    });
});
