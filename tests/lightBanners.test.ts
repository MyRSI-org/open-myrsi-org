// @vitest-environment node
// The banners, lock screens, platform notices and the emergency message on the light ground, on the BUILT css: the project's own
// Tailwind 4 compiler builds index.css with the utilities these parts write, and the pairs below are measured on what it ships
// (the redesign's trap: a colour remap passes tsc, eslint, vitest and the build while drawing wrong). Each part is rendered
// (react-dom/server) so the pair measured is the pair it draws.
//   - the wash scale (styles/surfaces.css `--sf-wash-scale`): a hue's wash that other washes and inks stand on is written at
//     the alpha it drew times the scale, 1 on dark (rule for rule what the plain alpha drew), .5 on light;
//   - an emergency message's band: the Acknowledged chip's word on its own wash over the band and the pill's word on the band
//     ("+{n} more", hovered too) fall under 4.5:1 at the dark strength on light, and clear it at the scaled one;
//   - the takeover: its kicker's alert word at the glow's heart, 4.2:1 on light at 20%, clears at the scaled glow;
//   - MyRSI's closed page stands on the ground the page wore (light only where the body is), its late box's faint stamp
//     clears at the scaled wash, and its band, chip, column and window read on light; the outage page wears the body's;
//   - MyRSI's violet on the notice slot's "more" row and every ring of the slot and the maintenance strip takes the deeper
//     literal through `ground-light:` (the dark violets are 1.5 to 2.7:1 on the light page and panel);
//   - the over-cap grace strip reads on light as drawn (its glyph on its round plate is a glyph: 3:1).
// Killed by: a band, pill or glow back on a plain alpha; a light wash scale over .5 or a dark one not 1; the closed page on a
// fixed dark root inside a light body, or a light root on a dark one; the slot's word or a ring back on the dark violet alone.

import { describe, it, expect, beforeAll, vi, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile } from '@tailwindcss/node';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { MARK_FLOOR } from '../lib/orgTheme';
import { KIND_SPEC, type PlatformNoticeKind } from '../lib/platformNotices';
import type { PublicMaintenanceWindow } from '../lib/maintenanceWindow';
import type { EamLine, LiveEam, PlatformNotice as Notice } from '../types';
import { timeBudget } from './helpers/timeBudget';

const h = vi.hoisted(() => ({
    notices: [] as unknown[],
    fmt: Object.assign((iso?: string | null) => String(iso ?? ''), { prefs: { timezone: 'UTC', dateFormat: 'iso_24h' } }),
}));
vi.mock('../services/platformStatus', () => ({ STATUS_POLL_MS: 30_000, fetchPlatformStatus: async () => null }));
vi.mock('../contexts/ConfigContext', () => ({ useConfig: () => ({ platformNotices: h.notices, releaseBriefing: null, maintenance: null }) }));
vi.mock('../contexts/AuthContext', () => ({ useFormatDate: () => h.fmt, useAuth: () => ({ currentUser: { id: 7, roleId: 2 } }) }));
vi.mock('../contexts/DataContext', () => ({ useData: () => ({ orgMeta: { clientRoleId: 1 } }) }));
vi.mock('../contexts/NavigationContext', () => ({ useNavigation: () => ({ setActiveView: () => undefined }) }));

const { default: EamBand, EAM_BAND_WASH, EAM_PILL_WASH } = await import('../components/eam/EamBand');
const { EamTakeoverView } = await import('../components/eam/EamTakeover');
const { default: PlatformDownScreen } = await import('../components/ui/PlatformDownScreen');
const { default: PlatformOutageScreen } = await import('../components/ui/PlatformOutageScreen');
const { default: MaintenanceStrip, MaintenanceLine } = await import('../components/ui/MaintenanceStrip');
const { default: PlatformNoticeSlot } = await import('../components/ui/PlatformNoticeSlot');
const { default: OverCapGraceBanner } = await import('../components/ui/OverCapGraceBanner');

const ROOT = join(__dirname, '..');
const SCALE = 'var(--sf-wash-scale)';
/** Each scaled wash and the plain alpha it replaced, with the alpha it drew on dark. */
const SCALED: ReadonlyArray<[scaled: string, plain: string, alpha: number]> = [
    ['bg-alert/[calc(8%*var(--sf-wash-scale))]', 'bg-alert/8', 0.08],
    ['bg-alert/[calc(10%*var(--sf-wash-scale))]', 'bg-alert/10', 0.1],
    ['hover:bg-alert/[calc(15%*var(--sf-wash-scale))]', 'hover:bg-alert/15', 0.15],
    ['from-alert/[calc(20%*var(--sf-wash-scale))]', 'from-alert/20', 0.2],
    ['bg-warn/[calc(8%*var(--sf-wash-scale))]', 'bg-warn/8', 0.08],
];
const GLOW = SCALED[3][0];
const LATE_BOX = SCALED[4][0];
const RING = 'focus-visible:outline-platform';
const RING_DEEP = 'ground-light:focus-visible:outline-platform-deep';
const WORD_DEEP = 'ground-light:text-platform-deep';
const PLATFORM = { dark: '#a78bfa', dark2: '#c4b5fd', deep: '#6d28d9' };

const CANDIDATES = [...SCALED.flatMap(([s, p]) => [s, p]), RING, RING_DEEP, 'text-platform-2', WORD_DEEP, 'bg-platform-soft'];

const LIGHT = "[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']";
const NESTED_DARK = "[data-surface='console'] [data-ground='dark']";
const LIGHT_ONLY = ":where([data-ground='light'], [data-ground='light'] *):not(:where([data-ground='light'] [data-ground='dark'], [data-ground='light'] [data-ground='dark'] *))";

function blockAt(s: string, open: number): string {
    let depth = 0;
    for (let i = open; i < s.length; i++) {
        if (s[i] === '{') depth++;
        if (s[i] === '}' && --depth === 0) return s.slice(open + 1, i);
    }
    throw new Error('unbalanced braces');
}
/** A class as the sheet's selector writes it (Tailwind escapes these with a backslash). */
const cssEscape = (cls: string): string => cls.replace(/[/:()[\],.%*]/g, (m) => `\\${m}`);
const regexEscape = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** Where a class's rule starts in the built sheet (its selector, variants included), -1 when it built nothing. */
const ruleAt = (built: string, cls: string): number => built.search(new RegExp(`\\.${regexEscape(cssEscape(cls))}[ :{]`));
/** The rule a class compiles to (nested blocks flattened), '' when it built nothing. */
function ruleFor(built: string, cls: string): string {
    const at = ruleAt(built, cls);
    return at < 0 ? '' : blockAt(built, built.indexOf('{', at)).replace(/\s+/g, ' ').trim();
}
/** Every rule a class compiles to, in order (a hover's colour-mix sits in a rule of its own under @supports). */
function rulesFor(built: string, cls: string): string {
    const re = new RegExp(`\\.${regexEscape(cssEscape(cls))}[ :{]`, 'g');
    return [...built.matchAll(re)].map((m) => blockAt(built, built.indexOf('{', m.index)).replace(/\s+/g, ' ').trim()).join(' | ');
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
function colourOf(v: string): string {
    if (/^#[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
    const m = /^rgb\((\d+) (\d+) (\d+)\)$/.exec(v);
    expect(m, `not an opaque colour: ${v}`).toBeTruthy();
    return '#' + [m![1], m![2], m![3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('');
}
/** `fg` at `alpha` over the opaque `bg`, as the opaque hex the browser paints. */
function over(fg: string, bg: string, alpha: number): string {
    const ch = (x: string) => [1, 3, 5].map((i) => parseInt(x.slice(i, i + 2), 16));
    const [x, y] = [ch(fg), ch(bg)];
    return '#' + x.map((v, i) => Math.round(v * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
}
/** CSS brightness(k) on an sRGB colour (the takeover's hovered Acknowledge brightens its fill and its word alike). */
const brighten = (hex: string, k: number): string =>
    '#' + [1, 3, 5].map((i) => Math.min(255, Math.round(parseInt(hex.slice(i, i + 2), 16) * k)).toString(16).padStart(2, '0')).join('');
/** Every element in `html` that carries `marker` (an attribute or a class), as its class list. */
function classesOfAll(html: string, marker: RegExp): string[][] {
    return [...html.matchAll(/<[a-z][a-z0-9]*\b[^>]*>/g)].map((m) => m[0]).filter((t) => marker.test(t))
        .map((tag) => ((/class="([^"]*)"/.exec(tag))?.[1] ?? '').replace(/&amp;/g, '&').split(/\s+/).filter(Boolean));
}
function classesAt(html: string, marker: RegExp): string[] {
    const all = classesOfAll(html, marker);
    expect(all.length, `no element matching ${marker}`).toBeGreaterThan(0);
    return all[0];
}
/** The ink tokens an element's classes write (`text-ink`, `text-faint`, ...; a variant's or an arbitrary value's excluded). */
const inksOf = (cls: readonly string[]): string[] => cls.map((c) => /^text-(ink|ink-2|mute|dim|faint|ok|warn|risk|alert|info)$/.exec(c)?.[1]).filter((t): t is string => !!t);

let built = '';
let light: Record<string, string> = {};
let defaults: Record<string, string> = {};
let nestedDark: Record<string, string> = {};
let consoleDark: Record<string, string> = {};
/** A token as the opaque hex it paints on light, and on dark (the console root's, else the [data-surface] default's). */
const hex = (token: string): string => colourOf(light[`--sf-${token}`] ?? '');
const darkHex = (token: string): string => colourOf(consoleDark[`--sf-${token}`] ?? defaults[`--sf-${token}`] ?? '');
const lightScale = (): number => Number(light['--sf-wash-scale']);

beforeAll(async () => {
    const c = await compile(readFileSync(join(ROOT, 'index.css'), 'utf8'), { base: ROOT, onDependency() {} });
    built = c.build(CANDIDATES).replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    light = tokensOf(built, LIGHT);
    defaults = tokensOf(built, '[data-surface]');
    nestedDark = tokensOf(built, NESTED_DARK);
    consoleDark = tokensOf(built, "[data-surface='console']");
}, timeBudget(60_000));

afterEach(() => {
    vi.unstubAllGlobals();
    h.notices = [];
});

describe('the wash scale: times one on dark, half on light', () => {
    it('is 1 on every dark root (the console root declares none) and .5 on light', () => {
        for (const dark of [defaults, nestedDark]) expect(dark['--sf-wash-scale']).toBe('1');
        expect(consoleDark['--sf-wash-scale']).toBeUndefined();
        expect(light['--sf-wash-scale']).toBe('0.5');
    });
    it('each scaled wash compiles to the plain alpha\'s rule with the scale in it: rule for rule what it drew on dark', () => {
        for (const [scaled, plain, alpha] of SCALED) {
            const rule = rulesFor(built, scaled);
            const pct = `${Math.round(alpha * 100)}%`;
            expect(rule, scaled).toContain(`calc(${pct} * ${SCALE})`);
            expect(rule.replaceAll(`calc(${pct} * ${SCALE})`, pct), scaled).toBe(rulesFor(built, plain));
        }
    });
});

const T0 = Date.parse('2026-10-02T20:14:02.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const line = (over: Partial<EamLine> = {}): EamLine => ({
    id: 'aaaaaaaa-0000-4000-8000-000000000001', kind: 'send', rev: 1, body: 'Break off and RTB. All wings to Port Olisar.', templateKey: 'rtb',
    sender: { id: 2, name: 'Kael Drexler' }, at: iso(T0), ...over,
});
const thread = (over: Partial<LiveEam> = {}): LiveEam => ({
    id: '0f1e2d3c-4b5a-4c6d-8e7f-9a0b1c2d3e4f', rev: 1, sentAt: iso(T0), updatedAt: iso(T0), live: true, lines: [line()], stoodDown: null,
    you: { ackedRev: 1, sender: false }, acks: { count: 23, of: 41 }, ...over,
});
const noop = () => undefined;
const band = (eam: LiveEam, more = true) => renderToStaticMarkup(React.createElement(EamBand, {
    eam, now: T0 + 5_000, timezone: 'UTC', holder: true, ackState: undefined,
    onAcknowledge: noop, onRetryAck: noop, onWhoDidntGetIt: noop, onStandDown: noop, onHide: noop,
    more: more ? { count: 2, open: false, controls: 'rest', onToggle: noop } : undefined,
}));

describe('an emergency message\'s band: its wash and its pills at the wash scale', () => {
    it('the band, "+{n} more" and its hover wear the scaled washes, never a plain alpha', () => {
        const html = band(thread());
        const article = classesAt(html, /data-testid="eam-band"/);
        expect(article).toEqual(expect.arrayContaining(EAM_BAND_WASH.split(' ')));
        const pill = classesAt(html, /data-testid="eam-band-more"/);
        expect(pill).toEqual(expect.arrayContaining(EAM_PILL_WASH.split(' ')));
        for (const c of [article, pill]) expect(c.filter((x) => /^(hover:)?bg-alert\/\d+$/.test(x))).toEqual([]);
        expect(EAM_BAND_WASH).toBe(SCALED[0][0]);
        expect(EAM_PILL_WASH).toBe(`${SCALED[1][0]} ${SCALED[2][0]}`);
    });
    it('on light every word the band draws clears 4.5:1 on it, the Acknowledged chip\'s on its own wash and the pill\'s hovered; at the dark strength they do not', () => {
        const html = band(thread());
        const s = lightScale();
        const onBand = (alpha: number) => over(hex('alert'), hex('ground'), alpha);
        const at = onBand(0.08 * s);
        const words = [...new Set(classesOfAll(html, /class="[^"]*text-/).flatMap(inksOf))];
        expect(words).toEqual(expect.arrayContaining(['alert', 'mute', 'ink', 'ink-2']));
        for (const w of [...words, 'warn']) expect(contrastRatio(hex(w), at), `${w} on the band`).toBeGreaterThanOrEqual(AA_BODY);
        // the Acknowledged chip (the kit's ok chip: its word on its own 10% wash) on the band
        const chip = classesAt(html, /bg-ok\/10/);
        expect(chip).toEqual(expect.arrayContaining(['text-ok', 'bg-ok/10']));
        const chipOn = (b: string) => contrastRatio(hex('ok'), over(hex('ok'), b, 0.1));
        expect(chipOn(at), 'the chip at the scaled band').toBeGreaterThanOrEqual(AA_BODY);
        expect(chipOn(onBand(0.08)), 'the chip at 8%').toBeLessThan(AA_BODY);
        // the pill's word, at rest and hovered
        for (const pill of [0.1, 0.15]) {
            expect(contrastRatio(hex('alert'), over(hex('alert'), at, pill * s)), `the pill at ${pill}, scaled`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(hex('alert'), over(hex('alert'), onBand(0.08), pill)), `the pill at ${pill} on 8%`).toBeLessThan(AA_BODY);
        }
        // its edge and its ring, the alert itself, stand off the band at 3:1
        expect(contrastRatio(hex('alert'), at)).toBeGreaterThanOrEqual(MARK_FLOOR);
    });
    it('Acknowledge (owed): the ground on the alert fill, 4.5:1 on both grounds', () => {
        const html = band(thread({ you: { ackedRev: null, sender: false } }), false);
        const ack = classesOfAll(html, /<button /).find((c) => c.includes('bg-alert'));
        expect(ack).toEqual(expect.arrayContaining(['bg-alert', 'text-ground']));
        expect(contrastRatio(hex('ground'), hex('alert'))).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(darkHex('ground'), darkHex('alert'))).toBeGreaterThanOrEqual(AA_BODY);
    });
    it('on dark the band is as drawn: its words and the chip at 8%, the pill at 10% and 15%', () => {
        const at = over(darkHex('alert'), darkHex('ground'), 0.08);
        for (const w of ['alert', 'mute', 'ink', 'ink-2', 'warn']) expect(contrastRatio(darkHex(w), at), w).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(darkHex('ok'), over(darkHex('ok'), at, 0.1))).toBeGreaterThanOrEqual(AA_BODY);
        for (const pill of [0.1, 0.15]) expect(contrastRatio(darkHex('alert'), over(darkHex('alert'), at, pill))).toBeGreaterThanOrEqual(AA_BODY);
    });
});

describe('the takeover: the alarm\'s glow at the wash scale', () => {
    const view = () => renderToStaticMarkup(React.createElement(EamTakeoverView, {
        eam: thread({
            you: { ackedRev: null, sender: false },
            stoodDown: { at: iso(T0 + 60_000), rev: 2, by: { id: 2, name: 'Kael Drexler' } },
        }),
        orgName: 'Jim’s Rescue', timezone: 'UTC', toneState: 'playing', onAcknowledge: noop,
    }));
    it('the panel\'s glow is the scaled alert, never the plain 20%', () => {
        const panel = classesAt(view(), /data-testid="eam-takeover-panel"/);
        expect(panel).toEqual(expect.arrayContaining(['bg-radial-[at_50%_0%]', GLOW, 'to-ground']));
        expect(panel).not.toContain('from-alert/20');
    });
    it('on light every word clears 4.5:1 at the glow\'s heart, where the kicker at 20% does not; the tone chip and Acknowledge read', () => {
        const html = view();
        const heart = over(hex('alert'), hex('ground'), 0.2 * lightScale());
        const words = [...new Set(classesOfAll(html, /class="[^"]*text-/).flatMap(inksOf))];
        expect(words).toEqual(expect.arrayContaining(['alert', 'mute', 'ink', 'ink-2']));
        for (const w of words) expect(contrastRatio(hex(w), heart), `${w} at the heart`).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(hex('alert'), over(hex('alert'), hex('ground'), 0.2)), 'the kicker at 20%').toBeLessThan(AA_BODY);
        // the tone chip: its word (ink) on its 10% wash over the heart; its glyph (alert) a glyph
        const tone = over(hex('alert'), heart, 0.1);
        expect(classesAt(html, /data-testid="eam-tone"/)).toEqual(expect.arrayContaining(['bg-alert/10']));
        expect(contrastRatio(hex('ink'), tone)).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(hex('alert'), tone)).toBeGreaterThanOrEqual(MARK_FLOOR);
        // Acknowledge, at rest and hovered (brightness 1.1 lifts its fill and its word alike)
        expect(classesAt(html, /data-testid="eam-acknowledge"/)).toEqual(expect.arrayContaining(['bg-alert', 'text-ground', 'hover:brightness-110']));
        for (const k of [1, 1.1]) expect(contrastRatio(brighten(hex('ground'), k), brighten(hex('alert'), k)), `Acknowledge at ${k}`).toBeGreaterThanOrEqual(AA_BODY);
    });
    it('on dark the glow is as drawn: every word clears 4.5:1 at 20%', () => {
        const heart = over(darkHex('alert'), darkHex('ground'), 0.2);
        for (const w of ['alert', 'mute', 'ink', 'ink-2']) expect(contrastRatio(darkHex(w), heart), w).toBeGreaterThanOrEqual(AA_BODY);
        for (const k of [1, 1.1]) expect(contrastRatio(brighten(darkHex('ground'), k), brighten(darkHex('alert'), k))).toBeGreaterThanOrEqual(AA_BODY);
    });
});

const W0 = Date.parse('2026-11-17T02:00:00.000Z');
const MIN = 60_000;
const win = (over: Partial<PublicMaintenanceWindow> = {}): PublicMaintenanceWindow => ({
    phase: 'closed', pauseAt: '2026-11-17T01:30:00.000Z', closeAt: '2026-11-17T02:00:00.000Z',
    expectedEnd: '2026-11-17T04:00:00.000Z', firstExpectedEnd: '2026-11-17T04:00:00.000Z',
    title: 'MyRSI is offline while we move the database', stillWorks: 'Nothing you filed is lost.',
    update: { words: 'The copy is at 80%.', at: '2026-11-17T03:00:00.000Z', nextAt: null }, reference: 'MNT-20261117', ...over,
});
const down = (now: number, bodyGround?: 'light') => {
    if (bodyGround) vi.stubGlobal('document', { body: { getAttribute: (n: string) => (n === 'data-ground' ? bodyGround : null) } });
    return renderToStaticMarkup(React.createElement(PlatformDownScreen, { window: win(), orgName: 'Jim’s Rescue', now }));
};

describe('MyRSI\'s closed page: on the ground the page wore', () => {
    it('its own console root wears light only where the body does (a member\'s or an org\'s light dashboard); the landing and the portal stay dark', () => {
        const root = (html: string) => /<main [^>]*data-testid="platform-down"[^>]*>/.exec(html)![0];
        expect(root(down(W0 + 30 * MIN))).toContain('data-surface="console"');
        expect(root(down(W0 + 30 * MIN))).not.toContain('data-ground');
        expect(root(down(W0 + 30 * MIN, 'light'))).toContain('data-ground="light"');
    });
    it('running late, its box\'s warn wash is scaled: on light the faint stamp and its words clear 4.5:1, where at 8% the stamp does not', () => {
        const html = down(W0 + 150 * MIN, 'light');
        const box = classesAt(html, /data-late="past"/);
        expect(box).toContain(LATE_BOX);
        expect(box).not.toContain('bg-warn/8');
        const stamp = classesAt(html, /data-updated=""/);
        expect(stamp).toContain('text-faint');
        const on = over(hex('warn'), hex('ground'), 0.08 * lightScale());
        for (const w of ['faint', 'ink', 'mute', 'warn']) expect(contrastRatio(hex(w), on), `${w} on the late box`).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(hex('faint'), over(hex('warn'), hex('ground'), 0.08)), 'the stamp at 8%').toBeLessThan(AA_BODY);
    });
    it('on light the band, its chip, the column, the window and an update on time read as drawn', () => {
        const html = down(W0 + 30 * MIN, 'light');
        // the header and the footer are the band: MyRSI, the reference (faint) and the clock (dim); the chip's info word on its 8% wash
        for (const w of ['faint', 'dim']) expect(contrastRatio(hex(w), hex('ground-2')), `${w} on the band`).toBeGreaterThanOrEqual(AA_BODY);
        expect(classesAt(html, /data-chip=""/)).toEqual(expect.arrayContaining(['bg-info/8']));
        expect(contrastRatio(hex('info'), over(hex('info'), hex('ground-2'), 0.08)), 'the chip').toBeGreaterThanOrEqual(AA_BODY);
        // the column on the page: the kicker (info), the heading (ink), what still works (mute), the closing line (faint)
        for (const w of ['info', 'ink', 'mute', 'faint']) expect(contrastRatio(hex(w), hex('ground')), `${w} on the page`).toBeGreaterThanOrEqual(AA_BODY);
        // the window on the panel: its labels (faint), its span (ink-2), the countdown (ink, info), the fixed lines (mute)
        for (const w of ['faint', 'ink-2', 'ink', 'info', 'warn', 'mute']) expect(contrastRatio(hex(w), hex('panel')), `${w} on the window`).toBeGreaterThanOrEqual(AA_BODY);
        // an update on time: its words (ink-2) and the stamp (faint) on the 5% info wash
        expect(classesAt(html, /data-update=""/)).toEqual(expect.arrayContaining(['bg-info/5']));
        for (const w of ['ink-2', 'faint']) expect(contrastRatio(hex(w), over(hex('info'), hex('ground'), 0.05)), `${w} on the update`).toBeGreaterThanOrEqual(AA_BODY);
    });
});

describe('MyRSI\'s outage page wears the body\'s ground and reads on light', () => {
    it('has no root of its own; its chip and its words clear 4.5:1 on the light page', () => {
        const html = renderToStaticMarkup(React.createElement(PlatformOutageScreen, { orgName: 'Jim’s Rescue', now: W0 }));
        const root = /<main [^>]*data-testid="platform-outage"[^>]*>/.exec(html)![0];
        expect(root).not.toContain('data-surface');
        expect(root).not.toContain('data-ground');
        expect(classesAt(html, /data-chip=""/)).toEqual(expect.arrayContaining(['text-risk', 'bg-risk/10']));
        expect(contrastRatio(hex('risk'), over(hex('risk'), hex('ground'), 0.1))).toBeGreaterThanOrEqual(AA_BODY);
        const words = [...new Set(classesOfAll(html, /class="[^"]*text-/).flatMap(inksOf))];
        expect(words).toEqual(expect.arrayContaining(['ink', 'ink-2', 'mute']));
        for (const w of words) expect(contrastRatio(hex(w), hex('ground')), w).toBeGreaterThanOrEqual(AA_BODY);
        // Its labels (mute) and words (ink) on its 5% risk wash
        for (const w of ['mute', 'ink']) expect(contrastRatio(hex(w), over(hex('risk'), hex('ground'), 0.05))).toBeGreaterThanOrEqual(AA_BODY);
    });
});

describe('MyRSI\'s violet on the maintenance strip and the notice slot: the deeper literal on light', () => {
    it('every ring of the strip (its Dismiss, the folded line) is the violet and, inside a light root, the deeper one', () => {
        const window = win({ phase: 'paused' });
        const strips = [
            renderToStaticMarkup(React.createElement(MaintenanceStrip, { window, kind: 'heads-up', now: W0 - 60 * MIN, onDismiss: noop })),
            renderToStaticMarkup(React.createElement(MaintenanceLine, { window, kind: 'paused', now: W0 - 10 * MIN, onOpen: noop })),
        ];
        for (const html of strips) {
            const rings = classesOfAll(html, /<button /);
            expect(rings.length).toBeGreaterThan(0);
            for (const c of rings) expect(c).toEqual(expect.arrayContaining([RING, RING_DEEP]));
        }
        // its words on the panel (light)
        const words = [...new Set(strips.flatMap((html) => classesOfAll(html, /class="[^"]*text-/).flatMap(inksOf)))];
        expect(words).toEqual(expect.arrayContaining(['info', 'ink', 'mute']));
        for (const w of words) expect(contrastRatio(hex(w), hex('panel')), w).toBeGreaterThanOrEqual(AA_BODY);
    });
    const notice = (kind: PlatformNoticeKind): Notice => ({
        id: `n-${kind}`, kind, title: `The ${kind} title`, content: '', type: KIND_SPEC[kind].legacyType, audience: 'members',
        createdAt: '2026-10-04T10:00:00Z', expiresAt: null, component: 'voice', stillWorks: `What still works on the ${kind}.`,
        startsAt: null, endsAt: null, policyPath: null, updatedAt: '2026-10-04T10:00:00Z',
    });
    it('the slot\'s bands and its "more" row: the word and every ring take the deeper violet inside a light root', () => {
        h.notices = [notice('incident'), notice('degraded'), notice('resolved'), notice('release')];
        const html = renderToStaticMarkup(React.createElement(PlatformNoticeSlot, { now: Date.parse('2026-10-04T12:00:00Z') }));
        const bands = classesOfAll(html, /data-notice-id=/);
        expect(bands.length).toBe(2);
        for (const c of bands) expect(c).toEqual(expect.arrayContaining([RING, RING_DEEP]));
        const more = classesAt(html, /data-testid="platform-notice-more"/);
        expect(more).toEqual(expect.arrayContaining(['text-platform-2', WORD_DEEP, RING, RING_DEEP]));
    });
    it('the built rules: each literal only inside the nearest light root and after its base; on light the deeper one reads where the dark ones do not', () => {
        for (const [base, deep, decl] of [[RING, RING_DEEP, 'outline-color: #6d28d9;'], ['text-platform-2', WORD_DEEP, 'color: #6d28d9;']] as const) {
            expect(ruleFor(built, deep)).toContain(decl);
            expect(selectorOf(built, deep)).toContain(LIGHT_ONLY);
            expect(ruleAt(built, base), base).toBeGreaterThan(-1);
            expect(ruleAt(built, base), `${base} before ${deep}`).toBeLessThan(ruleAt(built, deep));
        }
        // the "more" row's word on its violet wash over the page; the rings against the page (the slot) and the panel (the strip)
        const soft = over(PLATFORM.dark, hex('ground'), 0.1);
        expect(ruleFor(built, 'bg-platform-soft')).toContain('rgb(167 139 250 / 0.1)');
        expect(contrastRatio(PLATFORM.deep, soft)).toBeGreaterThanOrEqual(AA_BODY);
        expect(contrastRatio(PLATFORM.dark2, soft)).toBeLessThan(2);
        for (const under of ['ground', 'panel']) {
            expect(contrastRatio(PLATFORM.deep, hex(under)), `deep ring on ${under}`).toBeGreaterThanOrEqual(MARK_FLOOR);
            expect(contrastRatio(PLATFORM.dark, hex(under)), `dark ring on ${under}`).toBeLessThan(MARK_FLOOR);
        }
        // on dark the row reads as drawn
        expect(contrastRatio(PLATFORM.dark2, over(PLATFORM.dark, darkHex('ground'), 0.1))).toBeGreaterThanOrEqual(AA_BODY);
    });
});

describe('the over-cap grace strip reads on light as drawn', () => {
    it('its words on its 10% warn wash over the page; its glyph on its round plate is a glyph (3:1)', () => {
        vi.stubGlobal('window', { location: { host: 'lyra.example.test', protocol: 'https:' } });
        const html = renderToStaticMarkup(React.createElement(OverCapGraceBanner, {
            memberCount: 54, memberLimit: 50, pricingTier: 'squadron', gracePeriodEndsAt: '2099-01-01T00:00:00Z', onOpenBulkDemote: noop,
        }));
        expect(classesAt(html, /data-testid="over-cap-grace"/)).toEqual(expect.arrayContaining(['bg-warn/10']));
        const strip = over(hex('warn'), hex('ground'), 0.1);
        for (const w of ['ink', 'ink-2', 'warn']) expect(contrastRatio(hex(w), strip), w).toBeGreaterThanOrEqual(AA_BODY);
        expect(classesAt(html, /bg-warn\/15/)).toEqual(expect.arrayContaining(['bg-warn/15']));
        expect(contrastRatio(hex('warn'), over(hex('warn'), strip, 0.15)), 'the glyph on its plate').toBeGreaterThanOrEqual(MARK_FLOOR);
    });
});
