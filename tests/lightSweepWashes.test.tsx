// =============================================================================
// Light mode, the finish's sweep: two washes under their own word that the dark ground had the headroom for and the light
// one has not, each moved onto the kit's knob (styles/surfaces.css), dark value for value.
//   - the wiki editor's Insert: text-accent on its 15% wash, 25% on hover. On light the hover takes the word to 4.4:1 on the
//     panel; the hover's step is now 10% times the wash-scale (25% on dark, 20% on light, 4.8:1).
//   - Government's "needs attention" count: a warn chip laid on the block's own 5% warn wash over the page. On light the two
//     washes take the warn count to 4.3:1; the chip is now the second wash (15% on dark, none on light).
// Killed by: either caller back on its bare alpha; a knob's dark value moved; a light value that takes the pair under 4.5:1.
// =============================================================================
import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contrastRatio } from '../lib/a11y';
import AddressPrompt from '../components/views/wiki/editor/AddressPrompt';

afterEach(cleanup);

const css = readFileSync(join(__dirname, '..', 'styles', 'surfaces.css'), 'utf8').replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
function decls(selector: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [, sel, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (sel.replace(/\s+/g, ' ').trim() !== selector) continue;
        for (const d of body.split(';')) {
            const i = d.indexOf(':');
            if (i >= 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim();
        }
    }
    return out;
}
const dark = decls('[data-surface]');
const light = decls("[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']");
const knobs = { dark: { wash: Number(dark['--sf-wash-scale']), second: parseFloat(dark['--sf-second-wash']) / 100 },
    light: { wash: Number(light['--sf-wash-scale']), second: parseFloat(light['--sf-second-wash']) / 100 } };

/** `fg` at `alpha` over the opaque `bg`, as the browser paints it. */
const over = (fg: string, bg: string, alpha: number): string =>
    '#' + [1, 3, 5].map((i) => Math.round(parseInt(fg.slice(i, i + 2), 16) * alpha + parseInt(bg.slice(i, i + 2), 16) * (1 - alpha)).toString(16).padStart(2, '0')).join('');

describe('the wiki editor\'s Insert: its hover wash steps by the wash-scale', () => {
    it('25% on dark, value for value, and on light a step its word still reads on (4.5:1 on the panel)', () => {
        render(<AddressPrompt label="Link address" onSubmit={() => null} onCancel={() => undefined} />);
        const insert = screen.getByRole('button', { name: 'Insert' });
        const hover = /hover:bg-accent\/\[calc\((\d+)%\+(\d+)%\*var\(--sf-wash-scale\)\)\]/.exec(insert.className);
        expect(hover, insert.className).not.toBeNull();
        const at = (scale: number) => (Number(hover![1]) + Number(hover![2]) * scale) / 100;
        expect(at(knobs.dark.wash)).toBeCloseTo(0.25, 10);
        expect(insert.className).toContain('bg-accent/15');
        const accent = light['--sf-accent'];
        expect(contrastRatio(accent, over(accent, light['--sf-panel'], at(knobs.light.wash)))).toBeGreaterThanOrEqual(4.5);
        expect(at(knobs.light.wash)).toBeGreaterThan(0.15);   // still a hover
    });
});

describe('Government\'s attention count: a second wash on the block\'s own', () => {
    it('15% on dark, value for value; on light the warn count reads on the block\'s wash over the page', () => {
        const src = readFileSync(join(__dirname, '..', 'components', 'views', 'government', 'GovernmentOverview.tsx'), 'utf8');
        const chip = /className="([^"]*)" data-testid="gov-attention-count"/.exec(src)![1];
        const block = /className="([^"]*)" aria-labelledby="gov-attention"/.exec(src)![1];
        expect(chip).toContain('bg-warn/(--sf-second-wash)');
        expect(chip).not.toMatch(/bg-warn\/\d/);
        expect(knobs.dark.second).toBeCloseTo(0.15, 10);
        const blockAlpha = Number(/bg-warn\/(\d+)/.exec(block)![1]) / 100;
        const warn = light['--sf-warn'];
        const page = over(warn, light['--sf-ground'], blockAlpha);
        const under = knobs.light.second > 0 ? over(warn, page, knobs.light.second) : page;
        expect(contrastRatio(warn, under)).toBeGreaterThanOrEqual(4.5);
    });
});
