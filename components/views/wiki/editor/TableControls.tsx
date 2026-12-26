import React from 'react';
import { useEditorState, type Editor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';

/**
 * Table controls on the table (Wiki Redesign 1p: "Table controls belong on the table, not in a global bar"): while
 * the caret is in a table, a bar above it adds and removes rows and columns, turns the header row on and off, merges
 * or splits cells (each only while it can) and deletes the table.
 */
const Btn: React.FC<{ label: string; icon: string; onClick: () => void; danger?: boolean }> = ({ label, icon, onClick, danger }) => (
    <button
        type="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={onClick}
        className={`flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1.5 text-[11.5px] font-medium transition-colors ${danger ? 'text-risk hover:bg-risk/10' : 'text-ink-2 hover:bg-ghost hover:text-ink'}`}
    >
        <i className={`fa-solid ${icon} text-[10px]`} aria-hidden="true" />{label}
    </button>
);

const Rule = () => <span className="mx-0.5 h-4 w-px bg-line" aria-hidden="true" />;

/** The table the selection is in, on screen. */
function tableRect(editor: Editor): DOMRect | null {
    if (editor.isDestroyed) return null;
    const { view, state } = editor;
    const at = view.domAtPos(state.selection.from).node;
    const el = at instanceof HTMLElement ? at : at.parentElement;
    const table = el?.closest('table');
    return table ? table.getBoundingClientRect() : null;
}

/** `clearTop`: the foot of a bar over the words (the toolbar's), which the controls do not cover. */
const TableControls: React.FC<{ editor: Editor; clearTop?: () => number }> = ({ editor, clearTop }) => {
    const can = useEditorState({
        editor,
        selector: ({ editor: e }) => ({ merge: e.can().mergeCells(), split: e.can().splitCell() }),
    });
    const run = (fn: (c: ReturnType<Editor['chain']>) => ReturnType<Editor['chain']>) => fn(editor.chain().focus()).run();
    return (
        <BubbleMenu
            editor={editor}
            pluginKey="wikiTableControls"
            shouldShow={({ editor: e }) => e.isEditable && e.isActive('table')}
            getReferencedVirtualElement={() => {
                const r = tableRect(editor);
                return r ? { getBoundingClientRect: () => r, getClientRects: () => [r] } : null;
            }}
            options={{ placement: 'top-start', offset: 6, flip: clearTop ? () => ({ padding: { top: clearTop() } }) : true, shift: { padding: 16 } }}
            className="z-dropdown flex max-w-[calc(100vw-32px)] flex-wrap items-center gap-0.5 rounded-[10px] border border-line-strong bg-panel p-1 shadow-lift"
            role="toolbar"
            aria-label="Table"
            data-testid="wiki-table-controls"
        >
            <Btn label="Row above" icon="fa-arrow-up" onClick={() => run((c) => c.addRowBefore())} />
            <Btn label="Row below" icon="fa-arrow-down" onClick={() => run((c) => c.addRowAfter())} />
            <Btn label="Column left" icon="fa-arrow-left" onClick={() => run((c) => c.addColumnBefore())} />
            <Btn label="Column right" icon="fa-arrow-right" onClick={() => run((c) => c.addColumnAfter())} />
            <Rule />
            <Btn label="Header row" icon="fa-heading" onClick={() => run((c) => c.toggleHeaderRow())} />
            {can.merge && <Btn label="Merge" icon="fa-object-group" onClick={() => run((c) => c.mergeCells())} />}
            {can.split && <Btn label="Split" icon="fa-object-ungroup" onClick={() => run((c) => c.splitCell())} />}
            <Rule />
            <Btn label="Delete row" icon="fa-xmark" danger onClick={() => run((c) => c.deleteRow())} />
            <Btn label="Delete column" icon="fa-xmark" danger onClick={() => run((c) => c.deleteColumn())} />
            <Btn label="Delete table" icon="fa-trash-can" danger onClick={() => run((c) => c.deleteTable())} />
        </BubbleMenu>
    );
};

export default TableControls;
