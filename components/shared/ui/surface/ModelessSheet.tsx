import React, { ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from './cx';

/**
 * The kit's modeless sheet: a sheet at the foot of a phone's screen that leaves the page usable beside it. No scrim, no
 * scroll lock, no focus trap and not `aria-modal`: pointer events and Tab outside it reach the page. It is a named
 * `role="dialog"`, closed by its X, a drag down past 100px, or Escape pressed inside it (an Escape meant for the page, or a
 * dialog over it, stays theirs). The caller mounts it only while it is open. Anything modal is the kit `Modal`, which is a
 * bottom sheet under md itself.
 */
export interface ModelessSheetProps {
    onClose: () => void;
    /** The sheet's name and heading. */
    title: string;
    /** The sheet's ceiling, a share of the visible viewport. */
    maxHeight?: string;
    children: ReactNode;
}

const DRAG_DISMISS_THRESHOLD = 100;

// outline-hidden zeroes --tw-outline-style, so the ring must restore it with outline-solid.
const FOCUS = 'outline-hidden focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-line';

export default function ModelessSheet({ onClose, title, maxHeight = '67dvh', children }: ModelessSheetProps) {
    const [dragOffset, setDragOffset] = useState(0);
    const [dragging, setDragging] = useState(false);
    const dragStartYRef = useRef<number | null>(null);
    const sheetRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return;
            if (!(e.target instanceof Node && sheetRef.current?.contains(e.target))) return;
            onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        dragStartYRef.current = e.clientY;
        setDragging(true);
        e.currentTarget.setPointerCapture?.(e.pointerId);
    };
    const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        if (dragStartYRef.current == null) return;
        const delta = e.clientY - dragStartYRef.current;
        if (delta > 0) setDragOffset(delta);
    };
    const onPointerEnd = () => {
        if (dragStartYRef.current == null) return;
        dragStartYRef.current = null;
        setDragging(false);
        if (dragOffset > DRAG_DISMISS_THRESHOLD) onClose();
        else setDragOffset(0);
    };

    return (
        <div className="fixed inset-0 z-40 md:hidden pointer-events-none" data-modeless-sheet="">
            <div
                ref={sheetRef}
                role="dialog"
                aria-label={title}
                style={{ transform: `translateY(${dragOffset}px)`, maxHeight, transition: dragging ? 'none' : 'transform 200ms ease-out' }}
                className="absolute inset-x-0 bottom-0 pointer-events-auto flex flex-col rounded-t-[14px] border-t border-line-strong bg-panel shadow-lift animate-rise"
            >
                <div
                    onPointerDown={onPointerDown}
                    onPointerMove={onPointerMove}
                    onPointerUp={onPointerEnd}
                    onPointerCancel={onPointerEnd}
                    className="flex flex-col items-center pt-2 pb-1 cursor-grab active:cursor-grabbing touch-none select-none"
                >
                    <div aria-hidden="true" className="h-1 w-10 rounded-full bg-line-strong" />
                </div>
                <div className="flex items-center justify-between gap-3 border-b border-line-2 px-4 pb-3">
                    <h2 className="m-0 text-[15px] font-semibold text-accent">{title}</h2>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close"
                        className={cx('flex size-11 -my-1.5 -mr-1.5 flex-none items-center justify-center rounded-lg text-[13px] text-mute transition-colors hover:bg-ghost hover:text-ink', FOCUS)}
                    >
                        <i className="fa-solid fa-xmark" aria-hidden="true" />
                    </button>
                </div>
                {/* Its foot clears the phone's dock line while that shows over the sheet, lifted over the bottom bar the sheet
                    covers, and the home indicator. */}
                <div className="flex-1 overflow-y-auto overscroll-contain custom-scrollbar pb-[calc(var(--dock-line-h)+max(var(--shell-inset-bottom),var(--dock-line-lift,0px)))]" data-testid="modeless-sheet-content">
                    {children}
                </div>
            </div>
        </div>
    );
}
