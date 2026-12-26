import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import SectionHead from '../components/shared/ui/surface/SectionHead';
import { SectionHead as BarrelSectionHead } from '../components/shared/ui';

// The kit's section head: one mono head in the accent at one size, weight and tracking, the caller picking the outline level
// and the slots, never the type.
const classes = (el: Element) => el.className.split(/\s+/);

describe('kit SectionHead', () => {
    it('is an h2 in the accent at the kit type by default, the id on the heading; the barrel hands out the same part', () => {
        render(<SectionHead id="recent-head" title="Recent entries" />);
        const h = screen.getByRole('heading', { level: 2, name: 'Recent entries' });
        expect(h.id).toBe('recent-head');
        expect(classes(h)).toEqual(expect.arrayContaining(['text-accent', 'font-mono', 'uppercase', 'font-semibold', 'text-[9.5px]', 'tracking-[0.16em]']));
        expect(BarrelSectionHead).toBe(SectionHead);
    });

    it('takes its outline level from `as`, and `div` heads nothing', () => {
        const { rerender } = render(<SectionHead as="h3" title="What it carries" />);
        expect(screen.getByRole('heading', { level: 3, name: 'What it carries' })).toBeInTheDocument();
        rerender(<SectionHead as="div" title="Step 2 of 4" />);
        expect(screen.queryByRole('heading')).toBeNull();
        expect(classes(screen.getByText('Step 2 of 4'))).toContain('text-accent');
    });

    it('`sm` is the card bar\'s size and still the one weight and tracking', () => {
        render(<SectionHead size="sm" title="About" />);
        const h = screen.getByRole('heading', { name: 'About' });
        expect(classes(h)).toEqual(expect.arrayContaining(['text-[10px]', 'font-semibold', 'tracking-[0.16em]', 'text-accent']));
        expect(classes(h).filter((c) => /^font-(?:medium|semibold|bold|normal)$/.test(c))).toEqual(['font-semibold']);
    });

    it('draws the rule only when asked, hidden from a screen reader, between the head and the right-hand slot', () => {
        const { container, rerender } = render(<SectionHead title="Berths" right={<span>4 things</span>} />);
        expect(container.querySelector('[data-section-rule]')).toBeNull();
        rerender(<SectionHead rule title="Berths" right={<span>4 things</span>} />);
        const rule = container.querySelector('[data-section-rule]');
        expect(rule).not.toBeNull();
        expect(rule?.getAttribute('aria-hidden')).toBe('true');
        const head = screen.getByRole('heading', { name: 'Berths' });
        // head, rule, right: in that order in the row
        expect(head.compareDocumentPosition(rule as Element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect((rule as Element).compareDocumentPosition(screen.getByText('4 things')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('says a count after the title in British grouping', () => {
        render(<SectionHead as="h3" title="Certificates" count={1204} />);
        expect(screen.getByRole('heading', { level: 3, name: 'Certificates · 1,204' })).toBeInTheDocument();
    });

    it('leaves no empty box for a slot handed `false` (a `cond && <X/>` caller)', () => {
        const { container } = render(<SectionHead title="Services" right={false} chip={null} />);
        const row = container.querySelector('[data-section-head]') as HTMLElement;
        // the head alone: no right-hand box
        expect(row.children).toHaveLength(1);
    });

    it('with a sans heading, the mono head is the eyebrow (no heading) and the sans title is the heading, with the id and the lede', () => {
        render(<SectionHead size="sm" id="seo" title="Search & social" heading="SEO metadata" lede="How the platform appears in search." />);
        const h = screen.getByRole('heading', { level: 2 });
        expect(h).toHaveTextContent('SEO metadata');
        expect(h.id).toBe('seo');
        expect(classes(h)).toContain('text-ink');
        expect(screen.queryByRole('heading', { name: 'Search & social' })).toBeNull();
        expect(classes(screen.getByText('Search & social'))).toContain('text-accent');
        expect(screen.getByText('How the platform appears in search.')).toBeInTheDocument();
    });

    it('wears a glyph in the accent before the head, hidden from a screen reader', () => {
        const { container } = render(<SectionHead icon="fa-link" title="Elsewhere" />);
        const glyph = container.querySelector('i.fa-link');
        expect(glyph?.getAttribute('aria-hidden')).toBe('true');
        expect(classes(glyph as Element)).toContain('text-accent');
    });
});
