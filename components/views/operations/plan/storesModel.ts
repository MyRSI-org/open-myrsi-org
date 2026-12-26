import type { OpLocalStock } from '../../../../types';
import { heldWords } from '../../logistics/logisticsModel';

/** One store's read as the card holds it: not asked (the viewer lacks that store), still going, failed, or its answer. */
export type HeldRead = 'not_asked' | 'loading' | 'unavailable' | OpLocalStock;

/**
 * The words after "Held here:", or null while a read is still going. Free text never reads as empty: an operation that names no
 * catalogue place says so whatever the stores hold. A store that failed is named, never left out of a sum that reads as complete.
 */
export function heldHereWords(kit: HeldRead, stock: HeldRead): { words: string; failed: boolean } | null {
    if (kit === 'loading' || stock === 'loading') return null;
    const answers = [kit, stock].filter((r): r is OpLocalStock => r !== 'not_asked' && r !== 'unavailable');
    if (answers.some((a) => !a.located)) return { words: 'No place on the catalogue', failed: false };
    const located = answers.filter((a): a is Extract<OpLocalStock, { located: true }> => a.located);
    const failed = kit === 'unavailable' || stock === 'unavailable';
    if (located.length === 0) return { words: 'Unavailable', failed };
    const lines = located.flatMap((a) => a.lines);
    const more = located.reduce((n, a) => n + a.more, 0);
    let words: string;
    if (lines.length > 0) words = heldWords(lines, more);
    else if (located[0].places === 0) words = 'No place of ours is pinned here';
    else words = 'Nothing';
    if (kit === 'unavailable') return { words: `${words}. Kit unavailable`, failed };
    if (stock === 'unavailable') return { words: `${words}. Commodities unavailable`, failed };
    return { words, failed };
}
