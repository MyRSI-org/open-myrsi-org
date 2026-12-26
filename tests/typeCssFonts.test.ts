// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync  } from 'node:fs';
import { join  } from 'node:path';
import postcss, { type Rule, type AtRule, type Container } from 'postcss';
import { compile } from '@tailwindcss/node';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
import { PILL, PILL_AVATAR, PILL_LABEL } from '../components/layout/shellPill';
import { LessonContentView } from '../components/views/academy/LessonRichText';
import { timeBudget } from './helpers/timeBudget';

// =============================================================================
// The project's own Tailwind 4 compiles index.css (with styles/surfaces.css and the self-hosted faces it imports), and
// the rules are applied by their OWN selectors to elements in a page, with the cascade's layer order, so what is
// checked is what a page would draw, not how the source reads.
//   - The rich-text prose sits in the components layer on the surface's tokens, so a utility on the same element wins
//     (the light door's About), its accent is the org's fitted accent, and the container sets no line-height.
//   - One border shim, the surface hairline; options and Firefox's scrollbar on tokens.
//   - JetBrains Mono 600 and Newsreader 400, 400 italic and 600 are self-hosted (latin), and font-serif resolves to
//     Newsreader on a surface.
//   - On a touch screen the header's pill and avatar take a 44px tap and two neighbours' taps never overlap.
// =============================================================================

const ROOT = join(__dirname, '..');
let sheet: postcss.Root;

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    sheet = postcss.parse(c.build(['font-serif', 'font-mono', 'text-ink-2', 'text-mute', 'leading-[1.7]', 'text-sm', 'leading-[1.75]']));
}, timeBudget(60_000));

// ---- a small cascade: a rule applies when every at-rule around it applies; unlayered beats every layer, a later layer
// beats an earlier one, then specificity, then source order.
type Ctx = { coarse?: boolean };
const LAYERS = ['properties', 'theme', 'base', 'components', 'utilities'];
const layerOf = (r: Rule): string | null => {
    for (let p: Container | undefined = r.parent; p && p.type !== 'root'; p = p.parent as Container | undefined) {
        if (p.type === 'atrule' && (p as AtRule).name === 'layer') return (p as AtRule).params;
    }
    return null;
};
const applies = (r: Rule, ctx: Ctx): boolean => {
    for (let p: Container | undefined = r.parent; p && p.type !== 'root'; p = p.parent as Container | undefined) {
        if (p.type !== 'atrule') continue;
        const a = p as AtRule;
        if (a.name === 'layer') continue;
        if (a.name === 'media' && /pointer:\s*coarse/.test(a.params)) { if (!ctx.coarse) return false; continue; }
        return false; // every other condition (width, motion, print, supports, keyframes) is out of this model
    }
    return true;
};
const specificity = (sel: string): number => {
    const s = sel.replace(/:(is|where|not|has)\(/g, '(');
    const ids = (s.match(/#[\w-]/g) ?? []).length;
    const cls = (s.match(/\.[\w\\[\]\-.]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length;
    const els = (s.match(/(^|[\s>+~(])[a-z][\w-]*/gi) ?? []).length;
    return ids * 10_000 + cls * 100 + els;
};
type Hit = { value: string; rank: number; spec: number; order: number; selector: string };
function cascaded(el: Element, prop: string, ctx: Ctx = {}, pseudo = ''): Hit | null {
    let best: Hit | null = null;
    let order = 0;
    sheet.walkRules((r) => {
        order++;
        if (!applies(r, ctx)) return;
        const decl = [...(r.nodes ?? [])].reverse().find((n) => n.type === 'decl' && n.prop === prop) as postcss.Declaration | undefined;
        if (!decl) return;
        const layer = layerOf(r);
        // A layer the order statement does not name is ordered after every named one (still under unlayered).
        const rank = layer === null ? LAYERS.length : LAYERS.includes(layer) ? LAYERS.indexOf(layer) : LAYERS.length - 0.5;
        for (const raw of r.selectors) {
            const sel = raw.trim();
            const pe = /::?(before|after)$/.exec(sel);
            if ((pe ? pe[1] : '') !== pseudo.replace(/^::/, '')) continue;
            // A selector jsdom cannot parse (::backdrop, :host) matches nothing here.
            const matches = (s: string) => { try { return el.matches(s); } catch { return false; } };
            if (!matches(pe ? sel.slice(0, pe.index) : sel)) continue;
            const hit = { value: decl.value, rank, spec: specificity(sel), order, selector: sel };
            if (!best || hit.rank > best.rank || (hit.rank === best.rank && (hit.spec > best.spec || (hit.spec === best.spec && hit.order > best.order)))) best = hit;
        }
    });
    return best;
}
/** A custom property as an element reads it: the nearest element (itself, then up) that a rule declares it on. */
function customProp(el: Element, name: string): string | null {
    for (let e: Element | null = el; e; e = e.parentElement) {
        const hit = cascaded(e, name);
        if (hit) return hit.value;
    }
    return null;
}
/** The line-height an element draws: a size utility's `var(--tw-leading, …)` resolves to a leading utility beside it. */
function lineHeight(el: Element): string | null {
    const v = cascaded(el, 'line-height')?.value ?? null;
    const m = v ? /^var\(--tw-leading,\s*(.+)\)$/.exec(v) : null;
    return m ? (cascaded(el, '--tw-leading')?.value ?? m[1]) : v;
}
/** A page: the body carries only the attributes given (a surface root is <body data-surface>, as TenantSurface sets it). */
const page = (html: string, bodyAttrs: Record<string, string> = {}) => {
    for (const a of [...document.body.attributes]) document.body.removeAttribute(a.name);
    for (const [k, v] of Object.entries(bodyAttrs)) document.body.setAttribute(k, v);
    document.body.innerHTML = html;
};

describe('The prose is a component layer on the surface tokens', () => {
    it('the model bites: an unlayered rule beats a utility, a component rule does not', () => {
        page('<div id="x" class="text-mute"></div>');
        const el = document.getElementById('x') as Element;
        const extra = postcss.parse('#x { color: red; } @layer components { .text-mute { color: blue; } }');
        sheet.append(extra.nodes.map((n) => n.clone()));
        try {
            expect(cascaded(el, 'color')?.value).toBe('red');
        } finally {
            sheet.last?.remove();
            sheet.last?.remove();
        }
        expect(cascaded(el, 'color')?.selector).toBe('.text-mute');
    });

    it("a light door's About: the utility on the same element wins, so it reads the door's own ink and leading", () => {
        page('<div data-ground="light"><div id="about" class="minimal-rich-editor-content text-mute leading-[1.7]"><p id="p">About us</p><a id="a" href="#">Link</a></div></div>', { 'data-surface': 'console' });
        const about = document.getElementById('about') as Element;
        expect(cascaded(about, 'color')?.value).toBe('var(--sf-mute)');
        expect(cascaded(about, 'line-height')?.selector).toBe('.leading-\\[1\\.7\\]');
        // Its links wear the fitted accent, which the light ground re-tunes (never a fixed sky).
        expect(cascaded(document.getElementById('a') as Element, 'color')?.value).toBe('var(--sf-accent)');
    });

    it('the container reads at 1.75 where its caller sets no leading of its own (the Terms pages)', () => {
        page('<div class="leading-[1.7]"><div id="w" class="wiki-editor-content tos-content max-w-none"><p id="p">Words</p></div></div>');
        expect(lineHeight(document.getElementById('w') as Element)).toBe('1.75');
        // Its paragraphs inherit it (no rule of their own).
        expect(cascaded(document.getElementById('p') as Element, 'line-height')).toBeNull();
        expect(cascaded(document.getElementById('w') as Element, 'color')?.value).toBe('var(--sf-ink-2)');
    });

    it('a lesson body reads at 1.75 too: its text-sm brings a leading that outranks the component layer, so it names 1.75', () => {
        const value = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Step one' }] }] });
        page('');
        const { container } = render(React.createElement(LessonContentView, { value }));
        const body = container.firstElementChild as Element;
        expect(body.classList).toContain('wiki-editor-content');
        expect(lineHeight(body)).toBe('1.75');
        cleanup();
    });

    it('no prose, callout or Terms rule names the legacy sky ramp; each accent is the surface accent', () => {
        page(`<div class="wiki-editor-content tos-content"><h2 id="h">Terms</h2><blockquote id="q">Q</blockquote><code id="c">x</code><a id="a" href="#">l</a></div>
              <div id="info" class="callout callout-info"></div><span id="wl" class="wiki-link">w</span>`);
        const at = (id: string, prop: string) => cascaded(document.getElementById(id) as Element, prop)?.value ?? '';
        expect(at('h', 'color')).toBe('var(--sf-accent)');
        expect(at('q', 'border-left')).toContain('var(--sf-accent-line)');
        expect(at('c', 'color')).toBe('var(--sf-accent-hover)');
        expect(at('a', 'color')).toBe('var(--sf-accent)');
        expect(at('wl', 'color')).toBe('var(--sf-accent)');
        expect(at('info', 'background')).toContain('var(--sf-accent)');
        const sky: string[] = [];
        sheet.walkAtRules('layer', (a) => {
            if (a.params !== 'components') return;
            a.walkDecls((d) => { if (/--color-sky/.test(d.value)) sky.push(`${(d.parent as Rule).selector} ${d.prop}`); });
        });
        expect(sky).toEqual([]);
    });
});

describe('One border shim, options and the Firefox scrollbar on tokens', () => {
    it('a bare border draws the surface hairline (one shim, in the base layer, never gray-200)', () => {
        page('<div id="b" class="border"></div>');
        const hit = cascaded(document.getElementById('b') as Element, 'border-color');
        expect(hit?.value).toBe('var(--sf-line, currentColor)');
        const shims: string[] = [];
        sheet.walkRules((r) => {
            if (r.selectors.map((s) => s.trim()).includes('::file-selector-button') && r.nodes.some((n) => n.type === 'decl' && n.prop === 'border-color')) shims.push(layerOf(r) ?? 'unlayered');
        });
        expect(shims).toEqual(['base']);
    });

    it("a select's options sit on the ground's panel and ink, on either ground", () => {
        page('<select id="s"><option id="o">One</option></select>');
        const o = document.getElementById('o') as Element;
        expect(cascaded(o, 'background-color')?.value).toBe('var(--sf-panel)');
        expect(cascaded(o, 'color')?.value).toBe('var(--sf-ink)');
    });

    it('a browser without ::-webkit-scrollbar takes scrollbar-color from the token, on each surface and ground root', () => {
        const found: string[] = [];
        sheet.walkAtRules('supports', (a) => {
            if (!/not selector\(::-webkit-scrollbar\)/.test(a.params)) return;
            a.walkDecls('scrollbar-color', (d) => { found.push(`${(d.parent as Rule).selectors.map((s) => s.trim()).join(',')} ${d.value}`); });
        });
        expect(found).toEqual(['[data-surface],[data-ground] var(--sf-line-strong) transparent']);
    });
});

describe('The faces are self-hosted and font-serif is Newsreader', () => {
    const faces = () => {
        const out: { family: string; weight: string; style: string; src: string }[] = [];
        sheet.walkAtRules('font-face', (a) => {
            const v = (p: string) => (a.nodes?.find((n) => n.type === 'decl' && n.prop === p) as postcss.Declaration | undefined)?.value ?? '';
            out.push({ family: v('font-family').replace(/['"]/g, ''), weight: v('font-weight'), style: v('font-style'), src: v('src') });
        });
        return out;
    };

    it('JetBrains Mono 600 (MonoLabel semibold) is a face of its own, latin', () => {
        const mono600 = faces().filter((f) => f.family === 'JetBrains Mono' && f.weight === '600');
        expect(mono600.map((f) => f.style)).toEqual(['normal']);
        expect(mono600[0].src).toContain('jetbrains-mono-latin-600-normal.woff2');
    });

    it('Newsreader is 400, 400 italic and 600, latin, and nothing more', () => {
        const serif = faces().filter((f) => f.family === 'Newsreader').map((f) => `${f.weight} ${f.style} ${/newsreader-latin-\d+-(normal|italic)\.woff2/.exec(f.src)?.[0] ?? f.src}`);
        expect(serif.sort()).toEqual([
            '400 italic newsreader-latin-400-italic.woff2',
            '400 normal newsreader-latin-400-normal.woff2',
            '600 normal newsreader-latin-600-normal.woff2',
        ]);
    });

    it('a signed line (font-serif) on a surface reads Newsreader; outside one, the system serif stands', () => {
        page('<p id="signed" class="font-serif">Stated by Kael</p>', { 'data-surface': 'console' });
        const signed = document.getElementById('signed') as Element;
        expect(cascaded(signed, 'font-family')?.value).toBe('var(--font-serif)');
        expect(customProp(signed, '--font-serif')).toMatch(/^['"]?Newsreader['"]?, ui-serif/);
        document.body.removeAttribute('data-surface');
        expect(customProp(signed, '--font-serif')).toMatch(/^ui-serif/);
    });
});

describe('The header pill and avatar take a 44px tap on a touch screen', () => {
    const bar = () => {
        page(`<header class="shell-bar"><div id="lead"></div><div id="trail"><button id="pill" class="${PILL}">Duty</button><button id="avatar" class="${PILL_AVATAR}"><img alt="" /></button></div></header>`);
        return { pill: document.getElementById('pill') as Element, avatar: document.getElementById('avatar') as Element, trail: document.getElementById('trail') as Element };
    };
    const px = (v: string | undefined) => {
        if (!v) return NaN;
        const m = /^(-?[\d.]+)(px|rem)$/.exec(v.trim());
        return m ? Number(m[1]) * (m[2] === 'rem' ? 16 : 1) : NaN;
    };

    it('both reach 44px through a transparent ::before, and keep their 2rem look', () => {
        const { pill, avatar } = bar();
        for (const el of [pill, avatar]) {
            const size = px(cascaded(el, 'height', { coarse: true })?.value);
            expect(size).toBe(32);
            const before = cascaded(el, 'inset', { coarse: true }, '::before');
            expect(cascaded(el, 'content', { coarse: true }, '::before')?.value).toBe("''");
            expect(cascaded(el, 'position', { coarse: true }, '::before')?.value).toBe('absolute');
            expect(size - 2 * px(before?.value)).toBeGreaterThanOrEqual(44);
            // The reach is measured from a positioned box that clips nothing (a clip would cut the reach off).
            expect(['relative', 'absolute']).toContain(cascaded(el, 'position', { coarse: true })?.value);
            expect(cascaded(el, 'overflow', { coarse: true })?.value ?? 'visible').toBe('visible');
        }
        // With a mouse the reach is not there.
        expect(cascaded(pill, 'inset', {}, '::before')).toBeNull();
    });

    it('a pill that holds a control (duty\'s Try again) takes no reach, so the control inside keeps its own tap', () => {
        page(`<header class="shell-bar"><div id="trail"><span id="unread" class="${PILL}" role="status"><span class="${PILL_LABEL}">Duty couldn't be read</span><button id="retry" type="button">Try again</button></span></div></header>`);
        for (let el: Element | null = document.getElementById('retry')?.parentElement ?? null; el; el = el.parentElement) {
            expect(cascaded(el, 'position', { coarse: true }, '::before'), el.outerHTML.slice(0, 60)).toBeNull();
        }
    });

    it("two neighbours' taps meet and never overlap: the row's gap is at least both reaches", () => {
        const { pill, trail } = bar();
        const reach = -px(cascaded(pill, 'inset', { coarse: true }, '::before')?.value);
        expect(px(cascaded(trail, 'column-gap', { coarse: true })?.value)).toBeGreaterThanOrEqual(2 * reach);
        expect(cascaded(document.getElementById('lead') as Element, 'column-gap', { coarse: true })).toBeNull();
    });
});
