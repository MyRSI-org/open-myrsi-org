import { NON_PLACE_LABELS, clientItemForView, itemForView } from '../../../lib/navManifest';

/**
 * A view key in the reader's words: the destination's own name from the nav manifest (a Client's first, from their own
 * four), else the name the header titles a view that is not a place ("me" reads "My record"), else the key read as words.
 * Used by the envelope's screen line and by My reports' rows.
 */
export function screenLabelOf(view: string, isClient: boolean): string {
    const item = (isClient ? clientItemForView(view) : null) ?? itemForView(view);
    if (item) return item.label;
    if (Object.prototype.hasOwnProperty.call(NON_PLACE_LABELS, view)) return NON_PLACE_LABELS[view];
    const words = view.split(/[-_]+/).filter(Boolean).join(' ');
    return words === '' ? view : words.charAt(0).toUpperCase() + words.slice(1);
}
