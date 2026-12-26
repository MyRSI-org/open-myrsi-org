import { describe, it, expect, vi } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';
import React from 'react';
import StepRail, { StepRailStep } from '../components/shared/ui/surface/StepRail';

/**
 * StepRail (one rail, every step visible from the first screen). Behaviour and tokens only:
 * the list semantics, which step is current, which are done, the three dot recipes, the
 * connector behind vs ahead, and done steps as buttons under `onGoTo`.
 */

const SETUP: readonly StepRailStep[] = [
    { key: 'claim', label: 'CLAIM' },
    { key: 'verify', label: 'VERIFY' },
    { key: 'identity', label: 'IDENTITY' },
    { key: 'alerts', label: 'ALERTS' },
    { key: 'features', label: 'FEATURES' },
    { key: 'done', label: 'DONE' },
];

const classesOf = (el: Element | null | undefined): string[] => (el?.className ?? '').split(/\s+/).filter(Boolean);
const items = () => within(screen.getByRole('list', { name: 'Setup progress' })).getAllByRole('listitem');
const states = () => items().map((li) => li.getAttribute('data-state'));
/** The dot is the first aria-hidden span in the cell (the connector is its own testid). */
const dotOf = (li: HTMLElement) => li.querySelector('span[aria-hidden="true"]:not([data-testid])');
const glyphOf = (li: HTMLElement) => dotOf(li)?.querySelector('i');
const lineOf = (li: HTMLElement) => within(li).getByTestId('step-rail-line');
const labelOf = (li: HTMLElement) => li.querySelector('.font-mono');

const BASE_WEIGHT = /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[\d+\])$/;
const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|(?:^|[^a-z0-9])(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]50|[1-9]00)\b|-(?:white|black)\b|rgba?\(|oklch\(/i;

describe('StepRail — list semantics', () => {
    it('is a named list with one item per step and aria-current="step" on exactly the current one', () => {
        render(<StepRail steps={SETUP} current="identity" label="Setup progress" />);
        const list = screen.getByRole('list', { name: 'Setup progress' });
        expect(list.tagName).toBe('OL');
        expect(list).toHaveAttribute('role', 'list');
        const lis = items();
        expect(lis).toHaveLength(6);
        expect(lis.map((li) => li.getAttribute('aria-current'))).toEqual([null, null, 'step', null, null, null]);
        expect(lis.map((li) => labelOf(li)?.textContent)).toEqual(['CLAIM', 'VERIFY', 'IDENTITY', 'ALERTS', 'FEATURES', 'DONE']);
    });

    it('defaults done to every step before current', () => {
        render(<StepRail steps={SETUP} current="identity" label="Setup progress" />);
        expect(states()).toEqual(['done', 'done', 'current', 'pending', 'pending', 'pending']);
    });

    it('an explicit done list replaces the default — a step ahead of current can be finished', () => {
        render(<StepRail steps={SETUP} current="identity" done={['claim', 'alerts']} label="Setup progress" />);
        expect(states()).toEqual(['done', 'pending', 'current', 'done', 'pending', 'pending']);
    });

    it('a current key that matches no step marks nothing current and nothing done', () => {
        render(<StepRail steps={SETUP} current="nowhere" label="Setup progress" />);
        expect(states()).toEqual(['pending', 'pending', 'pending', 'pending', 'pending', 'pending']);
        expect(items().every((li) => !li.hasAttribute('aria-current'))).toBe(true);
    });

    it('the first step is current with nothing done', () => {
        render(<StepRail steps={SETUP} current="claim" label="Setup progress" />);
        expect(states()).toEqual(['current', 'pending', 'pending', 'pending', 'pending', 'pending']);
    });
});

describe('StepRail — the three dots', () => {
    it('a done dot is the ok fill with dark ink and a check', () => {
        render(<StepRail steps={SETUP} current="identity" label="Setup progress" />);
        const [claim] = items();
        const dot = classesOf(dotOf(claim));
        expect(dot).toEqual(expect.arrayContaining(['bg-ok', 'border-ok', 'text-ground-2', 'rounded-full', 'size-[26px]']));
        expect(classesOf(glyphOf(claim))).toEqual(expect.arrayContaining(['fa-solid', 'fa-check', 'text-[10px]']));
    });

    it("the current dot is the brand EXACTLY with computed ink, a filled circle and the glow, in the brand's edge", () => {
        render(<StepRail steps={SETUP} current="identity" label="Setup progress" />);
        const identity = items()[2];
        const dot = classesOf(dotOf(identity));
        expect(dot).toEqual(expect.arrayContaining(['bg-brand', 'border-brand-edge', 'text-on-brand', 'shadow-[0_0_16px_-2px_var(--sf-accent-glow)]']));
        // The brand, not the fitted accent: the plate and the dot carry the org's colour as chosen.
        expect(dot).not.toContain('bg-accent');
        // Its ring is the brand's edge: the brand itself on dark, as it always drew, and the accent (the brand fitted for a thin
        // mark) on light, where the exact brand is 1.8:1 on the page (styles/surfaces.css, tests/lightGroundPairs.test.ts).
        expect(dot).not.toContain('border-brand');
        expect(dot).not.toContain('border-accent');
        expect(classesOf(glyphOf(identity))).toContain('fa-circle');
    });

    it('a pending dot is the ghost fill inside a hairline with a trace minus', () => {
        render(<StepRail steps={SETUP} current="identity" label="Setup progress" />);
        const alerts = items()[3];
        expect(classesOf(dotOf(alerts))).toEqual(expect.arrayContaining(['bg-ghost', 'border-line', 'text-trace']));
        expect(classesOf(glyphOf(alerts))).toContain('fa-minus');
    });

    it('every glyph is hidden from assistive tech; the word carries the step', () => {
        render(<StepRail steps={SETUP} current="identity" label="Setup progress" />);
        for (const li of items()) {
            expect(glyphOf(li)?.closest('[aria-hidden="true"]')).not.toBeNull();
        }
    });
});

describe('StepRail — the connector', () => {
    it('is transparent into the first step, ok behind done and current, a hairline ahead', () => {
        render(<StepRail steps={SETUP} current="identity" label="Setup progress" />);
        const lines = items().map((li) => classesOf(lineOf(li)));
        expect(lines[0]).toContain('bg-transparent');
        expect(lines[1]).toContain('bg-ok'); // into a done step
        expect(lines[2]).toContain('bg-ok'); // into the current step
        expect(lines[3]).toContain('bg-line'); // ahead
        expect(lines[5]).toContain('bg-line');
        for (const line of lines) {
            expect(line).toContain('h-[2px]');
            expect(line).toContain('absolute');
        }
    });

    it('follows an explicit done list — the connector into a finished step ahead of current is ok', () => {
        render(<StepRail steps={SETUP} current="identity" done={['claim', 'alerts']} label="Setup progress" />);
        const lines = items().map((li) => classesOf(lineOf(li)));
        expect(lines[1]).toContain('bg-line'); // verify is not done
        expect(lines[3]).toContain('bg-ok'); // alerts is done
    });
});

describe('StepRail — the word under the dot', () => {
    it('is a MonoLabel at xs: ink for done and current, dim for pending, exactly one base weight', () => {
        render(<StepRail steps={SETUP} current="identity" label="Setup progress" />);
        const labels = items().map((li) => classesOf(labelOf(li)));
        expect(labels[0]).toContain('text-ink');
        expect(labels[2]).toContain('text-ink');
        expect(labels[3]).toContain('text-dim');
        for (const cls of labels) {
            expect(cls).toContain('text-[9.5px]');
            expect(cls).toContain('uppercase');
            expect(cls.filter((c) => BASE_WEIGHT.test(c))).toHaveLength(1);
        }
    });
});

describe('StepRail — onGoTo', () => {
    it('without onGoTo no step is a button', () => {
        render(<StepRail steps={SETUP} current="identity" label="Setup progress" />);
        expect(screen.queryAllByRole('button')).toHaveLength(0);
    });

    it('with onGoTo, done steps become buttons named by their word; current and pending do not', () => {
        const onGoTo = vi.fn();
        render(<StepRail steps={SETUP} current="identity" onGoTo={onGoTo} label="Setup progress" />);
        const buttons = screen.getAllByRole('button');
        expect(buttons.map((b) => b.textContent)).toEqual(['CLAIM', 'VERIFY']);
        for (const b of buttons) expect(b).toHaveAttribute('type', 'button');
        expect(screen.queryByRole('button', { name: 'IDENTITY' })).toBeNull();
        expect(screen.queryByRole('button', { name: 'ALERTS' })).toBeNull();

        fireEvent.click(screen.getByRole('button', { name: 'VERIFY' }));
        expect(onGoTo).toHaveBeenCalledTimes(1);
        expect(onGoTo).toHaveBeenCalledWith('verify');
    });
});

describe('StepRail — size', () => {
    it('md (the default) is the pass\'s 26px dot; sm is the 22px handle-change dot', () => {
        const { unmount } = render(<StepRail steps={SETUP} current="verify" label="Setup progress" />);
        expect(classesOf(dotOf(items()[0]))).toContain('size-[26px]');
        expect(classesOf(lineOf(items()[1]))).toContain('top-[13px]');
        unmount();

        render(<StepRail steps={SETUP} current="verify" size="sm" label="Setup progress" />);
        expect(classesOf(dotOf(items()[0]))).toContain('size-[22px]');
        expect(classesOf(glyphOf(items()[0]))).toContain('text-[9px]');
        expect(classesOf(lineOf(items()[1]))).toContain('top-[11px]');
    });
});

describe('StepRail — the rail is a flex row of equal cells and paints with tokens only', () => {
    it('one flex-1 cell per step on a flex list; className and rest reach the <ol>', () => {
        render(<StepRail steps={SETUP} current="verify" label="Setup progress" className="max-w-[640px]" data-testid="rail" />);
        const list = screen.getByTestId('rail');
        expect(list).toBe(screen.getByRole('list', { name: 'Setup progress' }));
        expect(classesOf(list)).toEqual(expect.arrayContaining(['flex', 'max-w-[640px]']));
        for (const li of items()) expect(classesOf(li)).toContain('flex-1');
    });

    it('no colour literal anywhere in the rendered classes or inline styles', () => {
        const { container } = render(<StepRail steps={SETUP} current="identity" onGoTo={() => {}} label="Setup progress" />);
        for (const el of Array.from(container.querySelectorAll('*'))) {
            expect(el.getAttribute('class') ?? '').not.toMatch(COLOUR_LITERAL);
            expect(el.getAttribute('style') ?? '').not.toMatch(COLOUR_LITERAL);
        }
    });
});
