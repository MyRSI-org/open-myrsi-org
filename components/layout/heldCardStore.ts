import { useSyncExternalStore } from 'react';

/**
 * The followed link's card, as a fact the address bar sets and the page shows. When a link names a page the member cannot open
 * and the page is on ASKABLE_VIEWS (components/views/home/heldRowModel.ts heldViewTarget), AddressableRecords sets it here in
 * place of the refusal's toast; HeldCard draws it at the top of the page the member stays on (`on`), and it goes when they move
 * to another page or close it. One at a time: a second link replaces it.
 */
export interface HeldCardFact {
    /** The view the link named (an ASKABLE_VIEWS key). */
    view: string;
    /** The view the member stayed on: the card belongs to that page only. */
    on: string;
}

let current: HeldCardFact | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const l of listeners) l(); };

export function showHeldCard(fact: HeldCardFact): void {
    current = { view: fact.view, on: fact.on };
    emit();
}

export function clearHeldCard(): void {
    if (current === null) return;
    current = null;
    emit();
}

/** The card as it stands, read without subscribing (the address bar's callers and their tests). */
export const currentHeldCard = (): HeldCardFact | null => current;

const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => { listeners.delete(l); };
};
const snapshot = () => current;

export function useHeldCardFact(): HeldCardFact | null {
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}
