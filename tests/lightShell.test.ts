// @vitest-environment node
// The shell's shared parts on the light ground, on the BUILT css: the project's own Tailwind 4 compiler builds index.css with
// the utilities these parts write, and the pairs below are measured on what it ships (the redesign's trap: a colour remap
// passes tsc, eslint, vitest and the build while drawing wrong). Each part is rendered (react-dom/server) so the pair measured
// is the pair it draws.
//   - an award ribbon (the swatch, the preview plate and the medal in a list): on light every ribbon wears its hue's light
//     value, the violet through `ground-light:` (a literal, #c084fc fitted for a word on light), and a plate is a deep fill under
//     white ink whose foot keeps 90% of its hue (--sf-plate-foot): the near-black ink on the light green, blue and red was 2.7 to
//     2.8:1, and white over a foot faded to 55% into the white panel under 3.5:1;
//   - an off-duty member in a picker: the recede, .6 on dark as drawn (lifted to .9 on hover), none on light, where the rank
//     under the name falls under 3:1 at .6;
//   - the parody overlay (Only Citizens, the owner's question 9: its own look on both grounds): its pill's ink is its own
//     literal, the dark console's ground it wore as text-ground (near-white on light, 3.1:1 on the pinks); its hushed status line
//     holds .8 on dark and none on light, where ok at .8 on the band is under 4.5:1.
// The drawer's dim (Sidebar) is the scrim: tests/drawerA11y.test.tsx renders the real drawer; tests/lightGroundPairs.test.ts proves
// bg-scrim/75 is bg-ground/75 on dark and a dim on light.
// Killed by: a status plate back on to-<hue>/55 or the dark ink alone; the violet without its light literal, or that literal not
// the fit, or a variant before its base; a light plate-foot that takes white under 4.5:1 at the plate's foot; the off-duty row on a
// bare opacity-60 or a light recede under 1; the pill back on text-ground; the status line on a bare opacity-80.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { fitColourForGround, TEXT_FLOOR, MARK_FLOOR, INK_LIGHT } from '../lib/orgTheme';
import { AWARD_RIBBONS, type AwardRibbon } from '../lib/awards';
import { timeBudget } from './helpers/timeBudget';
import type { User } from '../types';

const h = vi.hoisted(() => ({ members: [] as unknown[] }));
vi.mock('../contexts/MembersContext', () => ({
    useMembers: () => ({ members: h.members, units: [], ranks: [{ id: 1, name: 'Captain', sortOrder: 1 }], shiftFor: () => null }),
}));
vi.mock('../services/apiService', () => ({ default: { rpc: () => new Promise(() => undefined) } }));

const { RibbonPreview, RibbonSwatches } = await import('../components/common/AwardRibbon');
const { RIBBON_SKIN, ribbonText } = await import('../components/common/awardRibbonSkin');
const MemberPicker = (await import('../components/shared/MemberPicker')).default;
const OnlyCitizens = await import('../components/shared/OnlyCitizensOverlay');

const ROOT = join(__dirname, '..');
const FOOT = (hue: string) => `to-${hue}/(--sf-plate-foot)`;
const RECEDE = 'opacity-(--sf-recede)';
const RECEDE_HOVER = 'hover:opacity-[max(0.9,var(--sf-recede))]';
const HUSH_HOLD = 'opacity-[max(0.8,var(--sf-hush))]';
const VIOLET_DEEP = ['ground-light:bg-ribbon-violet-deep', 'ground-light:from-ribbon-violet-deep', 'ground-light:to-ribbon-violet-deep/(--sf-plate-foot)', 'ground-light:text-ribbon-violet-deep'] as const;
const INK_DEEP = 'ground-light:text-on-ribbon-deep';
const STATUS_RIBBONS = ['ok', 'info', 'risk'] as const;

const CANDIDATES = [
    ...STATUS_RIBBONS.flatMap((hue) => [FOOT(hue), `to-${hue}/55`, `from-${hue}`, `bg-${hue}`, `text-${hue}`]),
    'bg-ribbon-violet', 'from-ribbon-violet', FOOT('ribbon-violet'), 'to-ribbon-violet/55', 'text-ribbon-violet', ...VIOLET_DEEP,
    'text-on-ribbon', INK_DEEP, RECEDE, RECEDE_HOVER, 'opacity-60', 'hover:opacity-90', HUSH_HOLD, 'opacity-80', 'text-(--oc-ink)',
];

const LIGHT = "[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']";
const NESTED_DARK = "[data-surface='console'] [data-ground='dark']";
const LIGHT_ONLY = ":where([data-ground='light'], [data-ground='light'] *):not(:where([data-ground='light'] [data-ground='dark'], [data-ground='light'] [data-ground='dark'] *))";
const VIOLET = '#c084fc';
const ON_RIBBON = '#12161e';
/** Every light surface a preview plate, a swatch or a medal stands on. */
const UNDER = ['panel', 'panel-2', 'ground', 'well'] as const;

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
    const ch = (x: string) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
    const [x, y] = [ch(fg), ch(bg)];
    return '#' + x.map((v, i) => Math.round(v * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}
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
/** The literal colour a utility writes (`color: #884bbe;`, `--tw-gradient-from: #884bbe;`). */
const literalIn = (built: string, cls: string): string => {
    const m = /#[0-9a-f]{6}\b/i.exec(ruleFor(built, cls));
    expect(m, `${cls} writes no literal`).toBeTruthy();
    return m![0].toLowerCase();
};

let built = '';
let light: Record<string, string> = {};
let defaults: Record<string, string> = {};
let nestedDark: Record<string, string> = {};
let consoleDark: Record<string, string> = {};
/** A light token as the opaque hex it paints. */
const hex = (token: string): string => colourOf(light[`--sf-${token}`] ?? '')[0];
/** A dark console token: the console root's, else the [data-surface] default. */
const darkHex = (token: string): string => colourOf(consoleDark[`--sf-${token}`] ?? defaults[`--sf-${token}`] ?? '')[0];
const pct = (v: string): number => Number(v.replace('%', '')) / 100;

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(CANDIDATES).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    light = tokensOf(built, LIGHT);
    defaults = tokensOf(built, '[data-surface]');
    nestedDark = tokensOf(built, NESTED_DARK);
    consoleDark = tokensOf(built, "[data-surface='console']");
}, timeBudget(60_000));

const plate = (ribbon: AwardRibbon) => classesAt(renderToStaticMarkup(React.createElement(RibbonPreview, { name: 'Held the Screen', ribbon })), /data-testid="ribbon-plate"/);
const swatches = () => renderToStaticMarkup(React.createElement(RibbonSwatches, { value: 'violet', onChange: () => undefined }));

describe('an award ribbon on the light ground: each hue its light value, a deep plate under white ink', () => {
    it('the skin: the status three fade by the plate-foot token under the ink pair; violet adds its light literal to every part', () => {
        for (const hue of STATUS_RIBBONS) {
            const cls = plate(hue);
            expect(cls).toEqual(expect.arrayContaining([`from-${hue}`, FOOT(hue), 'text-on-ribbon', INK_DEEP]));
            expect(cls.filter((c) => /\/\d+$/.test(c)), hue).toEqual([]);
            expect(cls.filter((c) => c.startsWith('ground-light:')), hue).toEqual([INK_DEEP]);
        }
        expect(plate('violet')).toEqual(expect.arrayContaining(['from-ribbon-violet', FOOT('ribbon-violet'), VIOLET_DEEP[1], VIOLET_DEEP[2], 'text-on-ribbon', INK_DEEP]));
        expect(classesAt(swatches(), /data-testid="ribbon-violet"/)).toEqual(expect.arrayContaining(['bg-ribbon-violet', VIOLET_DEEP[0]]));
        expect(ribbonText('violet').split(' ')).toEqual(['text-ribbon-violet', VIOLET_DEEP[3]]);
        // the accent's plate is its own (the fitted accent to its deep end, its computed ink) and takes no light literal
        expect(plate('accent')).toEqual(expect.arrayContaining(['from-accent', 'to-accent-deep', 'text-on-accent']));
        expect(Object.values(RIBBON_SKIN.accent).join(' ')).not.toContain('ground-light:');
        for (const r of AWARD_RIBBONS) expect(ribbonText(r)).toBe(RIBBON_SKIN[r].mark);
    });

    it('on dark nothing moved: the foot reads the token, 55% on every dark root, rule for rule what to-<hue>/55 drew', () => {
        for (const dark of [defaults, nestedDark]) expect(dark['--sf-plate-foot']).toBe('55%');
        for (const hue of STATUS_RIBBONS) {
            const now = ruleFor(built, FOOT(hue));
            expect(now, hue).toContain(`color-mix(in oklab, var(--sf-${hue}) var(--sf-plate-foot), transparent)`);
            expect(now.replaceAll('var(--sf-plate-foot)', '55%'), hue).toBe(ruleFor(built, `to-${hue}/55`));
        }
        // the violet's literal: the same color-mix at 55% (the token's rule adds an opaque fallback for a browser with no color-mix)
        expect(ruleFor(built, FOOT('ribbon-violet'))).toContain(`color-mix(in oklab, ${VIOLET} var(--sf-plate-foot), transparent)`);
        expect(ruleFor(built, 'to-ribbon-violet/55')).toContain(`color-mix(in oklab, ${VIOLET} 55%, transparent)`);
        expect(literalIn(built, 'text-on-ribbon')).toBe(ON_RIBBON);
        expect(literalIn(built, 'bg-ribbon-violet')).toBe(VIOLET);
    });

    it('the light literals: only inside the nearest light root and after their base; the violet is #c084fc fitted for a word', () => {
        for (const cls of [...VIOLET_DEEP, INK_DEEP]) {
            expect(selectorOf(built, cls), cls).toContain(LIGHT_ONLY);
            expect(ruleFor(built, cls), cls).not.toMatch(/var\(--sf-(?!plate-foot)/);
        }
        for (const [base, deep] of [['bg-ribbon-violet', VIOLET_DEEP[0]], ['from-ribbon-violet', VIOLET_DEEP[1]], [FOOT('ribbon-violet'), VIOLET_DEEP[2]], ['text-ribbon-violet', VIOLET_DEEP[3]], ['text-on-ribbon', INK_DEEP]]) {
            expect(ruleAt(built, base), base).toBeGreaterThan(-1);
            expect(ruleAt(built, base), `${base} before ${deep}`).toBeLessThan(ruleAt(built, deep));
        }
        const deep = literalIn(built, VIOLET_DEEP[3]);
        for (const cls of VIOLET_DEEP) expect(literalIn(built, cls), cls).toBe(deep);
        expect(deep).toBe(fitColourForGround(VIOLET, 'light', TEXT_FLOOR)!.color);
        expect(literalIn(built, INK_DEEP)).toBe(INK_LIGHT);
        expect(light['--sf-plate-foot']).toBe('90%');
    });

    it('on light every plate\'s white ink clears 4.5:1 top to foot on every surface it stands on; the dark ink and the 55% foot do not', () => {
        const ink = literalIn(built, INK_DEEP);
        const foot = pct(light['--sf-plate-foot']);
        const lightHues: Record<string, string> = { ok: hex('ok'), info: hex('info'), risk: hex('risk'), violet: literalIn(built, VIOLET_DEEP[1]) };
        for (const [name, fill] of Object.entries(lightHues)) {
            for (const under of UNDER) {
                // the plate runs from its hue (alpha 1) to its hue at the foot's alpha over what is behind; white reads worst at the foot
                for (const alpha of [1, foot]) {
                    const r = contrastRatio(ink, over(fill, hex(under), alpha));
                    expect(r, `${name} at ${alpha} over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
                }
            }
            expect(contrastRatio(ink, over(fill, hex('panel'), 0.55)), `${name}: white at the dark 55% foot`).toBeLessThan(AA_BODY);
        }
        for (const hue of STATUS_RIBBONS) expect(contrastRatio(ON_RIBBON, hex(hue)), `the dark ink on the light ${hue}`).toBeLessThan(3);
    });

    it('on light the medal and the swatch: each hue\'s light value clears 4.5:1 as a word and 3:1 as a mark on every surface; #c084fc does not', () => {
        const deep = literalIn(built, VIOLET_DEEP[3]);
        for (const under of [...UNDER, 'ground-2']) {
            for (const fill of [hex('ok'), hex('info'), hex('risk'), deep]) {
                expect(contrastRatio(fill, hex(under)), `${fill} on ${under}`).toBeGreaterThanOrEqual(AA_BODY);
            }
        }
        expect(contrastRatio(VIOLET, hex('panel'))).toBeLessThan(MARK_FLOOR);
    });

    it('on dark the plates are as drawn: the dark ink on each hue and the violet at the top of the plate (the fill that carries the name)', () => {
        for (const fill of [darkHex('ok'), darkHex('info'), darkHex('risk'), VIOLET]) {
            expect(contrastRatio(ON_RIBBON, fill), fill).toBeGreaterThanOrEqual(AA_BODY);
        }
    });
});

const member = (id: number, name: string): User => ({
    id, name, avatarUrl: '', rsiHandle: name.toLowerCase().replace(/\s+/g, ''), role: 'Member', isDuty: false,
    permissions: [], createdAt: '', rank: { id: 1, name: 'Captain', sortOrder: 1 }, specializations: [],
} as unknown as User);

describe('MemberPicker: an off-duty member steps back by the recede, .6 on dark, none on light', () => {
    const picker = () => {
        h.members = [member(3, 'Cal Offduty'), member(4, 'Dee Offduty')];
        return renderToStaticMarkup(React.createElement(MemberPicker, { assignedIds: new Set<number>(), showOffDutyDefault: true, listOffDuty: true }));
    };
    const rowHtml = (html: string): string => {
        const at = html.indexOf('data-testid="off-duty-row"');
        expect(at, 'no off-duty row').toBeGreaterThan(-1);
        const next = html.indexOf('data-testid="off-duty-row"', at + 1);
        return html.slice(html.lastIndexOf('<', at), next < 0 ? undefined : html.lastIndexOf('<', next));
    };
    it('each off-duty row wears the token and its held hover, never a bare opacity', () => {
        const rows = classesOfAll(picker(), /data-testid="off-duty-row"/);
        expect(rows).toHaveLength(2);
        for (const c of rows) {
            expect(c).toEqual(expect.arrayContaining([RECEDE, RECEDE_HOVER]));
            expect(c.filter((x) => /^(hover:)?opacity-\d+$/.test(x))).toEqual([]);
        }
    });
    it('the rules read the token; on dark .6 and .9 on hover (what opacity-60 and hover:opacity-90 drew), on every dark root; on light none', () => {
        expect(ruleFor(built, RECEDE)).toBe('opacity: var(--sf-recede);');
        expect(ruleFor(built, 'opacity-60')).toBe('opacity: 60%;');
        expect(ruleFor(built, RECEDE_HOVER).replace(/\s/g, '')).toContain('opacity:max(0.9,var(--sf-recede))');
        expect(ruleFor(built, 'hover:opacity-90').replace(/\s/g, '')).toContain('opacity:90%');
        for (const dark of [defaults, nestedDark]) {
            expect(dark['--sf-recede']).toBe('0.6');
            expect(Math.max(0.9, Number(dark['--sf-recede']))).toBe(0.9);
        }
        expect(light['--sf-recede']).toBe('1');
    });
    it('on light every word the row draws clears 4.5:1 on the panel (the initials on their well too), where .6 takes the rank under 3:1', () => {
        const html = rowHtml(picker());
        const words = [...new Set([...html.matchAll(/\btext-(ink|ink-2|mute|dim|faint)\b/g)].map((m) => m[1]))];
        expect(words).toEqual(expect.arrayContaining(['ink', 'mute']));
        const recede = Number(light['--sf-recede']);
        for (const under of ['panel', 'panel-2'] as const) {
            for (const word of words) {
                const r = contrastRatio(over(hex(word), hex(under), recede), hex(under));
                expect(r, `${word} over ${under}: ${r.toFixed(2)}`).toBeGreaterThanOrEqual(AA_BODY);
            }
            expect(contrastRatio(over(hex('mute'), hex(under), recede), over(hex('well'), hex(under), recede)), `initials over ${under}`).toBeGreaterThanOrEqual(AA_BODY);
        }
        expect(html).toContain('bg-well');
        expect(contrastRatio(over(hex('mute'), hex('panel'), 0.6), hex('panel')), 'the rank at .6').toBeLessThan(3);
    });
});

describe('Only Citizens on both grounds: the parody keeps its own look', () => {
    const POST = { id: 'p1', image_url: '/p.png', caption: 'Out past the Aaron Halo', credit: null, display_order: 1, is_active: true, created_at: '', updated_at: '' };
    const card = () => renderToStaticMarkup(React.createElement(OnlyCitizens.FeedCard, { item: POST, unlocked: false, onToggle: () => undefined }));
    const overlay = () => renderToStaticMarkup(React.createElement(OnlyCitizens.default, { onClose: () => undefined }));
    const siteColours = (): Record<string, string> => {
        const style = /style="([^"]*--oc-a[^"]*)"/.exec(overlay());
        expect(style, 'the overlay sets its own colours').toBeTruthy();
        return Object.fromEntries(style![1].split(';').filter(Boolean).map((d) => d.split(':').map((s) => s.trim()) as [string, string]));
    };
    it('the pill writes its own ink, never the ground; its ink is the dark console\'s ground, value for value', () => {
        const pill = classesAt(card(), /from-\(--oc-a\)/);
        expect(pill).toContain('text-(--oc-ink)');
        expect(pill).not.toContain('text-ground');
        expect(ruleFor(built, 'text-(--oc-ink)')).toBe('color: var(--oc-ink);');
        expect(siteColours()['--oc-ink']).toBe(darkHex('ground'));
    });
    it('its ink clears 4.5:1 on both pinks on either ground; the light ground\'s token would not', () => {
        const oc = siteColours();
        for (const pink of [oc['--oc-a'], oc['--oc-b']]) {
            expect(contrastRatio(oc['--oc-ink'], pink), pink).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(hex('ground'), pink), `light ground on ${pink}`).toBeLessThan(AA_BODY);
        }
    });
    it('the status line holds .8 on dark (the hush .75) and none on light, where ok at .8 on the band is under 4.5:1', () => {
        const line = classesAt(overlay(), /class="mb-4 text-ok /);
        expect(line).toEqual(expect.arrayContaining(['text-ok', HUSH_HOLD]));
        expect(line).not.toContain('opacity-80');
        expect(ruleFor(built, HUSH_HOLD).replace(/\s/g, '')).toBe('opacity:max(0.8,var(--sf-hush));');
        for (const dark of [defaults, nestedDark]) expect(Math.max(0.8, Number(dark['--sf-hush']))).toBe(0.8);
        const step = Math.max(0.8, Number(light['--sf-hush']));
        expect(step).toBe(1);
        expect(contrastRatio(over(hex('ok'), hex('ground-2'), step), hex('ground-2'))).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(over(hex('ok'), hex('ground-2'), 0.8), hex('ground-2'))).toBeLessThan(AA_BODY);
    });
});
