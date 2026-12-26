import React, { ReactNode, useCallback, useEffect, useId, useRef } from 'react';
import { cx } from './cx';
import MonoLabel from './MonoLabel';

export type ModalSize = 'confirm' | 'standard' | 'wide' | 'split' | 'page';
export type ModalTone = 'info' | 'warn' | 'danger';

export interface ModalProps extends Omit<React.HTMLAttributes<HTMLDialogElement>, 'title' | 'onSubmit' | 'onClose' | 'onCancel' | 'onClick' | 'onPointerDown'> {
    open: boolean;
    /** The dialog asked to close (Esc, backdrop, the X, or the browser forcing it). The caller flips `open`. */
    onClose: () => void;
    title: ReactNode;
    /** One line under the title: the consequence of what this dialog does. */
    consequence?: ReactNode;
    /** Mono microlabel above the title, e.g. "Irreversible" / "Bulk action". */
    eyebrow?: ReactNode;
    /** Panel width: confirm 420 / standard 560 / wide 760 / split 980 (a form beside its preview) / page 1180 (full height under 640). */
    size?: ModalSize;
    /** `warn` (irreversible but recoverable) and `danger` (destructive) tint the border and add a glyph. */
    tone?: ModalTone;
    /**
     * When given, the body is a real `<form>` and the footer's primary must be
     * `type="submit"`: Enter in a field submits through the platform's implicit
     * submission. The event's default (a page navigation) is always prevented.
     */
    onSubmit?: (e: React.FormEvent<HTMLFormElement>) => void;
    /** Footer action cluster (buttons). Its primary sits last. */
    footer?: ReactNode;
    /**
     * Why the last act did not go through, said inside the dialog (an alert line above the
     * footer, outside the body's scroll). A toast cannot say it: the stack is under the dialog's
     * backdrop and inert while the dialog is open. Clear it when the member tries again.
     */
    refusal?: ReactNode;
    /** Esc, backdrop and the X ask `confirmDiscard` once before closing. */
    dirty?: boolean;
    /**
     * The dialog's act is in flight: Esc, the backdrop and the X keep it open (an Esc the browser
     * will not let us prevent opens it again), so its answer, a refusal included, is said in it.
     * The caller's own buttons still work, so the caller disables its own dismiss (Cancel, Keep it, Done) for the same time;
     * a Stop stays live.
     */
    busy?: boolean;
    /** The "Discard your changes?" question when `dirty`. Never `window.confirm` here — the caller owns the UI. */
    confirmDiscard?: () => Promise<boolean> | boolean;
    /**
     * `confirmDiscard` draws its question INSIDE this dialog (the portal's billing ask, `InlineAsk` in its footer), not in a
     * dialog of its own above it. A close the browser forces while that question is open then opens this dialog again at
     * once, so the question stays where it can be seen and answered; without it the close waits for the answer.
     */
    asksInside?: boolean;
    /** A typed-confirmation dialog: a stray backdrop click never closes it. Esc still does (unless dirty). */
    persistent?: boolean;
    /**
     * Esc keeps the dialog open: only the X and the caller's own buttons close it (the operator's `AdminModal persistent`).
     * An Esc the browser will not let us prevent opens it again, as a keep does.
     */
    holdsEscape?: boolean;
    /**
     * A wall (the org's lock, a Client's services paused): nothing the member does closes it. No X, Esc and the backdrop
     * keep it, and a close the browser forces opens it again at once. Focus stays inside (the page beneath is inert); with
     * no control in it, the panel holds it. The caller decides who sees it and unmounts it when the wall lifts.
     */
    wall?: boolean;
    /** Element to focus on open. Defaults to the first focusable in the BODY, never the footer's primary. */
    initialFocusRef?: React.RefObject<HTMLElement | null>;
    children: ReactNode;
    className?: string;
    /** Appended to the scrolling body's classes (a caller's padding or ceiling). */
    bodyClassName?: string;
}

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const firstFocusableIn = (root: HTMLElement | null): HTMLElement | null =>
    root?.querySelector<HTMLElement>(FOCUSABLE) ?? null;

const SIZE: Record<ModalSize, string> = {
    confirm: 'w-[min(420px,calc(100vw-32px))]',
    standard: 'w-[min(560px,calc(100vw-32px))]',
    wide: 'w-[min(760px,calc(100vw-32px))]',
    // A form beside its live preview (the notice composer): two columns from lg, one below.
    split: 'w-[min(980px,calc(100vw-32px))]',
    // A page-sized sheet (the settlement): 1180 at most, the full screen under md, its head clear of the status bar.
    page: 'w-[min(1180px,calc(100vw-32px))] max-md:h-[100dvh] max-md:max-h-none max-md:rounded-none max-md:pt-(--shell-inset-top)',
};

// The body's scroll ceiling: a centred dialog's body scrolls inside 60dvh (the visible viewport, not the one behind a
// phone's bars); as a sheet (under md) the body takes the sheet's own height, so the sheet's 88dvh is the one ceiling;
// a page-sized sheet uses the height it has.
const BODY_MAX: Record<ModalSize, string> = {
    confirm: 'max-h-[60dvh] max-md:max-h-none',
    standard: 'max-h-[60dvh] max-md:max-h-none',
    wide: 'max-h-[60dvh] max-md:max-h-none',
    split: 'max-h-[calc(100dvh-200px)] max-md:max-h-none',
    page: 'max-h-[calc(100dvh-200px)] max-md:max-h-none max-md:flex-1',
};

const TONE: Record<ModalTone, { border: string; glyph: string | null; eyebrow: 'faint' | 'warn' | 'risk' }> = {
    info: { border: 'border-line-strong', glyph: null, eyebrow: 'faint' },
    warn: { border: 'border-warn/40', glyph: 'fa-triangle-exclamation text-warn', eyebrow: 'warn' },
    // A different glyph from warn, not only a different colour (colour is never the only carrier).
    danger: { border: 'border-risk/40', glyph: 'fa-circle-xmark text-risk', eyebrow: 'risk' },
};

// Tailwind's preflight zeroes `margin` on every element, which removes the UA's `margin: auto`
// that centres a modal <dialog> — so the panel restores it, and the sheet overrides it below md.
// A bare display utility on the dialog would defeat the UA's `dialog:not([open]) { display: none }`,
// so its column is `open:` only.
// ONE scroll, the body: the open dialog is a flex column inside the UA's max-height and clips (never a
// scroll container itself), the wrapper and the body shrink to fit, and the body is positioned, so an
// absolutely positioned descendant (`sr-only` text) scrolls inside it instead of growing the dialog.
// A dialog meets the screen's foot wherever its caller mounts it (never portalled, so it inherits the page's custom
// properties): it sets the sticky-bar inset back to the home indicator's, which a full-screen view's <main> zeroes.
const PANEL = 'm-auto border bg-panel rounded-[14px] shadow-lift p-0 overflow-clip open:flex open:flex-col animate-rise [--bar-inset-bottom:var(--shell-inset-bottom)]';
// The dim behind the dialog is the scrim (the ground itself on dark, a navy dim on light, never the light ground's white
// frost). A wall's backdrop is heavier: what it walls off is not to be read through it.
const BACKDROP = 'backdrop:bg-scrim/75 backdrop:backdrop-blur-[3px]';
/**
 * An open wall (`data-wall`). It stands for as long as the lock does, so the toast stack does not hold its clocks for it
 * (Toast.tsx), and the deploy banner draws itself inside it, the one place a locked member can reach (DeployUpdateBanner.tsx).
 */
export const OPEN_WALL_SELECTOR = 'dialog[open][data-wall]';
const WALL_BACKDROP = 'backdrop:bg-scrim/85 backdrop:backdrop-blur-md';
// The sheet: ONE breakpoint for every dialog (md, where the phone's navigation starts too), one 14px top radius.
const SHEET = 'max-md:w-full max-md:max-w-none max-md:m-0 max-md:mt-auto max-md:rounded-b-none max-md:rounded-t-[14px] max-md:max-h-[88dvh]';

/**
 * The kit's dialog, on a native `<dialog>` opened with `showModal()`: the platform gives the
 * focus trap, Esc (as the `cancel` event), the inert background and `::backdrop`. Three sizes,
 * three tones, a real `<form>` when `onSubmit` is given, and a bottom sheet below md (768px) — the
 * same element, not a delegate.
 *
 * Closing is one path: Esc, the backdrop, the X and a browser-forced close all reach `onClose`,
 * and when `dirty` the first three ask `confirmDiscard` first; while `busy` they keep it. An answer of keep holds even when
 * the browser closes the dialog anyway after an Esc it would not let us prevent: the dialog opens
 * again with everything in it as it was. The dialog never closes itself
 * — the caller flips `open`. Focus goes to the first control in the body on open (never the
 * footer's primary, so Enter cannot confirm blind) and back to the opener on close.
 *
 * Two rules belong to the CALLER, not here:
 * - Never a dialog from a dialog. A modal that needs another decision closes first, or the
 *   second step is a section of the same body. Nothing here supports nesting.
 * - If it holds a record it is addressable. A modal showing a record is opened from a URL
 *   (`?view=&<entity>=`) by the caller; this component carries no routing.
 */
export default function Modal({
    open,
    onClose,
    title,
    consequence,
    eyebrow,
    size = 'standard',
    tone = 'info',
    onSubmit,
    footer,
    refusal,
    dirty = false,
    busy = false,
    confirmDiscard,
    asksInside = false,
    persistent = false,
    holdsEscape = false,
    wall = false,
    initialFocusRef,
    children,
    className = '',
    bodyClassName = '',
    onFocus,
    ...rest
}: ModalProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    // The wrapper is a <form> or a <div> depending on onSubmit; one callback ref serves both.
    const panelRef = useRef<HTMLElement | null>(null);
    const setPanelRef = useCallback((el: HTMLElement | null) => { panelRef.current = el; }, []);
    const bodyRef = useRef<HTMLDivElement>(null);
    // True only while we are the ones calling dialog.close(), so the platform's `close`
    // event can tell our close (already reported) from one the browser forced.
    const selfCloseRef = useRef(false);
    // One question at a time: a second Esc while confirmDiscard is pending is ignored.
    const askingRef = useRef(false);
    // Chrome's close-watcher rule: an Esc with no user activation since the last prevented one is
    // not cancelable, and the browser closes the dialog right after it whatever we do. A keep still
    // keeps: `keepRef` is a keep given to such an Esc (the close it brings opens the dialog again),
    // `heldRef` a browser close that came while the question was still open (the answer decides),
    // `cancelFocusRef` where focus was at that Esc, and `openRef` whether the caller still holds it open.
    const keepRef = useRef(false);
    const heldRef = useRef(false);
    const cancelFocusRef = useRef<HTMLElement | null>(null);
    const openRef = useRef(false);
    // The last control focused inside the dialog: a browser close moves focus out before its `close` event, and a question
    // asked inside (`asksInside`) gets its focus back when the dialog opens again.
    const lastFocusRef = useRef<HTMLElement | null>(null);
    // Whether the current press started on the backdrop; a drag that starts inside the panel
    // and ends on the backdrop still reports the dialog as the click target, and must not close.
    const pressOnBackdropRef = useRef(true);
    const titleId = useId();
    const consequenceId = useId();
    const skin = TONE[tone];

    // Open and close follow the prop. The cleanup closes on the flip AND on unmount while open,
    // and returns focus to whatever had it when the dialog opened.
    useEffect(() => {
        const dialog = dialogRef.current;
        if (!open || !dialog) return;
        const active = document.activeElement;
        const opener = active instanceof HTMLElement ? active : null;
        if (!dialog.open) dialog.showModal();
        openRef.current = true;
        const preferred = initialFocusRef?.current ?? firstFocusableIn(bodyRef.current) ?? panelRef.current;
        preferred?.focus();
        return () => {
            openRef.current = false;
            keepRef.current = false;
            heldRef.current = false;
            cancelFocusRef.current = null;
            lastFocusRef.current = null;
            if (dialog.open) {
                selfCloseRef.current = true;
                dialog.close();
            }
            if (opener?.isConnected) opener.focus();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- runs on the open flip only; initialFocusRef is a stable ref read once, on open
    }, [open]);

    // The browser closed the dialog after the member chose to keep it: show it again. The caller's
    // state never left (its `open` never flipped), so what was typed is still there.
    const reopen = useCallback(() => {
        const dialog = dialogRef.current;
        const back = cancelFocusRef.current;
        cancelFocusRef.current = null;
        if (!openRef.current || !dialog || dialog.open || !dialog.isConnected) return;
        dialog.showModal();
        const target = back?.isConnected && dialog.contains(back) ? back : (initialFocusRef?.current ?? firstFocusableIn(bodyRef.current) ?? panelRef.current);
        target?.focus();
    }, [initialFocusRef]);

    const requestClose = useCallback(async (unpreventable = false) => {
        if (askingRef.current) return;
        keepRef.current = false;
        if (busy) {
            if (unpreventable && openRef.current) keepRef.current = true;
            return;
        }
        if (dirty) {
            askingRef.current = true;
            let discard = false;
            try {
                discard = await (confirmDiscard ? confirmDiscard() : true);
            } catch {
                // A question that fails keeps what was typed.
            }
            askingRef.current = false;
            const held = heldRef.current;
            heldRef.current = false;
            if (!discard) {
                if (held) reopen();
                else if (unpreventable && openRef.current) keepRef.current = true;
                return;
            }
        }
        onClose();
    }, [busy, dirty, confirmDiscard, onClose, reopen]);

    // Esc. We own the close (the prop drives dialog.close()), so the platform's default is
    // always prevented here. An Esc the browser will not let us prevent (Chrome's close-watcher
    // rule, above) is followed by the browser's own close, and the `close` below obeys the answer.
    // Only the dialog's own `cancel`: a file input fires a BUBBLING `cancel` when its picker is
    // dismissed, and React hands that to this handler too; it is the input's, never a close.
    const onCancel = useCallback((e: React.SyntheticEvent<HTMLDialogElement>) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        const active = document.activeElement;
        cancelFocusRef.current = active instanceof HTMLElement && e.currentTarget.contains(active) ? active : null;
        if (holdsEscape || wall) {
            if (!e.cancelable && openRef.current && !askingRef.current) keepRef.current = true;
            return;
        }
        void requestClose(!e.cancelable);
    }, [holdsEscape, wall, requestClose]);

    // Only the dialog's own `close`: React passes a descendant dialog's close up its tree.
    const onNativeClose = useCallback((e: React.SyntheticEvent<HTMLDialogElement>) => {
        if (e.target !== e.currentTarget) return;
        if (selfCloseRef.current) {
            selfCloseRef.current = false;
            return;
        }
        // A wall never closes on the browser's word: it opens again at once, focus back where it was in it.
        if (wall) {
            keepRef.current = false;
            cancelFocusRef.current = lastFocusRef.current;
            reopen();
            return;
        }
        // The browser closed it itself: while the member is being asked, the answer decides; after a keep, it opens again.
        // A question drawn inside the dialog went with it, so the dialog opens again now, focus back where it was in it.
        if (askingRef.current) {
            heldRef.current = true;
            if (asksInside) {
                cancelFocusRef.current = lastFocusRef.current;
                reopen();
            }
            return;
        }
        if (keepRef.current) {
            keepRef.current = false;
            reopen();
            return;
        }
        onClose();
    }, [asksInside, wall, onClose, reopen]);

    const onFocusIn = useCallback((e: React.FocusEvent<HTMLDialogElement>) => {
        if (e.target instanceof HTMLElement && e.target !== e.currentTarget) lastFocusRef.current = e.target;
        onFocus?.(e);
    }, [onFocus]);

    const onPointerDown = useCallback((e: React.PointerEvent<HTMLDialogElement>) => {
        pressOnBackdropRef.current = e.target === e.currentTarget;
    }, []);

    // The panel has no padding, so a click whose target is the dialog element itself can
    // only have landed on the backdrop.
    const onClick = useCallback((e: React.MouseEvent<HTMLDialogElement>) => {
        if (e.target !== e.currentTarget) return;
        const pressedOnBackdrop = pressOnBackdropRef.current;
        pressOnBackdropRef.current = true;
        if (!pressedOnBackdrop || persistent || wall) return;
        void requestClose();
    }, [persistent, wall, requestClose]);

    const handleSubmit = useCallback((e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        onSubmit?.(e);
    }, [onSubmit]);

    const wrapperClass = 'flex flex-col min-h-0 outline-hidden';
    const inner = (
        <>
            <div aria-hidden="true" className="hidden max-md:block h-1 w-10 rounded-full bg-line-strong mx-auto mt-2" />
            <div className="flex items-start justify-between gap-3 px-5 py-[18px] border-b border-line-2 shrink-0">
                <div className="min-w-0 flex items-start gap-3">
                    {skin.glyph && (
                        <span className="flex-none size-8 rounded-full bg-well flex items-center justify-center mt-px" aria-hidden="true">
                            <i className={cx('fa-solid text-[13px]', skin.glyph)} />
                        </span>
                    )}
                    <div className="min-w-0">
                        {eyebrow != null && <MonoLabel as="div" size="xs" tone={skin.eyebrow} className="mb-1.5">{eyebrow}</MonoLabel>}
                        <h2 id={titleId} className="text-[15px] font-semibold text-ink leading-[1.3] min-w-0 wrap-break-word">{title}</h2>
                        {consequence != null && <p id={consequenceId} className="mt-1 text-[12.5px] text-mute wrap-break-word">{consequence}</p>}
                    </div>
                </div>
                {!wall && (
                    <button
                        type="button"
                        onClick={() => { void requestClose(); }}
                        aria-label="Close"
                        className={cx('flex-none size-8 max-md:size-11 max-md:-my-1.5 max-md:-mr-1.5 rounded-lg text-dim hover:text-ink hover:bg-ghost transition-[color,background-color] duration-150', FOCUS)}
                    >
                        <i className="fa-solid fa-xmark" aria-hidden="true" />
                    </button>
                )}
            </div>
            <div ref={bodyRef} className={cx('relative min-h-0 px-5 py-[18px] overflow-y-auto overscroll-contain text-[13px] text-ink-2', BODY_MAX[size], bodyClassName)}>
                {children}
            </div>
            {refusal != null && refusal !== false && refusal !== '' && (
                <p role="alert" className="flex items-start gap-1.5 px-5 py-2.5 border-t border-line-2 shrink-0 text-[12.5px] text-risk">
                    <i className="fa-solid fa-circle-exclamation mt-[3px] text-[11px]" aria-hidden="true" />
                    <span className="min-w-0 wrap-break-word">{refusal}</span>
                </p>
            )}
            {/* The footer wraps: a row of actions wider than a phone's sheet goes onto a second line, its primary still last,
                rather than running off the sheet's start edge (the panel clips, and the first action is usually Cancel). */}
            {footer != null && (
                <div className="px-5 py-[14px] border-t border-line-2 flex flex-wrap justify-end gap-[9px] shrink-0 bg-panel max-md:sticky max-md:bottom-0 max-md:pb-[max(14px,var(--bar-inset-bottom))]">
                    {footer}
                </div>
            )}
        </>
    );

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby={titleId}
            aria-describedby={consequence != null ? consequenceId : undefined}
            onCancel={onCancel}
            onClose={onNativeClose}
            onFocus={onFocusIn}
            onPointerDown={onPointerDown}
            onClick={onClick}
            className={cx(PANEL, wall ? WALL_BACKDROP : BACKDROP, SIZE[size], skin.border, SHEET, className)}
            data-wall={wall ? '' : undefined}
            {...rest}
        >
            {onSubmit ? (
                <form ref={setPanelRef} tabIndex={-1} onSubmit={handleSubmit} className={wrapperClass}>{inner}</form>
            ) : (
                <div ref={setPanelRef} tabIndex={-1} className={wrapperClass}>{inner}</div>
            )}
        </dialog>
    );
}
