import { Node, mergeAttributes } from '@tiptap/core';
import { wikiLinkWords } from './WikiLinkExtension';

// The reading card (`wikireading`, Wiki Redesign 1q) in a lesson's editor: a block at the top of the body naming one
// page, a required dependency of the lesson. Like the inline link node it carries what the server sent and nothing
// else: a live card `{ kind: 'page', id, nid, title, meta }` with its page's facts read live (template, status,
// minutes, flagged), a red one `{ kind: 'page', nid, label }`, a withheld one `{ kind: 'page', nid }`. A save sends it
// back as it came; the server keeps `{ kind, id, nid }` (lib/wiki/linkNode.ts) and restores a withheld card by its nid,
// so a card the author cannot see survives their save, unseen. Add required reading (WikiEditor) inserts a new one with
// no nid. The player draws it as its card (reader/WikiReadingCard.tsx, mounted by reader/wikiReaderNodes.ts).

const ATTRS = ['kind', 'id', 'nid', 'label', 'title', 'meta', 'state', 'template', 'status', 'minutes', 'flagged'] as const;
type CardAttrs = Partial<Record<typeof ATTRS[number], string | number | boolean | null>>;

const words = (attrs: CardAttrs): string => wikiLinkWords({
    kind: 'page',
    title: typeof attrs.title === 'string' ? attrs.title : null,
    label: typeof attrs.label === 'string' ? attrs.label : null,
    state: typeof attrs.state === 'string' ? attrs.state : null,
});

export const WikiReadingExtension = Node.create({
    name: 'wikireading',
    group: 'block',
    atom: true,
    selectable: true,

    addAttributes() {
        return Object.fromEntries(ATTRS.map((name) => [name, {
            default: null,
            parseHTML: (el: HTMLElement) => el.getAttribute(`data-${name}`),
            renderHTML: (attrs: CardAttrs) => {
                const v = attrs[name];
                return v === null || v === undefined || v === '' ? {} : { [`data-${name}`]: String(v) };
            },
        }]));
    },

    parseHTML() {
        return [{ tag: 'div[data-wiki-reading]' }];
    },

    renderHTML({ node, HTMLAttributes }) {
        const attrs = node.attrs as CardAttrs;
        const live = typeof attrs.title === 'string' && attrs.title !== '';
        return ['div', mergeAttributes(HTMLAttributes, {
            'data-wiki-reading': '',
            class: 'wk-reading-card not-prose my-3 flex items-center gap-2.5 rounded-lg border border-line bg-panel-2 px-3 py-2.5',
        }),
        ['span', { class: 'flex-none font-mono text-[9.5px] font-semibold uppercase tracking-[0.14em] text-accent' }, 'Required reading'],
        ['span', { class: live ? 'min-w-0 truncate text-[13px] font-semibold text-ink' : 'min-w-0 truncate text-[13px] italic text-dim' }, words(attrs)]];
    },

    renderText({ node }) {
        return `Required reading: ${words(node.attrs as CardAttrs)}`;
    },
});

export default WikiReadingExtension;
