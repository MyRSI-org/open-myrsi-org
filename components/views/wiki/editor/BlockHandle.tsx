import React, { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { blockIndexOf, deleteBlock, moveBlock, startBlockDrag } from './blockMove';

/**
 * The drag handle (Wiki Redesign 1p, 3): a grip in the margin beside the block under the pointer, or beside the block
 * the caret is in where nothing hovers (a phone). Dragging it moves the whole block (ProseMirror's own drop, so the drop
 * line shows where it lands and Undo takes it back); pressing it offers Move up, Move down and Delete, the moves hidden
 * at either end. Alt with Arrow Up or Down is the keyboard's way (blockMove.ts).
 */
interface Props {
    editor: Editor;
    /** The box the handle is placed in (the editor's own, `position: relative`). */
    frame: React.RefObject<HTMLDivElement | null>;
}

interface Place { index: number; top: number }

/** Where the handle sits for the block at `index`, measured in the frame; null when there is none to sit by. */
function placeOf(editor: Editor, box: HTMLElement | null, index: number | null): Place | null {
    if (index === null || !box || editor.isDestroyed) return null;
    const el = editor.view.dom.children[index];
    if (!(el instanceof HTMLElement)) return null;
    return { index, top: el.getBoundingClientRect().top - box.getBoundingClientRect().top };
}

/** The index of the top-level block `target` sits in; null outside the body. */
function blockAt(editor: Editor, target: EventTarget | null): number | null {
    const root = editor.view.dom;
    let el: HTMLElement | null = target instanceof HTMLElement ? target : target instanceof Node ? target.parentElement : null;
    while (el && el.parentElement !== root) el = el.parentElement;
    if (!el) return null;
    const index = Array.prototype.indexOf.call(root.children, el) as number;
    return index >= 0 && index < editor.state.doc.childCount ? index : null;
}

const caretBlock = (editor: Editor): number | null => (editor.isFocused ? blockIndexOf(editor.state) : null);

const BlockHandle: React.FC<Props> = ({ editor, frame }) => {
    const [place, setPlace] = useState<Place | null>(null);
    const [menu, setMenu] = useState(false);
    const hoveringRef = useRef(false);
    const menuRef = useRef<HTMLDivElement>(null);

    // The caret's block, whenever the pointer is not over one (a phone has no hover).
    useEffect(() => {
        const follow = () => { if (!hoveringRef.current) setPlace(placeOf(editor, frame.current, caretBlock(editor))); };
        editor.on('selectionUpdate', follow);
        editor.on('focus', follow);
        editor.on('update', follow);
        return () => { editor.off('selectionUpdate', follow); editor.off('focus', follow); editor.off('update', follow); };
    }, [editor, frame]);

    // The pointer's block.
    useEffect(() => {
        const box = frame.current;
        if (!box) return undefined;
        const onMove = (e: MouseEvent) => {
            if (menu) return;
            const index = blockAt(editor, e.target);
            if (index !== null) { hoveringRef.current = true; setPlace(placeOf(editor, box, index)); }
        };
        const onLeave = () => { hoveringRef.current = false; if (!menu) setPlace(placeOf(editor, box, caretBlock(editor))); };
        box.addEventListener('mousemove', onMove);
        box.addEventListener('mouseleave', onLeave);
        return () => { box.removeEventListener('mousemove', onMove); box.removeEventListener('mouseleave', onLeave); };
    }, [editor, frame, menu]);

    useEffect(() => {
        if (!menu) return undefined;
        menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
        const away = (e: MouseEvent) => { if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(false); };
        document.addEventListener('mousedown', away);
        return () => document.removeEventListener('mousedown', away);
    }, [menu]);

    if (!place || !editor.isEditable) return null;
    const count = editor.state.doc.childCount;

    const act = (fn: (index: number) => boolean) => {
        setMenu(false);
        fn(place.index);
        editor.commands.focus();
    };

    return (
        <div className="wk-handle absolute left-0 z-10" style={{ top: place.top }} contentEditable={false}>
            <button
                type="button"
                draggable
                onDragStart={(e) => { startBlockDrag(editor.view, place.index, e.dataTransfer); }}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => setMenu((v) => !v)}
                aria-label="Move this block"
                aria-haspopup="menu"
                aria-expanded={menu}
                className="flex h-6 w-5 cursor-grab items-center justify-center rounded text-faint hover:bg-ghost hover:text-ink focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-accent-line active:cursor-grabbing"
            >
                <i className="fa-solid fa-grip-vertical text-[11px]" aria-hidden="true" />
            </button>
            {menu && (
                <div
                    ref={menuRef}
                    role="menu"
                    aria-label="This block"
                    onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setMenu(false); editor.commands.focus(); } }}
                    className="absolute left-6 top-0 z-20 flex min-w-[148px] flex-col rounded-lg border border-line bg-panel p-1 shadow-lift"
                >
                    {place.index > 0 && (
                        <button type="button" role="menuitem" className="wk-menu-item" onClick={() => act((i) => moveBlock(editor.state, i, 'up', editor.view.dispatch))}>
                            <i className="fa-solid fa-arrow-up w-4 text-mute" aria-hidden="true" />Move up
                        </button>
                    )}
                    {place.index < count - 1 && (
                        <button type="button" role="menuitem" className="wk-menu-item" onClick={() => act((i) => moveBlock(editor.state, i, 'down', editor.view.dispatch))}>
                            <i className="fa-solid fa-arrow-down w-4 text-mute" aria-hidden="true" />Move down
                        </button>
                    )}
                    <button type="button" role="menuitem" className="wk-menu-item wk-menu-danger" onClick={() => act((i) => deleteBlock(editor.state, i, editor.view.dispatch))}>
                        <i className="fa-solid fa-trash-can w-4" aria-hidden="true" />Delete
                    </button>
                </div>
            )}
        </div>
    );
};

export default BlockHandle;
