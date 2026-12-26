// @vitest-environment node
// The kit's module parts, notices and kit previews on the light ground, on the BUILT css: the project's own Tailwind 4 compiler
// builds index.css with the utilities these parts write, and the pairs below are measured on what it ships (the redesign's trap:
// a colour remap passes tsc, eslint, vitest and the build while drawing wrong). Each part is rendered (react-dom/server) so the
// pair measured is the pair it draws.
//   - the platform notice (MyRSI's band): a release's and a policy's kind word, glyph, links, left edge and focus ring take the
//     deeper violet through `ground-light:` (a literal on both grounds), where the dark violets are 1.6 to 2.7:1 on a light
//     panel; every other kind's word and quiet words read on its own box over the light page and panel;
//   - a figure going away (BeforeAfter's figures): the fade, .7 on dark as drawn, none on light, where a status word at .7
//     falls under 4.5:1;
//   - a stage board's outcome chip, hovered: the hush held at .8 on dark as drawn, none on light, where .8 takes the chip's
//     word under 4.5:1;
//   - a chosen sanction's tick on the accent: the pick ink, the ground on dark (as it drew, value for value) and the on-accent
//     ink on light (the ink the accent's fit computes);
//   - an award ribbon's sheen: the sheen and shade tokens, the ink and the ground on dark (rule for rule what it drew), white
//     and a navy on light, where the ink and the ground lit the ribbon from below and washed its foot into the page;
//   - the parts that put a word on a hue's fill or wash read on light through area 2's tokens, as they draw it: VerdictCell's
//     chosen word, LoanCard's and RepairCard's marks, the uplift notice's rows on its ground body.
// Killed by: a platform word, link, edge or ring back on the dark violet alone, or a variant before its base; a before figure on
// a bare opacity-70 or a light fade under 1; an outcome chip back on hover:opacity-80; a sanction tick on a bare text-ground or
// text-on-accent, or a pick ink that is not the ground on dark and the on-accent ink on light; the
// ribbon's sheen back on the ink and the ground, or a light sheen that is not lighter than a stripe or a shade that is not darker.

import { describe, it, expect, beforeAll } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { brandInk, fitAccentForGround } from '../lib/orgTheme';
import { timeBudget } from './helpers/timeBudget';
import PlatformNotice from '../components/shared/ui/surface/PlatformNotice';
import BeforeAfter from '../components/shared/ui/surface/BeforeAfter';
import StageBoard from '../components/shared/ui/surface/StageBoard';
import SanctionList from '../components/shared/ui/surface/SanctionList';
import { Ribbon } from '../components/shared/ui/surface/RibbonRack';
import { RIBBON_HUES } from '../components/shared/ui/surface/ribbon';
import VerdictCell from '../components/shared/ui/surface/VerdictCell';
import LoanCard from '../components/shared/ui/surface/LoanCard';
import RepairCard from '../components/shared/ui/surface/RepairCard';
import UpliftNotice from '../components/shared/ui/surface/UpliftNotice';
import { KIND_SPEC, PLATFORM_NOTICE_KINDS, type PlatformNoticeKind } from '../lib/platformNotices';
import type { PlatformNotice as Notice } from '../types';

const ROOT = join(__dirname, '..');
const FADE = 'opacity-(--sf-fade)';
const CHIP_HOVER = 'hover:opacity-[max(0.8,var(--sf-hush))]';
const SHEEN = ['from-sheen/30', 'via-shade/10', 'to-shade/55'] as const;
const WAS_SHEEN = ['from-ink/30', 'via-ground/10', 'to-ground/55'] as const;
const DEEP = ['ground-light:text-platform-deep', 'ground-light:border-l-platform-deep', 'ground-light:bg-platform-deep', 'ground-light:focus-visible:outline-platform-deep'] as const;

const CANDIDATES = [
    'text-platform-2', 'border-l-platform', 'bg-platform-2', 'focus-visible:outline-platform', ...DEEP,
    FADE, 'opacity-70', CHIP_HOVER, 'hover:opacity-80', ...SHEEN, ...WAS_SHEEN, 'text-on-accent', 'text-ground',
];

const LIGHT = "[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']";
const NESTED_DARK = "[data-surface='console'] [data-ground='dark']";
const LIGHT_ONLY = ":where([data-ground='light'], [data-ground='light'] *):not(:where([data-ground='light'] [data-ground='dark'], [data-ground='light'] [data-ground='dark'] *))";
const PLATFORM = { dark: '#a78bfa', dark2: '#c4b5fd', deep: '#6d28d9', plate: '#c4b5fd', plateInk: '#140a26' };

function blockAt(s: string, open: number): string {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
        if (s[i] === '{') depth++;
        if (s[i] === '}' && --depth === 0) return s.slice(open + 1, i);
    }
    throw new Error('unbalanced braces');
}
/** A class as the sheet's selector writes it (Tailwind escapes these with a backslash). */
const cssEscape = (cls: string): string => cls.replace(/[/:()[\],.]/g, (m) => `\\${m}`);
const regexEscape = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** Where a class's rule starts in the built sheet (its selector, variants included), -1 when it built nothing. */
const ruleAt = (built: string, cls: string): number => built.search(new RegExp(`\\.${regexEscape(cssEscape(cls))}[ :{]`));
/** The rule a class compiles to (nested blocks flattened), '' when it built nothing. */
function ruleFor(built: string, cls: string): string {
    const at = ruleAt(built, cls);
    return at < 0 ? '' : blockAt(built, built.indexOf('{', at)).replace(/\s+/g, ' ').trim();
}
/** The selector a class's rule is written under, whitespace collapsed. */
const selectorOf = (built: string, cls: string): string => {
    const at = ruleAt(built, cls);
    return at < 0 ? '' : built.slice(at, built.indexOf('{', at)).replace(/\s+/g, ' ').trim();
};
/** Every innermost rule whose selector list (whitespace collapsed) is `selector`, merged in order. */
function tokensOf(built: string, selector: string): Record<string, string> {
    const out: Record<string, string> = {};
    let hits = 0;
    for (const [, sel, body] of built.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (sel.replace(/\s+/g, ' ').trim() !== selector) continue;
        hits++;
        for (const decl of body.split(';')) {
            const i = decl.indexOf(':');
            if (i >= 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
        }
    }
    expect(hits, `no rule for ${selector} in the built css`).toBeGreaterThan(0);
    return out;
}
function colourOf(v: string): [string, number] {
    if (/^#[0-9a-f]{6}$/i.test(v)) return [v.toLowerCase(), 1];
    const m = /^rgb\((\d+) (\d+) (\d+)(?: \/ ([\d.]+))?\)$/.exec(v);
    expect(m, `not a colour: ${v}`).toBeTruthy();
    return ['#' + [m![1], m![2], m![3]].map((n) => Number(n).toString(16).padStart(2, '0')).join(''), m![4] ? Number(m![4]) : 1];
}
/** `fg` at `alpha` over the opaque `bg`, as the opaque hex the browser paints. */
function over(fg: string, bg: string, alpha: number): string {
    const ch = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [x, y] = [ch(fg), ch(bg)];
    return '#' + x.map((v, i) => Math.round(v * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}
/** Relative luminance, for "lighter than" and "darker than". */
const lum = (hex: string): number => contrastRatio(hex, '#000000');
/** Every element in `html` that carries `marker` (an attribute or a class), as its class list. */
function classesOfAll(html: string, marker: RegExp): string[][] {
    return [...html.matchAll(/<[a-z]+\b[^>]*>/g)].map((m) => m[0]).filter((t) => marker.test(t))
        .map((tag) => ((/class="([^"]*)"/.exec(tag))?.[1] ?? '').replace(/&amp;/g, '&').split(/\s+/).filter(Boolean));
}
function classesAt(html: string, marker: RegExp): string[] {
    const all = classesOfAll(html, marker);
    expect(all.length, `no element matching ${marker}`).toBeGreaterThan(0);
    return all[0];
}

let built = '';
let light: Record<string, string> = {};
let defaults: Record<string, string> = {};
let nestedDark: Record<string, string> = {};
let consoleDark: Record<string, string> = {};
/** A light token as the opaque hex it paints (a translucent one over nothing: its own colour). */
const hex = (token: string): string => colourOf(light[`--sf-${token}`] ?? '')[0];
/** A dark console token: the console root's, else the [data-surface] default. */
const darkHex = (token: string): string => colourOf(consoleDark[`--sf-${token}`] ?? defaults[`--sf-${token}`] ?? '')[0];

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(CANDIDATES).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    light = tokensOf(built, LIGHT);
    defaults = tokensOf(built, '[data-surface]');
    nestedDark = tokensOf(built, NESTED_DARK);
    consoleDark = tokensOf(built, "[data-surface='console']");
}, timeBudget(60_000));

const NOW = Date.parse('2026-12-08T12:00:00Z');
const UTC = { timezone: 'UTC' };
const notice = (kind: PlatformNoticeKind, over: Partial<Notice> = {}): Notice => ({
    id: `n-${kind}`, kind, title: `The ${kind} title`, content: '', type: KIND_SPEC[kind].legacyType, audience: 'members',
    createdAt: '2026-12-08T10:00:00Z', expiresAt: null, component: 'voice', stillWorks: `What still works on the ${kind}.`,
    startsAt: '2026-12-08T10:40:00Z', endsAt: null, policyPath: null, updatedAt: '2026-12-08T10:00:00Z', ...over,
});
const NOTICES: Record<PlatformNoticeKind, Notice> = {
    incident: notice('incident'),
    degraded: notice('degraded', { component: 'catalogue' }),
    maintenance: notice('maintenance', { component: 'database', startsAt: '2026-12-08T18:00:00Z', endsAt: '2026-12-08T18:40:00Z' }),
    resolved: notice('resolved', { startsAt: '2026-12-08T08:00:00Z', endsAt: '2026-12-08T10:14:00Z' }),
    release: notice('release', { component: 'platform' }),
    policy: notice('policy', { component: 'platform', startsAt: '2026-12-14T00:00:00Z', policyPath: '/privacy', content: 'Ninety days becomes thirty.' }),
    billing: notice('billing', { component: null, audience: 'portal' }),
};
const band = (kind: PlatformNoticeKind, variant: 'card' | 'strip' = 'card') => renderToStaticMarkup(React.createElement(PlatformNotice, {
    notice: NOTICES[kind], now: NOW, prefs: UTC, variant, onDismiss: () => undefined, onAcknowledge: () => undefined,
    briefing: { onOpen: () => undefined }, statusPage: { onOpen: () => undefined }, termsHref: 'https://example.invalid/privacy',
}));

describe('PlatformNotice: MyRSI\'s violet on the light ground', () => {
    it('a release and a policy draw their edge, glyph, kind word and links in the violet and, inside a light root, the deeper one', () => {
        for (const kind of ['release', 'policy'] as const) {
            const html = band(kind);
            expect(classesAt(html, /data-platform-notice=/)).toEqual(expect.arrayContaining(['border-l-platform', 'ground-light:border-l-platform-deep']));
            expect(classesAt(html, /data-kind-word=/)).toEqual(expect.arrayContaining(['text-platform-2', 'ground-light:text-platform-deep']));
            expect(classesAt(html, /<i [^>]*fa-solid/)).toEqual(expect.arrayContaining(['text-platform-2', 'ground-light:text-platform-deep']));
            const links = classesOfAll(html, /(<a |<button )/).filter((c) => c.includes('text-platform-2'));
            expect(links.length, `${kind}: a link in the violet`).toBeGreaterThan(0);
            for (const c of links) expect(c).toContain('ground-light:text-platform-deep');
            // every control's focus ring is the violet, and the deeper one on light; nothing wears the org's accent
            for (const c of classesOfAll(html, /(<a |<button )/)) {
                expect(c).toEqual(expect.arrayContaining(['focus-visible:outline-platform', 'ground-light:focus-visible:outline-platform-deep']));
                expect(c.filter((x) => /accent|brand/.test(x))).toEqual([]);
            }
        }
    });
    it('the plate keeps its own fill and ink on both grounds (its ink reads on its own violet: 10.3:1)', () => {
        const plate = classesAt(band('release'), /data-voice="platform"/);
        expect(plate).toEqual(expect.arrayContaining(['bg-platform-2', 'text-on-platform']));
        expect(plate.filter((c) => c.startsWith('ground-light:'))).toEqual([]);
        expect(contrastRatio(PLATFORM.plateInk, PLATFORM.plate)).toBeGreaterThanOrEqual(AA_BODY);
    });
    it('the built rules: a literal each, only inside the nearest light root and after its base, so the deeper one wins there', () => {
        const want: Record<string, string> = {
            'ground-light:text-platform-deep': 'color: #6d28d9;',
            'ground-light:border-l-platform-deep': 'border-left-color: #6d28d9;',
            'ground-light:bg-platform-deep': 'background-color: #6d28d9;',
            'ground-light:focus-visible:outline-platform-deep': 'outline-color: #6d28d9;',
        };
        for (const [cls, decl] of Object.entries(want)) {
            expect(ruleFor(built, cls), cls).toContain(decl);
            expect(ruleFor(built, cls), cls).not.toContain('var(--');
            expect(selectorOf(built, cls), cls).toContain(LIGHT_ONLY);
        }
        for (const [base, deep] of [['text-platform-2', DEEP[0]], ['border-l-platform', DEEP[1]], ['bg-platform-2', DEEP[2]], ['focus-visible:outline-platform', DEEP[3]]]) {
            expect(ruleAt(built, base), base).toBeGreaterThan(-1);
            expect(ruleAt(built, base), `${base} before ${deep}`).toBeLessThan(ruleAt(built, deep));
        }
    });
    it('on light the deeper violet clears 4.5:1 as a word and 3:1 as an edge or a ring on the panel and the page; the dark violets do not', () => {
        for (const under of ['panel', 'ground']) {
            expect(contrastRatio(PLATFORM.deep, hex(under)), `deep on ${under}`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(PLATFORM.dark2, hex(under)), `platform-2 on ${under}`).toBeLessThan(2);
            expect(contrastRatio(PLATFORM.dark, hex(under)), `platform on ${under}`).toBeLessThan(3);
        }
    });
    it('every kind\'s word and quiet words read on its own box over the light page and panel (the status hues flip by themselves)', () => {
        const ink = (cls: string[]): string => {
            const deep = cls.includes('ground-light:text-platform-deep');
            if (deep) return PLATFORM.deep;
            const t = cls.map((c) => /^text-([a-z]+(?:-\d)?)$/.exec(c)).find((m) => m !== null);
            expect(t, cls.join(' ')).toBeTruthy();
            return hex(t![1]);
        };
        for (const kind of PLATFORM_NOTICE_KINDS) {
            for (const variant of ['card', 'strip'] as const) {
                const html = band(kind, variant);
                const box = classesAt(html, /data-platform-notice=/).map((c) => /^bg-([a-z]+(?:-\d)?)(?:\/(\d+))?$/.exec(c)).find((m) => m !== null);
                expect(box, kind).toBeTruthy();
                const words = [/data-kind-word=/, /data-meta=/, /data-until-resolved=/].flatMap((m) => classesOfAll(html, m));
                expect(words.length, kind).toBeGreaterThan(0);
                for (const under of ['ground', 'panel']) {
                    const ground = over(hex(box![1]), hex(under), box![2] === undefined ? 1 : Number(box![2]) / 100);
                    for (const w of words) {
                        const r = contrastRatio(ink(w), ground);
                        expect(r, `${kind} ${variant}: ${w.join(' ')} over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
                    }
                }
            }
        }
    });
});

describe('BeforeAfter: the figure going away fades by the fade token, .7 on dark, none on light', () => {
    const figures = (moved: boolean) => renderToStaticMarkup(React.createElement(BeforeAfter, {
        label: 'Threat assessment',
        figures: { before: React.createElement('span', { className: 'text-caution' }, 'Caution'), after: React.createElement('span', { className: 'text-risk' }, 'Hostile'), moved, spoken: 'Threat assessment, Caution to Hostile' },
    }));
    it('the before figure wears the token, never a bare opacity; a figure that stays is not faded', () => {
        const before = classesAt(figures(true), /data-before=""/);
        expect(before).toContain(FADE);
        expect(before.filter((c) => /^opacity-\d+$/.test(c))).toEqual([]);
        expect(figures(false)).not.toContain('data-before=""');
        expect(figures(false)).not.toContain('opacity-');
    });
    it('the rule reads the token; on dark it is the .7 opacity-70 drew, on every dark root; on light none', () => {
        expect(ruleFor(built, FADE)).toBe('opacity: var(--sf-fade);');
        expect(ruleFor(built, 'opacity-70')).toBe('opacity: 70%;');
        expect(defaults['--sf-fade']).toBe('0.7');
        expect(nestedDark['--sf-fade']).toBe('0.7');
        expect(light['--sf-fade']).toBe('1');
    });
    it('on light a status word or the ink in a figure going away clears 4.5:1 on the well and the panel, where .7 takes them under', () => {
        const fade = Number(light['--sf-fade']);
        for (const word of ['ok', 'warn', 'risk', 'alert', 'info', 'caution', 'accent', 'ink', 'mute']) {
            for (const under of ['well', 'panel']) {
                const r = contrastRatio(over(hex(word), hex(under), fade), hex(under));
                expect(r, `${word} over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
        for (const word of ['ok', 'warn', 'caution', 'accent', 'mute']) expect(contrastRatio(over(hex(word), hex('well'), 0.7), hex('well')), word).toBeLessThan(AA_BODY);
    });
});

describe('StageBoard: a hovered outcome chip steps back by the hush, held at .8 on dark', () => {
    const board = () => renderToStaticMarkup(React.createElement(StageBoard, {
        label: 'Applications', stages: [{ key: 'new', label: 'New' }], cards: [],
        outcomes: [
            { key: 'rejected', label: 'Rejected', count: 12, tone: 'risk', onSelect: () => undefined },
            { key: 'held', label: 'On hold', count: 2, onSelect: () => undefined },
            { key: 'hired', label: 'Hired', count: 5, tone: 'ok' },
        ],
    }));
    it('each chip that opens its cards wears the held hush on hover, never a bare opacity', () => {
        const buttons = classesOfAll(board(), /data-stage-outcome=/);
        expect(buttons).toHaveLength(2);
        for (const c of buttons) {
            expect(c).toContain(CHIP_HOVER);
            expect(c.filter((x) => /^hover:opacity-\d+$/.test(x))).toEqual([]);
        }
    });
    it('the rule reads the hush; on dark (the hush .75) it is the .8 hover:opacity-80 drew, on light (the hush 1) none', () => {
        expect(ruleFor(built, CHIP_HOVER).replace(/\s/g, '')).toContain('opacity:max(0.8,var(--sf-hush))');
        expect(ruleFor(built, 'hover:opacity-80').replace(/\s/g, '')).toContain('opacity:80%');
        for (const dark of [defaults, nestedDark]) expect(Math.max(0.8, Number(dark['--sf-hush']))).toBe(0.8);
        expect(Math.max(0.8, Number(light['--sf-hush']))).toBe(1);
    });
    it('on light every chip\'s word, hovered, clears 4.5:1 on its own wash over the panel, where .8 takes it under', () => {
        const step = Math.max(0.8, Number(light['--sf-hush']));
        const chip = (word: string, wash: string, washAlpha: number, at: number): number =>
            contrastRatio(over(hex(word), hex('panel'), at), over(wash, hex('panel'), washAlpha * at));
        for (const hue of ['ok', 'warn', 'risk', 'alert', 'info']) {
            expect(chip(hue, hex(hue), 0.1, step), hue).toBeGreaterThanOrEqual(AA_BODY);
        }
        expect(chip('mute', hex('well'), 1, step), 'neutral').toBeGreaterThanOrEqual(AA_BODY);
        const [soft, softAlpha] = colourOf(light['--sf-accent-soft']);
        expect(chip('accent', soft, softAlpha, step), 'accent').toBeGreaterThanOrEqual(AA_BODY);
        for (const hue of ['ok', 'warn', 'info']) expect(chip(hue, hex(hue), 0.1, 0.8), `${hue} at .8`).toBeLessThan(AA_BODY);
    });
});

describe('SanctionList: a chosen line\'s tick on the accent is the pick ink (the ground on dark, on-accent on light)', () => {
    const list = () => renderToStaticMarkup(React.createElement(SanctionList, {
        lines: [
            { key: 'warning', kind: 'warning', split: 'applies', label: 'A written warning', consequence: 'Goes on the record.' },
            { key: 'review', kind: 'review', split: 'recommends', label: 'A review', consequence: 'Lands on the officer\'s desk.' },
        ],
        chosen: new Set(['warning', 'review']),
        onToggle: () => undefined,
    }));
    it('the applies tick is bg-accent with text-pick-ink (never a bare ink of one ground); the recommends tick keeps the ground on warn', () => {
        const ticks = classesOfAll(list(), /size-5 shrink-0 place-items-center/);
        expect(ticks).toHaveLength(2);
        const accent = ticks.find((c) => c.includes('bg-accent'))!;
        expect(accent).toContain('text-pick-ink');
        expect(accent).not.toContain('text-ground');
        expect(accent).not.toContain('text-on-accent');
        expect(ticks.find((c) => c.includes('bg-warn'))).toContain('text-ground');
    });
    it('on-accent clears 4.5:1 on the accent on both grounds, the house fit and every org fit of a sweep', () => {
        expect(contrastRatio(hex('on-accent'), hex('accent')), 'light house').toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(darkHex('on-accent'), darkHex('accent')), 'dark house').toBeGreaterThanOrEqual(AA_BODY);
        // an org's fit: accentSurfaceVars writes the on-accent ink as brandInk of the fitted accent
        for (const brand of ['#4cc3f5', '#8b7ff0', '#e11d48', '#f59e0b', '#10b981', '#1e3a8a', '#fafafa', '#111827']) {
            for (const ground of ['dark', 'light'] as const) {
                const fit = fitAccentForGround(brand, ground);
                expect(fit, `${brand} ${ground}`).toBeTruthy();
                const ink = brandInk(fit!.color)!.ink;
                expect(contrastRatio(ink, fit!.color), `${brand} ${ground}`).toBeGreaterThanOrEqual(AA_BODY);
                // and never worse than the ground's ink it replaces
                expect(contrastRatio(ink, fit!.color), `${brand} ${ground}`).toBeGreaterThanOrEqual(contrastRatio(ground === 'dark' ? darkHex('ground') : hex('ground'), fit!.color) - 0.05);
            }
        }
        // the warn tick's ground ink reads on the warn fill on both grounds
        expect(contrastRatio(hex('ground'), hex('warn'))).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(darkHex('ground'), darkHex('warn'))).toBeGreaterThanOrEqual(AA_BODY);
    });
    it('the pick ink is the ground on dark, value for value (the tick as it always drew), and the on-accent ink on light', () => {
        expect(defaults['--sf-pick-ink']).toBe('var(--sf-ground)');
        expect(nestedDark['--sf-pick-ink']).toBe('var(--sf-ground)');
        expect(light['--sf-pick-ink']).toBe('var(--sf-on-accent)');
        expect(darkHex('ground')).toBe('#060a12');
        // the ground reads on the house accent and on every org's dark fit of the sweep
        expect(contrastRatio(darkHex('ground'), darkHex('accent'))).toBeGreaterThanOrEqual(AA_BODY);
        for (const brand of ['#4cc3f5', '#8b7ff0', '#e11d48', '#f59e0b', '#10b981', '#1e3a8a', '#fafafa', '#111827']) {
            const fit = fitAccentForGround(brand, 'dark')!;
            expect(contrastRatio(darkHex('ground'), fit.color), brand).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
});

describe('Ribbon: the sheen lights the weave from above on both grounds', () => {
    it('the sheen reads the sheen and shade tokens, never the ink and the ground', () => {
        const sheen = classesAt(renderToStaticMarkup(React.createElement(Ribbon, { name: 'Distinguished Service' })), /data-ribbon-sheen=/);
        expect(sheen).toEqual(expect.arrayContaining([...SHEEN]));
        for (const c of WAS_SHEEN) expect(sheen).not.toContain(c);
    });
    it('each stop is the stop it drew with the token renamed, and on every dark root the tokens are the ink and the ground themselves', () => {
        for (const [now, was] of [['from-sheen/30', 'from-ink/30'], ['via-shade/10', 'via-ground/10'], ['to-shade/55', 'to-ground/55']]) {
            const rule = ruleFor(built, now);
            expect(rule, now).toContain(`var(--sf-${now.includes('sheen') ? 'sheen' : 'shade'})`);
            expect(rule.replace(/--sf-sheen/g, '--sf-ink').replace(/--sf-shade/g, '--sf-ground'), now).toBe(ruleFor(built, was));
        }
        for (const dark of [defaults, nestedDark]) {
            expect(dark['--sf-sheen']).toBe('var(--sf-ink)');
            expect(dark['--sf-shade']).toBe('var(--sf-ground)');
        }
        // the dark console root declares neither: the [data-surface] default reads ITS ink and ground
        expect(consoleDark['--sf-sheen']).toBeUndefined();
        expect(consoleDark['--sf-shade']).toBeUndefined();
    });
    it('on light the top of every stripe is lighter than the stripe and its foot darker, and the foot stands off the page and the panel', () => {
        const [sheen, sheenAlpha] = colourOf(light['--sf-sheen']);
        const [shade, shadeAlpha] = colourOf(light['--sf-shade']);
        expect(sheen).toBe('#ffffff');
        expect(light['--sf-shade']).toBe(light['--sf-scrim']);
        for (const cls of RIBBON_HUES) {
            const stripe = hex(cls.slice(3));
            const top = over(sheen, stripe, sheenAlpha * 0.3);
            const foot = over(shade, stripe, shadeAlpha * 0.55);
            expect(lum(top), `${cls} top`).toBeGreaterThan(lum(stripe));
            expect(lum(foot), `${cls} foot`).toBeLessThan(lum(stripe));
            for (const under of ['panel', 'ground']) expect(contrastRatio(foot, hex(under)), `${cls} foot on ${under}`).toBeGreaterThanOrEqual(3);
            // the dark pair on light: the ink darkens the top, the ground washes the foot toward the page
            expect(lum(over(hex('ink'), stripe, 0.3)), `${cls} top with the ink`).toBeLessThan(lum(stripe));
            expect(lum(over(hex('ground'), stripe, 0.55)), `${cls} foot with the ground`).toBeGreaterThan(lum(stripe));
        }
        expect(Math.min(...RIBBON_HUES.map((c) => contrastRatio(over(hex('ground'), hex(c.slice(3)), 0.55), hex('panel'))))).toBeLessThan(3);
    });
});

describe('measured and left as they are: the words on a hue\'s fill or wash read on light through the tokens', () => {
    it('VerdictCell: a chosen word is the ground on the ok or warn fill (5.7:1 and up on light, 10:1 and up on dark)', () => {
        for (const verdict of ['competent', 'not_yet_competent'] as const) {
            const html = renderToStaticMarkup(React.createElement(VerdictCell, { verdict, label: 'Hold a frequency', onVerdict: () => undefined }));
            const on = classesAt(html, /aria-checked="true"/);
            const fill = verdict === 'competent' ? 'ok' : 'warn';
            expect(on).toEqual(expect.arrayContaining([`bg-${fill}`, 'text-ground']));
            expect(contrastRatio(hex('ground'), hex(fill)), `light ${fill}`).toBeGreaterThanOrEqual(5.5);
            expect(contrastRatio(darkHex('ground'), darkHex(fill)), `dark ${fill}`).toBeGreaterThanOrEqual(10);
        }
    });
    it('LoanCard\'s overdue mark and RepairCard\'s marks: each hue on its own 10% wash over the panel', () => {
        const loan = renderToStaticMarkup(React.createElement(LoanCard, { hull: 'SECOND WIND', lentBy: 'M. Sovik', heldBy: 'D. Okonkwo', outSince: '1 Dec', dueBack: '5 Dec', wentOut: { word: 'Sound', tone: 'ok' }, overdueDays: 3 }));
        expect(classesAt(loan, /data-loan-overdue=/)).toEqual(expect.arrayContaining(['text-warn', 'bg-warn/10']));
        for (const tone of ['warn', 'ok', 'risk', 'info'] as const) {
            const repair = renderToStaticMarkup(React.createElement(RepairCard, { hull: 'SECOND WIND', mark: { text: 'Raised 11 days ago', tone } }));
            expect(classesAt(repair, /data-repair-mark=/)).toEqual(expect.arrayContaining([`text-${tone}`, `bg-${tone}/10`]));
            const r = contrastRatio(hex(tone), over(hex(tone), hex('panel'), 0.1));
            expect(r, `${tone}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
    it('the uplift notice: its rows on the ground body, the lead on accent-soft and owed work on warn/8', () => {
        const html = renderToStaticMarkup(React.createElement(UpliftNotice, {
            version: '16.0', lead: 'Two things changed.', onDismiss: () => undefined, onChangelog: () => undefined,
            items: [
                { key: 'a', tag: 'Duty', icon: 'fa-clock', title: 'Your shifts moved', body: 'They are on the week now.' },
                { key: 'b', tag: 'Notices', icon: 'fa-bell', title: 'A vote is owed', body: 'It waits on you.', alsoInNotices: true },
            ],
        }));
        const rows = classesOfAll(html, /data-uplift-item=/);
        expect(rows[0]).toEqual(expect.arrayContaining(['bg-accent-soft']));
        expect(rows[1]).toEqual(expect.arrayContaining(['bg-warn/8']));
        const [soft, softAlpha] = colourOf(light['--sf-accent-soft']);
        const lead = over(soft, hex('ground'), softAlpha);
        const owed = over(hex('warn'), hex('ground'), 0.08);
        for (const word of ['ink', 'ink-2', 'mute', 'dim', 'accent']) {
            expect(contrastRatio(hex(word), lead), `${word} on the lead row`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(hex(word), owed), `${word} on an owed row`).toBeGreaterThanOrEqual(AA_BODY);
        }
        expect(contrastRatio(hex('warn'), owed), 'the owed glyph').toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(hex('on-accent'), hex('accent')), 'Got it').toBeGreaterThanOrEqual(AA_BODY);
    });
});
