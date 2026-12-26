import type { MarketplaceConsiderationInput } from '../../../types';

// Pure helpers + types for the barter consideration builder. Kept out of the
// component file so react-refresh (fast-refresh) stays happy (a component file
// must export only components).

// A `_key` is a wizard-side stable id for React list keys only; it is never sent
// to the server (draftsToInput rebuilds each leg from its fields).
export interface ConsiderationDraft {
    _key: string;
    componentType: 'item' | 'commodity';
    label: string;
    quantity: number;
    notes: string;
}

export const MAX_CONSIDERATIONS = 10;
export const MAX_LABEL_LEN = 120;
export const MAX_NOTES_LEN = 500;
export const MAX_LEG_QTY = 1_000_000_000;

export const newConsiderationKey = (): string => `c${Math.random().toString(36).slice(2, 9)}`;

export const emptyConsideration = (): ConsiderationDraft => ({
    _key: newConsiderationKey(), componentType: 'item', label: '', quantity: 1, notes: '',
});

/** Map advertised/agreed legs from the server into editable drafts (for edit mode). */
export const considerationsToDrafts = (
    legs: { componentType: 'item' | 'commodity'; label: string; quantity: number; notes: string | null }[] | undefined,
): ConsiderationDraft[] =>
    (legs || []).map(l => ({
        _key: newConsiderationKey(),
        componentType: l.componentType,
        label: l.label,
        quantity: l.quantity,
        notes: l.notes || '',
    }));

/** Drop empty rows and rebuild the server payload (label + quantity are required). */
export const draftsToInput = (drafts: ConsiderationDraft[]): MarketplaceConsiderationInput[] =>
    drafts
        .filter(d => d.label.trim() && d.quantity >= 1)
        .map(d => ({
            componentType: d.componentType,
            label: d.label.trim().slice(0, MAX_LABEL_LEN),
            quantity: Math.max(1, Math.min(MAX_LEG_QTY, Math.floor(d.quantity) || 1)),
            notes: d.notes.trim().slice(0, MAX_NOTES_LEN) || null,
        }));
