import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import React from 'react';
import Chip, { ChipToneWithPlatform } from '../components/shared/ui/surface/Chip';

// The boxed dot. The canvas (Public Surfaces 17a, the band's answering chip) draws a BORDERED,
// TINTED pill with a small pulsing disc before the word; the kit's `dot` shape is the
// borderless "● WORD", so the door's one live signal read thinner than drawn. `dot` + `boxed`
// puts the disc inside the pill. The borderless dot shape and the plain pill are unchanged —
// pinned here so the gain cannot quietly re-cut them.

const classesOf = (el: Element): string[] => el.className.split(/\s+/).filter(Boolean);
const chip = (ui: React.ReactElement): HTMLElement => render(ui).container.firstElementChild as HTMLElement;

const TONES: ChipToneWithPlatform[] = ['neutral', 'accent', 'ok', 'warn', 'risk', 'alert', 'info', 'platform', 'solid'];

describe('Chip — the three shapes', () => {
    it('the plain pill: bordered, tinted, no dot child', () => {
        const el = chip(<Chip tone="ok" size="sm">Open</Chip>);
        expect(el).toHaveClass('border', 'rounded-[5px]', 'text-ok', 'bg-ok/10', 'border-ok/30');
        expect(el.children).toHaveLength(0);
        expect(el).toHaveTextContent('Open');
    });

    it('the borderless dot (unchanged): the ● glyph, the label, no border and no fill', () => {
        const el = chip(<Chip dot tone="ok">Active</Chip>);
        expect(el).not.toHaveClass('border');
        expect(classesOf(el).some((c) => c.startsWith('bg-') || c.startsWith('border'))).toBe(false);
        expect(el.children).toHaveLength(2);
        const [glyph, label] = Array.from(el.children);
        expect(glyph).toHaveAttribute('aria-hidden', 'true');
        expect(glyph).toHaveTextContent('●');
        expect(label).toHaveTextContent('Active');
        expect(el).toHaveClass('text-ok');
    });

    it('the boxed dot: the disc INSIDE the bordered, tinted pill — border + tint + the dot, as drawn', () => {
        const el = chip(<Chip dot boxed tone="ok" size="sm">Answering now</Chip>);
        // The pill.
        expect(el).toHaveClass('border', 'rounded-[5px]', 'text-ok', 'bg-ok/10', 'border-ok/30', 'inline-flex', 'items-center');
        // The disc before the word: a real 5px round in the tone hue, decorative.
        expect(el.children).toHaveLength(2);
        const [disc, label] = Array.from(el.children);
        expect(disc.tagName).toBe('SPAN');
        expect(disc).toHaveAttribute('aria-hidden', 'true');
        expect(disc).toHaveClass('size-[5px]', 'rounded-full', 'bg-current', 'shrink-0');
        expect(disc).toHaveTextContent('');
        expect(label).toHaveTextContent('Answering now');
        // The word is there — colour is never the only signal.
        expect(el).toHaveTextContent('Answering now');
    });

    it('the boxed dot is roomier than the tag pill (the canvas’s 7px 9px around the 9.5px label)', () => {
        const sm = chip(<Chip dot boxed tone="ok" size="sm">x</Chip>);
        expect(sm).toHaveClass('text-[9.5px]', 'px-[9px]', 'py-[7px]', 'gap-[7px]');
        const md = chip(<Chip dot boxed tone="ok">x</Chip>);
        expect(md).toHaveClass('text-[10.5px]', 'px-[10px]', 'py-[8px]', 'gap-[7px]');
    });

    it('`boxed` without `dot` is the plain pill already: the class list is identical', () => {
        const plain = chip(<Chip tone="warn" size="sm">Draft</Chip>);
        const boxed = chip(<Chip boxed tone="warn" size="sm">Draft</Chip>);
        expect(classesOf(boxed)).toEqual(classesOf(plain));
        expect(boxed.children).toHaveLength(0);
    });

    it.each(TONES)('tone=%s: the boxed dot wears exactly the plain pill’s tone treatment', (tone) => {
        const plain = chip(<Chip tone={tone}>x</Chip>);
        const boxedDot = chip(<Chip dot boxed tone={tone}>x</Chip>);
        const toneClasses = (el: Element) => classesOf(el).filter((c) => /^(text|bg|border)-/.test(c) && c !== 'border');
        expect(toneClasses(boxedDot)).toEqual(toneClasses(plain));
    });
});

describe('Chip — the pulse rides the boxed dot the same way', () => {
    it('`[&>span:first-child]:animate-pulse-live` lands on the disc, which is the first child', () => {
        const el = chip(<Chip dot boxed tone="ok" size="sm" className="[&>span:first-child]:animate-pulse-live">Answering now</Chip>);
        expect(el).toHaveClass('[&>span:first-child]:animate-pulse-live');
        const first = el.firstElementChild as HTMLElement;
        expect(first.tagName).toBe('SPAN');
        expect(first).toHaveClass('rounded-full', 'bg-current');
        expect(first).toHaveAttribute('aria-hidden', 'true');
    });

    it('className appends last and the rest spreads onto the pill', () => {
        const el = chip(<Chip dot boxed tone="neutral" size="sm" className="ml-2" data-testid="answering" title="Nobody on duty">Nobody on duty right now</Chip>);
        expect(el.className.endsWith('ml-2')).toBe(true);
        expect(el).toHaveAttribute('data-testid', 'answering');
        expect(el).toHaveAttribute('title', 'Nobody on duty');
        // Neutral: the well fill and no visible border colour, no pulse.
        expect(el).toHaveClass('text-mute', 'bg-well', 'border-transparent');
        expect(el).not.toHaveClass('[&>span:first-child]:animate-pulse-live');
    });
});

// No off-palette hue on a screen. The retired `violet` alias is gone (its last callers, the portal's operator marks, moved
// to `platform`), and no tone in any shape wears a Tailwind palette class.
describe('Chip: the platform voice, and no violet', () => {
    const PALETTE = /(?:^|:)(?:text|bg|border)-(?:violet|purple|indigo|orange|cyan|sky|blue|slate)-\d/;

    it('platform draws the platform token in every shape', () => {
        expect(chip(<Chip tone="platform">Operator</Chip>)).toHaveClass('text-platform', 'bg-platform-soft', 'border-platform-line');
        expect(chip(<Chip dot tone="platform">Operator</Chip>)).toHaveClass('text-platform');
        expect(chip(<Chip dot boxed tone="platform">Operator</Chip>)).toHaveClass('text-platform', 'bg-platform-soft', 'border-platform-line');
    });

    // The light ground: the dark violet word is 2.1 to 2.5:1 on its own wash there, so every shape adds the deeper violet through
    // `ground-light:` (a literal too; tests/lightKitFrame.test.ts measures it on the built css). Dark is untouched: the variant
    // matches only inside a light root.
    it('platform\'s word takes the deeper violet on the light ground, in every shape', () => {
        for (const el of [chip(<Chip tone="platform">x</Chip>), chip(<Chip dot tone="platform">x</Chip>), chip(<Chip dot boxed tone="platform">x</Chip>)]) {
            expect(el).toHaveClass('text-platform', 'ground-light:text-platform-deep');
        }
        // No other tone reaches for the variant: everything else flips through its token.
        for (const tone of TONES.filter((t) => t !== 'platform')) {
            for (const dot of [false, true]) expect(classesOf(chip(<Chip tone={tone} dot={dot}>x</Chip>)).filter((c) => c.startsWith('ground-light:'))).toEqual([]);
        }
    });

    it('the violet alias is gone: the type refuses it and it no longer draws the platform voice', () => {
        // @ts-expect-error the retired violet tone: a caller that passes it does not compile
        const retired = chip(<Chip tone="violet">Operator</Chip>);
        expect(classesOf(retired).filter((c) => c.includes('platform'))).toEqual([]);
    });

    it.each([false, true])('no tone (dot=%s) wears a palette class', (dot) => {
        for (const tone of TONES) {
            expect(classesOf(chip(<Chip tone={tone} dot={dot}>Word</Chip>)).filter((c) => PALETTE.test(c))).toEqual([]);
        }
    });
});
