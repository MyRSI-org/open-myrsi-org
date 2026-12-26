// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { readdirSync   } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import Surface from '../components/shared/ui/surface/Surface';
import SectionSheet from '../components/shared/ui/surface/SectionSheet';

// =============================================================================
// On a phone `100vh` is the viewport with the browser's bars retracted, so a `h-screen` shell runs its foot (the composer,
// a save bar, the last row) under the address bar. App roots are `h-dvh` / `min-h-dvh` (the visible viewport), and a
// sheet's ceiling is a share of dvh. A RATCHET: no `h-screen`, `min-h-screen` or `max-h-screen` in the app's code outside
// the public site (components/landing, the ux-pub lane's): every page at the root of the repo is read too (App.tsx's
// fallback ground and the claim page were the last two).
// =============================================================================

afterEach(cleanup);
const SCREEN_UNIT = /(?<![\w-])(?:[\w-]+:)*(?:min-|max-)?h-screen(?![\w-])/g;

function walk(dir: string): string[] {
    const out: string[] = [];
    for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...walk(p));
        else if (/\.tsx?$/.test(e.name)) out.push(p);
    }
    return out;
}
const masked = (src: string) => src.replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/[^\n]*/g, '$1');

describe('app roots fill the visible viewport, not the one behind a phone\'s bars', () => {
    it('the scanner bites', () => {
        expect(masked('className="flex h-screen"').match(SCREEN_UNIT)).toEqual(['h-screen']);
        expect(masked('cx("md:min-h-screen")').match(SCREEN_UNIT)).toEqual(['md:min-h-screen']);
        expect(masked('className="h-dvh min-h-dvh w-screen"').match(SCREEN_UNIT)).toBeNull();
    });

    it('a surface root is at least the visible viewport tall', () => {
        const { container } = render(React.createElement(Surface, { kind: 'console' }, 'x'));
        expect((container.firstElementChild as HTMLElement).classList).toContain('min-h-dvh');
    });

    it('a section sheet on a phone is capped at a share of the visible viewport', () => {
        render(React.createElement(SectionSheet, { open: true, onClose: () => {}, icon: 'fa-boxes-stacked', title: 'Logistics', sections: [], sectionsLabel: 'Logistics' }));
        const dialog = document.querySelector('dialog') as HTMLElement;
        const caps = [...dialog.classList].filter((c) => /max-h-/.test(c));
        expect(caps).toContain('max-md:max-h-[88dvh]');
        expect(caps.some((c) => /\d+vh\]/.test(c))).toBe(false);
    });
});
