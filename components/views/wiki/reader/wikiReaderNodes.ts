import { ReactNodeViewRenderer } from '@tiptap/react';
import { Table } from '@tiptap/extension-table';
import { WikiLinkExtension } from '../extensions/WikiLinkExtension';
import { ReaderTableView, WikiLinkNodeView } from './wikiNodeViews';
import { WikiReadingExtension } from '../extensions/WikiReadingExtension';
import { WikiReadingNodeView } from './WikiReadingCard';

/**
 * The reader's drawing of two body nodes (WikiEditor `readerNodes`). The same nodes, attributes and HTML as the
 * editor's; only how a reader sees them changes. Only the reader mounts these, never an editor.
 */

/** The link node drawn as its chip (WikiLinkChip). */
export const WikiReaderLinkExtension = WikiLinkExtension.extend({
    addNodeView() {
        return ReactNodeViewRenderer(WikiLinkNodeView, { as: 'span' });
    },
});

/** A reference page's table, drawn with its filter and Copy (ReaderTableView); ProseMirror keeps drawing the rows. */
export const WikiReaderTableExtension = Table.extend({
    addNodeView() {
        return ReactNodeViewRenderer(ReaderTableView, { contentDOMElementTag: 'tbody' });
    },
});

/** A lesson's reading card drawn as the player's Required reading card (WikiReadingCard). */
export const WikiReaderReadingExtension = WikiReadingExtension.extend({
    addNodeView() {
        return ReactNodeViewRenderer(WikiReadingNodeView);
    },
});
