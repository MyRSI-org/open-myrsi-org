import { useSyncExternalStore } from 'react';

/**
 * Public face's drafts, kept while the console is open. Each Public face page is its own page now (Name and logo,
 * Colour, Sounds, Link preview), so moving to another tab unmounts the page you were on: its unsaved draft waits here,
 * keyed by the page, and comes back when you return to it (the tab carries an "Unsaved" dot meanwhile). Saving or
 * discarding clears it. Memory only: nothing is written to the device, and a reload starts from the server.
 */
export interface KeptDraft {
    /** The draft as it was left. */
    draft: Readonly<Record<string, unknown>>;
    /** The fields the admin touched (only those outlive the server's own value). */
    touched: ReadonlySet<string>;
}

const kept = new Map<string, KeptDraft>();
const listeners = new Set<() => void>();
let snapshot: ReadonlySet<string> = new Set();

const emit = () => {
    snapshot = new Set(kept.keys());
    for (const l of listeners) l();
};

/** The draft a page left, if any. */
export const keptDraft = (key: string): KeptDraft | undefined => kept.get(key);

/** Keep a page's unsaved draft (or clear it with null). */
export function keepDraft(key: string, draft: KeptDraft | null): void {
    if (draft === null) {
        if (!kept.has(key)) return;
        kept.delete(key);
    } else {
        kept.set(key, draft);
        if (snapshot.has(key)) return;
    }
    emit();
}

/** Every page with an unsaved draft (the tab row's dots). */
export function useUnsavedPages(): ReadonlySet<string> {
    return useSyncExternalStore(
        (l) => {
            listeners.add(l);
            return () => { listeners.delete(l); };
        },
        () => snapshot,
        () => snapshot,
    );
}

/** Tests: start clean. */
export function clearKeptDrafts(): void {
    kept.clear();
    emit();
}
