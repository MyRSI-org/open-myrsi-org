import type { Editor } from '@tiptap/core';
import { safeUrl } from '../../../../lib/tiptapValidate';

/** The addresses a web link takes: http(s), mailto and a page of ours. The bubble's field and the toolbar's ask the same. */
const SAFE_HREF = /^(https?:\/\/|mailto:|\/(?!\/))/i;
export const LINK_ADDRESS_WORDS = 'Use an address starting https://';
const LINK_PLACE_WORDS = 'A link cannot go here. Select some words that are not code or an image.';

/** Whether the save keeps the address (its own check, `safeUrl`). The save's parser refuses a host with a space in it, where
 * Chrome's writes the space as %20 and goes on, so a host holding a % is one the save drops. */
function saveKeeps(href: string): boolean {
    if (/^mailto:$/i.test(href)) return false;
    const kept = safeUrl(href, { allowMailto: true });
    return !!kept && !(/^https?:/i.test(kept) && new URL(kept).hostname.includes('%'));
}

/** Take the link off the words the selection is in. */
export function removeWebLink(editor: Editor): void {
    editor.chain().focus().extendMarkRange('link').unsetLink().run();
}

/** Link the selected words (or the link the caret is in) to an address; false when it is not one a link takes. */
export function applyWebLink(editor: Editor, href: string): boolean {
    if (!SAFE_HREF.test(href)) return false;
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    return true;
}

/** Whether the address goes in as the words: none are selected, and the caret is in no link. */
const insertsWords = (editor: Editor) => editor.state.selection.empty && !editor.isActive('link');

/** Why the toolbar's host takes no link here, in words, or null: an address its save would drop, or a place that holds no link. */
export function webLinkRefusal(editor: Editor, href: string): string | null {
    if (!SAFE_HREF.test(href) || !saveKeeps(href)) return LINK_ADDRESS_WORDS;
    const { parent, nodeBefore, nodeAfter } = editor.state.selection.$from;
    const { link, code } = editor.schema.marks;
    // Inside inline code the address would split it in two; at either end of it, it goes in beside it.
    const inCode = !!code && !!nodeBefore && !!nodeAfter && !!code.isInSet(nodeBefore.marks) && !!code.isInSet(nodeAfter.marks);
    const takes = insertsWords(editor)
        ? !parent.isTextblock || (parent.type.allowsMarkType(link) && !inCode)
        : editor.can().setMark('link');
    return takes ? null : LINK_PLACE_WORDS;
}

/** The toolbar's: with no words selected and no link at the caret there is nothing to link, so the address goes in as the words. */
export function applyOrInsertWebLink(editor: Editor, href: string): string | null {
    const refused = webLinkRefusal(editor, href);
    if (refused) return refused;
    if (insertsWords(editor)) {
        editor.chain().focus()
            .insertContent({ type: 'text', text: href.replace(/^mailto:/i, ''), marks: [{ type: 'link', attrs: { href } }] })
            .unsetMark('link')
            .run();
    } else applyWebLink(editor, href);
    return null;
}
