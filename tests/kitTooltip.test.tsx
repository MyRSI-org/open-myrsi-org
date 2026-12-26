import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import { placeTip, useTooltip } from '../components/shared/ui';
import { TOOLTIP_CLOSE_DELAY_MS, TOOLTIP_OPEN_DELAY_MS, TOOLTIP_WARM_MS } from '../components/shared/ui/surface/Tooltip';

// =============================================================================
// The kit's tooltip (the owner, 5 Dec 2026: "Timeline items need proper UI tooltips, not the browser's title tooltip.")
// =============================================================================
//   - keyboard focus opens it at once with the same words; blur and Escape put it away;
//   - it describes the anchor while it shows, or, where the anchor already says the words, is hidden from assistive tech;
//   - once one has shown, the next opens at once;
//   - it sits above its anchor, below it where the top has no room, and inside the viewport.

function Anchor({ label, echo, name = 'Go' }: { label: string; echo?: boolean; name?: string }) {
    const { anchor, tip } = useTooltip({ label, echo });
    return <button type="button" {...anchor}>{name}{tip}</button>;
}

const tipOf = () => document.querySelector<HTMLElement>('[data-tooltip]');

// Each test starts a minute after the last: a tip closed in one never warms the next.
let clock = Date.parse('2026-12-05T09:00:00Z');
beforeEach(() => {
    vi.useFakeTimers();
    clock += 60_000;
    vi.setSystemTime(clock);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('useTooltip', () => {
    it('opens after the pointer rests on the anchor, never on a sweep, and goes when the pointer leaves', () => {
        render(<Anchor label="Commended: Lifeline, 17 Mar 2026" />);
        const button = screen.getByRole('button', { name: 'Go' });
        fireEvent.mouseEnter(button);
        act(() => { vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS - 1); });
        expect(tipOf()).toBeNull();
        fireEvent.mouseLeave(button);
        act(() => { vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS); });
        expect(tipOf()).toBeNull();

        fireEvent.mouseEnter(button);
        act(() => { vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS); });
        expect(screen.getByRole('tooltip')).toHaveTextContent('Commended: Lifeline, 17 Mar 2026');
        // Leaving gives the pointer a moment to move onto the tip; coming back keeps it.
        fireEvent.mouseLeave(button);
        fireEvent.mouseEnter(button);
        act(() => { vi.advanceTimersByTime(TOOLTIP_CLOSE_DELAY_MS * 2); });
        expect(tipOf()).not.toBeNull();
        fireEvent.mouseLeave(button);
        act(() => { vi.advanceTimersByTime(TOOLTIP_CLOSE_DELAY_MS); });
        expect(tipOf()).toBeNull();
    });

    it('keyboard focus opens it at once with the same words, describing the anchor; blur puts it away', () => {
        render(<Anchor label="Posted to Rescue Pilot, 20 Feb 2026" />);
        const button = screen.getByRole('button', { name: 'Go' });
        expect(button).not.toHaveAttribute('aria-describedby');
        act(() => { button.focus(); });
        const tip = screen.getByRole('tooltip');
        expect(tip).toHaveTextContent('Posted to Rescue Pilot, 20 Feb 2026');
        expect(button).toHaveAttribute('aria-describedby', tip.id);
        expect(button).toHaveAccessibleDescription('Posted to Rescue Pilot, 20 Feb 2026');
        // Focus holds it whatever the pointer does.
        fireEvent.mouseLeave(button);
        act(() => { vi.advanceTimersByTime(TOOLTIP_CLOSE_DELAY_MS * 2); });
        expect(tipOf()).not.toBeNull();
        act(() => { button.blur(); });
        expect(tipOf()).toBeNull();
        expect(button).not.toHaveAttribute('aria-describedby');
    });

    it('Escape puts it away wherever focus is; a scroll puts away the one the pointer opened', () => {
        render(<Anchor label="Certified: Combat medic, 26 Jan 2026" />);
        const button = screen.getByRole('button', { name: 'Go' });
        act(() => { button.focus(); });
        expect(tipOf()).not.toBeNull();
        fireEvent.keyDown(document.body, { key: 'Escape' });
        expect(tipOf()).toBeNull();
        act(() => { button.blur(); });
        act(() => { vi.advanceTimersByTime(TOOLTIP_WARM_MS + 1); });
        fireEvent.mouseEnter(button);
        act(() => { vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS); });
        expect(tipOf()).not.toBeNull();
        fireEvent.scroll(window);
        expect(tipOf()).toBeNull();
    });

    it('one keyboard focus opened stays through a scroll while focus does, placed again beside its anchor', () => {
        let anchorTop = 300;
        const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.hasAttribute('data-tooltip')) return DOMRect.fromRect({ x: 0, y: 0, width: 120, height: 30 });
            if (this.tagName === 'BUTTON') return DOMRect.fromRect({ x: 400, y: anchorTop, width: 16, height: 16 });
            return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
        });
        try {
            render(<Anchor label="Posted to Rescue Pilot, 20 Feb 2026" />);
            const button = screen.getByRole('button', { name: 'Go' });
            act(() => { button.focus(); });
            expect(tipOf()?.style.top).toBe(`${300 - 6 - 30}px`);
            // The page scrolls 120px: the anchor moves up and the tip with it.
            anchorTop = 180;
            fireEvent.scroll(window);
            expect(tipOf()).not.toBeNull();
            expect(tipOf()?.style.top).toBe(`${180 - 6 - 30}px`);
            expect(button).toHaveAccessibleDescription('Posted to Rescue Pilot, 20 Feb 2026');
            act(() => { button.blur(); });
            expect(tipOf()).toBeNull();
        } finally {
            rects.mockRestore();
        }
    });

    it('the focus a click gives is the pointer\'s: the tip goes when the pointer leaves or the page scrolls, never held at the viewport\'s edge', () => {
        // A service-line mark is an <li tabIndex>: a press focuses it (every browser does, on mousedown).
        function Mark({ label }: { label: string }) {
            const { anchor, tip } = useTooltip({ label, echo: true });
            return <ul><li tabIndex={-1} data-mark="" {...anchor}>mark{tip}</li></ul>;
        }
        let anchorTop = 300;
        const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.hasAttribute('data-tooltip')) return DOMRect.fromRect({ x: 0, y: 0, width: 120, height: 30 });
            if (this.hasAttribute('data-mark')) return DOMRect.fromRect({ x: 400, y: anchorTop, width: 16, height: 16 });
            return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
        });
        try {
            render(<Mark label="Commended: Lifeline, 17 Mar 2026" />);
            const mark = document.querySelector('[data-mark]') as HTMLElement;
            const press = () => {
                fireEvent.mouseDown(mark);
                act(() => { mark.focus(); });
                fireEvent.mouseUp(mark);
                fireEvent.click(mark);
            };
            // Rest, open, click: still the pointer's tip. The pointer leaves: it goes, though the mark keeps focus.
            fireEvent.mouseEnter(mark);
            act(() => { vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS); });
            press();
            expect(tipOf()).not.toBeNull();
            expect(document.activeElement).toBe(mark);
            fireEvent.mouseLeave(mark);
            act(() => { vi.advanceTimersByTime(TOOLTIP_CLOSE_DELAY_MS); });
            expect(tipOf()).toBeNull();
            act(() => { mark.blur(); vi.advanceTimersByTime(TOOLTIP_WARM_MS + 1); });

            // Rest, open, click, then the wheel scrolls the mark off the top with the pointer still on the page: the tip goes.
            fireEvent.mouseEnter(mark);
            act(() => { vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS); });
            press();
            anchorTop = -400;
            fireEvent.scroll(window);
            expect(tipOf()).toBeNull();
            act(() => { mark.blur(); vi.advanceTimersByTime(TOOLTIP_WARM_MS + 1); });

            // The press is spent by the focus it gave: the next focus, from the keyboard, is the keyboard's and survives a scroll.
            fireEvent.mouseLeave(mark);
            anchorTop = 300;
            act(() => { mark.focus(); });
            expect(tipOf()).not.toBeNull();
            anchorTop = 180;
            fireEvent.scroll(window);
            expect(tipOf()?.style.top).toBe(`${180 - 6 - 30}px`);
        } finally {
            rects.mockRestore();
        }
    });

    it('a press that gives no focus is spent when the pointer leaves: a later keyboard focus still opens the tip', () => {
        render(<Anchor label="Posted to Rescue Pilot, 20 Feb 2026" />);
        const button = screen.getByRole('button', { name: 'Go' });
        // Some browsers give a button no focus on a click: the press is left unspent until the pointer goes.
        fireEvent.mouseEnter(button);
        fireEvent.mouseDown(button);
        fireEvent.mouseUp(button);
        fireEvent.mouseLeave(button);
        act(() => { vi.advanceTimersByTime(TOOLTIP_WARM_MS + TOOLTIP_OPEN_DELAY_MS + 1); });
        expect(tipOf()).toBeNull();
        act(() => { button.focus(); });
        expect(screen.getByRole('tooltip')).toHaveTextContent('Posted to Rescue Pilot, 20 Feb 2026');
        fireEvent.scroll(window);
        expect(tipOf()).not.toBeNull();
    });

    it('without the top layer, inside a transformed ancestor, it is still placed against the viewport', () => {
        // jsdom has no popover: this is the fallback. The card is moved by a transform (its containing block for a fixed
        // box), and starts 40px down and 30px in; the tip is set back by that much so it lands beside its anchor.
        const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.hasAttribute('data-tooltip')) return DOMRect.fromRect({ x: 0, y: 0, width: 120, height: 30 });
            if (this.tagName === 'BUTTON') return DOMRect.fromRect({ x: 400, y: 300, width: 16, height: 16 });
            if (this.hasAttribute('data-card')) return DOMRect.fromRect({ x: 30, y: 40, width: 600, height: 400 });
            return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
        });
        try {
            render(<div data-card="" style={{ transform: 'translateY(4px)' }}><Anchor label="Commended: Lifeline, 17 Mar 2026" /></div>);
            act(() => { screen.getByRole('button', { name: 'Go' }).focus(); });
            const tip = tipOf() as HTMLElement;
            const at = placeTip({ top: 300, bottom: 316, left: 400, width: 16 }, { width: 120, height: 30 }, 'top', window.innerWidth, window.innerHeight);
            expect(tip.style.top).toBe(`${at.top - 40}px`);
            expect(tip.style.left).toBe(`${at.left - 30}px`);
        } finally {
            rects.mockRestore();
        }
        cleanup();
        // With no such ancestor the viewport is its containing block: placed as it is.
        const plain = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.hasAttribute('data-tooltip')) return DOMRect.fromRect({ x: 0, y: 0, width: 120, height: 30 });
            if (this.tagName === 'BUTTON') return DOMRect.fromRect({ x: 400, y: 300, width: 16, height: 16 });
            return DOMRect.fromRect({ x: 30, y: 40, width: 600, height: 400 });
        });
        try {
            render(<div data-card=""><Anchor label="Words" /></div>);
            act(() => { screen.getByRole('button', { name: 'Go' }).focus(); });
            expect(tipOf()?.style.top).toBe(`${300 - 6 - 30}px`);
        } finally {
            plain.mockRestore();
        }
    });

    it('without the top layer, an ancestor moved by the translate, rotate or scale property (as Tailwind writes them) is its box too', () => {
        // Tailwind writes -translate-x-1/2 and rotate-45 as the CSS translate and rotate properties: a browser reports such an
        // ancestor's transform as 'none', yet it is the fixed tip's containing block. jsdom computes neither, so the card's
        // computed style is given as a browser reports it.
        const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.hasAttribute('data-tooltip')) return DOMRect.fromRect({ x: 0, y: 0, width: 120, height: 30 });
            if (this.tagName === 'BUTTON') return DOMRect.fromRect({ x: 400, y: 300, width: 16, height: 16 });
            if (this.hasAttribute('data-card')) return DOMRect.fromRect({ x: 30, y: 40, width: 600, height: 400 });
            return DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });
        });
        const real = window.getComputedStyle.bind(window);
        const at = placeTip({ top: 300, bottom: 316, left: 400, width: 16 }, { width: 120, height: 30 }, 'top', window.innerWidth, window.innerHeight);
        const moves: Array<[string, string]> = [['translate', '-50% 0px'], ['rotate', '45deg'], ['scale', '1.5'], ['willChange', 'translate']];
        try {
            for (const [prop, value] of moves) {
                const styled = vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
                    const s = real(el, pseudo);
                    if (!(el instanceof HTMLElement) || !el.hasAttribute('data-card')) return s;
                    return new Proxy(s, { get: (t, k) => (k === prop ? value : k === 'transform' ? 'none' : Reflect.get(t, k)) });
                });
                try {
                    render(<div data-card=""><Anchor label="Commended: Lifeline, 17 Mar 2026" /></div>);
                    act(() => { screen.getByRole('button', { name: 'Go' }).focus(); });
                    const tip = tipOf() as HTMLElement;
                    expect([prop, tip.style.top, tip.style.left]).toEqual([prop, `${at.top - 40}px`, `${at.left - 30}px`]);
                } finally {
                    styled.mockRestore();
                    cleanup();
                }
            }
        } finally {
            rects.mockRestore();
        }
    });

    it('where the anchor already says the words, the tip is their sighted copy: hidden from assistive tech, describing nothing', () => {
        render(<Anchor label="Rank changed to Lieutenant, 2 Mar 2026" name="Rank changed to Lieutenant, 2 Mar 2026" echo />);
        const button = screen.getByRole('button');
        act(() => { button.focus(); });
        const tip = tipOf() as HTMLElement;
        expect(tip).toHaveAttribute('role', 'tooltip');
        expect(tip).toHaveAttribute('aria-hidden', 'true');
        expect(tip).toHaveTextContent('Rank changed to Lieutenant, 2 Mar 2026');
        expect(screen.queryByRole('tooltip')).toBeNull();
        expect(button).not.toHaveAttribute('aria-describedby');
        expect(button).toHaveAccessibleName('Rank changed to Lieutenant, 2 Mar 2026');
    });

    it('once one has shown, the next opens at once (reading along a line); after a pause it rests again', () => {
        render(<><Anchor label="First" name="One" /><Anchor label="Second" name="Two" /></>);
        const one = screen.getByRole('button', { name: 'One' });
        const two = screen.getByRole('button', { name: 'Two' });
        fireEvent.mouseEnter(one);
        act(() => { vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS); });
        expect(screen.getByRole('tooltip')).toHaveTextContent('First');
        fireEvent.mouseLeave(one);
        act(() => { vi.advanceTimersByTime(TOOLTIP_CLOSE_DELAY_MS); });
        fireEvent.mouseEnter(two);
        expect(screen.getByRole('tooltip')).toHaveTextContent('Second');
        fireEvent.mouseLeave(two);
        act(() => { vi.advanceTimersByTime(TOOLTIP_CLOSE_DELAY_MS + TOOLTIP_WARM_MS + 1); });
        fireEvent.mouseEnter(one);
        expect(tipOf()).toBeNull();
        act(() => { vi.advanceTimersByTime(TOOLTIP_OPEN_DELAY_MS); });
        expect(screen.getByRole('tooltip')).toHaveTextContent('First');
    });

    it('is drawn in the kit look, never with a title attribute on the anchor', () => {
        render(<Anchor label="Words" />);
        const button = screen.getByRole('button', { name: 'Go' });
        act(() => { button.focus(); });
        expect(button).not.toHaveAttribute('title');
        const tip = tipOf() as HTMLElement;
        expect(Array.from(tip.classList)).toEqual(expect.arrayContaining(['fixed', 'rounded-md', 'border-line-strong', 'bg-panel', 'shadow-lift', 'text-note']));
    });
});

describe('placeTip', () => {
    const anchor = { top: 300, bottom: 316, left: 400, width: 16 };
    const tip = { width: 120, height: 30 };

    it('above the anchor, centred on it, when the top has room', () => {
        expect(placeTip(anchor, tip, 'top', 1280, 800)).toEqual({ top: 300 - 6 - 30, left: 408 - 60 });
    });

    it('below it where the top has no room, and above it where the bottom has none', () => {
        expect(placeTip({ ...anchor, top: 20, bottom: 36 }, tip, 'top', 1280, 800).top).toBe(36 + 6);
        expect(placeTip({ ...anchor, top: 770, bottom: 786 }, tip, 'bottom', 1280, 800).top).toBe(770 - 6 - 30);
        expect(placeTip(anchor, tip, 'bottom', 1280, 800).top).toBe(316 + 6);
    });

    it('held 8px inside the viewport at either side', () => {
        expect(placeTip({ ...anchor, left: 0 }, tip, 'top', 1280, 800).left).toBe(8);
        expect(placeTip({ ...anchor, left: 1270 }, tip, 'top', 1280, 800).left).toBe(1280 - 8 - 120);
    });
});
