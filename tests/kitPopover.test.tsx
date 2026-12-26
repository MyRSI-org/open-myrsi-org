import { timeBudget } from './helpers/timeBudget';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, fireEvent, act, waitFor } from '@testing-library/react';
import React from 'react';
import Popover, { PopoverProps } from '../components/shared/ui/surface/Popover';

// Popover.
//
// jsdom has no Popover API (no `popover` on HTMLElement.prototype, no showPopover), so
// every test outside the "native Popover API" block runs the FALLBACK path: an `absolute`
// panel, outside-mousedown + Esc dismissal and `getBoundingClientRect` placement done by
// the component. The native block installs the API on the prototype for its duration and
// checks the attributes and the calls the component makes; light-dismiss, Esc and the top
// layer are the browser's there and are not simulated.

type HarnessProps = Partial<Omit<PopoverProps, 'trigger' | 'children'>> & {
    /** What goes in the panel. Defaults to two buttons. */
    body?: React.ReactNode;
};

function Harness({ body, label = 'Advance to', ...rest }: HarnessProps) {
    return (
        <div>
            <button type="button">Before</button>
            <Popover
                label={label}
                trigger={(p) => <button type="button" {...p}>Status</button>}
                {...rest}
            >
                {body ?? (
                    <>
                        <button type="button">Dispatched</button>
                        <button type="button">On scene</button>
                    </>
                )}
            </Popover>
            <button type="button">After</button>
        </div>
    );
}

const openIt = (trigger: HTMLElement) => { fireEvent.click(trigger); };

/** A DOMRect-shaped literal; jsdom's own rects are all zeros. */
const rect = (top: number, left: number, width: number, height: number): DOMRect =>
    ({ top, left, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

afterEach(() => {
    vi.restoreAllMocks();
});

describe('Popover — open / close (fallback path)', () => {
    it('starts closed: aria-expanded=false, no panel, the trigger is linked to the panel id', () => {
        const { getByRole, queryByRole } = render(<Harness />);
        const trigger = getByRole('button', { name: 'Status' });
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
        expect(trigger.getAttribute('aria-controls')).toBeTruthy();
        expect(trigger.id).toBeTruthy();
        expect(queryByRole('dialog')).toBeNull();
        // Fallback path: no invoker attributes.
        expect(trigger).not.toHaveAttribute('popovertarget');
    });

    it('click opens: the panel has the role and label, aria-expanded flips, aria-controls resolves', () => {
        const { getByRole } = render(<Harness />);
        const trigger = getByRole('button', { name: 'Status' });
        openIt(trigger);
        const panel = getByRole('dialog', { name: 'Advance to' });
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        expect(trigger.getAttribute('aria-controls')).toBe(panel.id);
        expect(panel.className).toContain('absolute');
        expect(panel).not.toHaveAttribute('popover');
    });

    it('clicking the trigger again closes it (its mousedown does not count as outside)', () => {
        const { getByRole, queryByRole } = render(<Harness />);
        const trigger = getByRole('button', { name: 'Status' });
        openIt(trigger);
        expect(queryByRole('dialog')).not.toBeNull();
        fireEvent.mouseDown(trigger);
        expect(queryByRole('dialog')).not.toBeNull();
        fireEvent.click(trigger);
        expect(queryByRole('dialog')).toBeNull();
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('an outside mousedown closes; a mousedown inside the panel does not', () => {
        const { getByRole, queryByRole } = render(<Harness />);
        openIt(getByRole('button', { name: 'Status' }));
        fireEvent.mouseDown(getByRole('button', { name: 'On scene' }));
        expect(queryByRole('dialog')).not.toBeNull();
        fireEvent.mouseDown(document.body);
        expect(queryByRole('dialog')).toBeNull();
    });

    it('Esc closes and focus returns to the trigger', () => {
        const { getByRole, queryByRole } = render(<Harness />);
        const trigger = getByRole('button', { name: 'Status' });
        openIt(trigger);
        const active = document.activeElement;
        expect(active).toBe(getByRole('button', { name: 'Dispatched' }));
        fireEvent.keyDown(active as HTMLElement, { key: 'Escape' });
        expect(queryByRole('dialog')).toBeNull();
        expect(trigger).toHaveFocus();
    });

    it('Esc does not bubble past the popover (an enclosing dialog must not also close)', () => {
        const outer = vi.fn();
        const { getByRole } = render(<div onKeyDown={outer}><Harness /></div>);
        openIt(getByRole('button', { name: 'Status' }));
        fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
        expect(outer).not.toHaveBeenCalled();
        // Other keys still bubble.
        fireEvent.keyDown(getByRole('button', { name: 'Status' }), { key: 'Enter' });
        expect(outer).toHaveBeenCalledTimes(1);
    });

    it('a stray Esc while closed does nothing', () => {
        const { getByRole, queryByRole } = render(<Harness />);
        fireEvent.keyDown(getByRole('button', { name: 'Status' }), { key: 'Escape' });
        expect(queryByRole('dialog')).toBeNull();
    });

    it('defaultOpen renders open', () => {
        const { getByRole } = render(<Harness defaultOpen />);
        expect(getByRole('dialog')).toBeInTheDocument();
        expect(getByRole('button', { name: 'Status' })).toHaveAttribute('aria-expanded', 'true');
    });

    it('padding: house is p-2; none drops it for a panel that is a list (p-0 in className cannot win)', () => {
        const house = render(<Harness defaultOpen />);
        expect(house.getByRole('dialog').className).toMatch(/\bp-2\b/);
        expect(house.getByRole('dialog').className).not.toMatch(/\bp-0\b/);
        house.unmount();
        const none = render(<Harness defaultOpen padding="none" />);
        expect(none.getByRole('dialog').className).toMatch(/\bp-0\b/);
        expect(none.getByRole('dialog').className).not.toMatch(/\bp-2\b/);
    });

    it('reports every change through onOpenChange in uncontrolled mode', () => {
        const onOpenChange = vi.fn();
        const { getByRole } = render(<Harness onOpenChange={onOpenChange} />);
        openIt(getByRole('button', { name: 'Status' }));
        expect(onOpenChange).toHaveBeenLastCalledWith(true);
        fireEvent.mouseDown(document.body);
        expect(onOpenChange).toHaveBeenLastCalledWith(false);
        expect(onOpenChange).toHaveBeenCalledTimes(2);
    });
});

describe('Popover — focus', () => {
    it('moves focus to the first focusable inside the panel on open', () => {
        const { getByRole } = render(<Harness />);
        openIt(getByRole('button', { name: 'Status' }));
        expect(getByRole('button', { name: 'Dispatched' })).toHaveFocus();
    });

    it('focuses the panel itself when it holds nothing focusable, so Esc still works', () => {
        const { getByRole, queryByRole } = render(<Harness body={<p>Nothing to pick yet.</p>} />);
        const trigger = getByRole('button', { name: 'Status' });
        openIt(trigger);
        const panel = getByRole('dialog');
        expect(panel).toHaveAttribute('tabindex', '-1');
        expect(panel).toHaveFocus();
        fireEvent.keyDown(panel, { key: 'Escape' });
        expect(queryByRole('dialog')).toBeNull();
        expect(trigger).toHaveFocus();
    });

    it('leaves focus alone on close when the user already moved it elsewhere', () => {
        const { getByRole } = render(<Harness />);
        const trigger = getByRole('button', { name: 'Status' });
        openIt(trigger);
        const after = getByRole('button', { name: 'After' });
        after.focus();
        fireEvent.mouseDown(after);
        expect(after).toHaveFocus();
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('initialFocus: the element it names takes focus on open; naming nothing, the first focusable does', () => {
        const marked = (
            <>
                <button type="button">One</button>
                <button type="button" aria-current="page">Two</button>
            </>
        );
        const a = render(<Harness body={marked} initialFocus='[aria-current="page"]' />);
        openIt(a.getByRole('button', { name: 'Status' }));
        expect(document.activeElement).toHaveTextContent('Two');
        a.unmount();
        const b = render(<Harness initialFocus='[aria-current="page"]' />);
        openIt(b.getByRole('button', { name: 'Status' }));
        expect(document.activeElement).toHaveTextContent('Dispatched');
    });
});

describe('Popover — controlled', () => {
    it('does not open itself: the click asks onOpenChange(true) and the panel stays closed', () => {
        const onOpenChange = vi.fn();
        const { getByRole, queryByRole } = render(<Harness open={false} onOpenChange={onOpenChange} />);
        const trigger = getByRole('button', { name: 'Status' });
        openIt(trigger);
        expect(onOpenChange).toHaveBeenCalledWith(true);
        expect(queryByRole('dialog')).toBeNull();
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('when held open, Esc and outside mousedown ask onOpenChange(false) but the parent decides', () => {
        const onOpenChange = vi.fn();
        const { getByRole, rerender } = render(<Harness open onOpenChange={onOpenChange} />);
        expect(getByRole('dialog')).toBeInTheDocument();
        fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'Escape' });
        expect(onOpenChange).toHaveBeenLastCalledWith(false);
        expect(getByRole('dialog')).toBeInTheDocument();
        fireEvent.mouseDown(document.body);
        expect(onOpenChange).toHaveBeenCalledTimes(2);
        expect(getByRole('dialog')).toBeInTheDocument();
        // The parent closes it by flipping the prop.
        rerender(<Harness open={false} onOpenChange={onOpenChange} />);
        expect(getByRole('button', { name: 'Status' })).toHaveAttribute('aria-expanded', 'false');
    });
});

describe('Popover — roles', () => {
    it('role="menu" gives aria-haspopup="menu" and a menu panel with the label', () => {
        const { getByRole } = render(
            <Harness role="menu" label="More" body={<button type="button" role="menuitem">Reassign</button>} />,
        );
        const trigger = getByRole('button', { name: 'Status' });
        expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
        openIt(trigger);
        expect(getByRole('menu', { name: 'More' })).toBeInTheDocument();
        expect(getByRole('menuitem', { name: 'Reassign' })).toHaveFocus();
    });

    it('role="listbox" likewise', () => {
        const { getByRole } = render(
            <Harness role="listbox" label="Unit" body={<div role="option" aria-selected="false" tabIndex={0}>Alpha</div>} />,
        );
        const trigger = getByRole('button', { name: 'Status' });
        expect(trigger).toHaveAttribute('aria-haspopup', 'listbox');
        openIt(trigger);
        expect(getByRole('listbox', { name: 'Unit' })).toBeInTheDocument();
    });
});

describe('Popover — placement (fallback path, rects mocked)', () => {
    // jsdom lays nothing out: every rect is zero and offsetParent is null, so the component's
    // `absolute` coordinates equal viewport coordinates here. The trigger and the panel get
    // rects through one prototype spy that dispatches on the element; the viewport is
    // whatever jsdom reports (1024×768 by default), read once so the numbers below are honest.
    const PANEL_W = 200;
    const PANEL_H = 120;
    let vw = 0;
    let vh = 0;

    const mockRects = (triggerRect: DOMRect) => {
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.getAttribute('role') === 'dialog') return rect(0, 0, PANEL_W, PANEL_H);
            if (this.tagName === 'BUTTON') return triggerRect;
            return rect(0, 0, 0, 0);
        });
    };

    beforeEach(() => {
        vw = window.innerWidth;
        vh = window.innerHeight;
        expect(vw).toBeGreaterThan(400);
        expect(vh).toBeGreaterThan(300);
    });

    it('sits below the trigger, start-aligned, when there is room (bottom-start default)', () => {
        mockRects(rect(100, 40, 80, 40));
        const { getByRole } = render(<Harness />);
        openIt(getByRole('button', { name: 'Status' }));
        const panel = getByRole('dialog');
        expect(panel.style.top).toBe('144px'); // 100 + 40 + 4px gap
        expect(panel.style.left).toBe('40px');
    });

    it('flips above and end-aligns near the bottom-right corner', () => {
        // Trigger 80×40 whose bottom is 28px above the viewport floor and whose right edge is
        // 44px from the viewport's right: neither a 120px-tall panel below nor a 200px-wide
        // panel to the right fits within the 8px margin.
        const top = vh - 68;
        const left = vw - 124;
        mockRects(rect(top, left, 80, 40));
        const { getByRole } = render(<Harness />);
        openIt(getByRole('button', { name: 'Status' }));
        const panel = getByRole('dialog');
        expect(panel.style.top).toBe(`${top - 4 - PANEL_H}px`);
        expect(panel.style.left).toBe(`${left + 80 - PANEL_W}px`);
    });

    it('honours top-end when it fits, and flips it below when it does not', () => {
        mockRects(rect(300, 400, 80, 40));
        const { getByRole, rerender } = render(<Harness placement="top-end" />);
        openIt(getByRole('button', { name: 'Status' }));
        const panel = getByRole('dialog');
        expect(panel.style.top).toBe(`${300 - 4 - PANEL_H}px`);
        expect(panel.style.left).toBe(`${400 + 80 - PANEL_W}px`);

        // Same trigger hugging the top edge: no room above, so the panel goes below.
        vi.restoreAllMocks();
        mockRects(rect(2, 400, 80, 40));
        rerender(<Harness placement="top-end" />);
        rerender(<Harness placement="top-start" />); // a placement change re-measures while open
        expect(panel.style.top).toBe('46px'); // 2 + 40 + 4
        expect(panel.style.left).toBe('400px');
    });

    it('clamps within 8px of the viewport edge when it fits nowhere', () => {
        mockRects(rect(2, 2, 40, 28));
        const { getByRole } = render(<Harness placement="top-start" />);
        openIt(getByRole('button', { name: 'Status' }));
        const panel = getByRole('dialog');
        expect(panel.style.top).toBe('34px'); // flipped below: 2 + 28 + 4
        expect(panel.style.left).toBe('8px'); // 2 is inside the 8px margin
    });

    it('right-start (inline-end): beside the trigger at the gap, its top on the trigger\'s top', () => {
        mockRects(rect(100, 40, 80, 40));
        const { getByRole } = render(<Harness placement="right-start" gap={16} />);
        openIt(getByRole('button', { name: 'Status' }));
        const panel = getByRole('dialog');
        expect(panel.style.top).toBe('100px');
        expect(panel.style.left).toBe('136px'); // 40 + 80 + 16px gap
    });

    it('right-start flips upward near the bottom (its bottom on the trigger\'s bottom), and goes left where the right has no room', () => {
        const top = vh - 30;
        mockRects(rect(top, 40, 80, 20));
        const { getByRole, rerender } = render(<Harness placement="right-start" />);
        openIt(getByRole('button', { name: 'Status' }));
        const panel = getByRole('dialog');
        expect(panel.style.top).toBe(`${top + 20 - PANEL_H}px`);
        expect(panel.style.left).toBe('124px'); // 40 + 80 + the default 4px gap

        vi.restoreAllMocks();
        mockRects(rect(100, vw - 60, 40, 40));
        rerender(<Harness placement="right-start" gap={5} />); // a gap change re-measures while open
        expect(panel.style.top).toBe('100px');
        expect(panel.style.left).toBe(`${vw - 60 - 5 - PANEL_W}px`);
    });
});

describe('Popover — native Popover API (installed on the prototype for this block)', () => {
    // A minimal stand-in for the platform: `popover` exists on the prototype (which is what
    // the component feature-detects), showPopover/hidePopover fire a synchronous
    // `beforetoggle` with newState the way the real ones do and record the state on the
    // element. Light-dismiss, Esc, the top layer and anchor positioning are the browser's.
    //
    // jsdom's UA stylesheet keeps `[popover]:not(:popover-open)` at display:none and nothing
    // ever matches :popover-open there, so testing-library's role queries call the panel
    // inaccessible on this path. The panel is reached through the trigger's aria-controls
    // and its children by DOM query; what is asserted is the attributes and the calls.
    //
    // A shown popover is rendered on the platform, so the stand-in renders the one it has
    // shown (SHOWN_SHEET). Since jsdom 30.1 focus() refuses an element under a display:none
    // ancestor, so without it focus could never land in the panel. `!important` because
    // jsdom's cascade orders by specificity alone, not origin, and the UA rule outranks
    // `[popover][data-shown]`.
    const SHOWN_SHEET = '[popover][data-shown] { display: block !important; }';
    let shownSheet: HTMLStyleElement | null = null;
    type Proto = HTMLElement & { popover?: string | null; showPopover?: () => void; hidePopover?: () => void };
    const proto = HTMLElement.prototype as Proto;
    const beforeToggle = (el: HTMLElement, newState: 'open' | 'closed', cancelable: boolean) =>
        el.dispatchEvent(Object.assign(new Event('beforetoggle', { cancelable }), { newState, oldState: newState === 'open' ? 'closed' : 'open' }));
    const panelOf = (trigger: HTMLElement): HTMLElement => {
        const panel = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
        if (!panel) throw new Error('no panel');
        return panel;
    };

    beforeEach(() => {
        shownSheet = document.createElement('style');
        shownSheet.textContent = SHOWN_SHEET;
        document.head.appendChild(shownSheet);
        Object.defineProperty(proto, 'popover', { configurable: true, writable: true, value: null });
        proto.showPopover = vi.fn(function (this: HTMLElement) {
            if (this.hasAttribute('data-shown')) return;
            if (!beforeToggle(this, 'open', true)) return;
            this.setAttribute('data-shown', '');
        });
        proto.hidePopover = vi.fn(function (this: HTMLElement) {
            if (!this.hasAttribute('data-shown')) return;
            beforeToggle(this, 'closed', false);
            this.removeAttribute('data-shown');
        });
    });

    afterEach(() => {
        shownSheet?.remove();
        shownSheet = null;
        // Reflect, not `delete`: the DOM lib types these as required on HTMLElement.
        Reflect.deleteProperty(proto, 'popover');
        Reflect.deleteProperty(proto, 'showPopover');
        Reflect.deleteProperty(proto, 'hidePopover');
        expect(Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover')).toBe(false);
    });

    it('marks the panel popover="auto" and the trigger as its invoker (show, never toggle)', () => {
        const { getByRole } = render(<Harness />);
        const trigger = getByRole('button', { name: 'Status' });
        // The panel exists while closed (hidden by the platform) so popovertarget has a target.
        const panel = panelOf(trigger);
        expect(panel).toHaveAttribute('popover', 'auto');
        expect(panel).toHaveAttribute('role', 'dialog');
        expect(panel).toHaveAttribute('aria-label', 'Advance to');
        expect(panel.className).toContain('fixed');
        expect(panel.className).not.toContain('absolute');
        expect(trigger).toHaveAttribute('popovertarget', panel.id);
        expect(trigger).toHaveAttribute('popovertargetaction', 'show');
        // Children are not mounted while closed.
        expect(panel.querySelector('button')).toBeNull();
    });

    it('open calls showPopover, mounts the children and focuses the first; close calls hidePopover', async () => {
        const { getByRole } = render(<Harness />);
        const trigger = getByRole('button', { name: 'Status' });
        const panel = panelOf(trigger);
        openIt(trigger);
        expect(proto.showPopover).toHaveBeenCalledTimes(1);
        expect(panel).toHaveAttribute('data-shown');
        expect(trigger).toHaveAttribute('aria-expanded', 'true');
        const first = panel.querySelector('button');
        expect(first).toHaveTextContent('Dispatched');
        expect(first).toHaveFocus();
        fireEvent.click(trigger);
        expect(proto.hidePopover).toHaveBeenCalledTimes(1);
        expect(panel).not.toHaveAttribute('data-shown');
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        // The children stay while the exit plays, then leave.
        expect(panel.querySelector('button')).not.toBeNull();
        await waitFor(() => expect(panel.querySelector('button')).toBeNull(), { timeout: timeBudget(1000) });
    });

    it('animates out on the native path; under reduced motion the children leave at once', () => {
        document.documentElement.setAttribute('data-motion', 'reduce');
        try {
            const { getByRole } = render(<Harness />);
            const trigger = getByRole('button', { name: 'Status' });
            const panel = panelOf(trigger);
            expect(panel.className).toContain('sf-popover');
            expect(panel.className).not.toContain('animate-rise');
            openIt(trigger);
            fireEvent.click(trigger);
            expect(panel.querySelector('button')).toBeNull();
        } finally {
            document.documentElement.removeAttribute('data-motion');
        }
    });

    it('with CSS anchor positioning: names the trigger as the anchor and places the panel by area', () => {
        // jsdom's CSS.supports knows anchor-name / position-area, so this is the default here.
        const { getByRole } = render(<Harness placement="top-end" />);
        const trigger = getByRole('button', { name: 'Status' });
        const panel = panelOf(trigger);
        const name = trigger.style.getPropertyValue('anchor-name');
        expect(name).toMatch(/^--popover-[A-Za-z0-9_-]+$/);
        expect(panel.style.getPropertyValue('position-anchor')).toBe(name);
        expect(panel.style.getPropertyValue('position-area')).toBe('block-start span-inline-start');
        expect(panel.style.getPropertyValue('position-try-fallbacks')).toContain('flip-block');
        openIt(trigger);
        // Nothing is measured: top/left are the panel's own `inset: auto` (read back through the longhands, as a browser does).
        expect(panel.style.top).toBe('auto');
        expect(panel.style.left).toBe('auto');
    });

    it('right-start with anchor positioning: the inline-end area, the gap as the inline margin, the side named for its motion', () => {
        const { getByRole, unmount } = render(<Harness placement="right-start" gap={16} />);
        const panel = panelOf(getByRole('button', { name: 'Status' }));
        // The CSSOM writes the two keywords back in its own order: the area is the pair, either way round.
        expect(panel.style.getPropertyValue('position-area').split(' ').sort()).toEqual(['inline-end', 'span-block-end']);
        expect(panel.style.getPropertyValue('position-try-fallbacks')).toContain('flip-block');
        expect(panel.style.marginInline).toBe('16px');
        expect(panel.style.marginBlock).toBe('0px');
        expect(panel).toHaveAttribute('data-side', 'inline-end');
        unmount();
        // An existing placement is as it was: the gap above or below, no side named.
        const below = render(<Harness />);
        const other = panelOf(below.getByRole('button', { name: 'Status' }));
        expect(other.style.marginBlock).toBe('4px');
        expect(other).not.toHaveAttribute('data-side');
    });

    it('without anchor positioning (popover API only): measures after showPopover and sets top/left', () => {
        vi.spyOn(CSS, 'supports').mockReturnValue(false);
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.getAttribute('role') === 'dialog') return rect(0, 0, 200, 120);
            if (this.tagName === 'BUTTON') return rect(100, 40, 80, 40);
            return rect(0, 0, 0, 0);
        });
        const { getByRole } = render(<Harness />);
        const trigger = getByRole('button', { name: 'Status' });
        const panel = panelOf(trigger);
        expect(trigger.style.getPropertyValue('anchor-name')).toBe('');
        expect(panel.style.getPropertyValue('position-area')).toBe('');
        openIt(trigger);
        // Fixed, so viewport coordinates as-is: below the trigger with the 4px gap.
        expect(panel.style.top).toBe('144px');
        expect(panel.style.left).toBe('40px');
        // `inset: auto` first, then the measured sides: the shorthand reads back through them, the other two still auto.
        expect(panel.style.inset).toBe('144px auto auto 40px');
    });

    it('a platform light-dismiss (beforetoggle → closed) syncs the state and reports it', () => {
        const onOpenChange = vi.fn();
        const { getByRole } = render(<Harness onOpenChange={onOpenChange} />);
        const trigger = getByRole('button', { name: 'Status' });
        const panel = panelOf(trigger);
        openIt(trigger);
        act(() => {
            // What the browser does on an outside click or Esc: hide, announcing it first.
            beforeToggle(panel, 'closed', false);
            panel.removeAttribute('data-shown');
        });
        expect(onOpenChange).toHaveBeenLastCalledWith(false);
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
        expect(proto.hidePopover).not.toHaveBeenCalled();
    });

    it("the invoker's own show attempt is cancelled when a controlled parent has not opened it", () => {
        const onOpenChange = vi.fn();
        const { getByRole } = render(<Harness open={false} onOpenChange={onOpenChange} />);
        const trigger = getByRole('button', { name: 'Status' });
        const panel = panelOf(trigger);
        openIt(trigger);
        expect(onOpenChange).toHaveBeenCalledWith(true);
        // The button's activation behaviour (popovertarget) tries to show it natively.
        let allowed = true;
        act(() => { allowed = beforeToggle(panel, 'open', true); });
        expect(allowed).toBe(false);
        expect(proto.showPopover).not.toHaveBeenCalled();
        expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('a controlled parent that keeps open=true after a light-dismiss gets it shown again', () => {
        const { getByRole } = render(<Harness open />);
        const trigger = getByRole('button', { name: 'Status' });
        const panel = panelOf(trigger);
        expect(proto.showPopover).toHaveBeenCalledTimes(1);
        act(() => {
            beforeToggle(panel, 'closed', false);
            panel.removeAttribute('data-shown');
        });
        // The state is the source of truth: the parent did not flip it, so the sync effect re-shows.
        expect(proto.showPopover).toHaveBeenCalledTimes(2);
        expect(panel).toHaveAttribute('data-shown');
    });
});

describe('Popover — arrow keys in a menu / listbox', () => {
    const MENU = (
        <>
            <button type="button" role="menuitem">Reassign</button>
            <button type="button" role="menuitem" disabled>Escalate</button>
            <button type="button" role="menuitem">Close out</button>
            <button type="button" role="menuitemcheckbox" aria-checked="false">Watch</button>
        </>
    );

    it('ArrowDown / ArrowUp travel between the enabled items and wrap at both ends', () => {
        const { getByRole } = render(<Harness role="menu" label="More" body={MENU} />);
        openIt(getByRole('button', { name: 'Status' }));
        const menu = getByRole('menu', { name: 'More' });
        const reassign = getByRole('menuitem', { name: 'Reassign' });
        const closeOut = getByRole('menuitem', { name: 'Close out' });
        const watch = getByRole('menuitemcheckbox', { name: 'Watch' });
        expect(reassign).toHaveFocus();
        fireEvent.keyDown(menu, { key: 'ArrowDown' });
        expect(closeOut).toHaveFocus();            // the disabled item is skipped
        fireEvent.keyDown(menu, { key: 'ArrowDown' });
        expect(watch).toHaveFocus();
        fireEvent.keyDown(menu, { key: 'ArrowDown' });
        expect(reassign).toHaveFocus();            // wraps
        fireEvent.keyDown(menu, { key: 'ArrowUp' });
        expect(watch).toHaveFocus();               // wraps the other way
        fireEvent.keyDown(menu, { key: 'End' });
        expect(watch).toHaveFocus();
        fireEvent.keyDown(menu, { key: 'Home' });
        expect(reassign).toHaveFocus();
    });

    it('the travel keys are consumed by the panel: the page does not scroll and nothing above hears them', () => {
        const above = vi.fn();
        const { getByRole } = render(
            <div onKeyDown={above}>
                <Harness role="listbox" label="Unit" body={<><div role="option" aria-selected="false" tabIndex={0}>Alpha</div><div role="option" aria-selected="false" tabIndex={0}>Bravo</div></>} />
            </div>,
        );
        openIt(getByRole('button', { name: 'Status' }));
        const list = getByRole('listbox', { name: 'Unit' });
        const ev = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
        act(() => { list.dispatchEvent(ev); });
        expect(ev.defaultPrevented).toBe(true);
        expect(above).not.toHaveBeenCalled();
        expect(getByRole('option', { name: 'Bravo' })).toHaveFocus();
    });

    it('a plain dialog popover leaves the arrow keys alone', () => {
        const above = vi.fn();
        const { getByRole } = render(<div onKeyDown={above}><Harness /></div>);
        openIt(getByRole('button', { name: 'Status' }));
        const first = getByRole('button', { name: 'Dispatched' });
        expect(first).toHaveFocus();
        fireEvent.keyDown(getByRole('dialog', { name: 'Advance to' }), { key: 'ArrowDown' });
        expect(first).toHaveFocus();
        expect(above).toHaveBeenCalledTimes(1);
    });
});
