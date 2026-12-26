// @vitest-environment node
// A colour utility draws only where what it reads resolves. In `@theme inline` Tailwind 4 writes a token's value into the
// utility as it stands; var(--color-info)` built `.bg-stage-planned { background-color; var(--color-info) }`, and `--color-info`
// itself (`var(--sf-info)`) is declared only on the theme layer's `:root, :host`, where no surface value is. From the project's
// own compiler, every `@theme inline` colour token of styles/surfaces.css is built as a utility, and none may read a theme
// variable that leans on a surface (`--sf-*`) value.

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { timeBudget } from './helpers/timeBudget';

const ROOT = join(__dirname, '..');

/** The body of the block whose `{` is at `open`. */
function blockAt(s: string, open: number): string {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
        if (s[i] === '{') depth++;
        if (s[i] === '}' && --depth === 0) return s.slice(open + 1, i);
    }
    throw new Error('unbalanced braces');
}

/** Every `--color-*` name an `@theme inline` block of the sheet declares. */
export function inlineColourTokens(css: string): string[] {
    const code = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
    const names: string[] = [];
    for (const m of code.matchAll(/@theme\s+inline\s*\{/g)) {
        const body = blockAt(code, (m.index ?? 0) + m[0].length - 1);
        for (const d of body.matchAll(/(--color-[\w-]+)\s*:/g)) names.push(d[1]);
    }
    return names;
}

/** The rule a class compiles to, by its escaped selector ('' when it built nothing). */
function ruleFor(built: string, cls: string): string {
    const at = built.indexOf(`.${cls.replace(/[/:]/g, (m) => `\\${m}`)} {`);
    return at < 0 ? '' : blockAt(built, built.indexOf('{', at));
}

/** The theme layer's variables (`@layer theme { :root, :host { ... } }`), name to value. */
function themeLayer(built: string): Map<string, string> {
    const vars = new Map<string, string>();
    const layer = built.indexOf('@layer theme');
    if (layer < 0) return vars;
    const body = blockAt(built, built.indexOf('{', layer));
    const inner = body.indexOf('{');
    for (const d of (inner < 0 ? '' : blockAt(body, inner)).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars.set(d[1], d[2].trim());
    return vars;
}

/**
 * Each class whose rule reads a theme variable that leans on a surface value (`<class> reads <variable>`), and each class that
 * built nothing (`<class> built nothing`), so the check can never pass on rules it did not see.
 */
export function unresolvedReads(built: string, classes: string[]): string[] {
    const theme = themeLayer(built);
    const leansOnSurface = (name: string, seen: Set<string>): boolean => {
        const value = theme.get(name);
        if (value === undefined || seen.has(name)) return false;
        seen.add(name);
        return [...value.matchAll(/var\(\s*(--[\w-]+)/g)].some((m) => m[1].startsWith('--sf-') || leansOnSurface(m[1], seen));
    };
    return classes.flatMap((cls) => {
        const rule = ruleFor(built, cls);
        if (!rule) return [`${cls} built nothing`];
        return [...new Set([...rule.matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1]))]
            .filter((name) => !name.startsWith('--sf-') && leansOnSurface(name, new Set()))
            .map((name) => `${cls} reads ${name}`);
    });
}

const build = async (css: string, classes: string[]): Promise<string> =>
    (await compile(css, { base: ROOT, onDependency() {} })).build(classes);

describe('every @theme inline colour utility reads what resolves where it is used', () => {
    const tokens = inlineColourTokens(readFileSync(join(ROOT, 'styles/surfaces.css'), 'utf8'));
    const classes = tokens.map((t) => `bg-${t.slice('--color-'.length)}`);

    it('styles/surfaces.css: no utility of its inline tokens reads a theme variable that leans on a surface value', async () => {
        expect(tokens.length).toBeGreaterThan(40);
        const built = await build(readFileSync(join(ROOT, 'index.css'), 'utf8'), classes);
        expect(unresolvedReads(built, classes)).toEqual([]);
        // The roadmap's stages read their surface value itself.
        const stages = { investigating: '--sf-warn', planned: '--sf-info', progress: '--sf-accent', hold: '--sf-mute', shipped: '--sf-ok', dropped: '--sf-alert' };
        for (const [stage, sf] of Object.entries(stages)) expect(ruleFor(built, `bg-stage-${stage}`), stage).toContain(`background-color: var(${sf});`);
        // The dialog's dim reads its surface value itself, like every ground token.
        expect(ruleFor(built, 'bg-scrim')).toContain('background-color: var(--sf-scrim);');
    }, timeBudget(60_000));

    it('a token put on another inline token over a surface value is reported; one on the surface value or a literal is not', async () => {
        const sheet = `@import 'tailwindcss';
            @theme inline { --color-info: var(--sf-info); --color-x: var(--color-info); --color-y: var(--sf-info); --color-z: #123456; --color-w: var(--color-x); }`;
        const built = await build(sheet, ['bg-x', 'bg-y', 'bg-z', 'bg-w', 'bg-nothing-here']);
        expect(unresolvedReads(built, ['bg-x', 'bg-y', 'bg-z', 'bg-w', 'bg-nothing-here'])).toEqual([
            'bg-x reads --color-info', 'bg-w reads --color-x', 'bg-nothing-here built nothing',
        ]);
    }, timeBudget(60_000));
});
