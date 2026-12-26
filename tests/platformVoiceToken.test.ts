// @vitest-environment node
// The platform voice's colour: one literal token family no org write path can reach, proven three ways.
//
//   1. styles/surfaces.css declares `--color-platform*` once each, as LITERALS, inside `@theme inline` — and nowhere
//      else (never under a [data-surface] / [data-ground] / :root rule an org theme could shadow). The static tape is
//      there too, with no animation.
//   2. lib/orgTheme.ts; every path an org's colour takes into the page (orgThemeCss for the SSR <style>,
//      accentSurfaceVars / groundRootProps for a root's inline vars, accentRampVars for the legacy sky ramp).
//      An org may pick a violet accent; it cannot reach these names.
//   3. The BUILT CSS, from the project's own Tailwind 4 compiler: the utilities carry the colour itself (no var() an
//      org rule could re-point), and every text-on-colour pair the band and the mark draw clears 4.5:1.
//   4. On the LIGHT ground: a sixth literal, the deeper violet, drawn only through the `ground-light:` variant, so
//      both grounds' voices stay literals and each reads on its own ground.
//   5. Every word or mark of the voice the member dashboard's tree writes (a `text-`, `border-l-`, `outline-` or
//      `decoration-` platform utility, any variant before it) carries its deep partner on light in the same class string,
//      so a new one cannot land at 2.4:1 on the light ground. A plate (`bg-platform-2 text-on-platform`) reads on both as it is.

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { accentRampVars, accentSurfaceVars, groundRootProps, orgThemeCss, SURFACE_VAR_NAMES, SKY_VAR_NAMES } from '../lib/orgTheme';
import { timeBudget } from './helpers/timeBudget';

const ROOT = join(__dirname, '..');
const CSS = readFileSync(join(ROOT, 'styles/surfaces.css'), 'utf8').replace(/\r\n/g, '\n');
const stripComments = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, ' ');
const CODE = stripComments(CSS);

const TOKENS = ['--color-platform', '--color-platform-2', '--color-on-platform', '--color-platform-soft', '--color-platform-line', '--color-platform-deep'] as const;

/** The body of the block a `{` at `open` opens. */
function block(s: string, open: number): string {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
        if (s[i] === '{') depth++;
        if (s[i] === '}' && --depth === 0) return s.slice(open + 1, i);
    }
    throw new Error('unbalanced braces');
}
/** Every top-level rule: its prelude (selector or at-rule) and its body. */
function rules(s: string): Array<{ prelude: string; body: string }> {
    const out: Array<{ prelude: string; body: string }> = [];
    let i = 0;
    while (i < s.length) {
        const open = s.indexOf('{', i);
        if (open < 0) break;
        const body = block(s, open);
        out.push({ prelude: s.slice(i, open).trim(), body });
        i = open + body.length + 2;
    }
    return out;
}
const declarations = (body: string): Array<[string, string]> =>
    [...body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]);

// ── 1. the source ─────────────────────────────────────────────────────────────────────────────

describe('styles/surfaces.css: the platform tokens are literals in @theme inline, declared once, nowhere else', () => {
    const all = rules(CODE);
    const themeInline = all.filter((r) => r.prelude === '@theme inline');

    it('one @theme inline block holds each token exactly once, as a literal colour', () => {
        expect(themeInline).toHaveLength(1);
        const decls = declarations(themeInline[0].body);
        for (const t of TOKENS) {
            const found = decls.filter(([name]) => name === t);
            expect(found, t).toHaveLength(1);
            expect(found[0][1], t).toMatch(/^(#[0-9a-f]{6}|rgb\(\d+ \d+ \d+ \/ 0?\.\d+\))$/);
        }
        expect(Object.fromEntries(decls.filter(([name]) => (TOKENS as readonly string[]).includes(name)))).toEqual({
            '--color-platform': '#a78bfa',
            '--color-platform-2': '#c4b5fd',
            '--color-on-platform': '#140a26',
            '--color-platform-soft': 'rgb(167 139 250 / 0.1)',
            '--color-platform-line': 'rgb(167 139 250 / 0.34)',
            '--color-platform-deep': '#6d28d9',
        });
    });

    it('no other rule declares or references a platform name (no surface, ground or :root rule an org could shadow)', () => {
        for (const r of all.filter((x) => x.prelude !== '@theme inline')) {
            expect(r.body, r.prelude).not.toMatch(/--color-platform|--color-on-platform/);
        }
        const outside = CODE.replace(themeInline[0].body, '');
        expect(outside).not.toMatch(/--color-(on-)?platform/);
    });

    it('the moving tape: three hues read from the surface\'s own status tokens, a seamless crawl on SEAL\'s own motion (Kestrel 2026-10-03)', () => {
        const tape = Object.fromEntries(all.filter((r) => /^\.sf-tape(-[a-z]+)?$/.test(r.prelude)).map((r) => [r.prelude, r.body.trim()]));
        expect(Object.keys(tape).sort()).toEqual(['.sf-tape', '.sf-tape-info', '.sf-tape-risk', '.sf-tape-warn']);
        expect([tape['.sf-tape-risk'], tape['.sf-tape-warn'], tape['.sf-tape-info']]).toEqual(['--sf-tape: var(--sf-risk);', '--sf-tape: var(--sf-warn);', '--sf-tape: var(--sf-info);']);
        // It crawls on the Baseline's SEAL motion, never a keyframe of its own (so reduced motion folds it like the rest).
        expect(tape['.sf-tape']).toMatch(/animation: var\(--animate-seal\);/);
        expect(CODE).not.toMatch(/@keyframes\s+[a-z-]*tape/);
        // Seamless: the stripe tile divides SEAL's travel, so each loop lands where it began.
        const tile = Number(/background-size: (\d+)px \1px;/.exec(tape['.sf-tape'])?.[1]);
        const travel = Number(/@keyframes sf-seal \{\s*to \{ background-position: (\d+)px 0; \}/.exec(CODE)?.[1]);
        expect(tile).toBeGreaterThan(0);
        expect(travel % tile).toBe(0);
    });
});

// ── 2. the org's colour never reaches the names ──────────────────────────────────────────────

describe('lib/orgTheme.ts never writes a platform name, whatever the org picks', () => {
    const HEXES = ['#a78bfa', '#c4b5fd', '#8b7ff0', '#7c4ddb', '#140a26', '#4cc3f5', '#ff0000', '#000000', '#ffffff', '#fbbf24', '#34d399', '#5865f2'];
    // A hue every 15°, at HSL(h, 75%, 60%): a = s·min(l, 1 − l) = 0.3, so every channel stays in 0.3–0.9.
    for (let h = 0; h < 360; h += 15) {
        const c = (n: number): string => Math.round(n * 255).toString(16).padStart(2, '0');
        const f = (n: number): number => { const k = (n + h / 30) % 12; return 0.6 - 0.3 * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
        HEXES.push(`#${c(f(0))}${c(f(8))}${c(f(4))}`);
    }
    it('the made of real hexes', () => {
        for (const hex of HEXES) expect(hex).toMatch(/^#[0-9a-f]{6}$/);
        expect(HEXES).toHaveLength(36);
    });

    it('every writer, for every hex, on both grounds', () => {
        let written = 0;
        for (const hex of HEXES) {
            const css = orgThemeCss(hex);
            expect(css, hex).not.toBeNull();
            expect(css ?? '', hex).not.toMatch(/platform/i);
            for (const ground of ['dark', 'light'] as const) {
                const vars = accentSurfaceVars(hex, ground) ?? {};
                expect(Object.keys(vars).some((k) => /platform/i.test(k)), `${hex} ${ground}`).toBe(false);
                written += Object.keys(vars).length;
                const props = groundRootProps({ accent: hex, surface: ground });
                expect(Object.keys(props.style ?? {}).some((k) => /platform/i.test(k)), `${hex} ${ground} root`).toBe(false);
            }
            expect(Object.keys(accentRampVars(hex) ?? {}).some((k) => /platform/i.test(k)), `${hex} ramp`).toBe(false);
        }
        expect(written, 'vacuity: the writers wrote').toBeGreaterThan(HEXES.length * 2 * 12);
        expect([...SURFACE_VAR_NAMES, ...SKY_VAR_NAMES].filter((n) => /platform/i.test(n))).toEqual([]);
    });
});

// ── 3. the built CSS ──────────────────────────────────────────────────────────────────────────

const CANDIDATES = ['bg-platform', 'bg-platform-2', 'text-on-platform', 'text-platform-2', 'border-platform-2', 'border-platform-line',
    'border-l-platform', 'bg-platform-line', 'bg-platform-soft', 'hover:bg-platform', 'hover:border-platform', 'focus-visible:outline-platform',
    'border-line', 'border-l-risk', 'border-risk/35',
    'ground-light:text-platform-deep', 'ground-light:border-l-platform-deep', 'ground-light:focus-visible:outline-platform-deep'];

/** The rules a class compiles to, by its escaped selector. */
function ruleFor(built: string, cls: string): string {
    const sel = `.${cls.replace(/[/:]/g, (m) => `\\${m}`)}`;
    const at = built.indexOf(`${sel} {`) >= 0 ? built.indexOf(`${sel} {`) : built.indexOf(`${sel}:`);
    if (at < 0) return '';
    let depth = 0;
    for (let i = built.indexOf('{', at); i < built.length; i++) {
        if (built[i] === '{') depth++;
        if (built[i] === '}' && --depth === 0) return built.slice(at, i + 1).replace(/\s+/g, ' ');
    }
    return '';
}

const lum = (hex: string): number => {
    const ch = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
};
const ratio = (a: string, b: string): number => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe('the built CSS (the project\'s own Tailwind 4): the utilities carry the colour itself', () => {
    let built = '';
    it('compiles', async () => {
        const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
        built = c.build(CANDIDATES);
        expect(built.length).toBeGreaterThan(10_000);
    }, timeBudget(60_000));

    it('every platform utility is a literal: no var() for an org rule to re-point', () => {
        const want: Record<string, string> = {
            'bg-platform': 'background-color: #a78bfa;',
            'bg-platform-2': 'background-color: #c4b5fd;',
            'text-on-platform': 'color: #140a26;',
            'text-platform-2': 'color: #c4b5fd;',
            'border-platform-2': 'border-color: #c4b5fd;',
            'border-platform-line': 'border-color: rgb(167 139 250 / 0.34);',
            'border-l-platform': 'border-left-color: #a78bfa;',
            'bg-platform-line': 'background-color: rgb(167 139 250 / 0.34);',
            'bg-platform-soft': 'background-color: rgb(167 139 250 / 0.1);',
            'focus-visible:outline-platform': 'outline-color: #a78bfa;',
        };
        for (const [cls, decl] of Object.entries(want)) {
            const rule = ruleFor(built, cls);
            expect(rule, cls).toContain(decl);
            expect(rule, cls).not.toContain('var(');
        }
        expect(ruleFor(built, 'hover:bg-platform')).toContain('background-color: #a78bfa;');
    });

    it('a band\'s left edge outranks its hairline: border-l-* is emitted after border-* in the sheet', () => {
        const edge = built.indexOf('.border-l-risk {');
        expect(edge).toBeGreaterThan(-1);
        expect(built.indexOf('.border-line {')).toBeLessThan(edge);
        expect(built.indexOf('.border-risk\\/35 {')).toBeLessThan(edge);
        expect(built.indexOf('.border-platform-line {')).toBeLessThan(built.indexOf('.border-l-platform {'));
    });

    it('the tape ships, unlayered, with its crawl and the keyframes it runs on', () => {
        expect(built).toContain('.sf-tape {');
        expect(built).toContain('--sf-tape: var(--sf-risk);');
        expect(built).toMatch(/\.sf-tape\s*\{[^}]*animation: var\(--animate-seal\)/);
        expect(built).toMatch(/@keyframes sf-seal/);
        expect(built).toMatch(/--animate-seal:/);
    });

    it('every text-on-colour pair the mark and the band draw clears 4.5:1', () => {
        const dark = { panel: '#0a1120', ground: '#060a12' };
        const pairs: Array<[string, string, string]> = [
            ['MYRSI ink on the plate (text-on-platform on bg-platform-2)', '#140a26', '#c4b5fd'],
            ['Acknowledge, hovered (text-on-platform on bg-platform)', '#140a26', '#a78bfa'],
            ['a release or policy kind word and link on the panel (text-platform-2)', '#c4b5fd', dark.panel],
            ['the same on the ground (the strip)', '#c4b5fd', dark.ground],
        ];
        for (const [what, fg, bg] of pairs) {
            const r = ratio(fg, bg);
            expect(r, `${what}: ${r.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
        }
        expect(Number(ratio('#140a26', '#c4b5fd').toFixed(1))).toBe(10.3);
    });

    it('on the light ground the voice is the deeper literal, through ground-light: (the nearest light root, a dark one inside it excluded)', () => {
        const want: Record<string, string> = {
            'ground-light:text-platform-deep': 'color: #6d28d9;',
            'ground-light:border-l-platform-deep': 'border-left-color: #6d28d9;',
            'ground-light:focus-visible:outline-platform-deep': 'outline-color: #6d28d9;',
        };
        for (const [cls, decl] of Object.entries(want)) {
            const rule = ruleFor(built, cls);
            expect(rule, cls).toContain(decl);
            expect(rule, cls).not.toContain('var(--');
            expect(rule, cls).toContain(":where([data-ground='light'], [data-ground='light'] *):not(:where([data-ground='light'] [data-ground='dark'], [data-ground='light'] [data-ground='dark'] *))");
        }
        // after its base utility in the sheet, so on the light ground the variant wins at equal specificity
        const at = (cls: string): number => built.indexOf(`.${cls.replace(/:/g, '\\:')}`);
        expect(at('ground-light:text-platform-deep')).toBeGreaterThan(-1);
        expect(built.indexOf('.text-platform-2 {')).toBeLessThan(at('ground-light:text-platform-deep'));
        expect(built.indexOf('.border-l-platform {')).toBeLessThan(at('ground-light:border-l-platform-deep'));
    });

    it('every pair the voice draws on the light ground clears 4.5:1, and the dark violets would not', () => {
        const light = { page: '#eef1f6', band: '#e4e9f0', panel: '#ffffff', panel2: '#f6f8fb', well: '#e8ecf2' };
        const soft = (bg: string): string => '#' + [1, 3, 5].map((i) => Math.round(parseInt('#a78bfa'.slice(i, i + 2), 16) * 0.1 + parseInt(bg.slice(i, i + 2), 16) * 0.9).toString(16).padStart(2, '0')).join('');
        const under: Array<[string, string]> = [...Object.entries(light), ['the -soft wash on the page', soft(light.page)], ['the -soft wash on the panel', soft(light.panel)]];
        for (const [what, bg] of under) {
            expect(ratio('#6d28d9', bg), `the deep violet on ${what}`).toBeGreaterThanOrEqual(4.5);
            expect(ratio('#c4b5fd', bg), `platform-2 on ${what}`).toBeLessThan(3);
            expect(ratio('#a78bfa', bg), `platform on ${what}`).toBeLessThan(3);
        }
        // the plate reads on either ground as it is: its own ink on its own fill
        expect(ratio('#140a26', '#c4b5fd')).toBeGreaterThanOrEqual(4.5);
    });
});

// ── 5. the client tree: every word or mark of the voice has its light partner ─────────────────────

describe("the member dashboard's tree: a word or a mark of the voice adds ground-light:…-platform-deep beside it", () => {
    // The portal (the operator) and the landing pages are platform surfaces with no light ground (styles/surfaces.css).
    const files = (readdirSync(join(ROOT, 'components'), { recursive: true }) as string[])
        .map((f) => f.replace(/\\/g, '/'))
        .filter((f) => /\.tsx?$/.test(f) && !/^(portal|landing)\//.test(f));
    const VOICE = /^((?:[a-z0-9-]+:)*)(text|border-l|outline|decoration)-(platform(?:-2)?)$/;
    /** Each class token of the voice in a source, with the partner its string must carry. */
    const unpartnered = (src: string): string[] => {
        const out: string[] = [];
        for (const [, str] of src.matchAll(/['"`]([^'"`\n]*-platform[^'"`\n]*)['"`]/g)) {
            const tokens = str.split(/\s+/);
            for (const t of tokens) {
                const m = VOICE.exec(t);
                if (m && !m[1].includes('ground-light:') && !tokens.includes(`ground-light:${m[1]}${m[2]}-platform-deep`)) out.push(t);
            }
        }
        return out;
    };

    it('the scan sees a bare one and its partnered form', () => {
        expect(unpartnered("const A = 'focus-visible:outline-platform';")).toEqual(['focus-visible:outline-platform']);
        expect(unpartnered("const A = 'text-platform-2 ground-light:text-platform-deep';")).toEqual([]);
        expect(unpartnered('<div className="border-l-4 border-l-platform bg-panel-2" />')).toEqual(['border-l-platform']);
        expect(unpartnered("const P = 'bg-platform-2 text-on-platform border-platform-2';")).toEqual([]);
        expect(files.length).toBeGreaterThan(500);
    });

    it('none is bare', () => {
        const bare = files.flatMap((f) => unpartnered(readFileSync(join(ROOT, 'components', f), 'utf8')).map((t) => `${f}: ${t}`));
        expect(bare).toEqual([]);
    });
});
