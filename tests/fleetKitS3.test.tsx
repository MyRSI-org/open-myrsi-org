import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CategoryBar, Comb, ScaleTile, StatStrip, WithheldRow, scaleTileBox } from '../components/shared/ui';

// =============================================================================
// The kit parts the officer's register added; ScaleTile (1p "Scale is the legend") and CategoryBar's keepOrder (a
// status split reads in its own order, never largest first).
// =============================================================================

describe('ScaleTile', () => {
    it('grows with its step on one ladder, says its size in words, and draws an unknown size dashed', () => {
        expect(scaleTileBox(0)).toEqual({ w: 14, h: 8 });
        expect(scaleTileBox(5)).toEqual({ w: 40, h: 20 });
        expect(scaleTileBox(2).w).toBeLessThan(scaleTileBox(3).w);
        expect(scaleTileBox(99)).toEqual(scaleTileBox(5));
        render(<><ScaleTile step={4} label="Large" tone="warn" /><ScaleTile step={null} label="Size not known" /></>);
        const large = screen.getByRole('img', { name: 'Large' });
        expect(large).toHaveStyle({ width: `${scaleTileBox(4).w}px` });
        expect(large.className).toContain('bg-warn/45');
        expect(screen.getByRole('img', { name: 'Size not known' })).toHaveAttribute('data-scale-step', 'unknown');
        expect(screen.getByRole('img', { name: 'Size not known' }).className).toContain('border-dashed');
    });
});

describe('CategoryBar keepOrder', () => {
    const segments = [
        { key: 'clear', label: 'Clear now', value: 1, tone: 'ok' as const },
        { key: 'not', label: 'Not clear', value: 5, tone: 'warn' as const },
        { key: 'private', label: 'Kept private', value: 2, hatched: true },
    ];
    it('ranks largest first by default, and keeps the given order when asked', () => {
        const { container, unmount } = render(<CategoryBar caption="split" segments={segments} legend={false} />);
        expect([...container.querySelectorAll('[data-segment]')].map((e) => e.getAttribute('data-segment'))).toEqual(['not', 'clear', 'private']);
        unmount();
        const kept = render(<CategoryBar caption="split" segments={segments} legend={false} keepOrder />);
        expect([...kept.container.querySelectorAll('[data-segment]')].map((e) => e.getAttribute('data-segment'))).toEqual(['clear', 'not', 'private']);
    });
});

describe('WithheldRow quiet, Comb fill and the over divider, the funnel by its own width', () => {
    it('a quiet withheld row: the reason in faint text and a lock, no chip, the lighter hatch, still named as withheld', () => {
        render(<WithheldRow variant="quiet" density="compact" info={{ reason: '2 medical hulls kept private' }} />);
        const row = screen.getByLabelText(/kept private/);
        expect(row).toHaveAttribute('data-withheld-variant', 'quiet');
        expect(row.className).toContain('sf-hatch-quiet');
        expect(row.className).not.toMatch(/(^| )sf-hatch( |$)/);
        expect(row).toHaveTextContent('2 medical hulls kept private');
        expect(row).not.toHaveTextContent(/withheld/i);
        expect(row.querySelector('.fa-lock')).not.toBeNull();
    });

    it('over capacity: the extra teeth sit past a divider, hatched and outlined, never the solid accent', () => {
        const { container } = render(<Comb capacity={3} held={4} fill words="4 of 3 · 1 over" />);
        const teeth = [...container.querySelectorAll('[data-tooth]')];
        expect(teeth.map((t) => t.getAttribute('data-tooth'))).toEqual(['taken', 'taken', 'taken', 'over']);
        expect(teeth[3].className).toContain('sf-hatch-warn');
        expect(teeth[3].className).not.toContain('bg-accent');
        expect(container.querySelectorAll('[data-comb-divider]')).toHaveLength(1);
        expect(teeth[0].className).toContain('flex-1');
        expect(screen.getByRole('img')).toHaveAccessibleName('4 of 3 · 1 over. 1 over capacity.');
    });

    it('the funnel lays out by the width it is given: a container, two by two before one row', () => {
        const { container } = render(<StatStrip variant="funnel" cells={[{ key: 'a', label: 'A', value: 1 }, { key: 'b', label: 'B', value: 2 }, { key: 'c', label: 'C', value: 3 }, { key: 'd', label: 'D', value: 4 }]} />);
        expect(container.firstElementChild?.className).toContain('@container');
        expect(container.querySelector('ol')?.className).toContain('@min-[36rem]:grid-cols-2');
    });
});
