import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { render, cleanup } from '@testing-library/react';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { hexToOklch } from '../lib/orgTheme';
import StandingMark from '../components/shared/ui/surface/StandingMark';
import WindowRail from '../components/shared/ui/surface/WindowRail';

// =============================================================================
// The six standings read apart where they are DRAWN. The parts are rendered and the classes they paint are resolved against
// the tokens of styles/surfaces.css (comments stripped, CRLF-safe), a translucent utility (`bg-caution/35`, or
// `bg-caution/(--sf-step-track)` at that ground's own alpha) composited over the rail's well, so a class or a token that
// drifts goes red here.
//   - Unknown is said in its own grey (dim), legible on every ground and panel, and kept apart from Clear's blue (in the
//     neutral ink they shared a lightness and a hue, 0.10 apart on dark; 1a draws them far apart);
//   - a decay path's un-run steps (Hostile, Caution, Watch: three warm hues side by side) read apart before they run;
//   - no step still to come paints the ended fill: a grey one (Unknown's dim, or a neutral one) least of all, and Clear's
//     blue track, which sits nearest the blue-grey ended fill, neither.
// The light ground (Intelligence is now drawn on light too, the member dashboard's light ground): light caution and warn were
// re-tuned with the light retune so the warm hues read apart at full strength there (a run, a dot, a word: caution 0.06 OKLab
// from risk, 0.1 from warn). A decay path's track still to come is the hue at the step-track alpha over the well
// (styles/surfaces.css, light mode area 5): 35% on dark, and on a near-white well no two legible warm hues reach the dark floor
// at 35% (these tokens give 0.034), so on light it is 50% (0.047 and 0.054), and the light ground holds the dark floor like every
// other.
// =============================================================================

const ROOT = resolve(__dirname, '..');
const css = readFileSync(join(ROOT, 'styles', 'surfaces.css'), 'utf8').replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.replace(/\s+/g, ' ').trim(), body }));
const block = (selector: string): Record<string, string> => {
    const hits = rules.filter((r) => r.sel === selector);
    expect(hits.length, `no rule for ${selector}`).toBeGreaterThan(0);
    const out: Record<string, string> = {};
    for (const r of hits) for (const decl of r.body.split(';')) {
        const i = decl.indexOf(':');
        if (i >= 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
    }
    return out;
};

const defaults = block('[data-surface]');
const light = block("[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']");
const nestedDark = block("[data-surface='console'] [data-ground='dark']");
/** Each ground's tokens, the surface's own over the [data-surface] defaults. the operator draws neither part (held below). */
const GROUNDS: Array<{ name: string; dark: boolean; tok: Record<string, string> }> = [
    ...(['console', 'landing'] as const).map((kind) => ({ name: `${kind} (dark)`, dark: true, tok: { ...defaults, ...block(`[data-surface='${kind}']`) } })),
    { name: 'console light', dark: false, tok: { ...defaults, ...light } },
    { name: 'dark under light', dark: true, tok: { ...defaults, ...nestedDark } },
];

const channels = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
/** `fg` at `alpha` composited over the opaque `bg`, as an opaque hex (what the browser paints). */
const over = (fg: string, bg: string, alpha: number): string => {
    const [x, y] = [channels(fg), channels(bg)];
    return '#' + x.map((v, i) => Math.round(v * alpha + y[i] * (1 - alpha)).toString(16).padStart(2, '0')).join('');
};
const deltaE = (a: string, b: string): number => {
    const [p, q] = [hexToOklch(a)!, hexToOklch(b)!];
    const lab = (o: { L: number; C: number; H: number }) => [o.L, o.C * Math.cos((o.H * Math.PI) / 180), o.C * Math.sin((o.H * Math.PI) / 180)];
    const [x, y] = [lab(p), lab(q)];
    return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]);
};

/**
 * The colour a `bg-<token>[/<pct>]` utility on an element paints over the rail's well, on a ground; an alpha written as a
 * surface token (`bg-caution/(--sf-step-track)`) is that ground's own value.
 */
const paints = (el: Element, tok: Record<string, string>): string => {
    const cls = el.className.split(/\s+/).find((c) => /^bg-[a-z-]+(\/(\d+|\(--sf-[a-z-]+\)))?$/.test(c) && c !== 'bg-transparent');
    expect(cls, `no background utility on ${el.outerHTML.slice(0, 80)}`).toBeTruthy();
    const [, name, pct, alphaToken] = /^bg-([a-z-]+)(?:\/(?:(\d+)|\((--sf-[a-z-]+)\)))?$/.exec(cls!)!;
    const hex = tok[`--sf-${name}`];
    expect(hex, `--sf-${name}`).toMatch(/^#[0-9a-f]{6}$/);
    const alpha = alphaToken ? tok[alphaToken] : pct ? `${pct}%` : '100%';
    expect(alpha, alphaToken ?? 'alpha').toMatch(/^\d+%$/);
    return over(hex, tok['--sf-well'], Number(alpha.slice(0, -1)) / 100);
};

afterEach(cleanup);

const T0 = Date.parse('2026-10-13T10:00:00Z');
const H = 3_600_000;
const at = (ms: number) => new Date(ms).toISOString();

describe('Unknown and Clear read apart (Unknown on dim)', () => {
    it('Unknown is legible on every ground and panel, and at least 0.12 from Clear in OKLab', () => {
        const { container } = render(<><StandingMark standing="unknown" /><StandingMark standing="clear" /></>);
        const [unknown, clear] = [...container.querySelectorAll('[data-standing-dot]')];
        for (const g of GROUNDS) {
            const [u, c] = [paints(unknown, g.tok), paints(clear, g.tok)];
            for (const bg of [g.tok['--sf-ground'], g.tok['--sf-panel']]) expect(contrastRatio(u, bg), `${g.name}: Unknown on ${bg}`).toBeGreaterThanOrEqual(AA_BODY);
            expect(deltaE(u, c), `${g.name}: Unknown against Clear`).toBeGreaterThanOrEqual(0.12);
        }
    });
});

describe('a decay path', () => {
    const rail = () => render(
        <WindowRail variant="decay" startsAt={at(T0 - 50 * H)} now={T0} label="x" prefs={{ timezone: 'UTC' }} segments={[
            { key: 'hostile', label: 'Hostile', endsAt: at(T0 - 20 * H) },
            { key: 'caution', label: 'Caution', endsAt: at(T0 + 40 * H) },
            { key: 'watch', label: 'Watch', endsAt: at(T0 + 80 * H) },
            { key: 'unknown', label: 'Unknown', endsAt: at(T0 + 120 * H) },
            { key: 'later', label: 'Later', endsAt: at(T0 + 160 * H) },
        ]} />,
    ).container;

    it('its warm steps still to come read apart on every ground, the light one too (Caution against Watch, and against Hostile)', () => {
        const c = rail();
        const track = (k: string) => c.querySelector(`[data-rail-part="${k}"]`)!;
        // Hostile here has run out; draw an un-run Hostile track beside them through the same rail with Hostile ahead.
        const { container: ahead } = render(<WindowRail variant="decay" startsAt={at(T0 + H)} now={T0} label="y" segments={[{ key: 'hostile', label: 'Hostile', endsAt: at(T0 + 9 * H) }]} />);
        const hostile = ahead.querySelector('[data-rail-part="hostile"]')!;
        expect(GROUNDS.some((g) => !g.dark)).toBe(true);
        for (const g of GROUNDS) {
            const [h, ca, w] = [paints(hostile, g.tok), paints(track('caution'), g.tok), paints(track('watch'), g.tok)];
            expect(deltaE(ca, w), `${g.name}: Caution track against Watch`).toBeGreaterThanOrEqual(0.045);
            expect(deltaE(ca, h), `${g.name}: Caution track against Hostile`).toBeGreaterThanOrEqual(0.045);
        }
    });

    it('on the light ground its warm runs read apart at full strength, and its warm tracks only through the light step-track', () => {
        const c = rail();
        const light = GROUNDS.find((g) => g.name === 'console light')!;
        const run = (k: string) => c.querySelector(`[data-rail-part="${k}"] [data-rail-run]`)!;
        const { container: ahead } = render(<WindowRail variant="decay" startsAt={at(T0 - 9 * H)} now={T0} label="w" segments={[
            { key: 'hostile', label: 'Hostile', endsAt: at(T0 + H) }, { key: 'caution', label: 'Caution', endsAt: at(T0 + 2 * H) }, { key: 'watch', label: 'Watch', endsAt: at(T0 + 3 * H) },
        ]} />);
        // the runs: the hue itself (a run that has started paints FILL over its track)
        const hostileRun = ahead.querySelector('[data-rail-part="hostile"] [data-rail-run]')!;
        const [h, ca, w] = [paints(hostileRun, light.tok), paints(run('caution'), light.tok), paints(run('watch'), light.tok)];
        expect(deltaE(ca, w), 'light: Caution run against Watch').toBeGreaterThanOrEqual(0.09);
        expect(deltaE(ca, h), 'light: Caution run against Hostile').toBeGreaterThanOrEqual(0.06);
        // the tracks: at the light step-track they hold the dark floor (the test above); at the dark 35% they would not
        const track = (k: string) => c.querySelector(`[data-rail-part="${k}"]`)!;
        const { container: next } = render(<WindowRail variant="decay" startsAt={at(T0 + H)} now={T0} label="v" segments={[{ key: 'hostile', label: 'Hostile', endsAt: at(T0 + 9 * H) }]} />);
        expect(light.tok['--sf-step-track']).toBe('50%');
        const atDark = { ...light.tok, '--sf-step-track': GROUNDS[0].tok['--sf-step-track'] };
        expect(atDark['--sf-step-track']).toBe('35%');
        const [th, tc, tw] = [paints(next.querySelector('[data-rail-part="hostile"]')!, atDark), paints(track('caution'), atDark), paints(track('watch'), atDark)];
        expect(Math.min(deltaE(tc, tw), deltaE(tc, th)), 'light at the dark 35%').toBeLessThan(0.045);
    });

    it('no step still to come paints the ended fill, on every ground (a grey one with room to spare)', () => {
        const c = rail();
        const ended = c.querySelector('[data-rail-part="hostile"] [data-rail-run]')!;
        const { container: more } = render(<WindowRail variant="decay" startsAt={at(T0 + H)} now={T0} label="z" segments={[
            { key: 'hostile', label: 'Hostile', endsAt: at(T0 + 2 * H) },
            { key: 'clear', label: 'Clear', endsAt: at(T0 + 3 * H) },
            { key: 'trusted', label: 'Trusted', endsAt: at(T0 + 4 * H) },
        ]} />);
        const ahead: Array<[string, Element, number]> = [
            ['unknown', c.querySelector('[data-rail-part="unknown"]')!, 0.06],
            ['later', c.querySelector('[data-rail-part="later"]')!, 0.06],
            ['caution', c.querySelector('[data-rail-part="caution"]')!, 0.045],
            ['watch', c.querySelector('[data-rail-part="watch"]')!, 0.045],
            ...(['hostile', 'clear', 'trusted'] as const).map((k): [string, Element, number] => [k, more.querySelector(`[data-rail-part="${k}"]`)!, 0.045]),
        ];
        for (const g of GROUNDS) {
            const end = paints(ended, g.tok);
            expect(end, `${g.name}: the ended fill is line-strong`).toBe(g.tok['--sf-line-strong']);
            for (const [k, el, floor] of ahead) {
                expect(el.hasAttribute('data-rail-muted'), k).toBe(false);
                expect(deltaE(paints(el, g.tok), end), `${g.name}: ${k} still to come against the ended fill`).toBeGreaterThanOrEqual(floor);
            }
        }
    });
});
