import type { GlanceMemory } from './glanceModel';

/**
 * v16 Fleet at a glance (w6-fleet): what each tree had open, paged and focused, kept for the tab rather than for its page, so a
 * hull's record and Back (the shell closes the diagram's page to show the hull), Edit layout and back, or another reading and
 * back each return to it. Keyed by the page that draws the tree (the member, then the diagram and its reading, or the live
 * chain); the GLANCE_LAYOUTS most recently kept and nothing else, in memory alone. What is kept is keys of the groups, models
 * and hulls the tree drew from its own read, never a row of it. `returnTo` is the hull row a press opened: the next draw of
 * that tree puts focus back on it, once.
 */
export const GLANCE_LAYOUTS = 24;

const kept = new Map<string, { memory: GlanceMemory; returnTo: string | null }>();

/** What the tree under this key had open, paged and focused when it was last drawn. */
export function glanceLayoutOf(key: string): GlanceMemory | undefined {
    return kept.get(key)?.memory;
}

/** Keep a tree's layout (the most recent last; the oldest goes past GLANCE_LAYOUTS). `returnTo` marks the hull row a press opened. */
export function keepGlanceLayout(key: string, memory: GlanceMemory, returnTo?: string): void {
    const was = kept.get(key);
    kept.delete(key);
    kept.set(key, { memory, returnTo: returnTo ?? was?.returnTo ?? null });
    while (kept.size > GLANCE_LAYOUTS) {
        const oldest = kept.keys().next().value;
        if (oldest === undefined) break;
        kept.delete(oldest);
    }
}

/** The hull row to put focus back on, given once: a second draw of the same tree takes nothing. */
export function takeGlanceReturn(key: string): string | null {
    const entry = kept.get(key);
    if (!entry || entry.returnTo === null) return null;
    const row = entry.returnTo;
    entry.returnTo = null;
    return row;
}

/** Forget every tree's layout (a test's fresh start). */
export function forgetGlanceLayouts(): void {
    kept.clear();
}
