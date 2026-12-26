import React, { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import ActionButton from './ActionButton';
import { cx } from './cx';

/**
 * The app's toast variants (mirrors `ToastVariant` in types.ts, kept local so the kit
 * imports nothing outside ./). They map onto the Baseline's four tones below.
 */
export type ToastItemVariant = 'success' | 'error' | 'warning' | 'info' | 'neutral';
export type ToastTone = 'ok' | 'warn' | 'risk' | 'info';

/** The undo affordance: one labelled button under the specifics. */
export interface ToastAction {
    label: string;
    onClick: () => void;
}

/**
 * One toast, as the host receives it. Structurally a superset of the context's `Toast`
 * (contexts/NotificationContext.tsx) so the existing stack can be passed through as-is.
 */
export interface ToastItem {
    id: string;
    /** The title. One line, plain past tense: "Request completed", "Couldn't seal the case". */
    message: string;
    /** A glyph in place of the tone's default. `null` / absent = the default. */
    icon?: ReactNode | null;
    /**
     * The legacy palette string the context resolved `variant` from. Carried for
     * assignability only — it is never applied, because it holds hue literals
     * (`bg-emerald-500/10`) that the token layer forbids.
     */
    className?: string;
    /** One line of specifics under the title. */
    description?: string;
    /** Adds a "View details" action that hands this toast to the host's `onAction`. */
    requestId?: string;
    variant: ToastItemVariant;
    /** The auto-dismiss delay for timed tones. The caller computes it (the context already does). */
    durationMs: number;
    /** Never auto-dismisses and is never held back by `max`. */
    persistent: boolean;
    /** The stack's sort key: oldest at the top, newest at the bottom. */
    createdAt: number;
    /** The undo affordance. Wins over `requestId` when both are set. */
    action?: ToastAction;
}

const TONE_OF: Record<ToastItemVariant, ToastTone> = {
    success: 'ok',
    error: 'risk',
    warning: 'warn',
    info: 'info',
    neutral: 'info',
};

// The glyph is the tone's second carrier next to the colour (colour is never the only one).
const TONE_GLYPH: Record<ToastTone, string> = {
    ok: 'fa-circle-check',
    warn: 'fa-triangle-exclamation',
    risk: 'fa-circle-xmark',
    info: 'fa-circle-info',
};

const TONE_TEXT: Record<ToastTone, string> = {
    ok: 'text-ok',
    warn: 'text-warn',
    risk: 'text-risk',
    info: 'text-info',
};

const TONE_EDGE: Record<ToastTone, string> = {
    ok: 'border-l-ok',
    warn: 'border-l-warn',
    risk: 'border-l-risk',
    info: 'border-l-info',
};

const TONE_BAR: Record<ToastTone, string> = {
    ok: 'bg-ok/40',
    warn: 'bg-warn/40',
    risk: 'bg-risk/40',
    info: 'bg-info/40',
};

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

/** A toast auto-dismisses iff it is not persistent and not risk — a failure the user did not read is a failure they will repeat. */
const isTimed = (toast: ToastItem, tone: ToastTone): boolean => !toast.persistent && tone !== 'risk';

interface ToastProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'role' | 'aria-live'> {
    toast: ToastItem;
    /** Freezes the auto-dismiss timer and its bar. The host sets it from hover / focus-within. */
    paused?: boolean;
    onDismiss: (id: string) => void;
    /** Receives the toast when its "View details" action (from `requestId`) is used. */
    onAction?: (toast: ToastItem) => void;
    className?: string;
}

/**
 * One toast: tone glyph, one-line title, one line of specifics, an optional action
 * (undo, or "View details" when `requestId` is set and the host gave `onAction`), and a
 * Dismiss button. `role="status" aria-live="polite"` for ok / warn / info, `role="alert"`
 * for risk.
 *
 * Timing lives here. ok / warn / info dismiss themselves after `durationMs` (a bar along
 * the bottom edge shows the remaining time); risk never does, regardless of `durationMs`.
 * `paused` holds the timer and the bar together, and the remaining time survives the pause.
 * The action dismisses the toast after calling through: a used undo left on screen invites
 * a second undo.
 */
export function Toast({ toast, paused = false, onDismiss, onAction, className = '', ...rest }: ToastProps) {
    const tone = TONE_OF[toast.variant];
    const timed = isTimed(toast, tone);

    // Mirrored in an effect so the timeout fires the caller's CURRENT handler without the
    // timer restarting every time the parent re-renders with a new arrow.
    const onDismissRef = useRef(onDismiss);
    useEffect(() => {
        onDismissRef.current = onDismiss;
    });

    // What is left on the clock. Only the running stretch is subtracted on each pause, so
    // hovering for a minute costs the toast nothing.
    const remainingRef = useRef(toast.durationMs);
    useEffect(() => {
        if (!timed || paused) return;
        const startedAt = Date.now();
        const id = toast.id;
        const handle = setTimeout(() => onDismissRef.current(id), remainingRef.current);
        return () => {
            clearTimeout(handle);
            remainingRef.current = Math.max(0, remainingRef.current - (Date.now() - startedAt));
        };
    }, [timed, paused, toast.id]);

    const action: ToastAction | null = toast.action
        ?? (toast.requestId !== undefined && onAction !== undefined
            ? { label: 'View details', onClick: () => onAction(toast) }
            : null);

    const risk = tone === 'risk';

    return (
        <div
            role={risk ? 'alert' : 'status'}
            aria-live={risk ? undefined : 'polite'}
            data-tone={tone}
            className={cx(
                'relative overflow-hidden pointer-events-auto flex items-start gap-3',
                'w-[min(400px,calc(100vw-32px))] min-w-[min(360px,calc(100vw-32px))] bg-panel border border-line-strong border-l-2 rounded-[12px] shadow-lift px-4 py-3',
                'animate-rise',
                TONE_EDGE[tone],
                className,
            )}
            {...rest}
        >
            <span className={cx('flex-none mt-px text-[14px] leading-none', TONE_TEXT[tone])} aria-hidden="true">
                {toast.icon ?? <i className={cx('fa-solid', TONE_GLYPH[tone])} />}
            </span>

            {/* break-words: titles carry user data (a callsign, a ledger amount) that must not run off the panel. */}
            <div className="flex-1 min-w-0 break-words">
                <div className="text-[13px] font-semibold text-ink leading-[1.35]">{toast.message}</div>
                {toast.description !== undefined && toast.description !== '' && (
                    <div className="text-[12px] text-mute leading-[1.5] mt-1">{toast.description}</div>
                )}
                {action !== null && (
                    <ActionButton
                        variant="link"
                        size="sm"
                        className="mt-1.5"
                        onClick={() => {
                            action.onClick();
                            onDismiss(toast.id);
                        }}
                    >
                        {action.label}
                    </ActionButton>
                )}
            </div>

            <button
                type="button"
                aria-label="Dismiss"
                onClick={() => onDismiss(toast.id)}
                className={cx(
                    'flex-none inline-flex items-center justify-center size-7 -m-1.5 rounded-md text-faint hover:text-ink transition-[color] duration-150',
                    FOCUS,
                )}
            >
                <i className="fa-solid fa-xmark text-[12px]" aria-hidden="true" />
            </button>

            {/* The remaining time, as a bar. `progressBar` (index.css, @theme static so the scanner
                cannot prune it) runs width 100% → 0 over the toast's own duration; pausing the
                animation and pausing the timeout are the same gesture, so the two never disagree. */}
            {timed && (
                <div
                    aria-hidden="true"
                    className={cx('absolute left-0 bottom-0 h-0.5 animate-progress-bar', TONE_BAR[tone])}
                    style={{ animationDuration: `${toast.durationMs}ms`, animationPlayState: paused ? 'paused' : 'running' }}
                />
            )}
        </div>
    );
}

/**
 * Oldest first, newest last. Past `max`, the oldest NON-persistent toasts are held back
 * (not rendered, so their clocks do not run until they are seen); persistent toasts are
 * always shown, even when that alone exceeds `max`.
 */
function selectVisible(toasts: readonly ToastItem[], max: number): ToastItem[] {
    const ordered = [...toasts].sort((a, b) => a.createdAt - b.createdAt);
    let overflow = ordered.length - Math.max(0, Math.floor(max));
    if (overflow <= 0) return ordered;
    const visible: ToastItem[] = [];
    for (const toast of ordered) {
        if (overflow > 0 && !toast.persistent) {
            overflow -= 1;
            continue;
        }
        visible.push(toast);
    }
    return visible;
}

interface ToastHostProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onMouseEnter' | 'onMouseLeave' | 'onFocus' | 'onBlur'> {
    toasts: readonly ToastItem[];
    onDismiss: (id: string) => void;
    /** Receives a toast whose "View details" action (from `requestId`) was used. */
    onAction?: (toast: ToastItem) => void;
    /** The visible ceiling. Default 4 (the Baseline's "four maximum"). */
    max?: number;
    /**
     * Pixels to lift or shift the stack when another bottom-right surface is up (the
     * radio dock, an op-radio panel). Inline, so it always beats the utility classes.
     */
    offset?: { bottom?: number; right?: number };
    className?: string;
}

/** Keys the stack must not clear on: the user is typing, or a top-layer surface owns Esc. */
function escapeBelongsElsewhere(e: KeyboardEvent): boolean {
    if (e.defaultPrevented) return true;
    const t = e.target;
    if (!(t instanceof Element)) return false;
    if (t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return true;
    if (t.closest('dialog[open], [popover]:popover-open')) return true;
    return false;
}

/**
 * The stack: fixed bottom-right, newest at the bottom, at most `max` visible. A pure
 * renderer — the caller owns the list and removes an entry when `onDismiss(id)` fires,
 * whether from the timer, the Dismiss button, the action, or Esc.
 *
 * Hovering the stack pauses every timer; so does focus inside it (the keyboard's parity for
 * hover — reading time is not a pointer-only capability). Esc clears the whole stack; the
 * listener is on `window` and only attached while there is something to clear. The host
 * never takes focus: nothing autofocuses and the container is not tabbable — only each
 * toast's action and Dismiss buttons are.
 *
 * Under a modal <dialog> the stack is beneath the top layer and inert; clocks hold until it
 * closes, and Esc pressed inside the dialog (or any input, or a handled keydown) is not the
 * stack's to act on.
 *
 * Never a toast for validation of a field in front of the user, and never for something
 * they must act on — that is a Banner or an inline message.
 */
export default function ToastHost({ toasts, onDismiss, onAction, max = 4, offset, className = '', ...rest }: ToastHostProps) {
    const [hovered, setHovered] = useState(false);
    const [focused, setFocused] = useState(false);
    const hostRef = useRef<HTMLDivElement | null>(null);
    const visible = useMemo(() => selectVisible(toasts, max), [toasts, max]);

    // Mirrors, so the Esc handler sees the current list and handler without re-attaching
    // the window listener on every render.
    const toastsRef = useRef(toasts);
    const onDismissRef = useRef(onDismiss);
    useEffect(() => {
        toastsRef.current = toasts;
        onDismissRef.current = onDismiss;
    });

    // The pause flags are set by enter/focus events and cleared by leave/blur events — and
    // a toast dismissed under the pointer or with the keyboard fires NEITHER: the node is
    // gone before the browser would announce mouseleave or blur. Without this, one click on
    // Dismiss paused every later toast for the session. So after every change to what is
    // rendered, the flags are re-derived from the DOM's own truth (settled in a microtask,
    // never synchronously inside the effect).
    useEffect(() => {
        let cancelled = false;
        void Promise.resolve().then(() => {
            if (cancelled) return;
            const host = hostRef.current;
            const stillFocused = !!host && host.contains(document.activeElement);
            const stillHovered = !!host && typeof host.matches === 'function' && host.matches(':hover');
            setFocused(stillFocused);
            setHovered(stillHovered);
        });
        return () => { cancelled = true; };
    }, [visible]);

    // A modal <dialog> lives in the top layer and makes the rest of the document inert: the
    // stack is under it and unreachable, so a timed toast raised meanwhile (an undo) would
    // expire unread. Every clock holds while one is open. Watched, not polled — the `open`
    // attribute is what the platform flips.
    const [dialogOpen, setDialogOpen] = useState(false);
    const nonEmpty = toasts.length > 0;
    useEffect(() => {
        if (!nonEmpty || typeof MutationObserver === 'undefined') return;
        // A wall (the org's lock) is left out: it stands for as long as the lock does, so its toasts would never expire.
        const check = () => setDialogOpen(document.querySelector('dialog[open]:not([data-wall])') !== null);
        const observer = new MutationObserver(check);
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
        void Promise.resolve().then(check);
        return () => observer.disconnect();
    }, [nonEmpty]);

    useEffect(() => {
        if (!nonEmpty) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || escapeBelongsElsewhere(e)) return;
            // Every entry, not just the visible ones: clearing four and revealing two would not be "cleared".
            for (const toast of toastsRef.current) onDismissRef.current(toast.id);
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [nonEmpty]);

    const style = offset
        ? { bottom: offset.bottom !== undefined ? `${offset.bottom}px` : undefined, right: offset.right !== undefined ? `${offset.right}px` : undefined }
        : undefined;

    return (
        <div
            ref={hostRef}
            className={cx('fixed bottom-[max(calc(1rem+var(--shell-bottom-nav,0px)+var(--dock-line-h,0px)),var(--shell-inset-bottom))] right-4 z-toast flex flex-col gap-2 pointer-events-none', className)}
            style={style}
            {...rest}
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={(e) => {
                // relatedTarget is where focus went; still inside the stack means still paused.
                if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
            }}
        >
            {visible.map((toast) => (
                <Toast
                    key={toast.id}
                    toast={toast}
                    paused={hovered || focused || dialogOpen}
                    onDismiss={onDismiss}
                    onAction={onAction}
                />
            ))}
        </div>
    );
}

export { ToastHost };
