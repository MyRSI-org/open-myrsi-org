import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, within, cleanup } from '@testing-library/react';
import { RibbonRack, ribbonStripes } from '../components/shared/ui';
import { RIBBON_HUES } from '../components/shared/ui/surface/ribbon';

// =============================================================================
// v16 kit — the ribbon rack: one ribbon per award handed in, in order, named; nothing added or dropped
// =============================================================================

afterEach(cleanup);

const items = [
    { key: 'a', name: 'Recovery under fire', icon: 'fa-solid fa-medal' },
    { key: 'b', name: 'Lifeline' },
    { key: 'c', name: 'Lifeline' },
];

describe('RibbonRack', () => {
    it('draws one named ribbon per item, in the order given, duplicates included', () => {
        render(<RibbonRack items={items} />);
        const rack = screen.getByRole('list', { name: 'Ribbon rack' });
        const ribbons = within(rack).getAllByRole('listitem');
        expect(ribbons.map((li) => li.textContent)).toEqual(['Recovery under fire', 'Lifeline', 'Lifeline']);
        expect(ribbons.map((li) => li.getAttribute('title'))).toEqual(['Recovery under fire', 'Lifeline', 'Lifeline']);
        // The stripes are decoration: hidden from assistive tech, the name carries it.
        ribbons.forEach((li) => expect(li.querySelector('[data-ribbon]')).toHaveAttribute('aria-hidden', 'true'));
    });

    it('outlines the first ribbon as the latest, and only it', () => {
        render(<RibbonRack items={items} />);
        const marks = Array.from(document.querySelectorAll('[data-ribbon]')).map((r) => r.className.includes('outline-accent-line'));
        expect(marks).toEqual([true, false, false]);
        cleanup();
        render(<RibbonRack items={items} markLatest={false} />);
        expect(Array.from(document.querySelectorAll('[data-ribbon]')).some((r) => r.className.includes('outline-accent-line'))).toBe(false);
    });

    it('a ribbon carries a device only when the award has an image or an icon', () => {
        render(<RibbonRack items={items} />);
        const [first, second] = Array.from(document.querySelectorAll('[data-ribbon]'));
        expect(first.querySelector('i.fa-medal')).not.toBeNull();
        expect(second.querySelector('i, img')).toBeNull();
    });

    it('draws nothing for an empty rack (no empty list)', () => {
        const { container } = render(<RibbonRack items={[]} />);
        expect(container.innerHTML).toBe('');
    });
});

describe('ribbonStripes', () => {
    it('is stable for a name (case and spaces aside) and differs between names', () => {
        expect(ribbonStripes('Lifeline')).toEqual(ribbonStripes(' lifeline '));
        expect(ribbonStripes('Lifeline')).not.toEqual(ribbonStripes('Recovery under fire'));
        const stripes = ribbonStripes('Lifeline');
        // Symmetric, the whole width, token classes only (the design law admits no literal).
        expect(stripes.map((s) => s.hue)).toEqual([...stripes.map((s) => s.hue)].reverse());
        expect(stripes.reduce((n, s) => n + s.width, 0)).toBe(100);
        stripes.forEach((s) => expect(s.hue).toMatch(/^bg-[a-z0-9-]+$/));
    });

    it("the hash picks from tones only, never a retired hue (the owner's: the org does not pick these)", () => {
        const CANON = new Set(['bg-accent', 'bg-accent-deep', 'bg-ok', 'bg-warn', 'bg-risk', 'bg-alert', 'bg-info', 'bg-mute', 'bg-ink-2']);
        expect(RIBBON_HUES.filter((hue) => !CANON.has(hue))).toEqual([]);
        expect(new Set(RIBBON_HUES).size).toBe(RIBBON_HUES.length);
    });

    it('a ribbon draws its stripes in that order', () => {
        render(<RibbonRack items={[{ key: 'x', name: 'Lifeline' }]} />);
        const drawn = Array.from((document.querySelector('[data-ribbon]') as HTMLElement).children)
            .map((el) => el.className.split(' ').find((c) => c.startsWith('bg-') && !c.startsWith('bg-linear')))
            .filter(Boolean);
        expect(drawn).toEqual(ribbonStripes('Lifeline').map((s) => s.hue));
    });
});
