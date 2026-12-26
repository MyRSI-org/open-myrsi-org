import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { placeMenu } from './popupPlace';

/**
 * A menu the editor opens at the words (the slash menu, the link picker, a web address): fixed under the anchor,
 * above it where it fits there and not below, kept inside the room it may be drawn in with a 16px gutter (a phone at
 * 390 gets a menu as wide as the room allows) and never taller than that room (its list scrolls). It follows the
 * anchor while the page scrolls, is placed again whenever its own size or contents change (a picker's other kinds
 * arriving), and closes on a press outside it.
 *
 * In a dialog it is drawn inside the dialog (the top layer), whose box clips it and, while the dialog carries a
 * transform, is the box `position: fixed` measures from. So the room is the dialog's box, and the place is measured
 * from where the menu is actually drawn: the screen place minus the offset its containing box adds.
 */
interface Props {
    anchor: () => DOMRect | null;
    /** A press outside it, and what was pressed. */
    onClose: (pressed: Node) => void;
    label: string;
    width?: number;
    children: React.ReactNode;
    /** The element outside the popup a press may land on without closing it (the editor, while typing). */
    keepOpenWithin?: () => HTMLElement | null;
    /** Where it is drawn: the open modal the editor sits in (a dialog is the top layer, so a menu outside it would sit
     * behind it), else the surface root it draws its colours from, else the page's body. Only a dialog bounds its room. */
    container?: () => HTMLElement | null;
}

type Place = { top: number; left: number; width: number; maxHeight: number | null };

const near = (a: number | null, b: number | null) => (a === null || b === null ? a === b : Math.abs(a - b) < 0.5);

const EditorPopup: React.FC<Props> = ({ anchor, onClose, label, width = 420, children, keepOpenWithin, container }) => {
    const ref = useRef<HTMLDivElement>(null);
    const [host] = useState<HTMLElement>(() => container?.() ?? document.body);
    const [pos, setPos] = useState<Place>({ top: -9999, left: 0, width, maxHeight: null });
    const placeRef = useRef<() => void>(() => undefined);

    // Placed after every render (the list's height moves as the words narrow it), set only when the place moved.
    useLayoutEffect(() => {
        const place = () => {
            const el = ref.current;
            if (!el) return;
            // The height it wants (its cap lifted for the measure), and where its containing box puts it now.
            const cap = el.style.maxHeight;
            el.style.maxHeight = 'none';
            const wanted = el.offsetHeight;
            el.style.maxHeight = cap;
            const drawn = el.getBoundingClientRect();
            const laidOut = drawn.width > 0 || drawn.height > 0;
            const originTop = laidOut ? drawn.top - (parseFloat(el.style.top) || 0) : 0;
            const originLeft = laidOut ? drawn.left - (parseFloat(el.style.left) || 0) : 0;
            const room = host.tagName === 'DIALOG' ? host.getBoundingClientRect() : null;
            const at = placeMenu(anchor(), width, wanted, { w: window.innerWidth, h: window.innerHeight }, room);
            const next: Place = { top: at.top - originTop, left: at.left - originLeft, width: at.width, maxHeight: laidOut ? at.maxHeight : null };
            setPos((was) => (near(was.top, next.top) && near(was.left, next.left) && near(was.width, next.width) && near(was.maxHeight, next.maxHeight) ? was : next));
        };
        placeRef.current = place;
        place();
        window.addEventListener('scroll', place, true);
        window.addEventListener('resize', place);
        return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
    });

    // A menu whose contents change on their own (the picker's other kinds landing) never re-renders this: watch them.
    useEffect(() => {
        const el = ref.current;
        if (!el) return undefined;
        const again = () => placeRef.current();
        const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(again);
        const watch = () => {
            if (!ro) return;
            ro.disconnect();
            ro.observe(el);
            for (const child of Array.from(el.children)) ro.observe(child);
        };
        watch();
        const mo = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { watch(); again(); });
        mo?.observe(el, { childList: true, subtree: true, characterData: true });
        return () => { ro?.disconnect(); mo?.disconnect(); };
    }, []);

    useEffect(() => {
        const away = (e: MouseEvent) => {
            const t = e.target as Node;
            if (ref.current?.contains(t) || keepOpenWithin?.()?.contains(t)) return;
            onClose(t);
        };
        document.addEventListener('mousedown', away);
        return () => document.removeEventListener('mousedown', away);
    }, [onClose, keepOpenWithin]);

    return createPortal(
        <div
            ref={ref}
            role="dialog"
            aria-label={label}
            // transition-none: reduced motion gives every element a 0.01ms transition, and a box still at its last place when it is
            // measured would be placed again without end.
            className="wk-popup fixed z-overlay flex flex-col overflow-hidden rounded-[9px] border border-accent-line bg-panel shadow-lift transition-none"
            style={{ top: pos.top, left: pos.left, width: pos.width, ...(pos.maxHeight !== null ? { maxHeight: pos.maxHeight } : {}) }}
            onMouseDown={(e) => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); }}
        >
            {children}
        </div>,
        host,
    );
};

export default EditorPopup;
