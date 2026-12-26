import { SHELL_MAIN_ID } from './shellIds';

/** The page's main landmark: the shell's `<main id="main">`, else the first `<main>`. */
const mainOf = (): HTMLElement | null => document.getElementById(SHELL_MAIN_ID) ?? document.querySelector<HTMLElement>('main');

/** Focus the main landmark itself, focusable for this one hand-over only (the tabindex is taken back on blur). */
function focusMain(main: HTMLElement): void {
    if (!main.hasAttribute('tabindex')) {
        main.setAttribute('tabindex', '-1');
        main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true });
    }
    main.focus({ preventScroll: true });
}

/**
 * The last thing in a top-of-page stack went away and took the focused control with it: hand focus to the page's main
 * content rather than drop it to <body> (a keyboard or screen-reader member would start again from the top). The main
 * landmark is made focusable for this one hand-over only — the tabindex is taken back on blur, so a click in the page
 * never lands focus there afterwards (focus-recovery code elsewhere reads a fallen focus as <body>). Only when focus
 * really fell: a member who already moved on keeps their place. Used by the platform notices slot and the EAM band
 * stack.
 */
export function handFocusToMain(): void {
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const main = mainOf();
    if (!main) return;
    focusMain(main);
}

/** Focus the page's heading (its ModuleHeader's or PageBar's h1, focusable by script only), else the main landmark. */
export function focusPageStart(): void {
    const main = mainOf();
    if (!main) return;
    const h1 = main.querySelector<HTMLElement>('h1');
    if (!h1) { focusMain(main); return; }
    if (!h1.hasAttribute('tabindex')) h1.tabIndex = -1;
    h1.focus({ preventScroll: true });
}

/** How long a page's code may take to draw its heading before focus goes to the main landmark instead. */
export const PAGE_FOCUS_WAIT_MS = 2500;

/**
 * After a view change, focus goes to the new page's h1, so a keyboard or screen-reader member is never left on the sidebar
 * row they pressed. Not when the page placed focus itself (Search's field), nor while a dialog holds it, nor once the
 * member has pressed a key or a pointer since the change (they moved on). A page whose code is still loading is waited for
 * (its heading arrives with it), up to PAGE_FOCUS_WAIT_MS, then the main landmark takes focus. Returns the clean-up (the
 * next view change cancels a wait still running).
 */
export function handFocusToNewPage(): () => void {
    let done = false;
    let observer: MutationObserver | null = null;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const stop = () => {
        done = true;
        observer?.disconnect();
        for (const t of timers) clearTimeout(t);
        document.removeEventListener('keydown', stop, true);
        document.removeEventListener('pointerdown', stop, true);
    };
    /** True when focus is somewhere it should stay. */
    const placed = (main: HTMLElement): boolean => {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || active === document.body) return false;
        if (main.contains(active)) return true;
        return active.closest('[role="dialog"], [role="alertdialog"], dialog[open]') !== null;
    };
    const attempt = (final: boolean): void => {
        if (done) return;
        const main = mainOf();
        if (!main) { if (final) stop(); return; }
        if (placed(main)) { stop(); return; }
        if (main.querySelector('h1') || final) { focusPageStart(); stop(); return; }
        if (observer === null && typeof MutationObserver === 'function') {
            observer = new MutationObserver(() => attempt(false));
            observer.observe(main, { childList: true, subtree: true });
        }
    };
    document.addEventListener('keydown', stop, true);
    document.addEventListener('pointerdown', stop, true);
    // After this commit's effects and any dialog's own focus return (a closing Jump to gives focus back as it unmounts).
    timers.push(setTimeout(() => attempt(false), 0));
    timers.push(setTimeout(() => attempt(true), PAGE_FOCUS_WAIT_MS));
    return stop;
}
