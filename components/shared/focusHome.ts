/**
 * A ref callback whose cleanup, while the control is still in the page, finds where focus inside it should go; after the
 * commit focus moves there (tabIndex -1), and only if it fell to the page's body. Module-level callbacks, so each is one
 * function for the page's life. Not exported from the kit's barrel.
 */
export const focusHome = (find: (el: HTMLElement) => () => HTMLElement | null) => (el: HTMLElement | null) => {
    if (!el) return undefined;
    return () => {
        if (!el.contains(document.activeElement)) return;
        const home = find(el);
        queueMicrotask(() => {
            if (document.activeElement && document.activeElement !== document.body) return;
            const to = home();
            if (!to?.isConnected) return;
            if (!to.hasAttribute('tabindex')) to.tabIndex = -1;
            to.focus();
        });
    };
};

/**
 * The nearest heading above `el` that is not inside it: its card's, its panel's, its dialog's or its page's. Focus never
 * leaves a dialog: one with no heading of its own takes the focus itself.
 */
export const headingNear = (el: HTMLElement): (() => HTMLElement | null) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
        const heading = [...p.querySelectorAll<HTMLElement>('h1, h2, h3')].find((x) => !el.contains(x));
        if (heading) return () => heading;
        if (p.getAttribute('role') === 'dialog') {
            const dialog = p;
            return () => dialog;
        }
    }
    return () => null;
};

/** The ref for a control that goes: focus moves to the nearest heading (headingNear) when it fell to the body. */
export const FOCUS_TO_HEADING = focusHome(headingNear);
