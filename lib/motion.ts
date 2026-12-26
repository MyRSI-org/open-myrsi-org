import { flushSync } from 'react-dom';

/**
 * The one motion helper (v16, the dashboard shell). Every "should this move?" question and every View Transition
 * in the client goes through here: the dashboard's view change, the console's page change, the debrief's swap and
 * the radio dock's reorder. Motion never carries meaning on its own, so where the browser has no View Transitions
 * or the member wants less motion, the change simply happens.
 *
 * Less motion is asked for in two ways, and either one is enough:
 *   - the device: `prefers-reduced-motion: reduce`;
 *   - the member: Settings › Motion › Reduce motion, which puts `data-motion="reduce"` on <html>. index.css folds
 *     every animation and transition under that attribute exactly as it does under the media query.
 *
 * The member's choice is a per-browser preference (localStorage, like the push-to-talk key): there is no
 * per-member display store without a migration, and a phone and a desk can sensibly differ.
 */

export type MotionChoice = 'device' | 'reduce';

export const MOTION_STORE = 'myrsi.motion.v1';
export const MOTION_ATTR = 'data-motion';
/** Raised on window when the member changes the choice, so every open reader re-reads it. */
export const MOTION_CHANGE_EVENT = 'app:motion-change';

export function readMotionChoice(): MotionChoice {
    try {
        return typeof window !== 'undefined' && window.localStorage.getItem(MOTION_STORE) === 'reduce' ? 'reduce' : 'device';
    } catch {
        return 'device';
    }
}

/** Puts the member's choice on the root element (or takes it off). Safe to call before React mounts. */
export function applyMotionChoice(choice: MotionChoice = readMotionChoice()): void {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (choice === 'reduce') root.setAttribute(MOTION_ATTR, 'reduce');
    else root.removeAttribute(MOTION_ATTR);
}

export function setMotionChoice(choice: MotionChoice): void {
    try {
        if (choice === 'reduce') window.localStorage.setItem(MOTION_STORE, 'reduce');
        else window.localStorage.removeItem(MOTION_STORE);
    } catch {
        // A per-browser convenience: the root attribute below still applies for this tab.
    }
    applyMotionChoice(choice);
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(MOTION_CHANGE_EVENT, { detail: choice }));
}

/** True when the device or the member asks for less motion. */
export function prefersReducedMotion(): boolean {
    if (typeof document !== 'undefined' && document.documentElement.getAttribute(MOTION_ATTR) === 'reduce') return true;
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    try {
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
        return false;
    }
}

type ViewTransitionLike = { finished?: Promise<unknown>; updateCallbackDone?: Promise<unknown> };
type ViewTransitionDocument = Document & { startViewTransition?: (update: () => void) => ViewTransitionLike | undefined };

/** True while a transition's update runs, so a nested call joins it instead of skipping it. */
let inTransitionUpdate = false;

/**
 * True while a transition's update runs. Code in it is the transition's own (a view mounting and its effects, flushed in the
 * update), never a member's press: the address layer counts no page change asked from there as one (lib/pageChangeCount.ts).
 */
export const inViewTransitionUpdate = (): boolean => inTransitionUpdate;

/**
 * Set on <html> while a transition of that kind runs. A page change names <main> only for its own length
 * (`:root[data-transition='page'] [data-main-view]` in styles/surfaces.css): a view-transition-name makes a
 * stacking context, and a standing one would trap a view's own fixed overlays under the header.
 */
export const TRANSITION_ATTR = 'data-transition';
const running = new Map<string, number>();

function markRunning(root: HTMLElement, kind: string): () => void {
    running.set(kind, (running.get(kind) ?? 0) + 1);
    root.setAttribute(TRANSITION_ATTR, kind);
    let done = false;
    return () => {
        if (done) return;
        done = true;
        const left = (running.get(kind) ?? 1) - 1;
        if (left > 0) { running.set(kind, left); return; }
        running.delete(kind);
        if (root.getAttribute(TRANSITION_ATTR) === kind) root.removeAttribute(TRANSITION_ATTR);
    };
}

/** The update of the transition in flight, until it has run: under a transition a view change lands a frame later. */
let pendingUpdate: Promise<unknown> | null = null;

/**
 * Runs `fn` once the view change in flight has landed (at once when none is). For code that navigates and then
 * talks to the view it opened (an event the new view listens for): under a transition the new view mounts in the
 * transition's update, a frame later, so a bare setTimeout could fire before it is there.
 */
export function afterViewChange(fn: () => void): void {
    const p = pendingUpdate;
    if (!p) { fn(); return; }
    p.then(fn, fn);
}

export interface ViewTransitionOptions {
    /**
     * 'page' for a view change: names the dashboard's <main> for the length of the transition. 'reading' for a diagram
     * read another way: names its tiles for the length of the transition, so they fly to their new places. 'arrival'
     * (signature touch 03) for the cold boot's hand-over: the splash's mark flies to the sidebar's brand row.
     */
    kind?: 'page' | 'reading' | 'arrival';
}

/**
 * Signature touch 03, the arrival. While a transition's NEW state is drawn, <html> carries `data-vt-phase="new"` (set
 * inside its update, so the old snapshot never sees it): one name can sit on a part of the old page and on a part of the
 * new one without the two being named at once, which would end the transition. The cold boot names the splash's plate in
 * the old state and the sidebar brand row's mark (`data-arrival-mark`) in the new. A module change carries nothing across:
 * the new page's header icon is simply there. The names and timings live in styles/surfaces.css. Under either Reduce
 * motion nothing is named and nothing moves.
 */
export const VT_PHASE_ATTR = 'data-vt-phase';

/** True where a View Transition would run: the browser has them and nobody asked for less motion. */
export function canViewTransition(): boolean {
    const doc = typeof document === 'undefined' ? null : document as ViewTransitionDocument;
    return !!doc && typeof doc.startViewTransition === 'function' && !prefersReducedMotion();
}

/**
 * Runs a state change inside a View Transition where the browser has one and motion is wanted; otherwise runs it
 * at once. A call made from inside another transition's update joins that transition (starting a second one
 * would skip the first). The named areas and their animations live in styles/surfaces.css.
 */
export function withViewTransition(update: () => void, options: ViewTransitionOptions = {}): void {
    const doc = typeof document === 'undefined' ? null : document as ViewTransitionDocument;
    if (inTransitionUpdate || !doc || typeof doc.startViewTransition !== 'function' || prefersReducedMotion()) {
        update();
        return;
    }
    const root = doc.documentElement;
    // A new transition's old state is never drawn as the last one's new state.
    root.removeAttribute(VT_PHASE_ATTR);
    const marked = options.kind ? markRunning(root, options.kind) : () => {};
    const done = () => {
        marked();
        if (running.size === 0) root.removeAttribute(VT_PHASE_ATTR);
    };
    let ran = false;
    try {
        const transition = doc.startViewTransition(() => {
            ran = true;
            inTransitionUpdate = true;
            root.setAttribute(VT_PHASE_ATTR, 'new');
            try {
                flushSync(update);
            } finally {
                inTransitionUpdate = false;
            }
        });
        if (transition?.finished) transition.finished.then(done, done);
        else done();
        const updated = transition?.updateCallbackDone;
        if (updated) {
            pendingUpdate = updated;
            const clear = () => { if (pendingUpdate === updated) pendingUpdate = null; };
            updated.then(clear, clear);
        }
    } catch {
        done();
        if (!ran) update();
    }
}
