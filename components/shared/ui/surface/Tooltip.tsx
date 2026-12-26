import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { cx } from './cx';

/**
 * The kit's tooltip: a few words beside a thing, on hover and on keyboard focus, never the browser's own `title`. It is the
 * same drawn chip the collapsed rail and the member peek use (the panel ground, the strong hairline, the lift), in the top
 * layer where the browser has one (no scroller or stacking clips it), above the anchor and flipped below it near the
 * viewport's top, kept 8px inside the viewport.
 *
 * It opens after a short rest of the pointer and at once on keyboard focus; once one has shown, the next opens at once (reading
 * along a line). It stays while the pointer is on it, and Escape or the pointer leaving puts it away (WCAG 1.4.13); a scroll
 * puts away one the pointer opened, and one keyboard focus opened stays beside its anchor while focus does. The focus a click
 * gives is the pointer's, not the keyboard's. It takes no focus and holds no control.
 *
 * `useTooltip` returns the anchor's handlers and the tip. Spread the handlers on the anchor and render the tip INSIDE it: it
 * inherits the surface's colours from there (the tokens are declared on the surface, not the root), and the top layer lifts
 * it clear of the anchor's own box. `echo`: the anchor already names itself in these words (its text or its aria-label), so
 * the tip is the sighted copy, hidden from assistive technology; otherwise the tip describes the anchor while it shows.
 */
export type TooltipPlacement = 'top' | 'bottom';

export interface TooltipAnchorProps {
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => void;
    onMouseLeave: () => void;
    onMouseDown: () => void;
    onTouchStart: () => void;
    onFocus: (e: React.FocusEvent<HTMLElement>) => void;
    onBlur: () => void;
    'aria-describedby'?: string;
}

export interface TooltipOptions {
    /** The words shown. */
    label: string;
    /** The side it prefers; it flips when that side has no room. */
    placement?: TooltipPlacement;
    /** The anchor already says these words to assistive technology: the tip is hidden from it, never read twice. */
    echo?: boolean;
}

export interface TooltipHandle {
    anchor: TooltipAnchorProps;
    /** Rendered inside the anchor; null while it is put away. */
    tip: ReactNode;
    open: boolean;
}

/** How long the pointer rests before a tip opens. */
export const TOOLTIP_OPEN_DELAY_MS = 150;
/** How long a tip stays after the pointer leaves (time to move onto it). */
export const TOOLTIP_CLOSE_DELAY_MS = 100;
/** After a tip closes, the next opens at once for this long. */
export const TOOLTIP_WARM_MS = 400;
const GAP = 6;
const EDGE = 8;

/** One pointer, so one warm window for every tip on the page. */
let warmUntil = 0;

const supportsPopover = (): boolean =>
    typeof HTMLElement !== 'undefined' && Object.prototype.hasOwnProperty.call(HTMLElement.prototype, 'popover');

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

const isSet = (v: string | undefined | null, off: string): boolean => !!v && v !== off;

/**
 * Where a fixed box's top-left lands when it is set to 0,0 without the top layer: the viewport's, unless an ancestor is its
 * containing block (a transform, or the translate, rotate or scale property Tailwind writes its moves as, a filter, a
 * perspective, paint or layout containment, a container query, a will-change on one of those), when it is that ancestor's
 * padding box. Read from the ancestor, never from the tip (its own rise moves it). Only the offset is undone: a turned or
 * scaled ancestor turns or scales the tip with it, so an anchor that holds a tip only ever moves.
 */
function fixedOrigin(el: HTMLElement): { top: number; left: number } {
    for (let p = el.parentElement; p && p !== document.documentElement && p !== document.body; p = p.parentElement) {
        const s = window.getComputedStyle(p);
        if (isSet(s.transform, 'none') || isSet(s.translate, 'none') || isSet(s.rotate, 'none') || isSet(s.scale, 'none')
            || isSet(s.perspective, 'none') || isSet(s.filter, 'none') || isSet(s.backdropFilter, 'none')
            || /paint|layout|strict|content/.test(s.contain || '') || /transform|translate|rotate|scale|perspective|filter/.test(s.willChange || '')
            || isSet(s.containerType, 'normal')) {
            const r = p.getBoundingClientRect();
            return { top: r.top + p.clientTop, left: r.left + p.clientLeft };
        }
    }
    return { top: 0, left: 0 };
}

/**
 * The tip's top-left in viewport px: centred on the anchor, on the side asked for when it fits there, else on the other side
 * when that one fits; whatever is left is held EDGE px inside the viewport.
 */
export function placeTip(
    anchor: Pick<DOMRect, 'top' | 'bottom' | 'left' | 'width'>,
    tip: Pick<DOMRect, 'width' | 'height'>,
    placement: TooltipPlacement,
    vw: number,
    vh: number,
): { top: number; left: number } {
    const above = anchor.top - GAP - tip.height;
    const below = anchor.bottom + GAP;
    const fitsAbove = above >= EDGE;
    const fitsBelow = below + tip.height <= vh - EDGE;
    const onTop = placement === 'top' ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove;
    return {
        top: Math.round(clamp(onTop ? above : below, EDGE, Math.max(EDGE, vh - EDGE - tip.height))),
        left: Math.round(clamp(anchor.left + anchor.width / 2 - tip.width / 2, EDGE, Math.max(EDGE, vw - EDGE - tip.width))),
    };
}

export function useTooltip({ label, placement = 'top', echo = false }: TooltipOptions): TooltipHandle {
    const id = useId();
    const [open, setOpen] = useState(false);
    const [native] = useState(supportsPopover);
    const anchorRef = useRef<HTMLElement | null>(null);
    const tipRef = useRef<HTMLSpanElement | null>(null);
    const openTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    /** Opened by keyboard focus: it stays until focus leaves, whatever the pointer does. */
    const focusedRef = useRef(false);
    /** A press on the anchor: the focus it gives is the pointer's, never the keyboard's (the tip stays the pointer's). */
    const pointerDownRef = useRef(false);

    const clearTimers = useCallback(() => {
        if (openTimerRef.current !== null) { clearTimeout(openTimerRef.current); openTimerRef.current = null; }
        if (closeTimerRef.current !== null) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
    }, []);
    const show = useCallback(() => { clearTimers(); setOpen(true); }, [clearTimers]);
    const hide = useCallback(() => {
        clearTimers();
        setOpen(false);
        warmUntil = Date.now() + TOOLTIP_WARM_MS;
    }, [clearTimers]);
    useEffect(() => clearTimers, [clearTimers]);

    // Beside its anchor, against the viewport: in the top layer the viewport is what a fixed box is placed against; without
    // it, a transformed (or contained) ancestor is, so the tip is moved back by where that ancestor's box starts.
    const place = useCallback(() => {
        const tip = tipRef.current;
        const anchor = anchorRef.current;
        if (!tip || !anchor) return;
        const { top, left } = placeTip(anchor.getBoundingClientRect(), tip.getBoundingClientRect(), placement, window.innerWidth, window.innerHeight);
        const origin = native ? { top: 0, left: 0 } : fixedOrigin(tip);
        tip.style.top = `${Math.round(top - origin.top)}px`;
        tip.style.left = `${Math.round(left - origin.left)}px`;
    }, [native, placement]);

    // Escape puts it away wherever focus is. A scroll would leave a pointer's tip behind its anchor, so it goes; one keyboard
    // focus opened stays while focus does, placed again beside its anchor.
    useEffect(() => {
        if (!open) return undefined;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') hide(); };
        const onScroll = () => { if (focusedRef.current) place(); else hide(); };
        document.addEventListener('keydown', onKey);
        window.addEventListener('scroll', onScroll, true);
        return () => {
            document.removeEventListener('keydown', onKey);
            window.removeEventListener('scroll', onScroll, true);
        };
    }, [open, hide, place]);

    // Shown in the top layer, then placed beside its anchor before the first paint.
    useLayoutEffect(() => {
        const tip = tipRef.current;
        const anchor = anchorRef.current;
        if (!open || !tip || !anchor) return undefined;
        if (native) {
            try { tip.showPopover(); } catch { /* already shown */ }
        }
        place();
        return () => {
            if (native) {
                try { tip.hidePopover(); } catch { /* already hidden */ }
            }
        };
    }, [open, native, place, label]);

    const anchor: TooltipAnchorProps = {
        onMouseEnter: (e) => {
            anchorRef.current = e.currentTarget;
            if (closeTimerRef.current !== null) { clearTimeout(closeTimerRef.current); closeTimerRef.current = null; }
            if (open || openTimerRef.current !== null) return;
            if (Date.now() < warmUntil) { show(); return; }
            openTimerRef.current = setTimeout(() => { openTimerRef.current = null; setOpen(true); }, TOOLTIP_OPEN_DELAY_MS);
        },
        onMouseLeave: () => {
            // A press that gave no focus (a button in some browsers) is spent once the pointer goes.
            pointerDownRef.current = false;
            if (openTimerRef.current !== null) { clearTimeout(openTimerRef.current); openTimerRef.current = null; }
            if (focusedRef.current || !open) return;
            closeTimerRef.current = setTimeout(() => { closeTimerRef.current = null; hide(); }, TOOLTIP_CLOSE_DELAY_MS);
        },
        onMouseDown: () => { pointerDownRef.current = true; },
        onTouchStart: () => { pointerDownRef.current = true; },
        onFocus: (e) => {
            anchorRef.current = e.currentTarget;
            const fromPointer = pointerDownRef.current;
            pointerDownRef.current = false;
            // A click's focus leaves the tip to the pointer: it goes when the pointer leaves or the page scrolls.
            if (fromPointer) return;
            focusedRef.current = true;
            show();
        },
        onBlur: () => {
            focusedRef.current = false;
            pointerDownRef.current = false;
            hide();
        },
        ...(open && !echo ? { 'aria-describedby': id } : {}),
    };

    const tip = open ? (
        <span
            ref={tipRef}
            id={id}
            role="tooltip"
            aria-hidden={echo ? true : undefined}
            popover={native ? 'manual' : undefined}
            data-tooltip=""
            style={{ inset: 'auto', margin: 0 }}
            className={cx(
                'fixed z-dropdown block w-max max-w-[min(18rem,calc(100vw-16px))] overflow-visible',
                'rounded-md border border-line-strong bg-panel px-2.5 py-1.5 shadow-lift',
                'text-note text-ink text-left font-sans normal-case tracking-normal whitespace-normal wrap-break-word',
                'animate-rise',
            )}
        >
            {label}
        </span>
    ) : null;

    return { anchor, tip, open };
}
