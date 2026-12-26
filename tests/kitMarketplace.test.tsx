import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

// =============================================================================
// The Marketplace's kit parts, shown in KitPreview.
//   - BackedBadge: what stands behind a listing, a stage or a leg, one badge for each of the seven kinds; a record in
//     green, a build in the accent, somebody's word in grey, so Stock and His word never read alike; never a padlock.
//   - RatingDial: the Dial that will not render without its count: no count, no ring; none rated says so.
//   - OrgActorMark (A-mark): the org acting as itself, in the one fixed `actor` cyan, built once for the Marketplace and
//     Alliances; the token is on every ground and readable there, and no other part wears it.
// =============================================================================

import BackedBadge from '../components/shared/ui/surface/BackedBadge';
import RatingDial from '../components/shared/ui/surface/RatingDial';
import { BACKED_BADGE, ratingDialState, type BackedBadgeKind } from '../components/shared/ui/surface/marketplaceMeasure';
import OrgActorMark, { ORG_ACTOR_SUB } from '../components/shared/ui/surface/OrgActorMark';
import MarketplaceKitPreview from '../components/shared/ui/surface/MarketplaceKitPreview';
import { BACKED_KINDS } from '../lib/marketplace';
import { contrastRatio, AA_BODY } from '../lib/a11y';
import { timeBudget } from './helpers/timeBudget';

const KINDS = Object.keys(BACKED_BADGE) as BackedBadgeKind[];

describe('BackedBadge', () => {
    it('has a badge for every backed kind the server names, and the two delivery words (Tracked, On trust)', () => {
        expect(KINDS.sort()).toEqual([...BACKED_KINDS, 'tracked', 'trust'].sort());
        expect(KINDS.map((k) => BACKED_BADGE[k].word).sort()).toEqual(['Armoury', 'Build', 'His word', 'On trust', 'Service', 'Stock', 'Tracked']);
    });

    it('a record is green, a build the accent, a person\'s word plain grey with no glyph; Stock and His word never alike', () => {
        const toneOf = (kind: BackedBadgeKind, boxed = false) => {
            const { container, unmount } = render(<BackedBadge kind={kind} boxed={boxed} />);
            const el = container.querySelector('[data-backed]') as HTMLElement;
            const out = { tone: el.getAttribute('data-backed-tone'), cls: el.className, glyph: el.querySelector('i') !== null, text: el.textContent };
            unmount();
            return out;
        };
        for (const k of ['stock', 'armoury', 'tracked'] as const) expect(toneOf(k).cls, k).toMatch(/\btext-ok\b/);
        expect(toneOf('build').cls).toMatch(/\btext-accent\b/);
        for (const k of ['service', 'word', 'trust'] as const) {
            expect(toneOf(k).cls, k).toMatch(/\btext-dim\b/);
            expect(toneOf(k).glyph, k).toBe(false);
        }
        const stock = toneOf('stock', true);
        const word = toneOf('word', true);
        expect(stock.tone).not.toBe(word.tone);
        expect(stock.cls).not.toBe(word.cls);
        expect(stock.glyph).toBe(true);
        expect(stock.cls).toMatch(/\bborder\b/);
        // The whole meaning is said to a screen reader; the drawn word is decoration.
        render(<BackedBadge kind="word" />);
        expect(screen.getByText('On the seller\'s word, linked to no record')).toHaveClass('sr-only');
    });

    it('never a padlock, in any kind, bare or boxed', () => {
        for (const kind of KINDS) {
            for (const boxed of [false, true]) {
                const { container, unmount } = render(<BackedBadge kind={kind} boxed={boxed} />);
                expect(container.querySelector('[class*="lock"], [class*="shield"], [class*="key"]'), kind).toBeNull();
                expect(container.textContent ?? '', kind).not.toMatch(/lock|secure|verified/i);
                unmount();
            }
        }
    });
});

describe('RatingDial', () => {
    it('draws the ring only beside its count, and the label says both', () => {
        render(<RatingDial mean={4.83} count={31} detail="Trading since Mar 2025" />);
        expect(screen.getByRole('img', { name: 'Rated 4.8 of 5 from 31 rated contracts' })).toBeInTheDocument();
        expect(screen.getByText('31 rated contracts')).toBeInTheDocument();
        expect(screen.getByText('Trading since Mar 2025')).toBeInTheDocument();
    });

    it('one rated contract is said in the singular; a 5.0 from one is not a 5.0 from thirty-one', () => {
        render(<RatingDial mean={5} count={1} />);
        expect(screen.getByRole('img', { name: 'Rated 5.0 of 5 from 1 rated contract' })).toBeInTheDocument();
    });

    it('never without its count: none rated says so, and a count the read could not give is Not counted; neither draws a ring', () => {
        const cases: Array<[unknown, unknown, string]> = [
            [null, 0, 'No ratings yet'], [4.6, 0, 'No ratings yet'],
            [4.6, null, 'Not counted'], [4.6, undefined, 'Not counted'], [4.6, Number.NaN, 'Not counted'], [4.6, -2, 'Not counted'], [4.6, 2.5, 'Not counted'],
            [null, 3, 'Not counted'], [9, 3, 'Not counted'], [0, 3, 'Not counted'],
        ];
        for (const [mean, count, words] of cases) {
            const { container, unmount } = render(<RatingDial mean={mean as number} count={count as number} />);
            expect(container.querySelector('[role="img"]'), `${String(mean)} ${String(count)}`).toBeNull();
            expect(container.textContent, `${String(mean)} ${String(count)}`).toContain(words);
            expect(container.textContent).not.toMatch(/\d\.\d/);
            unmount();
        }
        expect(ratingDialState(4.86, 12)).toEqual({ kind: 'rated', mean: 4.9, count: 12 });
    });
});

describe('OrgActorMark', () => {
    it('inline: the building glyph in the actor hue and the org\'s name, said as the org', () => {
        const { container } = render(<OrgActorMark name="Example Rescue Co" />);
        const glyph = container.querySelector('[data-actor-glyph]')!;
        expect(glyph).toHaveClass('fa-building', 'text-actor');
        expect(container.querySelector('[data-actor="org"]')?.textContent).toBe('Example Rescue Co, the org');
    });

    it('tile: the glyph on its tile over the quiet line, "The org, not a member" unless the screen says otherwise', () => {
        const a = render(<OrgActorMark name="Example Rescue Co" density="tile" />);
        expect(a.container.textContent).toContain(ORG_ACTOR_SUB);
        a.unmount();
        const b = render(<OrgActorMark name="Example Rescue Co" density="tile" sub="Org goods, org money" />);
        expect(b.container.textContent).toContain('Org goods, org money');
        expect(b.container.querySelector('[data-actor-glyph]')).toHaveClass('text-actor');
    });
});

describe('the actor hue (styles/surfaces.css)', () => {
    const ROOT = resolve(__dirname, '..');
    const css = readFileSync(join(ROOT, 'styles', 'surfaces.css'), 'utf8').replace(/\r/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.replace(/\s+/g, ' ').trim(), body }));
    const block = (selector: string): Record<string, string> => {
        const out: Record<string, string> = {};
        for (const r of rules.filter((x) => x.sel === selector)) {
            for (const decl of r.body.split(';')) {
                const i = decl.indexOf(':');
                if (i >= 0) out[decl.slice(0, i).trim()] = decl.slice(i + 1).trim();
            }
        }
        return out;
    };

    it('is exposed to Tailwind from the surface token, and is on every ground, readable on its ground and its panel', () => {
        expect(block('@theme inline')['--color-actor']).toBe('var(--sf-actor)');
        const defaults = block('[data-surface]');
        const light = block("[data-surface='console'][data-ground='light'], [data-surface='console'] [data-ground='light']");
        const nested = block("[data-surface='console'] [data-ground='dark']");
        const grounds = [
            ...(['console', 'operator', 'landing'] as const).map((k) => ({ name: k, actor: defaults['--sf-actor'], s: block(`[data-surface='${k}']`) })),
            { name: 'console light', actor: light['--sf-actor'], s: light },
            { name: 'dark under light', actor: nested['--sf-actor'], s: nested },
        ];
        for (const g of grounds) {
            expect(g.actor, g.name).toMatch(/^#[0-9a-f]{6}$/i);
            expect(g.actor, g.name).not.toBe(g.s['--sf-accent']);
            expect(contrastRatio(g.actor, g.s['--sf-ground']), `${g.name} ground`).toBeGreaterThanOrEqual(AA_BODY);
            expect(contrastRatio(g.actor, g.s['--sf-panel']), `${g.name} panel`).toBeGreaterThanOrEqual(AA_BODY);
        }
        expect(defaults['--sf-actor']).not.toBe(defaults['--sf-info']);
    });

    it('only the org-as-actor mark wears it', () => {
        const wearers: string[] = [];
        const walk = (dir: string) => {
            for (const name of readdirSync(dir)) {
                const p = join(dir, name);
                if (statSync(p).isDirectory()) walk(p);
                else if (/\.tsx?$/.test(name) && /\b(?:text|bg|border|fill|ring)-actor\b/.test(readFileSync(p, 'utf8'))) wearers.push(relative(ROOT, p).replace(/\\/g, '/'));
            }
        };
        walk(join(ROOT, 'components'));
        expect(wearers).toEqual(['components/shared/ui/surface/OrgActorMark.tsx']);
    }, timeBudget(60_000));
});

describe('KitPreview', () => {
    it('shows the three parts in their states', () => {
        const { container } = render(<MarketplaceKitPreview />);
        const kit = screen.getByTestId('marketplace-kit');
        expect(kit.querySelectorAll('[data-backed]').length).toBeGreaterThanOrEqual(KINDS.length * 2);
        expect(container.querySelectorAll('[data-rating="rated"]').length).toBeGreaterThan(0);
        expect(container.querySelector('[data-rating="none"]')).not.toBeNull();
        expect(container.querySelector('[data-rating="unknown"]')).not.toBeNull();
        expect(container.querySelector('[data-actor="org"][data-density="inline"]')).not.toBeNull();
        expect(container.querySelector('[data-actor="org"][data-density="tile"]')).not.toBeNull();
    });
});
