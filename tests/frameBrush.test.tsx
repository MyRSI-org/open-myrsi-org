import React, { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import RedactionReview from '../components/help/report/RedactionReview';
import { addStroke, covered, dragRect, MIN_STROKE, type BrushRect } from '../components/help/report/frameBrush';
import type { FrameCounts, FrameRegion } from '../lib/capture/frameClone';

// =============================================================================
// The brush. It only adds: a drag adds a stroke, a keyboard user Tabs to an area and presses Space (or Enter), and nothing
// on the review takes a stroke away. The strokes are in the page's own pixels, whatever size the preview is drawn at. Rules
// 1 and 3 say Locked; rule 2 has its one switch only when there is something to reveal.
// =============================================================================

const SIZE = { width: 1000, height: 500 };
const COUNTS: FrameCounts = { classified: 9, names: 4, secrets: 1, hatched: 2 };
const REGIONS: FrameRegion[] = [{ x: 100, y: 50, w: 200, h: 20 }, { x: 100, y: 100, w: 300, h: 40 }];

function Harness({ revealable = true, onBrush }: { revealable?: boolean; onBrush?: (b: readonly BrushRect[]) => void }) {
    const [brush, setBrush] = useState<readonly BrushRect[]>([]);
    const [reveal, setReveal] = useState(false);
    return (
        <RedactionReview
            url={null}
            size={SIZE}
            counts={COUNTS}
            regions={REGIONS}
            revealable={revealable}
            reveal={reveal}
            onReveal={setReveal}
            brush={brush}
            onStroke={(r) => setBrush((b) => { const next = addStroke(b, r); onBrush?.(next); return next; })}
        />
    );
}

afterEach(cleanup);

/** The preview drawn at half the page's size, at (10, 20) on screen. */
function sizeSurface() {
    const surface = document.querySelector('[data-frame-surface]') as HTMLElement;
    surface.getBoundingClientRect = () => ({ left: 10, top: 20, width: 500, height: 250, right: 510, bottom: 270, x: 10, y: 20, toJSON: () => ({}) }) as DOMRect;
    return surface;
}

describe('the brush model', () => {
    it('adds a stroke, ignores one too small to see, and is never shorter than it was', () => {
        let b: readonly BrushRect[] = [];
        b = addStroke(b, { x: 0, y: 0, w: 50, h: 20 });
        expect(b).toHaveLength(1);
        const same = addStroke(b, { x: 5, y: 5, w: MIN_STROKE - 1, h: 30 });
        expect(same).toBe(b);
        b = addStroke(b, { x: 0, y: 0, w: 50, h: 20 });
        expect(b).toHaveLength(2);
    });

    it('a drag is clamped to the picture, whichever way it runs', () => {
        expect(dragRect({ x: 900, y: 450 }, { x: 1200, y: -40 }, SIZE)).toEqual({ x: 900, y: 0, w: 100, h: 450 });
        expect(covered([{ x: 0, y: 0, w: 100, h: 100 }], { x: 10, y: 10, w: 20, h: 20 })).toBe(true);
    });
});

describe('the review', () => {
    it('a drag across the preview adds one stroke in the page\'s own pixels', () => {
        const seen: (readonly BrushRect[])[] = [];
        render(<Harness onBrush={(b) => seen.push(b)} />);
        const surface = sizeSurface();
        fireEvent.pointerDown(surface, { clientX: 60, clientY: 45, pointerId: 1 });
        fireEvent.pointerMove(surface, { clientX: 160, clientY: 70, pointerId: 1 });
        fireEvent.pointerUp(surface, { clientX: 160, clientY: 70, pointerId: 1 });
        expect(seen.at(-1)).toEqual([{ x: 100, y: 50, w: 200, h: 50 }]);
        expect(document.querySelectorAll('[data-brush-stroke]')).toHaveLength(1);
    });

    it('the keyboard path: Tab reaches each area, Space blurs it, and a blurred area stays blurred', () => {
        const seen: (readonly BrushRect[])[] = [];
        render(<Harness onBrush={(b) => seen.push(b)} />);
        const first = screen.getByRole('button', { name: 'Area 1 of 2' });
        expect(first.tabIndex).toBe(0);
        expect(first).toHaveAttribute('aria-pressed', 'false');
        first.focus();
        fireEvent.keyDown(first, { key: ' ' });
        expect(seen).toHaveLength(1);
        expect(first).toHaveAttribute('aria-pressed', 'true');
        // Again: nothing taken away, nothing added.
        fireEvent.keyDown(first, { key: ' ' });
        fireEvent.click(first);
        expect(seen).toHaveLength(1);
        expect(document.querySelectorAll('[data-brush-stroke]')).toHaveLength(1);
        const second = screen.getByRole('button', { name: 'Area 2 of 2' });
        fireEvent.keyDown(second, { key: 'Enter' });
        expect(seen.at(-1)).toHaveLength(2);
    });

    it('offers nothing that takes a stroke away', () => {
        render(<Harness />);
        const surface = sizeSurface();
        fireEvent.pointerDown(surface, { clientX: 60, clientY: 45, pointerId: 1 });
        fireEvent.pointerUp(surface, { clientX: 160, clientY: 70, pointerId: 1 });
        const names = screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent ?? '');
        for (const n of names) expect(n).not.toMatch(/unblur|undo|clear|remove|erase|reset/i);
        expect(screen.queryByRole('switch', { name: /unblur/i })).toBeNull();
    });

    it('draws the three rules with their counts; rules 1 and 3 are locked, rule 2 has its one switch', () => {
        render(<Harness />);
        const rules = screen.getByRole('region', { name: 'What was hidden, and why' });
        expect(within(rules).getByText('Anything behind a clearance gate · 9 areas')).toBeInTheDocument();
        expect(within(rules).getByText('Names and RSI handles · 4 areas')).toBeInTheDocument();
        expect(within(rules).getByText('Secrets · 1 area')).toBeInTheDocument();
        expect(document.querySelector('[data-frame-tally]')).toHaveTextContent('14 areas · 3 rules fired');
        expect(within(rules).getAllByText('Locked')).toHaveLength(2);
        const reveal = within(rules).getByRole('switch', { name: "Show handles, mine and my crew's" });
        expect(reveal).toHaveAttribute('aria-checked', 'false');
        fireEvent.click(reveal);
        expect(reveal).toHaveAttribute('aria-checked', 'true');
    });

    it('with nothing to reveal, rule 2 has no switch', () => {
        render(<Harness revealable={false} />);
        expect(screen.queryByRole('switch')).toBeNull();
    });
});
