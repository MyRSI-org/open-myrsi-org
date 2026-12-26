import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Motion is named, and everything folds under prefers-reduced-motion. These assertions read
// the CSS RULES, not the comments around them (a comment describing a rule must not satisfy
// the test — tests/source-scan lesson), and strip CRLF before matching so the result is the
// same locally and in CI.

const read = (rel: string) =>
    readFileSync(resolve(__dirname, '..', rel), 'utf8')
        .replace(/\r/g, '')
        .replace(/\/\*[\s\S]*?\*\//g, ''); // drop block comments — assert on rules only

describe('reduced motion (index.css)', () => {
    const css = read('index.css');
    const block = css.match(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/);

    it('declares one global prefers-reduced-motion block', () => {
        expect(block, 'no @media (prefers-reduced-motion: reduce) block').toBeTruthy();
        expect(css.split('prefers-reduced-motion').length - 1).toBe(1);
    });

    it('collapses animations AND transitions to a single frame, for every element, with !important', () => {
        const body = block![1];
        expect(body).toMatch(/\*\s*,\s*::before\s*,\s*::after\s*\{/);
        expect(body).toMatch(/animation-duration:\s*0\.01ms\s*!important/);
        expect(body).toMatch(/animation-iteration-count:\s*1\s*!important/);
        expect(body).toMatch(/transition-duration:\s*0\.01ms\s*!important/);
        expect(body).toMatch(/scroll-behavior:\s*auto\s*!important/);
    });

    it('the member\'s Reduce motion (:root[data-motion=reduce]) applies EXACTLY the same collapse', () => {
        const rule = css.match(/:root\[data-motion='reduce'\]\s*\*\s*,\s*:root\[data-motion='reduce'\]\s*::before\s*,\s*:root\[data-motion='reduce'\]\s*::after\s*\{([^}]*)\}/);
        expect(rule, 'no :root[data-motion=reduce] collapse rule').toBeTruthy();
        const decls = (s: string) => s.split(';').map((d) => d.replace(/\s+/g, ' ').trim()).filter(Boolean).sort();
        const media = block![1].match(/\{([^}]*)\}/)![1];
        expect(decls(rule![1])).toEqual(decls(media));
    });

    it('drops the old 0.5s view remount fade: a view change is the one page transition', () => {
        expect(css).not.toMatch(/\.view-container/);
    });
});

describe('the motion scale and the one page transition (styles/surfaces.css)', () => {
    const css = read('styles/surfaces.css');

    it('exposes three durations and three easings', () => {
        for (const t of ['--dur-fast', '--dur-base', '--dur-slow']) expect(css, t).toMatch(new RegExp(`${t}:\\s*\\d+ms`));
        for (const t of ['--ease-standard', '--ease-enter', '--ease-exit']) expect(css, t).toMatch(new RegExp(`${t}:\\s*cubic-bezier\\(`));
    });

    it('names <main> only during a page transition, and folds the pseudo-elements under BOTH reduced-motion triggers', () => {
        expect(css).toMatch(/:root\[data-transition='page'\]\s*\[data-main-view\]\s*\{\s*view-transition-name:\s*main-view;/);
        expect(css).toMatch(/::view-transition-new\(main-view\)/);
        expect(css).toMatch(/:root\[data-motion='reduce'\]::view-transition-group\(\*\)/);
    });

    it('the kit popover leaves as it arrives (@starting-style + allow-discrete)', () => {
        expect(css).toMatch(/\.sf-popover\s*\{[^}]*display var\(--dur-base\) allow-discrete/);
        expect(css).toMatch(/@starting-style\s*\{\s*\.sf-popover:popover-open/);
    });
});

describe('the seven named motion patterns (styles/surfaces.css)', () => {
    const css = read('styles/surfaces.css');

    it('exposes STATE, RISE, DIAL, SEAL, SWEEP and PULSE as tokens, and AGE as the oklab gradient', () => {
        for (const t of ['--motion-state', '--motion-rise', '--motion-dial', '--motion-seal', '--motion-sweep', '--motion-pulse']) {
            expect(css, t).toMatch(new RegExp(`${t}:\\s*[0-9.]+m?s\\b`));
        }
        expect(css).toMatch(/--sf-age:\s*linear-gradient\(90deg in oklab,\s*var\(--color-ok\),\s*var\(--color-warn\),\s*var\(--color-risk\)\)/);
    });

    it('STATE is 150ms and RISE is inside the 180–240ms entrance budget', () => {
        expect(css).toMatch(/--motion-state:\s*150ms/);
        const rise = Number(css.match(/--motion-rise:\s*(\d+)ms/)![1]);
        expect(rise).toBeGreaterThanOrEqual(180);
        expect(rise).toBeLessThanOrEqual(240);
    });

    it('the keyframed patterns exist as --animate-* utilities backed by sf-* keyframes, and the loops are the only infinite ones', () => {
        for (const [util, kf] of [['rise', 'sf-rise'], ['dial', 'sf-dial'], ['seal', 'sf-seal'], ['sweep', 'sf-sweep'], ['pulse-live', 'sf-pulse']]) {
            expect(css, util).toMatch(new RegExp(`--animate-${util}:\\s*${kf}\\b`));
            expect(css, kf).toMatch(new RegExp(`@keyframes\\s+${kf}\\s*\\{`));
        }
        // SEAL / SWEEP / PULSE loop (only while true); RISE and DIAL play once.
        expect(css).toMatch(/--animate-seal:[^;]*infinite/);
        expect(css).toMatch(/--animate-sweep:[^;]*infinite/);
        expect(css).toMatch(/--animate-pulse-live:[^;]*infinite/);
        expect(css).not.toMatch(/--animate-rise:[^;]*infinite/);
        expect(css).not.toMatch(/--animate-dial:[^;]*infinite/);
    });

    it('DIAL animates a registered <angle> so the to the final value without support', () => {
        expect(css).toMatch(/@property\s+--sf-arc\s*\{[^}]*syntax:\s*'<angle>'/);
    });

    it('info is a status hue distinct from the console accent', () => {
        // `--color-info` aliases `var(--sf-info)` and the dark DEFAULT lives on `[data-surface]`. Read
        // the default, still ≠ the console accent.
        expect(css.match(/--color-info:\s*([^;]+);/i)![1].trim()).toBe('var(--sf-info)');
        const info = css.match(/\[data-surface\]\s*\{[^}]*?--sf-info:\s*(#[0-9a-f]{6})/i)![1].toLowerCase();
        const consoleAccent = css.match(/\[data-surface='console'\]\s*\{[\s\S]*?--sf-accent:\s*(#[0-9a-f]{6})/i)![1].toLowerCase();
        expect(info).not.toBe(consoleAccent);
        expect(info).toBe('#60a5fa');
    });
});
