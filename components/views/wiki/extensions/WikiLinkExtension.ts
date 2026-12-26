import { Node, mergeAttributes } from '@tiptap/core';

// The Wiki's link node in a Wiki page's editor. Without it TipTap reads a body holding a `wikilink` node as invalid content and opens it
// EMPTY, and a save would then write that empty body back. The node is an inline atom that carries what the server sent and nothing else:
// a live link `{ kind, id, nid, title, meta }`, a red one `{ kind: 'page', nid, label }`, a removed one `{ kind, nid, state: 'removed' }`
// or one this reader may not see `{ kind, nid }`. A save sends the node back as it came; the server restores an unseen node from the
// stored body by its nid (lib/db/wikiLinks.ts planWikiLinks), so a link the editor cannot see survives their save, unseen. Every attribute
// rides as a data-* attribute so a copy and paste inside the editor keeps the node (the server gives a copy a fresh nid and checks it as
// new).

const KIND_WORDS: Record<string, string> = {
    page: 'Wiki page', operation: 'Operation', member: 'Member', unit: 'Unit', hull: 'Hull', subject: 'Subject',
    record: 'Record', request: 'Request', course: 'Course', ship: 'Ship', blueprint: 'Blueprint', item: 'Item',
};

const ATTRS = ['kind', 'id', 'nid', 'label', 'title', 'meta', 'state'] as const;
type LinkAttrs = Partial<Record<typeof ATTRS[number], string | null>>;

/** The words a node shows: its target's title, a red link's words, or what it is when this reader may not see it. */
export function wikiLinkWords(attrs: LinkAttrs): string {
    const kind = KIND_WORDS[attrs.kind ?? ''] ?? 'Link';
    if (attrs.title) return attrs.title;
    if (attrs.label) return attrs.label;
    if (attrs.state === 'removed') return `${kind} · removed`;
    return `${kind} · not available to you`;
}

function classOf(attrs: LinkAttrs): string {
    if (attrs.title) return 'wiki-link-node text-accent';
    if (attrs.label) return 'wiki-link-node text-risk border-b border-dashed border-risk/60';
    return 'wiki-link-node text-dim italic';
}

export const WikiLinkExtension = Node.create({
    name: 'wikilink',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: true,

    addAttributes() {
        return Object.fromEntries(ATTRS.map((name) => [name, {
            default: null,
            parseHTML: (el: HTMLElement) => el.getAttribute(`data-${name}`),
            renderHTML: (attrs: LinkAttrs) => (attrs[name] ? { [`data-${name}`]: attrs[name] } : {}),
        }]));
    },

    parseHTML() {
        return [{ tag: 'span[data-wiki-link]' }];
    },

    renderHTML({ node, HTMLAttributes }) {
        const attrs = node.attrs as LinkAttrs;
        return ['span', mergeAttributes(HTMLAttributes, { 'data-wiki-link': '', class: classOf(attrs) }), wikiLinkWords(attrs)];
    },

    renderText({ node }) {
        return wikiLinkWords(node.attrs as LinkAttrs);
    },
});

export default WikiLinkExtension;
