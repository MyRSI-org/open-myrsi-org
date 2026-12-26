import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import React from 'react';
import MonoLabel, { MonoLabelSize, MonoLabelTracking, MonoLabelWeight } from '../components/shared/ui/surface/MonoLabel';

// A MonoLabel carries exactly ONE base font-weight utility, whatever the call site hands it.
// Tailwind v4 emits the weight utilities alphabetically (black, bold, extrabold, extralight,
// light, medium, normal, semibold, thin — verified with compile() on the repo's tailwindcss), so
// a class list carrying both the kit's `font-medium` and a caller's `font-bold` renders at 500:
// the later rule wins and the eyebrow the canvas draws at 700 is thinner than drawn. jsdom sees
// classes, never the cascade, so the invariant is pinned on the class list: one base weight, the
// one asked for.
//
// The arbitrary `tracking-[…]` utilities compile in a fixed sheet order too, so a caller's
// `tracking-[0.2em]` appended after the kit's `tracking-[0.16em]` lost the cascade at nine call
// sites and the override was dead code. One base tracking utility, always: the className's when
// it carries one, else the size's default.

const BASE_WEIGHTS = ['font-thin', 'font-extralight', 'font-light', 'font-normal', 'font-medium', 'font-semibold', 'font-bold', 'font-extrabold', 'font-black'];
const isBaseWeight = (t: string) => BASE_WEIGHTS.includes(t) || /^font-\[\d+\]$/.test(t);
const isBaseTracking = (t: string) => /^-?tracking-(?:tighter|tight|normal|wide|wider|widest|\[.+\]|\(.+\))$/.test(t);

const classesOf = (el: Element): string[] => el.className.split(/\s+/).filter(Boolean);
const baseWeights = (el: Element): string[] => classesOf(el).filter(isBaseWeight);
const baseTrackings = (el: Element): string[] => classesOf(el).filter(isBaseTracking);

const renderLabel = (props: React.ComponentProps<typeof MonoLabel>) => {
    const { container } = render(<MonoLabel data-testid="label" {...props}>Eyebrow</MonoLabel>);
    return container.querySelector('[data-testid="label"]') as HTMLElement;
};

describe('MonoLabel — weight is one utility', () => {
    it('defaults to medium (500), the label’s own weight, and emits it once', () => {
        const el = renderLabel({});
        expect(baseWeights(el)).toEqual(['font-medium']);
        // The rest of the signature is untouched.
        expect(el).toHaveClass('font-mono', 'uppercase', 'text-[10px]', 'tracking-[0.16em]', 'text-faint');
    });

    it.each<[MonoLabelWeight, string]>([
        ['normal', 'font-normal'],
        ['medium', 'font-medium'],
        ['semibold', 'font-semibold'],
        ['bold', 'font-bold'],
    ])('weight=%s emits %s and nothing else', (weight, utility) => {
        const el = renderLabel({ weight });
        expect(baseWeights(el)).toEqual([utility]);
    });

    it('weight="bold" — the canvas eyebrow at 700 — never rides beside the kit’s font-medium', () => {
        const el = renderLabel({ weight: 'bold', as: 'h2', size: 'sm', tone: 'ink', className: 'tracking-[0.22em]' });
        expect(el.tagName).toBe('H2');
        expect(baseWeights(el)).toEqual(['font-bold']);
        expect(el).not.toHaveClass('font-medium');
        // The caller's other utilities still append.
        expect(el).toHaveClass('tracking-[0.22em]', 'text-ink');
    });

    describe('a legacy weight handed through className still yields exactly one', () => {
        it.each(['font-bold', 'font-semibold', 'font-normal', 'font-[700]'])('className="%s" with no weight prop: the kit yields its default to it', (utility) => {
            const el = renderLabel({ className: `${utility} mb-1.5` });
            expect(baseWeights(el)).toEqual([utility]);
            expect(el).not.toHaveClass('font-medium');
            expect(el).toHaveClass('mb-1.5');
        });

        it('the weight prop wins over a contradicting className weight, and the className’s is dropped', () => {
            const el = renderLabel({ weight: 'bold', className: 'font-normal tracking-[0.2em]' });
            expect(baseWeights(el)).toEqual(['font-bold']);
            expect(el).toHaveClass('tracking-[0.2em]');
        });

        it('two weights in one className: one survives (the last, as the cascade would have read them)', () => {
            const el = renderLabel({ className: 'font-semibold font-bold' });
            expect(baseWeights(el)).toEqual(['font-bold']);
        });

        it('a variant-prefixed weight is a conditional override, not a second base weight: it is kept and not counted', () => {
            const el = renderLabel({ className: 'md:font-bold hover:font-semibold' });
            expect(baseWeights(el)).toEqual(['font-medium']);
            expect(el).toHaveClass('md:font-bold', 'hover:font-semibold');
        });
    });

    it('the invariant, exhaustively: every weight × every className route → one base weight utility', () => {
        const weights: Array<MonoLabelWeight | undefined> = [undefined, 'normal', 'medium', 'semibold', 'bold'];
        const classNames = ['', 'mb-1', 'font-bold', 'font-normal mb-1', 'font-semibold font-bold', 'lg:font-bold', 'font-[600]'];
        for (const weight of weights) {
            for (const className of classNames) {
                const { container, unmount } = render(<MonoLabel weight={weight} className={className}>x</MonoLabel>);
                const el = container.firstElementChild as HTMLElement;
                expect(baseWeights(el), `weight=${String(weight)} className="${className}"`).toHaveLength(1);
                unmount();
            }
        }
    });
});

// Every test here is killed by a MonoLabel that always emits the size's tracking (the pre-fold
// `SIZE[size]` string): the element then carries two base tracking utilities.
describe('MonoLabel — tracking is one utility', () => {
    const SIZE_TRACKING: Record<MonoLabelSize, string> = { xs: 'tracking-[0.14em]', sm: 'tracking-[0.16em]', md: 'tracking-[0.16em]', lg: 'tracking-[0.2em]' };

    it.each<MonoLabelSize>(['xs', 'sm', 'md', 'lg'])('size=%s with no className tracking emits the size’s default, once', (size) => {
        const el = renderLabel({ size });
        expect(baseTrackings(el)).toEqual([SIZE_TRACKING[size]]);
    });

    it('a className tracking utility REPLACES the kit’s — exactly one tracking utility on the element, the caller’s', () => {
        // The canvases' eyebrow: STEP n OF m at letter-spacing .2em on the xs label (VerifyBits.Eyebrow).
        const el = renderLabel({ size: 'xs', weight: 'bold', tone: 'accent', className: 'tracking-[0.2em]' });
        expect(baseTrackings(el)).toEqual(['tracking-[0.2em]']);
        expect(el).not.toHaveClass('tracking-[0.14em]');
        // and the rest of the signature is intact — one weight, the size, the tone
        expect(baseWeights(el)).toEqual(['font-bold']);
        expect(el).toHaveClass('font-mono', 'uppercase', 'text-[9.5px]', 'text-accent');
    });

    it.each(['tracking-tight', 'tracking-wide', 'tracking-widest', 'tracking-normal', '-tracking-[0.01em]', 'tracking-(--eyebrow-tracking)'])('className="%s": the named, negative and variable forms are base trackings too', (utility) => {
        const el = renderLabel({ size: 'sm', className: `${utility} mb-1` });
        expect(baseTrackings(el)).toEqual([utility]);
        expect(el).not.toHaveClass('tracking-[0.16em]');
        expect(el).toHaveClass('mb-1');
    });

    it('two trackings in one className: one survives (the last, as the cascade would have read them)', () => {
        const el = renderLabel({ className: 'tracking-[0.04em] tracking-[0.08em]' });
        expect(baseTrackings(el)).toEqual(['tracking-[0.08em]']);
    });

    it('a variant-prefixed tracking is a conditional override, not a second base tracking: kept, not counted, the default still emitted', () => {
        const el = renderLabel({ size: 'sm', className: 'md:tracking-wide hover:tracking-[0.3em]' });
        expect(baseTrackings(el)).toEqual(['tracking-[0.16em]']);
        expect(el).toHaveClass('md:tracking-wide', 'hover:tracking-[0.3em]');
    });

    it('a look-alike token is not a tracking: the default is emitted and the token kept', () => {
        const el = renderLabel({ className: 'tracking-tightish trackingx text-[11.5px]' });
        expect(baseTrackings(el)).toEqual(['tracking-[0.16em]']);
        expect(el).toHaveClass('tracking-tightish', 'trackingx', 'text-[11.5px]');
    });

    it('the invariant, exhaustively: every size × weight × className route → one base tracking AND one base weight', () => {
        const sizes: MonoLabelSize[] = ['xs', 'sm', 'md', 'lg'];
        const weights: Array<MonoLabelWeight | undefined> = [undefined, 'bold'];
        const classNames = ['', 'mb-1', 'tracking-[0.2em]', 'tracking-wide font-bold', 'font-normal tracking-[0.04em] mt-2', 'lg:tracking-wide', '-tracking-[0.02em] tracking-[0.22em]'];
        for (const size of sizes) {
            for (const weight of weights) {
                for (const className of classNames) {
                    const { container, unmount } = render(<MonoLabel size={size} weight={weight} className={className}>x</MonoLabel>);
                    const el = container.firstElementChild as HTMLElement;
                    const label = `size=${size} weight=${String(weight)} className="${className}"`;
                    expect(baseTrackings(el), label).toHaveLength(1);
                    expect(baseWeights(el), label).toHaveLength(1);
                    expect(classesOf(el), label).not.toContain('');
                    unmount();
                }
            }
        }
    });
});

describe('MonoLabel — what the weight split leaves alone', () => {
    it('a font family or a look-alike token is not a weight: the default is emitted and the token kept', () => {
        const el = renderLabel({ className: 'font-sans font-display font-boldish' });
        expect(baseWeights(el)).toEqual(['font-medium']);
        expect(el).toHaveClass('font-sans', 'font-display', 'font-boldish');
        // The signature family is still there, once.
        expect(classesOf(el).filter((c) => c === 'font-mono')).toHaveLength(1);
    });

    it('stray whitespace in className neither adds a token nor loses one', () => {
        const el = renderLabel({ className: '  font-[700]  block ' });
        expect(baseWeights(el)).toEqual(['font-[700]']);
        expect(el).toHaveClass('block');
        expect(classesOf(el)).not.toContain('');
    });
});

// One of three trackings by name. The prop wins over a className tracking (dropped, as with weight); with no prop the
// className route and the size's default stand as above.
describe('MonoLabel — the tracking prop', () => {
    it.each<[MonoLabelTracking, string]>([
        ['narrow', 'tracking-[0.14em]'],
        ['base', 'tracking-[0.16em]'],
        ['wide', 'tracking-[0.2em]'],
    ])('tracking=%s emits %s once, whatever the size', (tracking, utility) => {
        for (const size of ['xs', 'sm', 'md', 'lg'] as MonoLabelSize[]) {
            const { container, unmount } = render(<MonoLabel size={size} tracking={tracking}>x</MonoLabel>);
            expect(baseTrackings(container.firstElementChild as HTMLElement), size).toEqual([utility]);
            unmount();
        }
    });

    it('the prop wins over a className tracking, which is dropped; the rest of the className stays', () => {
        const el = renderLabel({ tracking: 'narrow', className: 'tracking-[0.3em] mb-1' });
        expect(baseTrackings(el)).toEqual(['tracking-[0.14em]']);
        expect(el).not.toHaveClass('tracking-[0.3em]');
        expect(el).toHaveClass('mb-1');
    });
});
