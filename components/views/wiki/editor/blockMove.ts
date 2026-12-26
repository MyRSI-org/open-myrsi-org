// Moving a whole block (Wiki Redesign 1p "Drag to rearrange"). Hand-built at the extension boundary. The move is
// ProseMirror's own: a swap of two top-level nodes in one transaction, so Undo takes it back whole.
import { Extension } from '@tiptap/core';
import { Fragment } from '@tiptap/pm/model';
import { NodeSelection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

export type BlockDirection = 'up' | 'down';

/** The top-level block the selection sits in (its index in the document), or null for an empty document. */
export function blockIndexOf(state: EditorState): number | null {
    if (state.doc.childCount === 0) return null;
    const index = state.selection.$from.index(0);
    return Math.min(index, state.doc.childCount - 1);
}

/** Where the top-level block at `index` starts. */
export function blockStart(state: EditorState, index: number): number {
    let pos = 0;
    for (let n = 0; n < index; n += 1) pos += state.doc.child(n).nodeSize;
    return pos;
}

/**
 * Swap the top-level block at `index` with its neighbour. The selection travels with the block (a caret keeps its place
 * in the words, a selected block stays selected). False at either end.
 */
export function moveBlock(state: EditorState, index: number, dir: BlockDirection, dispatch?: (tr: Transaction) => void): boolean {
    const other = dir === 'up' ? index - 1 : index + 1;
    if (index < 0 || index >= state.doc.childCount || other < 0 || other >= state.doc.childCount) return false;
    if (!dispatch) return true;
    const moving = state.doc.child(index);
    const passed = state.doc.child(other);
    const first = Math.min(index, other);
    const start = blockStart(state, first);
    const end = start + moving.nodeSize + passed.nodeSize;
    const from = blockStart(state, index);
    const newFrom = dir === 'up' ? start : start + passed.nodeSize;
    const sel = state.selection;
    const tr = state.tr.replaceWith(start, end, Fragment.from(dir === 'up' ? [moving, passed] : [passed, moving]));
    if (sel instanceof NodeSelection && sel.from === from) {
        tr.setSelection(NodeSelection.create(tr.doc, newFrom));
    } else {
        const inside = (p: number) => Math.min(Math.max(p - from, 0), moving.nodeSize);
        const a = newFrom + inside(sel.from);
        const b = newFrom + inside(sel.to);
        tr.setSelection(TextSelection.between(tr.doc.resolve(a), tr.doc.resolve(b)));
    }
    dispatch(tr.scrollIntoView());
    return true;
}

/** Delete the top-level block at `index` (the handle's menu). */
export function deleteBlock(state: EditorState, index: number, dispatch?: (tr: Transaction) => void): boolean {
    if (index < 0 || index >= state.doc.childCount) return false;
    if (!dispatch) return true;
    const start = blockStart(state, index);
    dispatch(state.tr.delete(start, start + state.doc.child(index).nodeSize).scrollIntoView());
    return true;
}

/**
 * Start dragging the top-level block at `index` (the handle's dragstart): the block is selected and handed to
 * ProseMirror's own drag, so its drop moves the block (the drop line shows where) and Undo takes the move back.
 */
export function startBlockDrag(view: EditorView, index: number, data: DataTransfer): boolean {
    const { state } = view;
    if (index < 0 || index >= state.doc.childCount) return false;
    const sel = NodeSelection.create(state.doc, blockStart(state, index));
    view.dispatch(state.tr.setSelection(sel));
    const el = view.dom.children[index];
    data.effectAllowed = 'move';
    data.setData('text/plain', sel.node.textContent);
    if (el instanceof HTMLElement && typeof data.setDragImage === 'function') data.setDragImage(el, 0, 0);
    view.dragging = { slice: sel.content(), move: true };
    return true;
}

/** The keyboard twin of the handle: Alt with Arrow Up or Down moves the block the caret is in (the tree's own keys). */
export const BlockMove = Extension.create({
    name: 'wikiBlockMove',
    addKeyboardShortcuts() {
        const run = (dir: BlockDirection) => () => {
            if (!this.editor.isEditable) return false;
            const { state, view } = this.editor;
            const index = blockIndexOf(state);
            return index === null ? false : moveBlock(state, index, dir, view.dispatch);
        };
        return { 'Alt-ArrowUp': run('up'), 'Alt-ArrowDown': run('down') };
    },
});
