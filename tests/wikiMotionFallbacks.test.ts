// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss, { type AtRule, type Declaration, type Node, type Rule } from 'postcss';
import { withViewTransition } from '../lib/motion';

// =============================================================================
// The reader's 1m layer. The stylesheet is parsed, not grepped: every modern technique is declared only inside an @supports
// that names it, and its drawn fallback is declared outside every @supports (no progress line, the infobox stacked first, one
// head layout, the float drop cap); both reduce rules (the device's prefers-reduced-motion and the member's
// data-motion="reduce") take the progress line and the transition names away; nothing loops and nothing runs past 400ms;
// index.css loads the file; every colour token it names resolves on the console surface where the Wiki is drawn (not an
// @theme token left empty at :root). The page change itself goes through withViewTransition, which swaps at once under Reduce
// motion or without the API.
// =============================================================================

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = postcss.parse(readFileSync(path.join(root, 'styles/wiki.css'), 'utf8'));

const supportsOf = (n: Node): string[] => {
    const out: string[] = [];
    for (let p = n.parent; p && p.type !== 'root'; p = p.parent) if (p.type === 'atrule' && (p as AtRule).name === 'supports') out.push((p as AtRule).params);
    return out;
};
const inReduce = (n: Node): boolean => {
    for (let p = n.parent; p && p.type !== 'root'; p = p.parent) {
        if (p.type === 'atrule' && (p as AtRule).name === 'media' && /prefers-reduced-motion:\s*reduce/.test((p as AtRule).params)) return true;
        if (p.type === 'rule' && (p as Rule).selector.includes(":root[data-motion='reduce']")) return true;
    }
    return false;
};
const selectorOf = (d: Declaration) => (d.parent?.type === 'rule' ? (d.parent as Rule).selector : '');
const decls: Declaration[] = [];
css.walkDecls((d) => { decls.push(d); });

/** Which @supports condition guards a declaration, if it is a modern technique at all. */
function guardFor(d: Declaration): RegExp | null {
    if (d.prop === 'animation-timeline') return /animation-timeline:\s*scroll\(\)/;
    if (d.prop === 'view-transition-name' && d.value !== 'none') return /view-transition-name/;
    if (d.prop === 'container' || d.prop === 'container-type') return /container-type:\s*inline-size/;
    if (d.prop === 'content-visibility' || d.prop === 'contain-intrinsic-size') return /content-visibility:\s*auto/;
    if (d.prop === 'text-wrap') return new RegExp(`text-wrap:\\s*${d.value}`);
    if (d.prop === 'initial-letter') return /initial-letter/;
    if (selectorOf(d).includes(':has(')) return /selector\(:has\(\*\)\)/;
    return null;
}

describe('every technique sits under the @supports that names it', () => {
    it('no modern declaration (or :has selector, or @container) is reachable without its feature', () => {
        const bare: string[] = [];
        for (const d of decls) {
            const guard = guardFor(d);
            if (!guard || inReduce(d)) continue;
            if (!supportsOf(d).some((p) => guard.test(p))) bare.push(`${selectorOf(d)} { ${d.prop}: ${d.value} }`);
        }
        css.walkAtRules('container', (a) => { if (!supportsOf(a).some((p) => /container-type/.test(p))) bare.push(`@container ${a.params}`); });
        expect(bare).toEqual([]);
        // And each technique 1m names is really there (a deleted block would pass the check above vacuously).
        for (const prop of ['animation-timeline', 'view-transition-name', 'container', 'content-visibility', 'text-wrap', 'initial-letter']) {
            expect(decls.some((d) => d.prop === prop && supportsOf(d).length > 0), prop).toBe(true);
        }
        expect(decls.some((d) => selectorOf(d).includes(':has(') && supportsOf(d).length > 0)).toBe(true);
    });
});

describe('each fallback is drawn outside every @supports', () => {
    const top = (selector: string, prop: string, value: string) =>
        decls.some((d) => selectorOf(d) === selector && d.prop === prop && d.value === value && supportsOf(d).length === 0 && !inReduce(d));
    it('no progress line; the infobox stacked and first; one head height; the float drop cap', () => {
        expect(top('.wk-progress', 'display', 'none')).toBe(true);
        expect(top('.wk-layout', 'flex-direction', 'column')).toBe(true);
        expect(top('.wk-layout > .wk-aside', 'order', '-1')).toBe(true);
        expect(top('.wk-hero', 'min-height', '158px')).toBe(true);
        expect(top('.wk-lore .ProseMirror > p:first-child::first-letter', 'float', 'left')).toBe(true);
    });
});

describe('both reduce rules fold the motion', () => {
    const folded = (match: (d: Declaration) => boolean) => {
        const hits = decls.filter((d) => inReduce(d) && match(d));
        const has = (sel: RegExp, prop: string, value: string) => hits.some((d) => sel.test(selectorOf(d)) && d.prop === prop && d.value === value);
        return has(/\.wk-progress/, 'display', 'none') && has(/\.wk-progress/, 'animation', 'none')
            && has(/\.wk-title/, 'view-transition-name', 'none') && has(/\.wk-hero/, 'view-transition-name', 'none');
    };
    it('under the device\'s prefers-reduced-motion', () => {
        expect(folded((d) => d.parent?.parent?.type === 'atrule' && /prefers-reduced-motion/.test((d.parent.parent as AtRule).params))).toBe(true);
    });
    it('under the member\'s Reduce motion (data-motion="reduce" on the root)', () => {
        expect(folded((d) => selectorOf(d).includes(":root[data-motion='reduce']"))).toBe(true);
    });
});

describe('the budget', () => {
    it('nothing loops and no animation or transition runs past 400ms', () => {
        const times: number[] = [];
        for (const d of decls) {
            if (!/^(animation|transition)/.test(d.prop)) continue;
            expect(d.value, `${selectorOf(d)} ${d.prop}`).not.toMatch(/infinite/);
            for (const m of d.value.matchAll(/(\d+(?:\.\d+)?)(ms|s)\b/g)) times.push(m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1]));
        }
        expect(times.every((t) => t <= 400)).toBe(true);
    });
    it('index.css loads the layer', () => {
        const imports: string[] = [];
        postcss.parse(readFileSync(path.join(root, 'index.css'), 'utf8')).walkAtRules('import', (a) => { imports.push(a.params); });
        expect(imports).toContain("'./styles/wiki.css'");
    });
});

// The colours the layer paints must resolve on the element they paint. Tailwind emits every `@theme` token at :root, and a
// custom property is computed where it is declared: `--color-accent: var(--sf-accent)` is computed at :root, where no
// `--sf-*` exists (the surface sets them on `body[data-surface='console']`), so it is empty for the whole page and the
// line it paints is transparent. The check follows that cascade over the parsed sheets: a name used here must be set on
// the console surface itself, or be a :root token whose own references resolve at :root, or carry a fallback.
describe('every token the layer names resolves where the Wiki is drawn', () => {
    const sheets = ['styles/surfaces.css', 'index.css'].map((f) => postcss.parse(readFileSync(path.join(root, f), 'utf8')));
    const atRoot = new Map<string, string>();
    const onConsole = new Set<string>();
    for (const sheet of sheets) {
        sheet.walkAtRules('theme', (a) => { a.each((n) => { if (n.type === 'decl' && n.prop.startsWith('--')) atRoot.set(n.prop, n.value); }); });
        sheet.walkRules((r) => {
            const sels = r.selectors.map((s) => s.trim());
            for (const n of r.nodes) {
                if (n.type !== 'decl' || !n.prop.startsWith('--')) continue;
                if (sels.includes(':root')) atRoot.set(n.prop, n.value);
                // The console surface's own block, and the block every surface shares (`[data-surface]`: the status tones).
                if (sels.includes("[data-surface='console']") || sels.includes('[data-surface]')) onConsole.add(n.prop);
            }
        });
    }
    const refs = (value: string) => [...value.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)].map((m) => ({ name: m[1], fallback: !!m[2] }));
    const resolvesAtRoot = (name: string, seen: ReadonlySet<string> = new Set()): boolean => {
        const value = atRoot.get(name);
        if (value === undefined || seen.has(name)) return false;
        return refs(value).every((r) => r.fallback || resolvesAtRoot(r.name, new Set([...seen, name])));
    };

    it('the model sees the trap: an @theme colour is empty at :root, the surface token is set on the console', () => {
        expect(atRoot.get('--color-accent')).toBe('var(--sf-accent)');
        expect(resolvesAtRoot('--color-accent')).toBe(false);
        expect(onConsole.has('--sf-accent')).toBe(true);
        expect(onConsole.has('--sf-ink')).toBe(true);
    });

    it('the progress line, the drop cap and every other var() in wiki.css resolve on the console surface', () => {
        const dead: string[] = [];
        for (const d of decls) {
            for (const r of refs(d.value)) {
                if (r.fallback || onConsole.has(r.name) || resolvesAtRoot(r.name)) continue;
                dead.push(`${selectorOf(d)} { ${d.prop}: ${d.value} }`);
            }
        }
        expect(dead).toEqual([]);
        // The two that once named an @theme colour paint with a token that is really there.
        expect(decls.some((d) => selectorOf(d) === '.wk-progress' && d.prop === 'background' && refs(d.value).some((r) => onConsole.has(r.name)))).toBe(true);
        expect(decls.some((d) => selectorOf(d).endsWith('::first-letter') && d.prop === 'color' && refs(d.value).some((r) => onConsole.has(r.name)))).toBe(true);
    });
});

describe('a page change is a view transition only where motion is wanted', () => {
    const doc = document as unknown as { startViewTransition?: (fn: () => void) => unknown };
    afterEach(() => { delete doc.startViewTransition; document.documentElement.removeAttribute('data-motion'); });

    it('with the API: the swap runs inside a transition; under Reduce motion, or without it, at once', () => {
        const start = vi.fn((fn: () => void) => { fn(); return { finished: Promise.resolve(), updateCallbackDone: Promise.resolve() }; });
        doc.startViewTransition = start;
        const swap = vi.fn();
        withViewTransition(swap);
        expect(start).toHaveBeenCalledTimes(1);
        expect(swap).toHaveBeenCalledTimes(1);
        document.documentElement.setAttribute('data-motion', 'reduce');
        withViewTransition(swap);
        expect(start).toHaveBeenCalledTimes(1);
        expect(swap).toHaveBeenCalledTimes(2);
        delete doc.startViewTransition;
        document.documentElement.removeAttribute('data-motion');
        withViewTransition(swap);
        expect(swap).toHaveBeenCalledTimes(3);
    });
});
