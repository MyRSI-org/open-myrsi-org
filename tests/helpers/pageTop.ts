import { expect } from 'vitest';

/**
 * After a Pager move, the focus is on the page top of `list` (components/shared/PageTop.tsx): a heading in a row of the
 * list's own flow, the nearest one above the list, never the list itself. A browser brings a focused element into view
 * only as far as it must, so the list (its foot still showing after Older) would leave the reader at the foot of the page.
 */
export function expectFocusAtPageTop(list: Element, words?: string | RegExp): void {
    const at = document.activeElement;
    expect(at).not.toBeNull();
    expect(at).not.toBe(list);
    expect(list.contains(at)).toBe(false);
    expect(at?.tagName).toMatch(/^H[34]$/);
    const above = Array.from(document.querySelectorAll('[data-page-top]'))
        .filter((top) => (top.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0);
    expect(above.at(-1)?.contains(at)).toBe(true);
    if (words !== undefined) expect(at).toHaveTextContent(words);
}
