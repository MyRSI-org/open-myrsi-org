import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react';
import React, { useState } from 'react';
import {
    MOTION_STORE, afterViewChange, applyMotionChoice, prefersReducedMotion, readMotionChoice, setMotionChoice, withViewTransition,
} from '../lib/motion';
import MotionCard from '../components/views/personnel/settings/MotionCard';

// v16 dashboard shell: ONE motion helper (lib/motion.ts) and the member's own Reduce motion.
// Behaviour, not source: the root attribute, the storage, and what withViewTransition does with and
// without the View Transitions API, under reduced motion, and when nested.

type VTDoc = { startViewTransition?: unknown };
const root = () => document.documentElement;

let mediaReduce = false;
const realMatchMedia = window.matchMedia;

beforeEach(() => {
    mediaReduce = false;
    window.matchMedia = ((q: string) => ({
        matches: q.includes('prefers-reduced-motion') ? mediaReduce : false,
        media: q, onchange: null,
        addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try { window.localStorage.removeItem(MOTION_STORE); } catch { /* jsdom */ }
    root().removeAttribute('data-motion');
    root().removeAttribute('data-transition');
});
afterEach(() => {
    cleanup();
    window.matchMedia = realMatchMedia;
    Reflect.deleteProperty(document as VTDoc, 'startViewTransition');
    root().removeAttribute('data-motion');
    try { window.localStorage.removeItem(MOTION_STORE); } catch { /* jsdom */ }
});

/** A stand-in for the platform API: captures the update so a test can run it when the "frame" comes. */
function installViewTransitions() {
    const finished: Array<() => void> = [];
    const pending: Array<() => void> = [];
    const start = vi.fn((update: () => void) => {
        let updated: () => void = () => {};
        const updateCallbackDone = new Promise<void>((resolve) => { updated = resolve; });
        pending.push(() => { update(); updated(); });
        return { finished: new Promise<void>((resolve) => finished.push(resolve)), updateCallbackDone };
    });
    (document as unknown as VTDoc).startViewTransition = start;
    return {
        start,
        runUpdates: () => { while (pending.length) pending.shift()!(); },
        finish: async () => { while (finished.length) finished.shift()!(); await Promise.resolve(); await Promise.resolve(); },
    };
}

describe('reduced motion: the device or the member, either is enough', () => {
    it('follows the device setting when the member has not chosen', () => {
        expect(prefersReducedMotion()).toBe(false);
        mediaReduce = true;
        expect(prefersReducedMotion()).toBe(true);
    });

    it('Reduce motion sets the root attribute, is remembered on this browser, and the helper honours it', () => {
        setMotionChoice('reduce');
        expect(root().getAttribute('data-motion')).toBe('reduce');
        expect(window.localStorage.getItem(MOTION_STORE)).toBe('reduce');
        expect(readMotionChoice()).toBe('reduce');
        expect(prefersReducedMotion()).toBe(true);

        setMotionChoice('device');
        expect(root().hasAttribute('data-motion')).toBe(false);
        expect(window.localStorage.getItem(MOTION_STORE)).toBeNull();
        expect(prefersReducedMotion()).toBe(false);
    });

    it('the boot applies a stored choice before anything renders', () => {
        window.localStorage.setItem(MOTION_STORE, 'reduce');
        applyMotionChoice();
        expect(root().getAttribute('data-motion')).toBe('reduce');
    });

    it('an unreadable or foreign stored value reads as Match my device', () => {
        window.localStorage.setItem(MOTION_STORE, 'sideways');
        expect(readMotionChoice()).toBe('device');
    });
});

describe('withViewTransition: one helper for every page change', () => {
    it('without the API the change happens at once', () => {
        const update = vi.fn();
        withViewTransition(update, { kind: 'page' });
        expect(update).toHaveBeenCalledTimes(1);
        expect(root().hasAttribute('data-transition')).toBe(false);
    });

    it('with the API it runs the change inside a transition, and names the page area only while it runs', async () => {
        const vt = installViewTransitions();
        const update = vi.fn();
        withViewTransition(update, { kind: 'page' });
        expect(vt.start).toHaveBeenCalledTimes(1);
        expect(update).not.toHaveBeenCalled();
        expect(root().getAttribute('data-transition')).toBe('page');
        vt.runUpdates();
        expect(update).toHaveBeenCalledTimes(1);
        await vt.finish();
        expect(root().hasAttribute('data-transition')).toBe(false);
    });

    it('skips the transition under the device setting and under the member\'s Reduce motion', () => {
        const vt = installViewTransitions();
        mediaReduce = true;
        const a = vi.fn();
        withViewTransition(a, { kind: 'page' });
        expect(a).toHaveBeenCalledTimes(1);

        mediaReduce = false;
        setMotionChoice('reduce');
        const b = vi.fn();
        withViewTransition(b, { kind: 'page' });
        expect(b).toHaveBeenCalledTimes(1);
        expect(vt.start).not.toHaveBeenCalled();
        expect(root().hasAttribute('data-transition')).toBe(false);
    });

    it('a call made inside a running update joins it instead of starting (and skipping) another', () => {
        const vt = installViewTransitions();
        const inner = vi.fn();
        withViewTransition(() => withViewTransition(inner));
        vt.runUpdates();
        expect(vt.start).toHaveBeenCalledTimes(1);
        expect(inner).toHaveBeenCalledTimes(1);
    });

    it('afterViewChange waits for the view change in flight to land, and runs at once when none is', async () => {
        const now = vi.fn();
        afterViewChange(now);
        expect(now).toHaveBeenCalledTimes(1);

        const vt = installViewTransitions();
        const order: string[] = [];
        withViewTransition(() => order.push('view'), { kind: 'page' });
        afterViewChange(() => order.push('event'));
        await Promise.resolve();
        expect(order).toEqual([]);
        vt.runUpdates();
        await Promise.resolve();
        await Promise.resolve();
        expect(order).toEqual(['view', 'event']);
        await vt.finish();
    });

    it('falls back to the plain change when the API throws', () => {
        (document as unknown as VTDoc).startViewTransition = () => { throw new Error('InvalidStateError'); };
        const update = vi.fn();
        withViewTransition(update, { kind: 'page' });
        expect(update).toHaveBeenCalledTimes(1);
        expect(root().hasAttribute('data-transition')).toBe(false);
    });

    it('React state set inside the transition lands (flushSync), so the new page renders in the update', async () => {
        const vt = installViewTransitions();
        let go: () => void = () => {};
        function Probe() {
            const [view, setView] = useState('home');
            go = () => withViewTransition(() => setView('ops'), { kind: 'page' });
            return <p data-testid="view">{view}</p>;
        }
        render(<Probe />);
        go();
        expect(screen.getByTestId('view')).toHaveTextContent('home');
        vt.runUpdates();
        expect(screen.getByTestId('view')).toHaveTextContent('ops');
        await vt.finish();
    });
});

describe('Settings › Motion', () => {
    it('offers Match my device (the default) and Reduce motion; choosing sets the root attribute', () => {
        render(<MotionCard />);
        const group = screen.getByRole('radiogroup', { name: 'Motion' });
        expect(group).toBeInTheDocument();
        expect(screen.getByRole('radio', { name: 'Match my device' })).toBeChecked();
        expect(screen.getByRole('radio', { name: 'Reduce motion' })).not.toBeChecked();

        fireEvent.click(screen.getByRole('radio', { name: 'Reduce motion' }));
        expect(root().getAttribute('data-motion')).toBe('reduce');
        expect(screen.getByRole('radio', { name: 'Reduce motion' })).toBeChecked();
        expect(prefersReducedMotion()).toBe(true);

        fireEvent.click(screen.getByRole('radio', { name: 'Match my device' }));
        expect(root().hasAttribute('data-motion')).toBe(false);
    });

    it('opens on the stored choice', () => {
        window.localStorage.setItem(MOTION_STORE, 'reduce');
        render(<MotionCard />);
        expect(screen.getByRole('radio', { name: 'Reduce motion' })).toBeChecked();
    });
});

describe('every dashboard view change goes through the one page transition (NavigationContext)', () => {
    it('setActiveView, openMe and the console all start a page transition and land the view inside it', async () => {
        const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
        const vt = installViewTransitions();
        let nav: ReturnType<typeof useNavigation> | null = null;
        function Probe() {
            nav = useNavigation();
            return <p data-testid="view">{nav.activeView}</p>;
        }
        render(<NavigationProvider><Probe /></NavigationProvider>);

        nav!.setActiveView('operations');
        expect(root().getAttribute('data-transition')).toBe('page');
        expect(screen.getByTestId('view')).toHaveTextContent('dashboard');
        vt.runUpdates();
        expect(screen.getByTestId('view')).toHaveTextContent('operations');

        nav!.openMe('settings');
        vt.runUpdates();
        expect(screen.getByTestId('view')).toHaveTextContent('me');

        nav!.openConsole('home');
        vt.runUpdates();
        expect(screen.getByTestId('view')).toHaveTextContent('admin');
        expect(vt.start).toHaveBeenCalledTimes(3);
        await vt.finish();
        expect(root().hasAttribute('data-transition')).toBe(false);
    });

    it('under Reduce motion the view changes at once, with no transition', async () => {
        const { NavigationProvider, useNavigation } = await import('../contexts/NavigationContext');
        const vt = installViewTransitions();
        setMotionChoice('reduce');
        let nav: ReturnType<typeof useNavigation> | null = null;
        function Probe() {
            nav = useNavigation();
            return <p data-testid="view">{nav.activeView}</p>;
        }
        render(<NavigationProvider><Probe /></NavigationProvider>);
        act(() => nav!.setActiveView('operations'));
        expect(screen.getByTestId('view')).toHaveTextContent('operations');
        expect(vt.start).not.toHaveBeenCalled();
    });
});
