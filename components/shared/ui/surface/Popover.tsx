import React, { ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { cx } from './cx';
import { prefersReducedMotion } from '../../../../lib/motion';

/**
 * `right-start` is the inline-end placement (the collapsed rail's group menu): beside the trigger on its inline-end side,
 * its top on the trigger's top, flipping upward near the bottom of the viewport (its bottom then on the trigger's bottom).
 */
export type PopoverPlacement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end' | 'right-start';
export type PopoverRole = 'dialog' | 'menu' | 'listbox';

/**
 * What the `trigger` render prop receives. Spread it onto a real `<button type="button">`:
 * the anchor ref, the aria link to the panel, and (native path only) the invoker
 * attributes. A button is not optional — `popovertarget` only works on one, and it is
 * what gives Enter and Space for free.
 */
export interface PopoverTriggerProps {
    /** The anchor the panel is placed against. */
    ref: React.RefCallback<HTMLElement>;
    id: string;
    'aria-expanded': boolean;
    'aria-haspopup': PopoverRole;
    'aria-controls': string;
    /**
     * Native Popover API only. Marks the trigger as the panel's invoker, so a light-dismiss
     * treats a click on it as inside the popover (no close-then-reopen) and the browser
     * links the two in the accessibility tree. The action is `show`, never `toggle`: the
     * `open` state is the single source of truth, and the native show attempt is stopped in
     * `beforetoggle` when that state says no (a controlled parent may refuse).
     */
    popoverTarget?: string;
    popoverTargetAction?: 'show';
    onClick: () => void;
}

export interface PopoverProps {
    /** Renders the trigger. Must render a `<button type="button">` with the props spread on. */
    trigger: (props: PopoverTriggerProps) => ReactNode;
    /** Controlled open state. When given, the popover never opens or closes on its own. */
    open?: boolean;
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** Where the panel sits relative to the trigger. It flips when that side would overflow. */
    placement?: PopoverPlacement;
    /** The panel's role; children carry the matching item roles (`menuitem`, `option`). */
    role?: PopoverRole;
    /** The panel's accessible name. */
    label: string;
    children?: ReactNode;
    /** Appended to the PANEL's classes (width, max-height); the trigger is the caller's. */
    className?: string;
    /**
     * The panel's inner padding. `house` (default) is the 8px a menu or a short form wants;
     * `none` is for a panel that is a LIST whose rows carry their own gutter (the notification
     * centre) — passing `p-0` in `className` cannot do this, because Tailwind emits `.p-0`
     * before the panel's own `.p-2` and the later rule wins.
     */
    padding?: 'house' | 'none';
    /** Space between the trigger and the panel, in px (default 4). The rail's menu clears the rail: its icon's gutter plus 8px. */
    gap?: number;
    /**
     * A selector for what takes focus on open, tried before the first focusable (a menu opens on its current row,
     * `[aria-current="page"]`). Unset, or matching nothing: the first focusable, as before.
     */
    initialFocus?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';
// text-ink because the UA stylesheet paints a [popover] in CanvasText, which is black on a dark surface.
const PANEL = 'bg-panel text-ink border border-line-strong rounded-[10px] shadow-lift min-w-48';
// The entrance: native panels animate in AND out through `.sf-popover` (styles/surfaces.css, @starting-style +
// allow-discrete); the fallback mounts and unmounts, so it keeps the RISE entrance only.
const NATIVE_MOTION = 'sf-popover';
const FALLBACK_MOTION = 'animate-rise';
/** Longest the children stay after a close while the exit plays (--dur-fast plus a frame or two of slack). */
const EXIT_HOLD_MS = 240;
const PANEL_PADDING: Record<'house' | 'none', string> = { house: 'p-2', none: 'p-0' };

/** Space between the trigger and the panel, in px. */
const GAP = 4;
/** The panel stays at least this far inside the viewport, in px. */
const EDGE = 8;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface PlacementSpec {
    side: 'top' | 'bottom' | 'right';
    align: 'start' | 'end';
    /** CSS anchor positioning: the area the panel is placed in relative to the anchor. */
    area: string;
}

const PLACEMENT: Record<PopoverPlacement, PlacementSpec> = {
    'bottom-start': { side: 'bottom', align: 'start', area: 'block-end span-inline-end' },
    'bottom-end': { side: 'bottom', align: 'end', area: 'block-end span-inline-start' },
    'top-start': { side: 'top', align: 'start', area: 'block-start span-inline-end' },
    'top-end': { side: 'top', align: 'end', area: 'block-start span-inline-start' },
    'right-start': { side: 'right', align: 'start', area: 'inline-end span-block-end' },
};

/** Native Popover API: light-dismiss, Esc and top-layer stacking come from the platform. */
const supportsPopover = (): boolean =>
    typeof HTMLElement !== 'undefined' && Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover');

/** CSS anchor positioning: the browser places and flips the panel, nothing is measured in JS. */
const supportsAnchor = (): boolean =>
    typeof CSS !== 'undefined'
    && typeof CSS.supports === 'function'
    && CSS.supports('anchor-name', '--a')
    && CSS.supports('position-area', 'block-end');

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * Viewport coordinates for the panel's top-left. The requested side is kept when it fits;
 * otherwise the panel flips to the other side, and likewise for the alignment. Whatever is
 * left is clamped to EDGE px inside the viewport, so a panel taller than the viewport still
 * starts on screen.
 */
function placePanel(anchor: DOMRect, panel: DOMRect, placement: PopoverPlacement, vw: number, vh: number, gap: number = GAP): { top: number; left: number } {
    let { side, align } = PLACEMENT[placement];

    if (side === 'right') {
        // Inline-end: beside the trigger, top on its top; near the bottom it flips upward (bottom on the trigger's bottom),
        // and where the right side has no room it goes to the left.
        const right = anchor.right + gap;
        const leftOf = anchor.left - gap - panel.width;
        const fitsRight = right + panel.width <= vw - EDGE;
        const fitsLeft = leftOf >= EDGE;
        const down = anchor.top;
        const up = anchor.bottom - panel.height;
        const fitsDown = down + panel.height <= vh - EDGE;
        const fitsUp = up >= EDGE;
        return {
            top: clamp(!fitsDown && fitsUp ? up : down, EDGE, Math.max(EDGE, vh - EDGE - panel.height)),
            left: clamp(!fitsRight && fitsLeft ? leftOf : right, EDGE, Math.max(EDGE, vw - EDGE - panel.width)),
        };
    }

    const below = anchor.bottom + gap;
    const above = anchor.top - gap - panel.height;
    const fitsBelow = below + panel.height <= vh - EDGE;
    const fitsAbove = above >= EDGE;
    if (side === 'bottom' && !fitsBelow && fitsAbove) side = 'top';
    else if (side === 'top' && !fitsAbove && fitsBelow) side = 'bottom';

    const startLeft = anchor.left;
    const endLeft = anchor.right - panel.width;
    const fitsStart = startLeft + panel.width <= vw - EDGE;
    const fitsEnd = endLeft >= EDGE;
    if (align === 'start' && !fitsStart && fitsEnd) align = 'end';
    else if (align === 'end' && !fitsEnd && fitsStart) align = 'start';

    return {
        top: clamp(side === 'bottom' ? below : above, EDGE, Math.max(EDGE, vh - EDGE - panel.height)),
        left: clamp(align === 'start' ? startLeft : endLeft, EDGE, Math.max(EDGE, vw - EDGE - panel.width)),
    };
}

/**
 * Popover — a choice, not a decision. A small panel anchored to its trigger for picking
 * one thing: the next status, a filter set, a short menu. No form longer than three
 * controls — past that it is a modal.
 *
 * Built on the native Popover API where the browser has it (`popover="auto"` on the panel,
 * `popovertarget` on the trigger): light-dismiss, Esc and top-layer stacking are the
 * platform's, and the panel is placed with CSS anchor positioning where that exists, else
 * from `getBoundingClientRect()` on open. Without the API (older browsers, jsdom) the panel
 * renders `absolute` next to the trigger with the same placement maths, and outside
 * `mousedown` / Esc dismissal is done here. Either way: focus moves into the panel on open
 * (a choice is made with the keyboard too) and returns to the trigger on close.
 *
 * The trigger is the caller's element, rendered through the `trigger` render prop, and it
 * must be a real `<button type="button">` (see PopoverTriggerProps). `className` styles the
 * panel. For `role="menu"` / `"listbox"` the children carry `menuitem` / `option` roles.
 */
export default function Popover({
    trigger,
    open,
    defaultOpen = false,
    onOpenChange,
    placement = 'bottom-start',
    role = 'dialog',
    label,
    children,
    className = '',
    padding = 'house',
    gap = GAP,
    initialFocus,
}: PopoverProps) {
    const reactId = useId();
    const triggerId = `${reactId}-trigger`;
    const panelId = `${reactId}-panel`;
    // useId may contain characters a <dashed-ident> cannot; stripped, it is still unique.
    const anchorName = `--popover-${reactId.replace(/[^A-Za-z0-9_-]/g, '')}`;

    // Detected per instance, not at module load, so a test can install the API on the prototype.
    const [native] = useState(supportsPopover);
    const [anchored] = useState(() => native && supportsAnchor());

    const [internalOpen, setInternalOpen] = useState(defaultOpen);
    const controlled = open !== undefined;
    const isOpen = controlled ? open : internalOpen;
    // The panel's real popover state, mirrored from `beforetoggle` (which fires synchronously,
    // before the change). Kept as state so the sync effect re-runs after a platform
    // light-dismiss even when a controlled parent keeps `open` true and wants it shown again.
    const [nativeOpen, setNativeOpen] = useState(false);
    // Native path: the children stay through the exit (the panel fades out holding them), then leave.
    // Reduced motion has no exit to wait for. Adjusted during render (React's "derive from a change" pattern).
    const [prevOpen, setPrevOpen] = useState(isOpen);
    const [exiting, setExiting] = useState(false);
    if (prevOpen !== isOpen) {
        setPrevOpen(isOpen);
        setExiting(native && !isOpen && !prefersReducedMotion());
    }
    useEffect(() => {
        if (!exiting) return;
        const timer = window.setTimeout(() => setExiting(false), EXIT_HOLD_MS);
        return () => window.clearTimeout(timer);
    }, [exiting]);

    // The trigger element is STATE, not a ref: its setter is the callback ref handed to the
    // caller (a state setter is a valid RefCallback), and the compiler-backed `react-hooks/refs`
    // rule forbids passing a ref-writing callback through a render-prop call during render.
    const [triggerEl, setTriggerEl] = useState<HTMLElement | null>(null);
    const panelRef = useRef<HTMLDivElement | null>(null);
    /** True while this component itself calls showPopover()/hidePopover(). */
    const ownToggleRef = useRef(false);
    /** Whether the last committed state was open, so focus only returns after a real close. */
    const wasOpenRef = useRef(false);

    const requestOpen = useCallback((next: boolean) => {
        if (!controlled) setInternalOpen(next);
        onOpenChange?.(next);
    }, [controlled, onOpenChange]);

    // The trigger is the caller's element, so the anchor name goes on as an inline style.
    useEffect(() => {
        if (triggerEl && anchored) triggerEl.style.setProperty('anchor-name', anchorName);
    }, [triggerEl, anchored, anchorName]);

    const applyPosition = useCallback(() => {
        const panel = panelRef.current;
        if (!triggerEl || !panel) return;
        const { top, left } = placePanel(
            triggerEl.getBoundingClientRect(),
            panel.getBoundingClientRect(),
            placement,
            window.innerWidth,
            window.innerHeight,
            gap,
        );
        let dx = 0;
        let dy = 0;
        if (!native) {
            // `absolute`: viewport coordinates become the containing block's padding-box frame.
            const parent = panel.offsetParent instanceof HTMLElement ? panel.offsetParent : null;
            if (parent) {
                const r = parent.getBoundingClientRect();
                dx = parent.scrollLeft - r.left - parent.clientLeft;
                dy = parent.scrollTop - r.top - parent.clientTop;
            } else {
                dx = window.scrollX;
                dy = window.scrollY;
            }
        }
        // `inset: auto` first: the UA gives a [popover] `inset: 0`, which would fight top/left.
        panel.style.inset = 'auto';
        panel.style.top = `${Math.round(top + dy)}px`;
        panel.style.left = `${Math.round(left + dx)}px`;
    }, [native, placement, triggerEl, gap]);

    // Native path: `isOpen` is the source of truth; the platform's own toggles are reconciled.
    useLayoutEffect(() => {
        if (!native) return;
        const panel = panelRef.current;
        if (!panel) return;
        if (isOpen) {
            if (!nativeOpen) {
                ownToggleRef.current = true;
                try {
                    panel.showPopover();
                } finally {
                    ownToggleRef.current = false;
                }
            }
            // Measured after show: a hidden popover is display:none and has no size.
            if (!anchored) applyPosition();
        } else if (nativeOpen) {
            ownToggleRef.current = true;
            try {
                panel.hidePopover();
            } finally {
                ownToggleRef.current = false;
            }
        }
    }, [native, anchored, isOpen, nativeOpen, applyPosition]);

    // Fallback path: place the panel ourselves when it opens (layout effect, so no first-frame jump).
    useLayoutEffect(() => {
        if (native || !isOpen) return;
        applyPosition();
    }, [native, isOpen, applyPosition]);

    // Fallback path: outside mousedown dismisses (the trigger counts as inside so its click can toggle).
    useEffect(() => {
        if (native || !isOpen) return;
        const onMouseDown = (e: MouseEvent) => {
            const target = e.target;
            if (!(target instanceof Node)) return;
            if (panelRef.current?.contains(target) || triggerEl?.contains(target)) return;
            requestOpen(false);
        };
        document.addEventListener('mousedown', onMouseDown);
        return () => document.removeEventListener('mousedown', onMouseDown);
    }, [native, isOpen, requestOpen, triggerEl]);

    // Focus: into the panel on open, back to the trigger on close (unless the user already put it elsewhere).
    useEffect(() => {
        if (isOpen) {
            wasOpenRef.current = true;
            const panel = panelRef.current;
            if (!panel) return;
            const chosen = initialFocus ? panel.querySelector<HTMLElement>(initialFocus) : null;
            const first = chosen ?? panel.querySelector<HTMLElement>(FOCUSABLE);
            (first ?? panel).focus();
            return;
        }
        if (!wasOpenRef.current) return;
        wasOpenRef.current = false;
        const active = document.activeElement;
        if (!active || active === document.body || panelRef.current?.contains(active)) triggerEl?.focus();
    }, [isOpen, triggerEl, initialFocus]);

    // Fallback path only: on the native path Esc is the platform's (it closes the topmost layer).
    const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!isOpen) return;
        // A menu or a listbox promises arrow-key travel between its items; the children carry
        // the item roles, the panel supplies the travel (Home/End too, wrapping at the ends).
        if ((role === 'menu' || role === 'listbox') && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End')) {
            const panel = panelRef.current;
            if (!panel) return;
            const items = Array.from(panel.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]'))
                .filter((el) => !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true');
            if (items.length === 0) return;
            e.preventDefault();
            e.stopPropagation();
            const current = items.indexOf(document.activeElement as HTMLElement);
            const last = items.length - 1;
            const next = e.key === 'Home' ? 0
                : e.key === 'End' ? last
                : e.key === 'ArrowDown' ? (current < 0 ? 0 : (current + 1) % items.length)
                : (current < 0 ? last : (current - 1 + items.length) % items.length);
            items[next].focus();
            return;
        }
        if (native || e.key !== 'Escape') return;
        e.preventDefault();
        e.stopPropagation();
        requestOpen(false);
    };

    const onBeforeToggle = (e: React.ToggleEvent<HTMLDivElement>) => {
        const next = e.newState === 'open';
        if (ownToggleRef.current) {
            setNativeOpen(next);
            return;
        }
        if (next) {
            // The invoker is opening it natively. The click handler has already asked
            // `requestOpen`; if that is granted the sync effect shows it, so this attempt stops here.
            e.preventDefault();
            return;
        }
        // A light-dismiss or Esc from the platform.
        setNativeOpen(false);
        requestOpen(false);
    };

    const triggerProps: PopoverTriggerProps = {
        ref: setTriggerEl,
        id: triggerId,
        'aria-expanded': isOpen,
        'aria-haspopup': role,
        'aria-controls': panelId,
        ...(native ? { popoverTarget: panelId, popoverTargetAction: 'show' as const } : {}),
        onClick: () => requestOpen(!isOpen),
    };

    // Native: the UA's `inset: 0; margin: auto` would centre the panel; both are zeroed so the
    // anchor area (or the measured top/left) decides. The margin on the trigger's side is the gap (the block margin
    // above or below, the inline margin beside).
    const inline = PLACEMENT[placement].side === 'right';
    const panelStyle: React.CSSProperties | undefined = !native
        ? undefined
        : anchored
            ? {
                positionAnchor: anchorName,
                positionArea: PLACEMENT[placement].area,
                positionTryFallbacks: 'flip-block, flip-inline, flip-block flip-inline',
                inset: 'auto',
                marginBlock: inline ? 0 : `${gap}px`,
                marginInline: inline ? `${gap}px` : 0,
            }
            : { inset: 'auto', margin: 0 };

    return (
        // `contents`: the trigger keeps the caller's layout; the panel is positioned by maths, not by this box.
        <div className="contents" onKeyDown={onKeyDown}>
            {trigger(triggerProps)}
            {(native || isOpen) && (
                <div
                    ref={panelRef}
                    id={panelId}
                    role={role}
                    aria-label={label}
                    tabIndex={-1}
                    popover={native ? 'auto' : undefined}
                    onBeforeToggle={native ? onBeforeToggle : undefined}
                    onTransitionEnd={native ? (e) => { if (e.target === e.currentTarget && e.propertyName === 'opacity' && !isOpen) setExiting(false); } : undefined}
                    style={panelStyle}
                    data-side={inline ? 'inline-end' : undefined}
                    className={cx(PANEL, native ? NATIVE_MOTION : FALLBACK_MOTION, PANEL_PADDING[padding], FOCUS, native ? 'fixed' : 'absolute z-50', className)}
                >
                    {!native || isOpen || exiting ? children : null}
                </div>
            )}
        </div>
    );
}
