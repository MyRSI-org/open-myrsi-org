// Signature touch 03, the arrival: the cold boot's splash hands its mark to the sidebar's brand row, one View Transition with
// one name on the old part and one on the new, never both at once. A module change carries no glyph across: the new page's
// header icon is simply there. Reduce motion (either rule): in place. The splash's status line is readable (dim at 11px,
// never faint).
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import * as motion from '../lib/motion';
import { withViewTransition, VT_PHASE_ATTR, TRANSITION_ATTR } from '../lib/motion';
import { leaveBootSplash } from '../components/shared/BootSplash';
import { BOOT_SPLASH_ID, bootSplashMarkup } from '../lib/bootSplashMarkup';

type Snap = { transition: string | null; phase: string | null };
const root = () => document.documentElement;
const snap = (): Snap => ({
    transition: root().getAttribute(TRANSITION_ATTR),
    phase: root().getAttribute(VT_PHASE_ATTR),
});

/** A browser with View Transitions: the old state is read before the update, the new one after it. */
function fakeTransitions() {
    const seen: { old?: Snap; next?: Snap } = {};
    let finish: () => void = () => {};
    const start = vi.fn((cb: () => void) => {
        seen.old = snap();
        cb();
        seen.next = snap();
        const finished = new Promise<void>((r) => { finish = r; });
        return { finished, updateCallbackDone: Promise.resolve() };
    });
    (document as unknown as { startViewTransition?: unknown }).startViewTransition = start;
    return { seen, start, finish: async () => { finish(); await Promise.resolve(); await Promise.resolve(); } };
}

beforeEach(() => {
    document.body.innerHTML = '';
    root().removeAttribute('data-motion');
});
afterEach(() => {
    delete (document as unknown as { startViewTransition?: unknown }).startViewTransition;
    root().removeAttribute('data-motion');
    vi.useRealTimers();
});

describe('a module change carries no glyph to the new page\'s header', () => {
    it('a page change is the page\'s one transition, and nothing is left on the root after it', async () => {
        const t = fakeTransitions();
        withViewTransition(() => {}, { kind: 'page' });
        expect(t.seen.old).toEqual({ transition: 'page', phase: null });
        expect(t.seen.next).toEqual({ transition: 'page', phase: 'new' });
        await t.finish();
        expect(snap()).toEqual({ transition: null, phase: null });
        expect([...root().attributes].map((a) => a.name).filter((n) => n.startsWith('data-vt-'))).toEqual([]);
    });

    it('the motion helper arms no glyph, and no style names the header tile or a pressed glyph', () => {
        expect(Object.keys(motion).filter((k) => /glyph/i.test(k))).toEqual([]);
        const named: string[] = [];
        postcss.parse(readFileSync(path.join(__dirname, '..', 'styles', 'surfaces.css'), 'utf8')).walk((n) => {
            if (n.type === 'rule' && /data-module-glyph|data-vt-glyph/.test(n.selector)) named.push(n.selector);
            if (n.type === 'decl' && n.prop === 'view-transition-name' && /glyph/.test(n.value)) named.push(n.value);
            if (n.type === 'rule' && /::view-transition-[a-z-]+\([^)]*glyph/.test(n.selector)) named.push(n.selector);
        });
        expect(named).toEqual([]);
    });

    it('Reduce motion: the page changes in place', () => {
        root().setAttribute('data-motion', 'reduce');
        const t = fakeTransitions();
        const update = vi.fn();
        withViewTransition(update, { kind: 'page' });
        expect(update).toHaveBeenCalledTimes(1);
        expect(t.start).not.toHaveBeenCalled();
    });
});

describe('the cold boot hands the splash\'s mark to the sidebar\'s brand row', () => {
    const splash = () => document.getElementById(BOOT_SPLASH_ID);
    const paint = (markOnScreen: boolean) => {
        document.body.innerHTML = bootSplashMarkup({ name: 'Meridian Rescue', version: 'v16.0.0', adopt: true });
        const mark = document.createElement('span');
        mark.setAttribute('data-arrival-mark', '');
        mark.getBoundingClientRect = () => ({ x: 16, y: 16, left: 16, top: 16, right: 56, bottom: 56, width: 40, height: 40, toJSON: () => ({}) }) as DOMRect;
        if (markOnScreen) document.body.appendChild(mark);
    };

    it('with the brand row on screen: one arrival transition, the splash gone in its update', async () => {
        paint(true);
        const t = fakeTransitions();
        leaveBootSplash(document);
        expect(t.start).toHaveBeenCalledTimes(1);
        expect(t.seen.old).toMatchObject({ transition: 'arrival', phase: null });
        expect(t.seen.next).toMatchObject({ transition: 'arrival', phase: 'new' });
        expect(splash()).toBeNull();
        await t.finish();
        expect(root()).not.toHaveAttribute(TRANSITION_ATTR);
        expect(root()).not.toHaveAttribute(VT_PHASE_ATTR);
    });

    it('with no brand row on screen (the door, a phone\'s closed drawer): the splash fades as before', () => {
        paint(false);
        const t = fakeTransitions();
        leaveBootSplash(document);
        expect(t.start).not.toHaveBeenCalled();
        expect(splash()).toHaveAttribute('data-leaving');
    });

    it('Reduce motion: the splash goes at once and the shell paints in place', () => {
        root().setAttribute('data-motion', 'reduce');
        paint(true);
        const t = fakeTransitions();
        leaveBootSplash(document);
        expect(t.start).not.toHaveBeenCalled();
        expect(splash()).toBeNull();
    });

    it('the splash\'s status line reads: dim at 11px, never faint at 10px', () => {
        const html = bootSplashMarkup({ name: 'Meridian Rescue', version: 'v16.0.0' });
        const rule = /\.bs-status\{([^}]*)\}/.exec(html)?.[1] ?? '';
        expect(rule).toContain('font-size:11px');
        expect(rule).toContain('var(--sf-dim,');
        expect(rule).not.toContain('--sf-faint');
    });
});
