import React from 'react';
import { describe, it, expect, afterEach } from 'vitest';
import { act, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Chamber, { ChamberKey, type ChamberSeat } from '../components/shared/ui/surface/Chamber';
import { CHAMBER_BOX, CHAMBER_LAYOUTS, chamberSeatPoints, officeOrderOf, OFFICE_HUES } from '../components/shared/ui/surface/chamberMeasure';
import { hexToOklch } from '../lib/orgTheme';
import { MOTION_ATTR } from '../lib/motion';

// The government chamber kit part: every layout draws every seat, the three colourings, the viewer's own seat ringed, the
// text equivalent, a secret ballot drawn as the tally alone, and the fill-in under Reduce motion.

const SEATS: ChamberSeat[] = [
    { key: 'a', office: 'Councillor', holder: 'Arden', vote: 'for' },
    { key: 'b', office: 'Councillor', holder: 'Bram', vote: 'against' },
    { key: 'c', office: 'Founding seat', holder: 'Rhea', vote: 'abstain' },
    { key: 'd', office: 'Councillor', holder: 'Kestrel', vote: null, mine: true },
    { key: 'e', office: 'Councillor', holder: null, vote: null },
];

afterEach(() => { document.documentElement.removeAttribute(MOTION_ATTR); });

describe('chamberSeatPoints: each layout places every seat inside the drawing', () => {
    it.each(CHAMBER_LAYOUTS)('%s places exactly n seats, inside the box, for small and large chambers', (layout) => {
        for (const count of [1, 2, 5, 6, 15, 21, 64, 120]) {
            const pts = chamberSeatPoints(layout, count);
            expect(pts).toHaveLength(count);
            for (const p of pts) {
                expect(p.x).toBeGreaterThanOrEqual(0);
                expect(p.x).toBeLessThanOrEqual(CHAMBER_BOX.w);
                expect(p.y).toBeGreaterThanOrEqual(0);
                expect(p.y).toBeLessThanOrEqual(CHAMBER_BOX.h);
            }
            expect(new Set(pts.map((p) => `${p.x},${p.y}`)).size).toBe(count);
        }
        expect(chamberSeatPoints(layout, 0)).toEqual([]);
    });
});

describe('Chamber: the drawing', () => {
    it.each(CHAMBER_LAYOUTS)('%s draws one seat per seat, vacant ones too, and names its layout', (layout) => {
        const { container } = render(<Chamber label="The Council" layout={layout} seats={SEATS} />);
        expect(container.querySelectorAll('[data-seat]')).toHaveLength(SEATS.length);
        expect(container.querySelector('figure')?.getAttribute('data-chamber-layout')).toBe(layout);
    });

    it('hemicycle by default', () => {
        const { container } = render(<Chamber label="The Council" seats={SEATS} />);
        expect(container.querySelector('figure')?.getAttribute('data-chamber-layout')).toBe('hemicycle');
        expect(container.textContent).toContain('Hemicycle');
    });

    it('colours by the vote, by who sits, and by office', () => {
        const keys = (colouring: 'vote' | 'holder' | 'office') => {
            const { container, unmount } = render(<Chamber label="The Council" seats={SEATS} colouring={colouring} />);
            const k = [...container.querySelectorAll('[data-seat]')].map((e) => e.getAttribute('data-seat')).sort();
            unmount();
            return k;
        };
        expect(keys('vote')).toEqual(['abstain', 'against', 'for', 'not_voted', 'vacant']);
        expect(keys('holder')).toEqual(['held', 'held', 'held', 'held', 'vacant']);
        expect(keys('office')).toEqual(['office:Councillor', 'office:Councillor', 'office:Councillor', 'office:Founding seat', 'vacant']);
    });

    it("rings the viewer's own seat, and only it", () => {
        const { container } = render(<Chamber label="The Council" seats={SEATS} />);
        expect(container.querySelectorAll('[data-ring]')).toHaveLength(1);
        expect(container.querySelector('[data-mine] [data-ring]')).not.toBeNull();
    });

    it('says the tally and every seat in words for a screen reader (the drawing itself is hidden from it)', () => {
        const { container } = render(<Chamber label="The Council" seats={SEATS} />);
        expect(container.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
        const text = container.querySelector('[data-chamber-text]') as HTMLElement;
        expect(text.querySelector('p')?.textContent).toBe('5 seats. 1 for, 1 against, 1 abstained, 1 not yet voted, 1 vacant.');
        expect([...text.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
            'Councillor, Arden: For', 'Councillor, Bram: Against', 'Founding seat, Rhea: Abstained',
            'Councillor, Kestrel: Not yet voted (your seat)', 'Councillor, vacant',
        ]);
    });

    it('the key counts each colour and names the ringed seat', () => {
        const { container } = render(<ChamberKey seats={SEATS} colouring="vote" />);
        const rows = [...container.querySelectorAll('li')].map((li) => li.textContent);
        expect(rows).toEqual(['For1', 'Against1', 'Abstained1', 'Not yet voted1', 'Vacant1', 'Your seat']);
    });

    it('the key by office says how many of an office are held when one is short', () => {
        const { container } = render(<ChamberKey seats={SEATS} colouring="office" />);
        const rows = [...container.querySelectorAll('li')].map((li) => li.textContent);
        expect(rows).toEqual(['Councillor3 of 4', 'Founding seat1', 'Vacant1', 'Your seat']);
    });
});

describe('Chamber: a secret ballot', () => {
    it('is never drawn seat by seat: the tally alone', () => {
        const { container } = render(<Chamber label="The Council" secret tally={{ for: 15, against: 6, abstain: 2 }} />);
        expect(container.querySelector('svg')).toBeNull();
        expect(container.querySelectorAll('[data-seat]')).toHaveLength(0);
        expect(container.querySelector('[data-chamber-tally]')?.textContent).toBe('15 for6 against2 abstained');
        expect(container.textContent).toContain('Secret ballot');
    });

    it('while its tally is withheld it says so, and draws nothing else', () => {
        const { container } = render(<Chamber label="The Council" secret tally={null} />);
        expect(container.querySelector('[data-chamber-tally]')?.getAttribute('data-chamber-tally')).toBe('withheld');
        expect(container.querySelectorAll('[data-seat]')).toHaveLength(0);
    });
});

describe('Chamber: the fill-in', () => {
    const circleOf = (c: HTMLElement, key: string) => c.querySelector(`[data-seat="${key}"] circle`) as SVGCircleElement;

    it('seats fill in with a 240 ms ease, one after another', async () => {
        const { container } = render(<Chamber label="The Council" seats={SEATS} />);
        expect(container.querySelector('figure')?.getAttribute('data-motion')).toBe('ease');
        const c = circleOf(container, 'for');
        expect(c.style.transitionDuration).toBe('240ms');
        expect(c.style.transitionTimingFunction).toBe('ease');
        // Drawn hollow first, then filled.
        expect(c.getAttribute('class')).not.toContain('fill-ok');
        await act(async () => { await new Promise((r) => setTimeout(r, 40)); });
        expect(circleOf(container, 'for').getAttribute('class')).toContain('fill-ok');
    });

    it('under Reduce motion the seats are there at once, with no transition', () => {
        document.documentElement.setAttribute(MOTION_ATTR, 'reduce');
        const { container } = render(<Chamber label="The Council" seats={SEATS} />);
        expect(container.querySelector('figure')?.getAttribute('data-motion')).toBe('reduce');
        const c = circleOf(container, 'for');
        expect(c.getAttribute('class')).toContain('fill-ok');
        expect(c.style.transitionDuration).toBe('0ms');
        expect(c.style.transitionProperty).toBe('none');
    });
});

describe('Chamber: office colours', () => {
    const tokenOf = (cls: string | null | undefined, prefix: 'fill' | 'bg') => (cls ?? '').split(/\s+/).find((c) => c.startsWith(`${prefix}-`))?.slice(prefix.length + 1);

    it('six hues, each a seat fill and a key swatch of the same token, none reserved', () => {
        expect(OFFICE_HUES).toHaveLength(6);
        expect(new Set(OFFICE_HUES.map((o) => o.token)).size).toBe(6);
        for (const o of OFFICE_HUES) {
            expect(tokenOf(o.fill, 'fill')).toBe(o.token);
            expect(o.fill).toContain(`stroke-${o.token}`);
            expect(tokenOf(o.swatch, 'bg')).toBe(o.token);
            // The vote's, the warning's, Intelligence's Caution, an empty seat's line, the org-as-actor mark, a retired violet.
            expect(['ok', 'risk', 'warn', 'caution', 'trace', 'actor', 'alert', 'line', 'line-strong']).not.toContain(o.token);
            expect(o.token).not.toMatch(/violet|platform|discord/);
        }
    });

    it('can be told apart on the dark ground and the light one, and none looks like an empty seat', () => {
        const css = readFileSync(join(__dirname, '..', 'styles', 'surfaces.css'), 'utf8').replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
        const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.replace(/\s+/g, ' ').trim(), body }));
        const block = (selector: string): Record<string, string> => {
            const out: Record<string, string> = {};
            for (const r of rules.filter((x) => x.sel === selector)) {
                for (const d of r.body.split(';')) {
                    const i = d.indexOf(':');
                    if (i >= 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim();
                }
            }
            return out;
        };
        const dark = { ...block('[data-surface]'), ...block("[data-surface='console']") };
        const light = { ...block('[data-surface]'), ...block("[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']") };
        const lab = (hex: string) => { const o = hexToOklch(hex)!; return [o.L, o.C * Math.cos((o.H * Math.PI) / 180), o.C * Math.sin((o.H * Math.PI) / 180)]; };
        const apart = (a: string, b: string) => { const [x, y] = [lab(a), lab(b)]; return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };
        for (const ground of [dark, light]) {
            const hex = (t: string) => { const v = ground[`--sf-${t}`]; expect(v, t).toMatch(/^#[0-9a-f]{6}$/i); return v; };
            for (let i = 0; i < OFFICE_HUES.length; i++) {
                const a = hex(OFFICE_HUES[i].token);
                // A filled office seat never reads as an empty seat's outline, nor as the panel it sits on.
                expect(apart(a, hex('line-strong')), OFFICE_HUES[i].token).toBeGreaterThanOrEqual(0.15);
                expect(apart(a, hex('panel')), OFFICE_HUES[i].token).toBeGreaterThanOrEqual(0.3);
                for (let j = i + 1; j < OFFICE_HUES.length; j++) {
                    expect(apart(a, hex(OFFICE_HUES[j].token)), `${OFFICE_HUES[i].token}/${OFFICE_HUES[j].token}`).toBeGreaterThanOrEqual(0.07);
                }
            }
        }
    });

    it('two chambers beside one key: every seat wears its own key row\'s swatch', () => {
        document.documentElement.setAttribute(MOTION_ATTR, 'reduce');
        const council: ChamberSeat[] = [
            { key: 'c1', office: 'Councillor', holder: 'Arden' }, { key: 'c2', office: 'Founding seat', holder: 'Rhea' },
            { key: 'c3', office: 'Councillor', holder: null },
        ];
        const board: ChamberSeat[] = [{ key: 'w1', office: 'Wing delegate', holder: 'Sable' }, { key: 'w2', office: 'Wing delegate', holder: 'Corvo' }];
        const all = [...council, ...board];
        const order = officeOrderOf(all);
        const { container } = render(
            <div>
                <Chamber label="The Council" seats={council} colouring="office" officeOrder={order} />
                <Chamber label="Wing Board" seats={board} colouring="office" officeOrder={order} />
                <ChamberKey seats={all} colouring="office" officeOrder={order} orientation="row" />
            </div>,
        );
        const seats = [...container.querySelectorAll('[data-seat^="office:"]')];
        expect(seats).toHaveLength(4);
        const fills = new Set<string>();
        for (const g of seats) {
            const key = g.getAttribute('data-seat');
            const fill = tokenOf(g.querySelector('circle')?.getAttribute('class'), 'fill');
            const swatch = tokenOf(container.querySelector(`[data-key="${key}"] [data-swatch]`)?.getAttribute('class'), 'bg');
            expect(fill, key ?? '').toBeDefined();
            expect(fill, key ?? '').toBe(swatch);
            fills.add(`${key}=${fill}`);
        }
        // Three offices, three hues: the Wing Board's office is not drawn in the Council's first colour.
        expect(new Set([...fills].map((f) => f.split('=')[1])).size).toBe(3);
        expect(container.querySelector('ul[aria-label="Key"]')?.getAttribute('data-orientation')).toBe('row');
    });
});
