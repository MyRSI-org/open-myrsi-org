// A page's headings as addresses. The reader draws each top-level heading with the id the server's sections name it by
// (lib/wiki/linkNode.ts headingIdFor: the stored id, else `h<n>`, n its place among the top-level headings), so a search
// hit and a link open the same heading; then it scrolls the one the address names into view once the body is drawn.
import { useEffect, type RefObject } from 'react';
import { Extension } from '@tiptap/react';
import { headingIdFor } from '../../../../lib/wiki/linkNode';

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The body with each top-level heading's id written on it (a copy; nothing else changes). */
export function withHeadingIds(doc: unknown): unknown {
    if (!isObj(doc) || !Array.isArray(doc.content)) return doc;
    let place = 0;
    const content = doc.content.map((node: unknown) => {
        if (!isObj(node) || node.type !== 'heading') return node;
        place += 1;
        const attrs = isObj(node.attrs) ? node.attrs : {};
        return { ...node, attrs: { ...attrs, id: headingIdFor(attrs, place) } };
    });
    return { ...doc, content };
}

/** A heading's id, drawn as its `id` and kept through an edit. */
export const WikiReaderHeadingIds = Extension.create({
    name: 'wikiReaderHeadingIds',
    addGlobalAttributes() {
        return [{
            types: ['heading'],
            attributes: {
                id: {
                    default: null,
                    parseHTML: (el: HTMLElement) => el.getAttribute('id'),
                    renderHTML: (attrs: Record<string, unknown>) => (typeof attrs.id === 'string' && attrs.id ? { id: attrs.id } : {}),
                },
            },
        }];
    },
});

/** Scroll the heading `section` under `root` into view; true once it was there to scroll to. */
export function scrollToHeading(root: HTMLElement, section: string): boolean {
    const target = [...root.querySelectorAll<HTMLElement>('.ProseMirror > [id]')].find((el) => el.id === section && /^H[1-6]$/.test(el.tagName));
    if (!target) return false;
    if (typeof target.scrollIntoView === 'function') target.scrollIntoView({ block: 'start' });
    return true;
}

/** The reader's hook: once the body under `ref` holds the heading `section`, scroll to it (once per page and heading). */
export function useScrollToHeading(ref: RefObject<HTMLElement | null>, ready: boolean, section: string | null): void {
    useEffect(() => {
        const root = ref.current;
        if (!root || !ready || !section) return undefined;
        if (scrollToHeading(root, section)) return undefined;
        // The editor draws the body a moment after it mounts: watch until the heading is there.
        const watch = new MutationObserver(() => {
            if (scrollToHeading(root, section)) watch.disconnect();
        });
        watch.observe(root, { childList: true, subtree: true });
        return () => watch.disconnect();
    }, [ref, ready, section]);
}
