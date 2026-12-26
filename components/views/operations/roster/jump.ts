import { prefersReducedMotion } from '../../../../lib/motion';

/** Brings a section of the tab into view and moves focus there (smooth only when motion is on). */
export function jumpTo(id: string): void {
    const el = typeof document === 'undefined' ? null : document.getElementById(id);
    if (!el) return;
    el.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
    if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
}
