import React, { useEffect, useState } from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';

// =============================================================================
// Where the editor's menus are drawn (EditorPopup, popupPlace). jsdom has no layout, so each test lays the boxes out by
// hand, as Edge measured them (a 1440 x 900 screen; the bill dialog at x 340, y 104.6, carrying a transform).
// - in a dialog, the menu sits under the caret on SCREEN (its style is the screen place less the dialog's offset, which
//   the dialog's transform adds), and inside the dialog's box (which clips it), its height capped to the room there;
// - a menu whose contents grow on their own (the picker's other kinds landing) is placed again, above the caret when it
//   no longer fits below.
// =============================================================================

import EditorPopup from '../components/views/wiki/editor/EditorPopup';
import { placeMenu } from '../components/views/wiki/editor/popupPlace';

const DIALOG = { x: 340, y: 104.6, w: 760, h: 700 };
let dialogEl: HTMLDialogElement | null = null;
let rowHeight = 40;

const popupEl = () => document.querySelector('.wk-popup') as HTMLElement;
const px = (v: string) => Number.parseFloat(v);

beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1440, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    rowHeight = 40;
    // The boxes as a browser lays them out: the dialog where it sits; the menu where its containing box puts it (inside a
    // dialog, its style offsets measure from the dialog's corner), as tall as its rows unless capped.
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        if (this === dialogEl) return new DOMRect(DIALOG.x, DIALOG.y, DIALOG.w, DIALOG.h);
        const el = this as HTMLElement;
        if (el.classList.contains('wk-popup')) {
            const inDialog = !!dialogEl && dialogEl.contains(el);
            return new DOMRect(px(el.style.left) + (inDialog ? DIALOG.x : 0), px(el.style.top) + (inDialog ? DIALOG.y : 0), px(el.style.width), el.offsetHeight);
        }
        return new DOMRect(0, 0, 0, 0);
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
        if (!this.classList.contains('wk-popup')) return 0;
        const natural = this.querySelectorAll('li').length * rowHeight;
        const cap = px(this.style.maxHeight);
        return Number.isFinite(cap) ? Math.min(natural, cap) : natural;
    });
});
afterEach(() => {
    vi.restoreAllMocks();
    dialogEl?.remove();
    dialogEl = null;
});

const rows = (n: number) => <ul>{Array.from({ length: n }, (_, i) => <li key={i}>row {i}</li>)}</ul>;

describe('placeMenu', () => {
    it('keeps the menu inside the room it is given, and caps its height to the room on its side', () => {
        const room = { left: 340, top: 104.6, right: 1100, bottom: 804.6 };
        const at = placeMenu(new DOMRect(1000, 470, 0, 22.6), 300, 560, { w: 1440, h: 900 }, room);
        expect(at.left).toBe(1100 - 16 - 300);
        // 560 fits neither under the caret (290) nor over it (343.4): the side with more room, capped to it.
        expect(at.maxHeight).toBeCloseTo(470 - 6 - (104.6 + 16));
        expect(at.top).toBeCloseTo(104.6 + 16);
    });
    it('opens above the caret where it fits there and not below', () => {
        const at = placeMenu(new DOMRect(500, 740, 0, 20), 420, 240, { w: 1024, h: 900 });
        expect(at.top).toBe(740 - 6 - 240);
        const under = placeMenu(new DOMRect(500, 740, 0, 20), 420, 80, { w: 1024, h: 900 });
        expect(under.top).toBe(766);
    });
});

describe('EditorPopup', () => {
    it('in a transformed dialog: drawn under the caret on screen, inside the dialog, capped to the room below', () => {
        dialogEl = document.createElement('dialog');
        document.body.appendChild(dialogEl);
        const anchor = () => new DOMRect(614.6, 300, 0, 22.6);
        render(<EditorPopup anchor={anchor} onClose={vi.fn()} label="Insert" width={300} container={() => dialogEl}>{rows(14)}</EditorPopup>);
        const el = popupEl();
        expect(dialogEl.contains(el)).toBe(true);
        const drawn = el.getBoundingClientRect();
        expect(drawn.top).toBeCloseTo(322.6 + 6);
        expect(drawn.left).toBeCloseTo(614.6);
        // The dialog's foot is at 804.6: the 560 the rows want is capped to the room under the caret, inside the dialog.
        expect(px(el.style.maxHeight)).toBeCloseTo(804.6 - 16 - 328.6);
        expect(drawn.bottom).toBeLessThanOrEqual(804.6 - 16 + 0.01);
    });

    it('placed again when its contents grow on their own, above the caret once they no longer fit below', async () => {
        function Grows() {
            const [n, setN] = useState(2);
            useEffect(() => { const t = setTimeout(() => setN(6), 0); return () => clearTimeout(t); }, []);
            return rows(n);
        }
        const anchor = () => new DOMRect(500, 740, 0, 20);
        render(<EditorPopup anchor={anchor} onClose={vi.fn()} label="Link to" width={420}><Grows /></EditorPopup>);
        expect(popupEl().getBoundingClientRect().top).toBe(766);
        await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
        await waitFor(() => expect(popupEl().getBoundingClientRect().top).toBe(740 - 6 - 240));
        expect(popupEl().getBoundingClientRect().bottom).toBeLessThanOrEqual(900 - 16);
        expect(screen.getByRole('dialog', { name: 'Link to' })).toBeInTheDocument();
    });

    // index.css gives every element a 0.01ms transition under reduced motion, so a box just moved is still measured where it was,
    // unless it carries no transition: opening a menu then placed it again without end and the page broke.
    it('settles under reduced motion, where a moved box is measured at its last place', () => {
        const seen = new WeakMap<Element, string>();
        const at = vi.mocked(Element.prototype.getBoundingClientRect).getMockImplementation()!;
        vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) {
            const el = this as HTMLElement;
            if (!el.classList.contains('wk-popup') || el.classList.contains('transition-none')) return at.call(this);
            const last = seen.get(el) ?? el.style.top;
            seen.set(el, el.style.top);
            return new DOMRect(px(el.style.left), px(last), px(el.style.width), el.offsetHeight);
        });
        render(<EditorPopup anchor={() => new DOMRect(500, 300, 0, 20)} onClose={vi.fn()} label="Insert" width={420}>{rows(4)}</EditorPopup>);
        expect(px(popupEl().style.top)).toBe(326);
    });
});
